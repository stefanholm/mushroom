import { handleBerriesSocialRoute, handleBarInviteHtml, syncBerriesArtportalenRecent } from "./berries-social.js";
import { handleAppSubscribe, handleAppSubscribeCors, handleAppVerify, handleAppUnsubscribe } from "./app-subscribe";
import { handleBarSubscribe, handleBarSubscribeCors, handleBarVerify, handleBarUnsubscribe } from "./berries-subscribe";
import { handleCountyCors, handleCountyForecast, handleSeasonSubscribe, handlePageview, handleSeasonUnsubscribe, handleSeasonVerify, handleSeoVisibilityGet, runAdminDailyReport, trackAppUsage, trackSecurityEvent, trackAppStoreClick, runSeasonAlertDispatch, runSeoVisibilityCheck } from "./county_api";
// Svampradar edge-Worker — origin-fri variant (R2 + D1 + SMHI-cron).
//
// Statiskt från R2 (immutable): tiles, ikoner, manifest.json, overview-JSON,
// 10x10 km hotspot-block, väder-frames/manifest, zones (förbakade optimalzoner).
// D1: signaler, topplista, privacy-delete, ents (per device, app_id satt).
// `/api/hotspots`, `/api/v1/fungi/overview`, `/api/v1/bootstrap`, `/api/shop`,
// `/api/unlocked` byggs i Workern från R2+D1 (live-faktor från weather/live.json).
// `/api/v1/fungi/optimal-zone` serveras från förbakade zones/<art>-<date>-<s>.json
// (bakas av origin/Macen — rasters finns aldrig i molnet, se docs/IP-PROTECTION.md).
// Allt annat proxas till ORIGIN_URL om satt (dev), annars 404.
//
// R2-layout (bucket svampradar-tiles):  domains/fungi/<TILE_REV>/...  +  promo/family.json
import { handleBerriesRoute } from "./berries.js";
import { computeBerryLiveFactor } from "./berries-weather.js";
import { getR2, getR2Json, r2Response, r2Prefix, putR2Json, IMMUTABLE, SECURITY_HEADERS, contentTypeFor, listR2, edgeCache } from "./r2.js";
import { toSWEREF } from "./sweref.js";
import { encodePng } from "./png.js";
import { bakeWeatherBatchStep, bakeLiveCloudsStep, buildOrLoadGdd5Grid, getLiveFactor, loadLiveContext, computeLiveFactor } from "./smhi.js";
import { reportSignal, leaderboard, leaderboardData, myScore, deleteDevice, resolveEnts, setEnts, getEnts, registerReferralCode, claimReferral, referralStatus, redeemReferralReward, getTakenNicknames, reserveNickname, clearDeviceSignals } from "./d1.js";
import type { Env, ExecutionContextLike } from "./cf-types.js";
import { handleBasemapMask, handleBasemapStyle, handleBasemapTile } from "./basemap.js";
import { guardApiRequest, handlePublicPages } from "./security-and-pages.js";
import { handleVerifyReceipt } from "./apple-jws.js";
import { handleAdminConsoleRoute, getActiveSystemNotice } from "./admin-console.js";
import { buildNearbyActivity, buildPublicActivityFeed, syncArtportalenRecent } from "./activity.js";

const APPSTORE_ID = "6843344740";
const BAR_APPSTORE_ID = "6850561445";
function canonicalSpeciesId(raw: string): string {
  const id = raw.trim().toLowerCase();
  return id === "goliatmusseron" ? "jattemusseron" : id;
}
let cachedAppStoreRating: { at: number; payload: Record<string, unknown> } | null = null;
async function handleAppStoreRating(): Promise<Response> {
  const now = Date.now();
  const baseUrl = `https://apps.apple.com/se/app/svampradar/id${APPSTORE_ID}`;
  const reviewUrl = `${baseUrl}?action=write-review`;
  if (cachedAppStoreRating && now - cachedAppStoreRating.at < 6 * 3600_000) {
    return Response.json(cachedAppStoreRating.payload, {
      headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" },
    });
  }
  let rating = 0;
  let count = 0;
  try {
    const res = await fetch(`https://itunes.apple.com/lookup?id=${APPSTORE_ID}&country=se`, {
      headers: { "User-Agent": "Svampradar/1.0 (https://naturradar.se)" },
    });
    if (res.ok) {
      const json = (await res.json()) as { results?: { averageUserRating?: number; userRatingCount?: number }[] };
      const first = json.results?.[0];
      rating = Number(first?.averageUserRating ?? 0) || 0;
      count = Number(first?.userRatingCount ?? 0) || 0;
    }
  } catch {
    // Tyst fallback om App Store inte svarar än
  }
  const show = count >= 3 && rating >= 4.2;
  const payload = {
    ok: true,
    show,
    rating: Math.round(rating * 10) / 10,
    count,
    minRatingToShow: 4.2,
    minCountToShow: 3,
    appStoreUrl: baseUrl,
    reviewUrl,
  };
  cachedAppStoreRating = { at: now, payload };
  return Response.json(payload, {
    headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" },
  });
}

const SWEDEN = { minLon: 10.5, minLat: 55.0, maxLon: 24.5, maxLat: 69.5 };
const BLOCK_M = 10000;
const MACRO_SPAN = 1.5;
const MAXP_MACRO = 280;
const MAXP_CLOSE = 520;

interface CatalogSpecies { id: string; label: string; season: [number, number]; pack: string | null; protected: boolean; rainWindowDays: number; eatScore: number; }
function tileRev(env: Env): string {
  return env.DEFAULT_TILE_REV ?? env.TILE_REV ?? "r15";
}
interface Catalog {
  freeSpecies: string[];
  klassiker: string[];
  packs: { id: string; label: string; priceSek: number; species: string[] }[];
  species: CatalogSpecies[];
}
interface BlockFile { art: string; bx: number; by: number; pins: { lon: number; lat: number; s: number }[] }
interface OverviewFile { cells: { e: number; n: number; lon: number; lat: number; max: number }[]; generatedAt?: string }

// Default-pyramid-profil när overview/species-pyramid-profile.json saknas i R2 — workern skickar då
// ALDRIG null som profil-värde (AppModels.swift: profiles är [String: SpeciesPyramidProfile], icke-optional).
function defaultProfile(sp: string, ov: OverviewFile | null): Record<string, unknown> {
  const cells = ov?.cells ?? [];
  const nationalCells: Record<string, number> = {};
  for (const size of [140000, 55000, 18000, 6000, 2000]) {
    nationalCells[`${size / 1000}km`] = new Set(cells.map((c) => `${Math.floor(c.e / size)},${Math.floor(c.n / size)}`)).size;
  }
  let top = 0, p95 = 0;
  if (cells.length > 0) {
    top = cells.reduce((m, c) => Math.max(m, c.max), 0);
    const sorted = cells.map((c) => c.max).sort((a, b) => a - b);
    p95 = sorted[Math.floor(0.95 * (sorted.length - 1))];
  }
  return {
    nationalCells,
    topScore: Number(top.toFixed(1)),
    p95Score: Number(p95.toFixed(1)),
    rarityWeight: 1,
    updatedAt: ov?.generatedAt ?? new Date().toISOString(),
  };
}
interface ZoneFile { [k: string]: unknown }

async function catalog(env: Env): Promise<Catalog | null> {
  const prefix = r2Prefix(env);
  const c = (await getR2Json(env, `${prefix}/catalog.json`, 5 * 60_000)) as Catalog | null;
  if (c?.species?.length) return c;
  // fallback: äldre paket hade meta.json — acceptera den om den har species-array
  const m = (await getR2Json(env, `${prefix}/meta.json`, 60_000)) as Catalog | null;
  return m?.species?.length ? m : null;
}

// Enkel unlock-logik portad från src/habitat.ts (klassiker vid årskort/pro, annars pack/all/species:/reward:)
function unlockedIds(cat: Catalog, ents: Set<string>): Set<string> {
  const out = new Set<string>();
  const klassikerActive = ents.has("pro") || ents.has("topspots") || [...ents].some((e) => (e.startsWith("topspots:") || e.startsWith("topspots.")));
  for (const sp of cat.species) {
    if (cat.freeSpecies.includes(sp.id)) { out.add(sp.id); continue; }
    if (klassikerActive && cat.klassiker.includes(sp.id)) { out.add(sp.id); continue; }
    if (ents.has("all")) { out.add(sp.id); continue; }
    if (sp.pack && ents.has(sp.pack)) { out.add(sp.id); continue; }
    if ([...ents].some((e) => e.startsWith("reward:") || e.startsWith("species:"))) {
      const claimed = [...ents].filter((e) => e.startsWith("species:") || e.startsWith("reward:")).map((e) => canonicalSpeciesId(e.startsWith("species:") ? e.slice(8) : e.slice(7)));
      if (claimed.includes(sp.id)) out.add(sp.id);
    }
  }
  return out;
}
const canSeeTopSpots = (ents: Set<string>) =>
  ents.has("pro") || ents.has("topspots") || [...ents].some((e) => (e.startsWith("topspots:") || e.startsWith("topspots.")));
const isTrial = (url: URL, ents: Set<string>) => url.searchParams.get("trial") === "1" || ents.has("trial");
const freeHideFraction = (env: Env) => Math.max(0, Math.min(0.95, Number(env.FREE_HIDE_FRACTION ?? 0.3) || 0.3));

const WEB_PREVIEW_ORIGINS = /^https:\/\/(www\.)?naturradar\.se$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

function applyGoldCap<T extends { score: number; species: string }>(
  pins: T[], ents: Set<string>, url: URL, env: Env,
  opts?: { forceCapped?: boolean; hideFrac?: number },
): { pins: (T & { gold?: boolean })[]; capped: boolean; goldPeaks: number } {
  const paid = opts?.forceCapped ? false : canSeeTopSpots(ents);
  const trial = opts?.forceCapped ? false : isTrial(url, ents);
  const capped = opts?.forceCapped ? true : (!paid && !trial);
  const frac = opts?.hideFrac ?? freeHideFraction(env);
  const bySpecies = new Map<string, T[]>();
  for (const p of pins) {
    const arr = bySpecies.get(p.species) ?? [];
    arr.push(p); bySpecies.set(p.species, arr);
  }
  const out: (T & { gold?: boolean })[] = [];
  let goldPeaks = 0;
  for (const arr of bySpecies.values()) {
    arr.sort((a, b) => b.score - a.score);
    const hide = capped ? Math.floor(arr.length * frac) : 0;
    const kept = capped && arr.length > 1 ? arr.slice(Math.min(arr.length - 1, Math.max(1, hide))) : arr; // behåll alltid minst 1 pin per art vid cap
    for (let i = 0; i < kept.length; i++) {
      const g = (paid || trial) && i < Math.ceil(kept.length * frac);
      if (g) goldPeaks++;
      out.push({ ...kept[i], gold: g || undefined });
    }
  }
  return { pins: out, capped, goldPeaks };
}

// ---------- /api/hotspots från R2-block ----------
async function hotspotsFromR2(req: Request, env: Env, opts?: { webPreview?: boolean }): Promise<Response | null> {
  const webPreview = opts?.webPreview === true;
  let corsOrigin = "*";
  if (webPreview) {
    const origin = (req.headers.get("Origin") ?? "").trim();
    const referer = (req.headers.get("Referer") ?? "").trim();
    let refOrigin = "";
    try { if (referer) refOrigin = new URL(referer).origin; } catch { /* ignore */ }
    const candidate = origin || refOrigin;
    if (!candidate || !WEB_PREVIEW_ORIGINS.test(candidate)) {
      return Response.json({ error: "Endast tillgänglig via naturradar.se" }, { status: 403, headers: SECURITY_HEADERS });
    }
    corsOrigin = candidate;
  }
  const url = new URL(req.url);
  const ents = webPreview ? new Set<string>() : new Set(await resolveEnts(req, env));
  const cat = await catalog(env);
  const keys = [...new Set((url.searchParams.get("species") ?? "").split(",").map(canonicalSpeciesId).filter(Boolean))];
  if (keys.length === 0 || !cat) return null; // låt origin hantera om ingen katalog
  const openAll = keys.filter((k) => cat.species.some((s) => s.id === k));
  const unlocked = webPreview ? new Set(cat.freeSpecies) : unlockedIds(cat, ents);
  const locked = openAll.filter((k) => !unlocked.has(k));
  const open = openAll.filter((k) => unlocked.has(k));
  if (open.length === 0 && locked.length > 0) {
    return Response.json({ error: "Låst innehåll — öppna i Svampradar-appen.", locked }, { status: 403, headers: { ...SECURITY_HEADERS, "Access-Control-Allow-Origin": corsOrigin, ...(webPreview ? { Vary: "Origin" } : {}) } });
  }
  const bboxParam = url.searchParams.get("bbox");
  const box = bboxParam ? bboxParam.split(",").map(Number) : null;
  if (!box || box.length !== 4 || box.some((n) => !Number.isFinite(n))) {
    return Response.json({ error: "Expected bbox=minLon,minLat,maxLon,maxLat" }, { status: 400 });
  }
  let [minLon, minLat, maxLon, maxLat] = box;
  if (minLon > maxLon) [minLon, maxLon] = [maxLon, minLon];
  if (minLat > maxLat) [minLat, maxLat] = [maxLat, minLat];
  if (webPreview) {
    const cLon = (minLon + maxLon) / 2, cLat = (minLat + maxLat) / 2;
    if (maxLon - minLon < 0.08) { minLon = cLon - 0.04; maxLon = cLon + 0.04; }
    if (maxLat - minLat < 0.05) { minLat = cLat - 0.025; maxLat = cLat + 0.025; }
  }
  minLon = Math.max(minLon, SWEDEN.minLon); maxLon = Math.min(maxLon, SWEDEN.maxLon);
  minLat = Math.max(minLat, SWEDEN.minLat); maxLat = Math.min(maxLat, SWEDEN.maxLat);
  const staticOnly = url.searchParams.get("static") === "1";
  const minScore = Math.max(0, Math.min(100, Number(url.searchParams.get("minScore") ?? 50) || 50));
  const spanDeg = Math.max(maxLon - minLon, maxLat - minLat);
  const maxAllowed = webPreview ? 40 : (spanDeg <= 0.18 ? MAXP_CLOSE : MAXP_MACRO);
  const maxP = Math.max(1, Math.min(maxAllowed, Number(url.searchParams.get("maxP") ?? maxAllowed) || maxAllowed));
  const tierMode = webPreview ? "web50" : canSeeTopSpots(ents) ? "annual" : isTrial(url, ents) ? "trial" : "free";
  const respCors: Record<string, string> = webPreview ? { "Access-Control-Allow-Origin": corsOrigin, Vary: "Origin" } : { "Access-Control-Allow-Origin": "*" };
  const dateParam = url.searchParams.get("date") ?? "";
  const liveBucket = staticOnly ? "static" : String(Math.floor(Date.now() / 900_000));
  const ec = edgeCache();
  const includeZones = !webPreview && (tierMode === "annual" || tierMode === "trial") && spanDeg <= 0.18 && url.searchParams.get("zones") === "1";
  const hsCacheReq = ec ? new Request(`https://api.naturradar.se/__edge/hotspots/v5?rev=${tileRev(env)}&sp=${open.slice().sort().join(",")}&b=${minLon.toFixed(4)},${minLat.toFixed(4)},${maxLon.toFixed(4)},${maxLat.toFixed(4)}&st=${staticOnly ? 1 : 0}&ms=${minScore}&mp=${maxP}&tm=${webPreview ? "webdemo2" : tierMode}&z=${includeZones ? 1 : 0}&d=${dateParam}&lb=${liveBucket}`) : null;
  if (ec && hsCacheReq) {
    try {
      const hit = await ec.match(hsCacheReq);
      if (hit) {
        const ch = (await hit.json()) as { hotspots: unknown[]; capped: boolean; goldPeaks: number; asOf: string };
        const qLat = url.searchParams.get("lat"), qLon = url.searchParams.get("lon");
        const actLat = qLat !== null && Number.isFinite(Number(qLat)) ? Number(qLat) : (minLat + maxLat) / 2;
        const actLon = qLon !== null && Number.isFinite(Number(qLon)) ? Number(qLon) : (minLon + maxLon) / 2;
        const nearbyActivity = webPreview ? null : await buildNearbyActivity(env, url, cat, unlocked, tierMode === "web50" ? "free" : tierMode, actLat, actLon, { allowLiveFetch: false }).catch(() => null);
        const nowDate = new Date(), curYear = nowDate.getFullYear(), pYear = Math.max(curYear, 2027);
        const earlyBird = nowDate.getTime() < Date.parse("2027-04-01T00:00:00+02:00");
        return Response.json({
          hotspots: ch.hotspots, skipped: locked,
          meta: {
            count: ch.hotspots.length, minScore, source: "edge-cache", capped: ch.capped, goldPeaks: ch.goldPeaks,
            topHiddenFraction: webPreview ? 0.3 : freeHideFraction(env), trial: webPreview ? false : isTrial(url, ents),
            webPreview: webPreview || undefined,
            passId: `topspots:${pYear}`, passLabel: curYear <= 2026 ? "Årskort 2027 (inkl. dec 2026)" : `Årskort ${pYear}`,
            passPriceSek: earlyBird ? 199 : 249, nearbyActivity, asOf: ch.asOf,
          },
        }, { headers: { ...SECURITY_HEADERS, "Cache-Control": webPreview ? "public, max-age=120" : (staticOnly ? "private, max-age=3600" : "private, max-age=30"), "X-Edge-Cache": "HIT", ...respCors } });
      }
    } catch { /* miss */ }
  }

  const [minE, maxN] = toSWEREF(minLon, maxLat);
  const [maxE, minN] = toSWEREF(maxLon, minLat);
  const bx0 = Math.floor(minE / BLOCK_M) * BLOCK_M, bx1 = Math.floor(maxE / BLOCK_M) * BLOCK_M;
  const by0 = Math.floor(minN / BLOCK_M) * BLOCK_M, by1 = Math.floor(maxN / BLOCK_M) * BLOCK_M;
  const prefix = r2Prefix(env);

  const bxList: number[] = [];
  for (let bx = bx0; bx <= bx1; bx += BLOCK_M) bxList.push(bx);
  const byList: number[] = [];
  for (let by = by0; by <= by1; by += BLOCK_M) byList.push(by);
  const totalGrid = bxList.length * byList.length;
  const maxBlocksPerSpecies = Math.max(6, Math.floor(42 / Math.max(1, open.length)));
  const blockCoords: [number, number][] = [];
  if (totalGrid <= maxBlocksPerSpecies) {
    for (const bx of bxList) for (const by of byList) blockCoords.push([bx, by]);
  } else {
    const aspect = bxList.length / Math.max(1, byList.length);
    const nCols = Math.max(1, Math.min(bxList.length, Math.round(Math.sqrt(maxBlocksPerSpecies * aspect))));
    const nRows = Math.max(1, Math.min(byList.length, Math.floor(maxBlocksPerSpecies / nCols)));
    const pickEven = (arr: number[], k: number): number[] => {
      if (k >= arr.length) return arr;
      if (k <= 1) return [arr[Math.floor(arr.length / 2)]];
      const out: number[] = [];
      for (let i = 0; i < k; i++) {
        const idx = Math.round((i * (arr.length - 1)) / (k - 1));
        if (out[out.length - 1] !== arr[idx]) out.push(arr[idx]);
      }
      return out;
    };
    for (const bx of pickEven(bxList, nCols)) for (const by of pickEven(byList, nRows)) blockCoords.push([bx, by]);
  }

  const jobs: { sp: string; key: string }[] = [];
  for (const sp of open) {
    for (const [bx, by] of blockCoords) {
      jobs.push({ sp, key: `${prefix}/hotspots/${sp}/${bx}_${by}.json` });
    }
  }
  const fetched = await Promise.all(
    jobs.map(async (j) => ({ sp: j.sp, bf: (await getR2Json(env, j.key, 10 * 60_000, 120_000)) as BlockFile | null })),
  );

  const liveCtx = staticOnly ? null : await loadLiveContext(env, url.searchParams.get("date"));
  const spMetaMap = new Map(cat.species.map((s) => [s.id, s]));
  const SOFT_ZONE_SPECIES = new Set([
    "trattkantarell", "rodgul-trumpetsvamp", "blek-taggsvamp", "rodgul-taggsvamp",
    "kantarell", "blek-kantarell", "kruskantarell", "sandsopp", "smorsopp", "brunsopp",
    "grynsopp", "gulsopp", "bjorksopp", "tegelsopp", "aspsopp", "tallskrubb", "larksopp",
    "frostvaxing", "rimskivling", "rokslojskivling", "sillkremla", "gronkremla", "mandelkremla",
    "tallblodriska", "granblodriska", "zonerad-granblodriska", "stolt-fjallskivling",
    "fjallig-blacksvamp", "snobolischampinjon", "farticka", "brodticka"
  ]);
  const all: { lon: number; lat: number; score: number; species: string }[] = [];
  const softZones: { lon: number; lat: number; score: number; species: string }[] = [];
  for (const { sp, bf } of fetched) {
    if (!bf?.pins) continue;
    const spMeta = spMetaMap.get(sp);
    const allowSoft = includeZones && SOFT_ZONE_SPECIES.has(sp);
    for (const p of bf.pins) {
      if (p.lon < minLon || p.lon > maxLon || p.lat < minLat || p.lat > maxLat) continue;
      let score = p.s;
      if (liveCtx) score = Math.min(100, Math.round(score * computeLiveFactor(liveCtx, p.lat, p.lon, spMeta)));
      const effectiveFloor = p.lat >= 62.5 ? Math.max(35, minScore - 14) : minScore;
      if (score >= effectiveFloor) {
        all.push({ lon: p.lon, lat: p.lat, score, species: sp });
      } else if (allowSoft && score >= 55 && score < minScore) {
        softZones.push({ lon: p.lon, lat: p.lat, score, species: sp });
      }
    }
  }
  all.sort((a, b) => b.score - a.score);
  // rättvis kvot: minst floor(maxP/keys) per art först, sedan resten efter score
  const quota = Math.floor(maxP / Math.max(1, open.length));
  const perSpecies = new Map<string, typeof all>();
  for (const p of all) {
    const arr = perSpecies.get(p.species) ?? [];
    arr.push(p); perSpecies.set(p.species, arr);
  }
  // Spatial round-robin över synlig viewport (6x8 rutor) så hela skärmen fylls jämnt
  const COLS = 6, ROWS = 8;
  const lonSpan = Math.max(1e-6, maxLon - minLon);
  const latSpan = Math.max(1e-6, maxLat - minLat);
  const spatialPick = (arr: typeof all, limit: number): typeof all => {
    if (arr.length <= limit) return arr;
    const cells = new Map<number, typeof all>();
    for (const p of arr) {
      const cx = Math.min(COLS - 1, Math.max(0, Math.floor(((p.lon - minLon) / lonSpan) * COLS)));
      const cy = Math.min(ROWS - 1, Math.max(0, Math.floor(((p.lat - minLat) / latSpan) * ROWS)));
      const key = cy * COLS + cx;
      const list = cells.get(key) ?? [];
      list.push(p);
      cells.set(key, list);
    }
    const buckets = [...cells.values()].sort((a, b) => b[0].score - a[0].score || a[0].lat - b[0].lat || a[0].lon - b[0].lon);
    const out: typeof all = [];
    for (let rank = 0; out.length < limit; rank++) {
      let added = false;
      for (const b of buckets) {
        if (rank < b.length) {
          out.push(b[rank]);
          added = true;
          if (out.length >= limit) break;
        }
      }
      if (!added) break;
    }
    return out;
  };

  let sourcePool = all;
  if (webPreview && all.length > 2) {
    const filtered: typeof all = [];
    for (const [, arr] of perSpecies) {
      const sortedDesc = arr.slice().sort((a, b) => b.score - a.score);
      const hide = sortedDesc.length > 3 ? Math.floor(sortedDesc.length * 0.30) : 0;
      filtered.push(...sortedDesc.slice(hide));
    }
    sourcePool = filtered.length > 0 ? filtered : all;
  }
  const webQuota = webPreview ? Math.max(1, Math.ceil(maxP / Math.max(1, open.length))) : quota;
  const activePerSpecies = webPreview ? (() => {
    const m = new Map<string, typeof all>();
    for (const item of sourcePool) {
      const arr = m.get(item.species) ?? [];
      arr.push(item);
      m.set(item.species, arr);
    }
    return m;
  })() : perSpecies;

  const picked: typeof all = [];
  const pickedSet = new Set<(typeof all)[number]>();
  for (const [, arr] of activePerSpecies) {
    for (const p of spatialPick(arr, webQuota)) { picked.push(p); pickedSet.add(p); }
  }
  if (picked.length < maxP) {
    const rest = sourcePool.filter((p) => !pickedSet.has(p));
    for (const p of spatialPick(rest, maxP - picked.length)) { picked.push(p); pickedSet.add(p); }
  }
  const { pins, capped, goldPeaks } = webPreview
    ? { pins: picked.map((p) => ({ ...p, gold: undefined as boolean | undefined })), capped: true, goldPeaks: 0 }
    : applyGoldCap(picked, ents, url, env);
  const catById = new Map(cat.species.map((s) => [s.id, s]));
  const qLat = url.searchParams.get("lat");
  const qLon = url.searchParams.get("lon");
  const actLat = qLat !== null && Number.isFinite(Number(qLat)) ? Number(qLat) : (minLat + maxLat) / 2;
  const actLon = qLon !== null && Number.isFinite(Number(qLon)) ? Number(qLon) : (minLon + maxLon) / 2;
  const nearbyActivity = webPreview ? null : await buildNearbyActivity(env, url, cat, unlocked, tierMode === "web50" ? "free" : tierMode, actLat, actLon, { allowLiveFetch: false }).catch(() => null);
  const nowDate = new Date(), curYear = nowDate.getFullYear(), pYear = Math.max(curYear, 2027);
  const earlyBird = nowDate.getTime() < Date.parse("2027-04-01T00:00:00+02:00");
  const asOf = nowDate.toISOString().slice(0, 10);
  const hotspotsOut = pins.map((p) => ({
    lat: p.lat, lon: p.lon, species: p.species,
    label: catById.get(p.species)?.label ?? p.species,
    eatScore: catById.get(p.species)?.eatScore ?? null,
    score: p.score, gold: p.gold === true ? true : undefined,
  }));
  if (includeZones && softZones.length > 0) {
    softZones.sort((a, b) => b.score - a.score);
    const softBySp = new Map<string, typeof softZones>();
    for (const z of softZones) {
      const arr = softBySp.get(z.species) ?? [];
      arr.push(z);
      softBySp.set(z.species, arr);
    }
    const maxSoft = 220;
    const softQuota = Math.max(12, Math.floor(maxSoft / Math.max(1, softBySp.size)));
    const pickedSoft: typeof softZones = [];
    for (const [, arr] of softBySp) {
      for (const z of spatialPick(arr, softQuota)) {
        pickedSoft.push(z);
        if (pickedSoft.length >= maxSoft) break;
      }
      if (pickedSoft.length >= maxSoft) break;
    }
    for (const z of pickedSoft) {
      hotspotsOut.push({
        lat: z.lat, lon: z.lon, species: z.species,
        label: catById.get(z.species)?.label ?? z.species,
        eatScore: catById.get(z.species)?.eatScore ?? null,
        score: z.score, gold: undefined,
      });
    }
  }
  if (ec && hsCacheReq) {
    try {
      await ec.put(hsCacheReq, new Response(JSON.stringify({ hotspots: hotspotsOut, capped, goldPeaks, asOf }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${staticOnly ? 3600 : 900}` },
      }));
    } catch { /* ignore cache put error */ }
  }
  return Response.json({
    hotspots: hotspotsOut, skipped: locked,
    meta: {
      count: hotspotsOut.length, minScore, source: "r2-blocks", capped, goldPeaks,
      topHiddenFraction: webPreview ? 0.3 : freeHideFraction(env), trial: webPreview ? false : isTrial(url, ents),
      webPreview: webPreview || undefined,
      passId: `topspots:${pYear}`, passLabel: curYear <= 2026 ? "Årskort 2027 (inkl. dec 2026)" : `Årskort ${pYear}`,
      passPriceSek: earlyBird ? 199 : 249, nearbyActivity, asOf,
    },
  }, { headers: { ...SECURITY_HEADERS, "Cache-Control": webPreview ? "public, max-age=120" : (staticOnly ? "private, max-age=3600" : "private, max-age=30"), "X-Edge-Cache": "MISS", ...respCors } });
}

// ---------- /api/debug/cell från R2-block + overview (origin-fri kartinspektion) ----------
async function debugCellFromR2(req: Request, env: Env): Promise<Response | null> {
  const url = new URL(req.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const sp = canonicalSpeciesId((url.searchParams.get("species") ?? "").split(",")[0] ?? "");
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !sp) {
    return Response.json({ error: "Expected lat, lon, species" }, { status: 400 });
  }
  const cat = await catalog(env);
  if (!cat) return null;
  const spMeta = cat.species.find((s) => s.id === sp);
  if (!spMeta) return Response.json({ error: "Unknown species", species: sp }, { status: 404 });

  const ents = new Set(await resolveEnts(req, env));
  const unlocked = unlockedIds(cat, ents);
  if (!unlocked.has(sp)) {
    return Response.json({ error: "Låst art.", locked: [sp] }, { status: 403 });
  }

  const staticOnly = url.searchParams.get("static") === "1";
  const [e, n] = toSWEREF(lon, lat);
  const bx = Math.floor(e / BLOCK_M) * BLOCK_M;
  const by = Math.floor(n / BLOCK_M) * BLOCK_M;
  const prefix = r2Prefix(env);

  const bf = (await getR2Json(env, `${prefix}/hotspots/${sp}/${bx}_${by}.json`, 10 * 60_000, 120_000)) as BlockFile | null;
  let bestDistM = Infinity;
  let bestStaticScore: number | null = null;
  let bestPinLat: number | null = null;
  let bestPinLon: number | null = null;
  let source = "r2-blocks";

  if (bf?.pins?.length) {
    for (const p of bf.pins) {
      const [pe, pn] = toSWEREF(p.lon, p.lat);
      const d = Math.hypot(pe - e, pn - n);
      if (d < bestDistM) {
        bestDistM = d;
        bestStaticScore = p.s;
        bestPinLat = p.lat;
        bestPinLon = p.lon;
      }
    }
  }

  // Om ingen pin inom 400 m i blocket: kolla 2 km overview som fallback
  if (bestStaticScore === null || bestDistM > 400) {
    const ov = (await getR2Json(env, `${prefix}/overview/${sp}.json`, 10 * 60_000, 120_000)) as OverviewFile | null;
    if (ov?.cells?.length) {
      for (const c of ov.cells) {
        const d = Math.hypot(c.e - e, c.n - n);
        if (d < 2000 && d < bestDistM) {
          bestDistM = d;
          bestStaticScore = c.max;
          bestPinLat = c.lat;
          bestPinLon = c.lon;
          source = "r2-overview";
        }
      }
    }
  }

  const liveFactor = staticOnly ? 1 : await getLiveFactor(env, lat, lon, spMeta, url.searchParams.get("date"));
  const finalScore = bestStaticScore !== null
    ? Math.min(100, Math.round(bestStaticScore * liveFactor))
    : 0;

  return Response.json({
    species: sp,
    label: spMeta.label,
    score: finalScore,
    staticScore: bestStaticScore ?? 0,
    liveFactor: Number(liveFactor.toFixed(2)),
    mode: staticOnly ? "habitat" : "live",
    nearestPinM: Number.isFinite(bestDistM) ? Math.round(bestDistM) : null,
    pinLat: bestPinLat,
    pinLon: bestPinLon,
    season: `${spMeta.season[0]}–${spMeta.season[1]}`,
    source,
  }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=30", "Access-Control-Allow-Origin": "*" } });
}

// ---------- /api/v1/fungi/overview från R2 ----------
async function overviewFromR2(req: Request, env: Env): Promise<Response | null> {
  const url = new URL(req.url);
  const ents = new Set(await resolveEnts(req, env));
  const cat = await catalog(env);
  const keys = [...new Set((url.searchParams.get("species") ?? "").split(",").map(canonicalSpeciesId).filter(Boolean))];
  if (keys.length === 0 || !cat) return null;
  const unlocked = unlockedIds(cat, ents);
  const locked = keys.filter((k) => cat.species.some((s) => s.id === k) && !unlocked.has(k));
  const open = keys.filter((k) => unlocked.has(k));
  if (open.length === 0 && locked.length > 0) {
    return Response.json({ error: "Låst innehåll.", locked }, { status: 403 });
  }
  const staticOnly = url.searchParams.get("static") === "1";
  const defaultMin = staticOnly ? 55 : 68;
  const minScore = Math.max(0, Math.min(100, Number(url.searchParams.get("minScore") ?? defaultMin) || defaultMin));
  const prefix = r2Prefix(env);
  const ovTierMode = canSeeTopSpots(ents) ? "annual" : isTrial(url, ents) ? "trial" : "free";
  const ovAsOf = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "") ? url.searchParams.get("date")! : new Date().toISOString().slice(0, 10);
  const ovBucket = staticOnly ? "static" : String(Math.floor(Date.now() / 900_000));
  const ovEc = edgeCache();
  const ovCacheReq = ovEc ? new Request(`https://api.naturradar.se/__edge/overview/v4?rev=${tileRev(env)}&sp=${open.slice().sort().join(",")}&st=${staticOnly ? 1 : 0}&ms=${minScore}&tm=${ovTierMode}&d=${ovAsOf}&lb=${ovBucket}`) : null;
  if (ovEc && ovCacheReq) {
    try {
      const hit = await ovEc.match(ovCacheReq);
      if (hit) {
        const body = (await hit.json()) as Record<string, unknown>;
        return Response.json({ ...body, skipped: locked }, {
          headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", "X-Edge-Cache": "HIT", "Access-Control-Allow-Origin": "*" },
        });
      }
    } catch { /* miss */ }
  }
  const profile = (await getR2Json(env, `${prefix}/overview/species-pyramid-profile.json`, 10 * 60_000)) as {
    profiles?: Record<string, unknown>;
  } | null;
  const profiles: Record<string, unknown> = {};
  const tiers: Record<string, unknown[]> = { "55km": [], "18km": [], "6km": [] };
  const TIER_SIZES: [string, number][] = [["55km", 55000], ["18km", 18000], ["6km", 6000]];
  const liveCtx = staticOnly ? null : await loadLiveContext(env, url.searchParams.get("date"));
  const spMetaMap = new Map(cat.species.map((s) => [s.id, s]));
  for (const sp of open) {
    const ov = (await getR2Json(env, `${prefix}/overview/${sp}.json`, 10 * 60_000)) as OverviewFile | null;
    if (!ov?.cells) continue;
    const spMeta = spMetaMap.get(sp);
    profiles[sp] = profile?.profiles?.[sp] ?? defaultProfile(sp, ov);
    const tierMaps = new Map<string, Map<string, { species: string; lat: number; lon: number; northing: number; easting: number; score: number; count: number; gold: boolean }>>();
    for (const [label] of TIER_SIZES) tierMaps.set(label, new Map());
    for (const c of ov.cells) {
      let score = c.max;
      if (liveCtx) score = Math.min(100, Math.round(score * computeLiveFactor(liveCtx, c.lat, c.lon, spMeta)));
      if (score < minScore) continue;
      for (const [label, size] of TIER_SIZES) {
        const m = tierMaps.get(label)!;
        const k = `${Math.floor(c.e / size)},${Math.floor(c.n / size)}`;
        const prev = m.get(k);
        // samma fältshape som Node (OverviewTierSpot kräver northing/easting):
        if (!prev || score > prev.score) {
          m.set(k, { species: sp, lat: c.lat, lon: c.lon, northing: c.n, easting: c.e, score, count: (prev?.count ?? 0) + 1, gold: false });
        } else {
          prev.count += 1;
        }
      }
    }
    for (const [label, m] of tierMaps) {
      const arr = [...m.values()].sort((a, b) => b.score - a.score);
      const paid = canSeeTopSpots(ents);
      const frac = freeHideFraction(env);
      const hide = (!paid && !isTrial(url, ents)) ? Math.floor(arr.length * frac) : 0;
      arr.forEach((c, i) => {
        if (i < Math.max(1, hide) && hide > 0 && !paid) return; // dölj topp-fraktion för free
        const goldFloor = staticOnly ? 72 : 78;
        tiers[label].push({ ...c, gold: paid && c.score >= goldFloor && i < Math.ceil(arr.length * frac) });
      });
    }
  }
  let goldPeaks = 0;
  for (const arr of Object.values(tiers)) goldPeaks += arr.filter((c) => (c as { gold?: boolean }).gold).length;
  // asOf + minScore MÅSTE med — Node-originen skickar dem och AppModels.swift kan ha dem icke-optional;
  // utan dem blir dekodningen keyNotFound ("data missing") även när allt annat är OK.
  const ovPayload = {
    overviewRevision: `${tileRev(env)}-r2`, mode: staticOnly ? "habitat" : "live",
    capped: !canSeeTopSpots(ents) && !isTrial(url, ents), trial: isTrial(url, ents),
    goldPeaks, skipped: locked, profiles, tiers, asOf: ovAsOf, minScore,
  };
  if (ovEc && ovCacheReq) {
    await ovEc.put(ovCacheReq, new Response(JSON.stringify(ovPayload), {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${staticOnly ? 3600 : 900}` },
    })).catch(() => {});
  }
  return Response.json(ovPayload, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", "X-Edge-Cache": "MISS", "Access-Control-Allow-Origin": "*" } });
}

async function berriesOverviewFromR2(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const rawSpecies = (url.searchParams.get("species") ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const speciesList = rawSpecies.length ? [...new Set(rawSpecies)] : ["blabar", "lingon", "hallon"];
  const staticOnly = url.searchParams.get("static") === "1";
  const minScore = Math.max(0, Math.min(100, Number(url.searchParams.get("minScore") ?? (staticOnly ? 55 : 65)) || 55));

  const ec = edgeCache();
  const cacheReq = ec
    ? new Request(`https://api.naturradar.se/__edge/berries-overview/v4?sp=${speciesList.slice().sort().join(",")}&st=${staticOnly ? 1 : 0}&ms=${minScore}`)
    : null;
  if (ec && cacheReq) {
    try {
      const hit = await ec.match(cacheReq);
      if (hit) {
        const body = await hit.json();
        return Response.json(body, {
          headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=300", "X-Edge-Cache": "HIT", "Access-Control-Allow-Origin": "*" },
        });
      }
    } catch { /* miss */ }
  }

  type R2Like = {
    get: (key: string) => Promise<{ json: () => Promise<unknown> } | null>;
    list: (opts: { prefix: string; limit?: number; cursor?: string }) => Promise<{ objects: Array<{ key: string }>; truncated?: boolean; cursor?: string }>;
  };
  const envMap = env as unknown as { TILES?: R2Like; R2?: R2Like; TILES_BUCKET?: R2Like; BUCKET?: R2Like };
  const bucket = envMap.TILES ?? envMap.R2 ?? envMap.TILES_BUCKET ?? envMap.BUCKET;
  const prefix = "domains/berries/r3";
  const liveCtx = staticOnly ? null : await loadLiveContext(env, url.searchParams.get("date")).catch(() => null);

  type TierSpot = { species: string; lat: number; lon: number; northing: number; easting: number; score: number; count: number; gold: boolean };
  const tiers: Record<string, TierSpot[]> = { "55km": [], "18km": [], "6km": [] };
  const profiles: Record<string, unknown> = {};
  const TIER_SIZES: Array<[string, number]> = [["55km", 55000], ["18km", 18000], ["6km", 6000]];

  if (bucket) {
    // Håll antalet subrequests säkert per anrop även när flera arter är valda samtidigt
    const maxBlocksPerSp = Math.max(12, Math.min(36, Math.floor(40 / Math.max(1, speciesList.length))));
    for (const sp of speciesList) {
      const maps = new Map<string, Map<string, TierSpot>>();
      for (const [label] of TIER_SIZES) maps.set(label, new Map());

      // 1) Förbakad overview/<sp>.json om den finns i R2
      const ovObj = await bucket.get(`${prefix}/overview/${sp}.json`);
      if (ovObj) {
        const ov = (await ovObj.json()) as { cells?: Array<{ lat: number; lon: number; e: number; n: number; max: number }> };
        if (ov?.cells?.length) {
          for (const c of ov.cells) {
            const adjMax = liveCtx ? Math.min(100, Math.round(c.max * computeBerryLiveFactor(liveCtx, c.lat, c.lon, sp))) : c.max;
            if (adjMax < minScore) continue;
            c.max = adjMax;
            for (const [label, size] of TIER_SIZES) {
              const m = maps.get(label)!;
              const k = `${Math.floor(c.e / size)},${Math.floor(c.n / size)}`;
              const prev = m.get(k);
              if (!prev || c.max > prev.score) {
                m.set(k, { species: sp, lat: c.lat, lon: c.lon, northing: c.n, easting: c.e, score: c.max, count: (prev?.count ?? 0) + 1, gold: c.max >= 76 });
              } else {
                prev.count += 1;
              }
            }
          }
          profiles[sp] = defaultProfile(sp, { cells: ov.cells.filter((c) => c.max >= minScore) });
          for (const [label, m] of maps) tiers[label].push(...m.values());
          continue;
        }
      }

      // 2) Fallback: lista alla block i hotspots/<sp>/ och sampla jämnt över hela Sverige (75 km-rutor)
      const allKeys: string[] = [];
      let cursor: string | undefined = undefined;
      for (let page = 0; page < 5; page++) {
        const res = await bucket.list({ prefix: `${prefix}/hotspots/${sp}/`, limit: 1000, ...(cursor ? { cursor } : {}) });
        for (const o of res.objects) allKeys.push(o.key);
        if (!res.truncated || !res.cursor) break;
        cursor = res.cursor;
      }

      const cellPick = new Map<string, { key: string; e: number; n: number }>();
      for (const key of allKeys) {
        const match = key.match(/(\d+)_(\d+)\.json\$/);
        if (!match) continue;
        const e = Number(match[1]);
        const n = Number(match[2]);
        const ck = `${Math.floor(e / 75000)},${Math.floor(n / 75000)}`;
        if (!cellPick.has(ck)) cellPick.set(ck, { key, e, n });
      }
      const candidates = [...cellPick.values()].sort((a, b) => (a.n - b.n) || (a.e - b.e));
      const stride = Math.max(1, candidates.length / maxBlocksPerSp);
      const selected: Array<{ key: string; e: number; n: number }> = [];
      for (let i = 0; i < candidates.length && selected.length < maxBlocksPerSp; i++) {
        if (Math.floor(i % stride) === 0 || candidates.length <= maxBlocksPerSp) selected.push(candidates[i]);
      }

      const fetched = await Promise.all(selected.map(async (item) => {
        const obj = await bucket.get(item.key);
        if (!obj) return null;
        const data = (await obj.json()) as { pins?: Array<{ lat?: number; lon?: number; s?: number; score?: number }> };
        return { item, pins: data?.pins ?? [] };
      }));

      for (const entry of fetched) {
        if (!entry) continue;
        const easting = entry.item.e + 5000;
        const northing = entry.item.n + 5000;
        for (const pin of entry.pins) {
          const sc = typeof pin.score === "number" ? pin.score : Math.round((pin.s ?? 0) * 100);
          if (sc < minScore || typeof pin.lat !== "number" || typeof pin.lon !== "number") continue;
          for (const [label, size] of TIER_SIZES) {
            const m = maps.get(label)!;
            const k = `${Math.floor(easting / size)},${Math.floor(northing / size)}`;
            const prev = m.get(k);
            if (!prev || sc > prev.score) {
              m.set(k, { species: sp, lat: pin.lat, lon: pin.lon, northing, easting, score: sc, count: (prev?.count ?? 0) + 1, gold: sc >= 76 });
            } else {
              prev.count += 1;
            }
          }
        }
      }
      for (const [label, m] of maps) tiers[label].push(...m.values());
    }
  }

  let goldPeaks = 0;
  for (const arr of Object.values(tiers)) goldPeaks += arr.filter((c) => c.gold).length;

  const payload = {
    overviewRevision: `${tileRev(env)}-berries-r3`,
    mode: staticOnly ? "habitat" : "live",
    capped: false,
    trial: false,
    goldPeaks,
    skipped: [],
    profiles,
    tiers,
    asOf: new Date().toISOString().slice(0, 10),
    minScore,
  };

  if (ec && cacheReq) {
    try {
      await ec.put(cacheReq, new Response(JSON.stringify(payload), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
      }));
    } catch { /* ignore */ }
  }

  return Response.json(payload, {
    headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
  });
}





// ---------- proxy-fallback ----------
async function proxyOrigin(req: Request, env: Env): Promise<Response> {
  if (!env.ORIGIN_URL) return Response.json({ error: "not found (origin ej satt)" }, { status: 404 });
  const url = new URL(req.url);
  const target = env.ORIGIN_URL.replace(/\/$/, "") + url.pathname + url.search;
  const headers = new Headers(req.headers);
  headers.set("x-forwarded-host", url.host);
  const res = await fetch(target, {
    method: req.method,
    headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    redirect: "manual",
  });
  const out = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.has(k)) out.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

// ---------- router ----------
// Edge-cache (caches.default) för GET-svar med Cache-Control max-age>0: sparar R2-läsningar
// och gör upprepade anrop (samma URL inkl. query, t.ex. ?ents=/device=) nästan gratis på edge.
// POST/DELETE och svar utan max-age passerar rakt igenom. Saknas caches (lokala testet) -> no-op.
async function withEdgeCache(request: Request, next: () => Promise<Response>): Promise<Response> {
  const cache = (globalThis as unknown as { caches?: { default?: import("./cf-types.js").CacheLike } }).caches?.default;
  if (!cache || (request.method !== "GET" && request.method !== "HEAD")) return next();
  const reqUrl = new URL(request.url);
  const reqPath = reqUrl.pathname;
  const hasUserParams = Boolean(
    reqUrl.searchParams.get("device") ||
    reqUrl.searchParams.get("ents") ||
    reqUrl.searchParams.get("entitlements")
  );
  if (
    reqPath.startsWith("/api/v1/admin/") ||
    reqPath === "/api/v1/system-notice" ||
    reqPath === "/api/unlocked" ||
    reqPath === "/api/v1/berries/unlocked" ||
    (hasUserParams && (reqPath === "/api/shop" || reqPath === "/api/v1/berries/shop" || reqPath === "/api/v1/berries/bootstrap" || reqPath === "/api/v1/bootstrap" || reqPath === "/api/bootstrap"))
  ) {
    return next();
  }
  const key = new Request(request.url, { method: "GET" });
  try {
    const hit = await cache.match(key);
    if (hit) return hit;
    const res = await next();
    const cc = res.headers.get("cache-control") ?? "";
    const maxAge = Number(/max-age=(\d+)/.exec(cc)?.[1] ?? 0);
    if (res.status === 200 && maxAge > 0 && !cc.includes("no-store") && !cc.includes("private")) {
      await cache.put(key, res.clone());
    }
    return res;
  } catch {
    return next();
  }
}

async function handle(request: Request, env: Env, ctx?: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      const pub = handlePublicPages(request, p, env);
      if (pub) return pub;
      const bg = (task: Promise<unknown>) => { if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task); else task.catch(() => {}); };
      if (request.method === "OPTIONS" && p.startsWith("/api/v1/berries/")) {
        const bsOpt = await handleBerriesSocialRoute(request, env, url, p);
        if (bsOpt) return bsOpt;
      }
      if (p.startsWith("/api/v1/admin/") || p === "/api/v1/system-notice") {
        return await handleAdminConsoleRoute(request, env, url, p, bg);
      }
      const blocked = guardApiRequest(request, p);
      if (blocked) {
        if (env.DB) bg(trackSecurityEvent(env, { kind: "api_guard", path: p, ip: request.headers.get("CF-Connecting-IP") || "", country: String((request as any).cf?.country || ""), status: blocked.status }));
        return blocked;
      }
      // --- statiskt från R2 ---
      if (request.method === "GET" || request.method === "HEAD") {
        const withBasemapCors = (res: Response): Response => {
          const h = new Headers(res.headers);
          h.set("Access-Control-Allow-Origin", "*");
          return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: h });
        };
        if (p === "/api/v1/basemap/style.json") {
          return withBasemapCors(handleBasemapStyle(url.origin, url.searchParams.get("trails") === "1"));
        }
        if (p === "/api/v1/basemap/mask.geojson") {
          return withBasemapCors(await handleBasemapMask(env));
        }
        const bmTile = /^\/api\/v1\/basemap\/tiles\/(\d+)\/(\d+)\/(\d+)\.mvt$/.exec(p);
        if (bmTile) {
          return withBasemapCors(await handleBasemapTile(env, Number(bmTile[1]), Number(bmTile[2]), Number(bmTile[3])));
        }
        const tile = /^\/api\/tiles\/(.+)\/(\d+)\/(\d+)\.png$/.exec(p);
        if (tile) {
          // R2-nyckeln speglar Node-tile-cachen (sync-r2 kopierar data/tile-cache/<rev>/ rakt av):
          //   tiles/habitat/<art>/<static|live>/<date|now>/<sens>/<z>/<x>_<y>.png
          //   tiles/habitat-multi/<a+b>/<static|live>/<date|now>/<sens>/<z>/<x>_<y>.png   (URL-lager "multi")
          //   tiles/hillshade/<z>/<x>_<y>.png   (inga varianter)
          const seg = /^(.*)\/(\d+)$/.exec(tile[1]);
          let layerPath = seg?.[1] ?? tile[1];
          const z = seg?.[2] ?? "";
          let variant = "";
          if (layerPath === "multi") {
            const sp = [...new Set((url.searchParams.get("species") ?? "kantarell").split(",").map(canonicalSpeciesId).filter(Boolean))].slice(0, 6).join("+");
            layerPath = `habitat-multi/${sp}`;
          } else if (layerPath === "habitat/goliatmusseron") {
            layerPath = "habitat/jattemusseron";
          }
          if (layerPath.startsWith("habitat/") || layerPath.startsWith("habitat-multi/")) {
            const sens = Math.max(-10, Math.min(10, Math.round(Number(url.searchParams.get("sens") ?? 0) || 0)));
            const dateP = url.searchParams.get("date") ?? "";
            variant = `${url.searchParams.get("static") === "1" ? "static" : "live"}/${dateP || "now"}/${sens}/`;
          }
          const xy = `${tile[2]}_${tile[3]}.png`;
          const keys = variant
            ? [`${r2Prefix(env)}/tiles/${layerPath}/${variant}${z}/${xy}`, `${r2Prefix(env)}/tiles/${layerPath}/${z}/${xy}`]
            : [`${r2Prefix(env)}/tiles/${layerPath}/${z}/${xy}`];
          for (const key of keys) {
            if (key.includes("..")) continue;
            const o = await getR2(env, key);
            if (o) return r2Response(o);
          }
          return await proxyOrigin(request, env); // on-demand-bakning bor kvar på origin i dev
        }
        if (p.startsWith("/icons/")) {
          const key = `${r2Prefix(env)}/${p.slice(1)}`;
          if (!key.includes("..")) {
            const o = await getR2(env, key);
            if (o) return r2Response(o);
          }
        }
        if (p === "/api/v1/berries/overview") {
          return await berriesOverviewFromR2(request, env);
        }
        if (p === "/api/v1/berries/finds" || p === "/api/v1/berries/activity" || p === "/api/v1/berries/public-activity" || p === "/api/v1/berries/meta" || p === "/api/v1/berries/bootstrap" || p === "/api/v1/berries/unlocked") {
          const bs = await handleBerriesSocialRoute(request, env, url, p);
          if (bs) return bs;
        }
        if (p.startsWith("/api/v1/berries/")) {
          const br = await handleBerriesRoute(request, env, p);
          if (br) return br;
        }
        if (p === "/api/v1/catalog") {
          // debug-hjälp + deploy-check: R2 catalog.json (utan den 404:ar shop/unlocked/overview/hotspots)
          const o = await getR2(env, `${r2Prefix(env)}/catalog.json`);
          if (o) return r2Response(o, 200);
          return Response.json({ error: "catalog.json saknas i R2 — kör npm run bake-root && node scripts/sync-r2.mjs --only root" }, { status: 404 });
        }
        if (p === "/manifest.json" || p === "/api/v1/manifest") {
          const o = await getR2(env, `${r2Prefix(env)}/manifest.json`);
          if (o) return r2Response(o, 200);
          return Response.json(
            { api: "v1", tileRev: tileRev(env), generatedAt: new Date().toISOString(), bounds: [SWEDEN.minLon, SWEDEN.minLat, SWEDEN.maxLon, SWEDEN.maxLat] },
            { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=300" } },
          );
        }
        if (p === "/promo/family.json") {
          const o = await getR2(env, "promo/family.json");
          if (o) return r2Response(o);
        }
        // väder-manifest + frames från R2
        if (p === "/api/v1/weather/gdd5-grid") {
          const isStatic = url.searchParams.get("static") === "1";
          const payload = await buildOrLoadGdd5Grid(env, isStatic);
          return Response.json(payload, {
            headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=600", "Access-Control-Allow-Origin": "*" },
          });
        }
        if (p === "/api/v1/weather/rain-history/v1/manifest") {
          const days = url.searchParams.get("days") || "14";
          const o = await getR2(env, `${r2Prefix(env)}/frames/rain/v1/manifest-${days}d.json`);
          if (!o) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS } });
          return r2Response({ ...o, cacheControl: "public, max-age=600" });
        }
        if (p === "/api/v1/weather/rain-history/manifest") {
          const days = (url.searchParams.get("days") ?? "28");
          const o = await getR2(env, `${r2Prefix(env)}/frames/rain/manifest-${days}d.json`);
          if (o) return r2Response({ ...o, cacheControl: "public, max-age=600" });
        }
        const rainFrame = /^\/api\/v1\/weather\/rain-history\/frame\/(.+)\.png$/.exec(p);
        if (rainFrame) {
          const id = rainFrame[1];
          for (const d of ["42", "28", "21", "14"]) {
            const o = await getR2(env, `${r2Prefix(env)}/frames/rain/${d}d/${id}.png`);
            if (o) return r2Response(o);
          }
        }
        if (p === "/api/v1/weather/sun-uv-history/manifest") {
          const days = (url.searchParams.get("days") ?? "28");
          const o = await getR2(env, `${r2Prefix(env)}/frames/sun-uv/manifest-${days}d.json`);
          if (o) return r2Response({ ...o, cacheControl: "public, max-age=600" });
        }
        const sunUvFrame = /^\/api\/v1\/weather\/sun-uv-history\/frame\/(.+)\.png$/.exec(p);
        if (sunUvFrame) {
          const id = sunUvFrame[1];
          for (const d of ["42", "28", "21", "14"]) {
            const o = await getR2(env, `${r2Prefix(env)}/frames/sun-uv/${d}d/${id}.png`);
            if (o) return r2Response(o);
          }
        }
        if (p === "/api/v1/weather/combined-history/manifest") {
          const days = (url.searchParams.get("days") ?? "28");
          const o = await getR2(env, `${r2Prefix(env)}/frames/combined/manifest-${days}d.json`);
          if (o) return r2Response({ ...o, cacheControl: "public, max-age=600" });
        }
        const combFrame = /^\/api\/v1\/weather\/combined-history\/frame\/(.+)\.png$/.exec(p);
        if (combFrame) {
          const id = combFrame[1];
          for (const d of ["42", "28", "21", "14"]) {
            const o = await getR2(env, `${r2Prefix(env)}/frames/combined/${d}d/${id}.png`);
            if (o) return r2Response(o);
          }
        }
        if (p === "/api/v1/weather/live-clouds/manifest") {
          const mKey = `${r2Prefix(env)}/frames/live-clouds/v4_1/manifest.json`;
          let o = await getR2(env, mKey);
          if (!o) {
            try {
              await bakeLiveCloudsStep(env, Date.now());
              o = await getR2(env, mKey);
            } catch (e) {
              return Response.json({ error: (e as Error).message }, { status: 503 });
            }
          }
          if (o) return r2Response({ ...o, cacheControl: "public, max-age=300" });
        }
        const liveCloudFrameV2 = /^\/api\/v1\/weather\/live-clouds\/frame\/v2\/([A-Za-z0-9_-]+)\.png$/.exec(p);
        if (liveCloudFrameV2) {
          const id = liveCloudFrameV2[1];
          const o = await getR2(env, `${r2Prefix(env)}/frames/live-clouds/v2/${id}.png`);
          if (o) return r2Response({ ...o, cacheControl: "public, max-age=3600" });
        }
        const liveCloudFrame = /^\/api\/v1\/weather\/live-clouds\/frame\/([A-Za-z0-9_-]+)\.png$/.exec(p);
        if (liveCloudFrame) {
          const id = liveCloudFrame[1];
          const o = await getR2(env, `${r2Prefix(env)}/frames/live-clouds/${id}.png`);
          if (o) return r2Response({ ...o, cacheControl: "public, max-age=3600" });
        }
        // --- API byggt i Workern ---
        if (p === "/api/hotspots") {
          if (env.DB) {
            const hLat = Number(url.searchParams.get("lat"));
            const hLon = Number(url.searchParams.get("lon"));
            const hSp = [...new Set((url.searchParams.get("species") ?? url.searchParams.get("sp") ?? "").split(",").map(canonicalSpeciesId).filter(Boolean))];
            bg(trackAppUsage(env, { lat: Number.isFinite(hLat) ? hLat : null, lon: Number.isFinite(hLon) ? hLon : null, species: hSp, isAppRequest: true }));
          }
          const r = await hotspotsFromR2(request, env);
          if (r) return r;
        }
        if (p === "/api/v1/web-preview/hotspots") {
          const r = await hotspotsFromR2(request, env, { webPreview: true });
          if (r) return r;
        }
        if (p === "/api/v1/web-preview/geo") {
          const cf = (request as any).cf ?? {};
          const lat = Number(cf.latitude);
          const lon = Number(cf.longitude);
          return Response.json({
            country: typeof cf.country === "string" ? cf.country : null,
            city: typeof cf.city === "string" ? cf.city : null,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
          }, {
            headers: {
              ...SECURITY_HEADERS,
              "Cache-Control": "no-store",
              "Access-Control-Allow-Origin": "*",
            },
          });
        }
        if (p === "/api/v1/fungi/overview" || p === "/api/overview") {
          const r = await overviewFromR2(request, env);
          if (r) return r;
        }
        if (p === "/api/v1/fungi/optimal-zone") {
          // förbakade zoner: zones/<art>-<date>-<static>.json (fallback -1/-2 dygn och -latest-<static>.json)
          const spList = [...new Set((url.searchParams.get("species") ?? "").split(",").map(canonicalSpeciesId).filter(Boolean))];
          const sp = spList[0];
          const reqDate = (url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10));
          const st = url.searchParams.get("static") === "1" ? "1" : "0";
          if (sp && !sp.includes("/") && !sp.includes("..")) {
            const baseMs = Date.parse(`${reqDate}T12:00:00Z`);
            const dates = Number.isFinite(baseMs)
              ? [0, 1, 2, 3].map((d) => new Date(baseMs - d * 86_400_000).toISOString().slice(0, 10))
              : [reqDate];
            const candidates = [
              ...dates.map((d) => ({ key: `${r2Prefix(env)}/zones/${sp}-${d}-${st}.json`, asOf: d })),
              { key: `${r2Prefix(env)}/zones/${sp}-latest-${st}.json`, asOf: reqDate },
            ];
            for (const c of candidates) {
              const body = (await getR2Json(env, c.key, 5 * 60_000, 60_000)) as Record<string, unknown> | null;
              if (body) {
                const mode = spList.length > 1 ? "multi" : (body.mode ?? "single");
                let outBody: Record<string, unknown> = { ...body, mode, cached: true, asOf: (body.asOf as string | undefined) ?? c.asOf };
                // Live-paritet för gröna zoner (static=0): verifiera att zonens centrum har aktiv liveFactor idag
                if (st === "0" && body.optimalZone && typeof body.optimalZone === "object") {
                  const cat = await catalog(env);
                  const spMeta = cat?.species.find((s) => s.id === sp);
                  const oz = body.optimalZone as { geometry?: { coordinates?: number[][][] } };
                  const ring = oz.geometry?.coordinates?.[0];
                  if (spMeta && Array.isArray(ring) && ring.length > 0) {
                    let sLon = 0, sLat = 0;
                    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
                    for (const pt of ring) {
                      sLon += pt[0]; sLat += pt[1];
                      if (pt[0] < minLon) minLon = pt[0];
                      if (pt[0] > maxLon) maxLon = pt[0];
                      if (pt[1] < minLat) minLat = pt[1];
                      if (pt[1] > maxLat) maxLat = pt[1];
                    }
                    const samples: [number, number][] = [[sLat / ring.length, sLon / ring.length]];
                    const step = Math.max(1, Math.floor(ring.length / 4));
                    for (let idx = 0; idx < ring.length && samples.length < 5; idx += step) {
                      samples.push([ring[idx][1], ring[idx][0]]);
                    }
                    const liveCtx = await loadLiveContext(env, url.searchParams.get("date"));
                    let maxLiveF = 0;
                    for (const [sLa, sLo] of samples) {
                      maxLiveF = Math.max(maxLiveF, computeLiveFactor(liveCtx, sLa, sLo, spMeta));
                    }
                    let hasLivePinsInZone = false;
                    if (maxLiveF >= 0.45) {
                      const ov = (await getR2Json(env, `${r2Prefix(env)}/overview/${sp}.json`, 10 * 60_000, 120_000)) as OverviewFile | null;
                      if (ov?.cells?.length) {
                        for (const cell of ov.cells) {
                          if (cell.lat < minLat - 0.25 || cell.lat > maxLat + 0.25 || cell.lon < minLon - 0.35 || cell.lon > maxLon + 0.35) continue;
                          const liveScore = Math.min(100, Math.round(cell.max * computeLiveFactor(liveCtx, cell.lat, cell.lon, spMeta)));
                          if (liveScore >= 68) { hasLivePinsInZone = true; break; }
                        }
                      } else {
                        hasLivePinsInZone = maxLiveF >= 0.65;
                      }
                    }
                    if (!hasLivePinsInZone) {
                      outBody = { ...outBody, optimalZone: null, liveGated: true };
                    }
                  }
                }
                return Response.json(
                  outBody,
                  { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", "Access-Control-Allow-Origin": "*" } },
                );
              }
            }
          }
        }
        if (p === "/api/debug/cell") {
          const r = await debugCellFromR2(request, env);
          if (r) return r;
        }
        if (p === "/api/meta") {
          // Edge-variant av /api/meta (AppModels.swift kontrakt): produkt-fält från catalog.json.
          // Inget live-väder här (fast) — väder-fälten är null tills origin är inkopplad.
          // OBS: /api/debug/cell finns INTE i prod (404) — iOS måste #if DEBUG-gate:a det.
          const m = await edgeMetaPayload(env, request);
          if (m) {
            return Response.json(m, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", "Access-Control-Allow-Origin": "*" } });
          }
        }
        if (p === "/api/v1/bootstrap" || p === "/api/bootstrap") {
          return await bootstrapWorker(request, env);
        }
        if (p === "/api/shop" || p === "/api/unlocked") {
          const ents = new Set(await resolveEnts(request, env));
          const cat = await catalog(env);
          if (cat) {
            const unlocked = unlockedIds(cat, ents);
            if (p === "/api/unlocked") {
              return Response.json({
                entitlements: [...ents],
                unlocked: [...unlocked],
                svenskaKlassiker: cat.klassiker,
                svenskaKlassikerActive: canSeeTopSpots(ents),
                topSpots: canSeeTopSpots(ents),
              }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "private, no-store" } });
            }
            const shop = (await getR2Json(env, `${r2Prefix(env)}/shop.json`, 10 * 60_000)) as Record<string, unknown> | null;
            if (shop) {
              const owned = (id: string) => ents.has("all") || (cat.species.find((s) => s.id === id)?.pack != null && ents.has(cat.species.find((s) => s.id === id)!.pack!));
              const out = { ...shop };
              if (Array.isArray(out.packs)) {
                out.packs = out.packs.map((pk) => {
                  const item = pk as Record<string, unknown>;
                  return typeof item?.id === "string" ? { ...item, id: item.id.replace(/-/g, "_") } : item;
                });
              }
              if (Array.isArray(out.singles)) out.singles = out.singles.filter((s) => !(s as { id: string }).id || !owned((s as { id: string }).id));
              const shopCacheControl = (url.searchParams.get("device") || url.searchParams.get("ents") || url.searchParams.get("entitlements"))
                ? "private, no-store"
                : "public, max-age=300";
              return Response.json(out, { headers: { ...SECURITY_HEADERS, "Cache-Control": shopCacheControl } });
            }
          }
        }
        if (p === "/api/leaderboard") return await leaderboard(request, env);
        if (p === "/api/leaderboard/score") return await myScore(request, env);
      }
      if (request.method === "GET" && p === "/bjud-in") {
        const ref = (url.searchParams.get("ref") || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
        const deepLink = ref ? `svampradar://bjud-in?ref=${encodeURIComponent(ref)}` : "svampradar://bjud-in";
        const appStoreUrl = "https://apps.apple.com/se/app/svampradar/id6843344740";
        const shareUrl = ref ? `https://naturradar.se/bjud-in?ref=${encodeURIComponent(ref)}` : "https://naturradar.se/bjud-in";
        const ogImg = "https://naturradar.se/assets/brand/og-svampradar.jpg?v=4";
        const logoImg = "https://naturradar.se/assets/brand/logo-svampradar.png";
        const html = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Svampradar – Inbjudan</title><meta property="og:type" content="website"><meta property="og:site_name" content="Naturradar"><meta property="og:title" content="Inbjudan till Svampradar"><meta property="og:description" content="Du har blivit inbjuden till Sveriges svampkarta med riktiga skogs- och regndata."><meta property="og:url" content="${shareUrl}"><meta property="og:image" content="${ogImg}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="Inbjudan till Svampradar"><meta name="twitter:description" content="Du har blivit inbjuden till Sveriges svampkarta med riktiga skogs- och regndata."><meta name="twitter:image" content="${ogImg}"><link rel="icon" type="image/png" href="${logoImg}"><link rel="apple-touch-icon" href="${logoImg}"><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#101b14;color:#f5efe0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}.card{max-width:420px;width:100%;background:#18281e;border:1px solid rgba(217,164,65,.45);border-radius:18px;padding:24px;text-align:center}.logo{width:84px;height:84px;border-radius:20px;object-fit:cover;margin:0 auto 14px;display:block;box-shadow:0 6px 20px rgba(0,0,0,.35)}h1{margin:0 0 8px;font-size:24px}p{color:#c7d1c4;font-size:15px;line-height:1.45}.code{display:inline-block;margin:12px 0 18px;padding:8px 14px;border-radius:10px;background:rgba(217,164,65,.18);color:#f3c46b;font-weight:700;letter-spacing:1px}a.btn{display:block;text-decoration:none;padding:13px 16px;border-radius:12px;font-weight:700;margin-top:10px}.primary{background:#d9a441;color:#111}.secondary{background:rgba(255,255,255,.12);color:#f5efe0}</style></head><body><div class="card"><img class="logo" src="${logoImg}" alt="Svampradar"><h1 style="margin:0 0 8px;font-size:24px">Inbjudan till Svampradar</h1><p>Du har blivit inbjuden till Sveriges svampkarta med riktiga skogs- och regndata.</p>${ref ? `<div class="code">${ref}</div>` : ""}<a class="btn primary" href="${appStoreUrl}">1. Ladda ner Svampradar</a><a class="btn secondary" href="${deepLink}">2. Aktivera inbjudan i appen</a></div></body></html>`;
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      }
      if ((request.method === "GET" || request.method === "HEAD") && p === "/r/bar-appstore") {
        const srcTag = (url.searchParams.get("src") || url.searchParams.get("utm_source") || "direct").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 44) || "direct";
        const fromPage = (url.searchParams.get("page") || url.searchParams.get("from") || "/bar/").trim().slice(0, 120) || "/bar/";
        if (env.DB && request.method === "GET") {
          bg(trackAppStoreClick(env, { source: `bar_${srcTag}`, page: fromPage }));
        }
        const target = new URL(`https://apps.apple.com/se/app/barradar/id${BAR_APPSTORE_ID}`);
        target.searchParams.set("mt", "8");
        if (srcTag && srcTag !== "direct") target.searchParams.set("ct", `nr_bar_${srcTag}`);
        return new Response(null, {
          status: 302,
          headers: {
            Location: target.toString(),
            "Cache-Control": "no-store",
            ...SECURITY_HEADERS,
          },
        });
      }
      if ((request.method === "GET" || request.method === "HEAD") && p === "/r/appstore") {
        const srcTag = (url.searchParams.get("src") || url.searchParams.get("utm_source") || "direct").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 48) || "direct";
        const fromPage = (url.searchParams.get("page") || url.searchParams.get("from") || "/").trim().slice(0, 120) || "/";
        if (env.DB && request.method === "GET") {
          bg(trackAppStoreClick(env, { source: srcTag, page: fromPage }));
        }
        const target = new URL(`https://apps.apple.com/se/app/svampradar/id${APPSTORE_ID}`);
        target.searchParams.set("mt", "8");
        if (srcTag && srcTag !== "direct") target.searchParams.set("ct", `nr_${srcTag}`);
        return new Response(null, {
          status: 302,
          headers: {
            Location: target.toString(),
            "Cache-Control": "no-store",
            ...SECURITY_HEADERS,
          },
        });
      }
      if (request.method === "POST" && p === "/api/v1/referral/register") {
        return await registerReferralCode(request, env);
      }
      if (request.method === "POST" && p === "/api/v1/referral/claim") {
        return await claimReferral(request, env);
      }
      if (request.method === "GET" && p === "/api/v1/referral/status") {
        return await referralStatus(request, env);
      }
      if (request.method === "POST" && (p === "/api/v1/referral/redeem" || p === "/api/reward/claim")) {
        const cat = await catalog(env);
        const catRewards = (cat as unknown as { reviewRewardSpecies?: string[] } | null)?.reviewRewardSpecies;
        const pool: string[] | undefined = catRewards?.length
          ? catRewards
          : cat?.species.filter((s) => !cat.freeSpecies.includes(s.id) && !s.protected).map((s) => s.id);
        const allowed = pool ? new Set<string>(pool) : undefined;
        return await redeemReferralReward(request, env, allowed);
      }
      if (request.method === "GET" && p === "/api/v1/profile/nicknames") return await getTakenNicknames(request, env);
      if (request.method === "POST" && p === "/api/v1/profile/nickname") return await reserveNickname(request, env);
      if (request.method === "GET" && p === "/api/v1/appstore-rating") return await handleAppStoreRating();
      if (
        request.method === "OPTIONS" &&
        (p === "/api/v1/county-forecast" || p === "/api/v1/season-subscribe" || p === "/api/v1/season-unsubscribe" || p === "/api/v1/season-verify" || p === "/api/v1/pageview")
      ) {
        return handleCountyCors(SECURITY_HEADERS);
      }
      if (request.method === "GET" && p === "/api/v1/county-forecast") {
        return await handleCountyForecast(url, env, SECURITY_HEADERS);
      }
      if (request.method === "GET" && (p === "/bar/bjud-in" || p === "/bar/bjud-in/")) {
        return handleBarInviteHtml(url);
      }
      if (p.startsWith("/api/v1/berries/")) {
        const bs = await handleBerriesSocialRoute(request, env, url, p);
        if (bs) return bs;
      }
      if (request.method === "OPTIONS" && (p === "/api/v1/berries/subscribe" || p === "/api/v1/berries/verify" || p === "/api/v1/berries/unsubscribe")) {
        return handleBarSubscribeCors(SECURITY_HEADERS);
      }
      if (request.method === "OPTIONS" && (p === "/api/v1/app-subscribe" || p === "/api/v1/app-verify" || p === "/api/v1/app-unsubscribe")) {
        return handleAppSubscribeCors(SECURITY_HEADERS);
      }
      if (request.method === "POST" && p === "/api/v1/app-subscribe") {
        return await handleAppSubscribe(request, env, SECURITY_HEADERS);
      }
      if (request.method === "GET" && p === "/api/v1/app-verify") {
        return await handleAppVerify(url, env, SECURITY_HEADERS);
      }
      if ((request.method === "GET" || request.method === "POST") && p === "/api/v1/app-unsubscribe") {
        return await handleAppUnsubscribe(url, env, SECURITY_HEADERS);
      }
      if (request.method === "POST" && p === "/api/v1/berries/subscribe") {
        return await handleBarSubscribe(request, env, SECURITY_HEADERS);
      }
      if (request.method === "GET" && p === "/api/v1/berries/verify") {
        return await handleBarVerify(url, env, SECURITY_HEADERS);
      }
      if ((request.method === "GET" || request.method === "POST") && p === "/api/v1/berries/unsubscribe") {
        return await handleBarUnsubscribe(url, env, SECURITY_HEADERS);
      }
      if (request.method === "POST" && p === "/api/v1/season-subscribe") {
        return await handleSeasonSubscribe(request, env, SECURITY_HEADERS);
      }
      if (request.method === "GET" && p === "/api/v1/season-verify") {
        return await handleSeasonVerify(url, env, SECURITY_HEADERS);
      }
      if ((request.method === "GET" || request.method === "POST") && p === "/api/v1/season-unsubscribe") {
        return await handleSeasonUnsubscribe(request, url, env, SECURITY_HEADERS);
      }
      if (request.method === "POST" && p === "/api/v1/pageview") {
        return await handlePageview(request, env, SECURITY_HEADERS);
      }
      if (request.method === "GET" && p === "/api/v1/seo-visibility") {
        const auth = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
        const expected = (env.RESEND_API_KEY || "").trim();
        if (!expected || auth !== expected) {
          { if (env.DB) bg(trackSecurityEvent(env, { kind: "admin_401", path: p, ip: request.headers.get("CF-Connecting-IP") || "", country: String((request as any).cf?.country || ""), status: 401 })); return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: SECURITY_HEADERS }); }
        }
        return await handleSeoVisibilityGet(env, SECURITY_HEADERS);
      }
      if (request.method === "POST" && p === "/api/v1/seo-check-test") {
        const auth = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
        const expected = (env.RESEND_API_KEY || "").trim();
        if (!expected || auth !== expected) {
          { if (env.DB) bg(trackSecurityEvent(env, { kind: "admin_401", path: p, ip: request.headers.get("CF-Connecting-IP") || "", country: String((request as any).cf?.country || ""), status: 401 })); return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: SECURITY_HEADERS }); }
        }
        const seoRes = await runSeoVisibilityCheck(env);
        return Response.json({ ok: true, ...seoRes }, { status: 200, headers: SECURITY_HEADERS });
      }
      if (request.method === "POST" && p === "/api/v1/admin-report-test") {
        const auth = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
        const expAdmin = (env.ADMIN_REPORT_SECRET || "").trim();
        const expResend = (env.RESEND_API_KEY || "").trim();
        const authOk = auth.length >= 16 && ((expAdmin !== "" && auth === expAdmin) || (expResend !== "" && auth === expResend));
        if (!authOk) {
          { if (env.DB) bg(trackSecurityEvent(env, { kind: "admin_401", path: p, ip: request.headers.get("CF-Connecting-IP") || "", country: String((request as any).cf?.country || ""), status: 401 })); return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: SECURITY_HEADERS }); }
        }
        const rep = await runAdminDailyReport(env, { force: true });
        return Response.json({ ok: rep.sent, ...rep }, { status: rep.sent ? 200 : 500, headers: SECURITY_HEADERS });
      }
      if ((request.method === "POST" || request.method === "DELETE") && p === "/api/v1/signals/clear") return await clearDeviceSignals(request, env);
      if (request.method === "POST" && p === "/api/report-signal") return await reportSignal(request, env);
      if (request.method === "GET" && p === "/health") {
        return Response.json(
          { ok: true, service: "naturradar-api", tileRev: env.DEFAULT_TILE_REV || "r16" },
          { headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } },
        );
      }
      if (request.method === "GET" && (p === "/api/v1/public-activity" || p === "/api/public-activity")) {
        const cat = await catalog(env);
        if (!cat) return Response.json({ error: "catalog saknas" }, { status: 503 });
        const data = await buildPublicActivityFeed(env, cat, url.searchParams.get("refresh") === "1");
        return Response.json(data, {
          headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
        });
      }
      if (request.method === "GET" && (p === "/api/v1/activity" || p === "/api/activity")) {
        const cat = await catalog(env);
        if (!cat) return Response.json({ error: "catalog saknas" }, { status: 503 });
        const ents = new Set(await resolveEnts(request, env));
        const unlocked = unlockedIds(cat, ents);
        const tierMode = canSeeTopSpots(ents) ? "annual" : isTrial(url, ents) ? "trial" : "free";
        const lat = Number(url.searchParams.get("lat") ?? 59.33) || 59.33;
        const lon = Number(url.searchParams.get("lon") ?? 18.07) || 18.07;
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const data = await buildNearbyActivity(env, url, cat, unlocked, tierMode, lat, lon, {
          allowLiveFetch: true,
          forceRefresh,
        });
        return Response.json(data, { headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
      }
      if (request.method === "DELETE" && p === "/api/privacy/delete") return await deleteDevice(request, env);
      if (request.method === "POST" && p === "/api/verify-receipt") {
        return await handleVerifyReceipt(request, env, SECURITY_HEADERS);
      }
      // chat, redeem, reward, admin, debug, tiles-on-demand, optimal-zone live, övrig webb → origin
      return await proxyOrigin(request, env);
    } catch (e) {
      return Response.json({ error: "edge error", detail: (e as Error).message }, { status: 502 });
    }
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContextLike): Promise<Response> {
    return withEdgeCache(request, () => handle(request, env, ctx));
  },
  async scheduled(event: { cron?: string; scheduledTime?: number }, env: Env, ctx: ExecutionContextLike): Promise<void> {
    const cron = event?.cron ?? "";
    const scheduledTime = typeof event?.scheduledTime === "number" ? event.scheduledTime : Date.now();
    if (cron === "*/10 6-7 * * *") {
      // Uppdelad SMHI-morgonpipeline (1 liten batch/tick -> aldrig subrequest-tak)
      ctx.waitUntil(
        bakeWeatherBatchStep(env, scheduledTime)
          .then((r) => console.log(`cron smhi-batch klar: ${JSON.stringify(r)}`))
          .catch((e) => console.error("cron smhi-batch misslyckades:", (e as Error).message)),
      );
      return;
    }
    if (cron === "0 15,16 * * *") {
      ctx.waitUntil(
        runAdminDailyReport(env, { scheduledTime })
          .then((r) => console.log(`cron admin-daily-report klar: ${JSON.stringify(r)}`))
          .catch((e) => console.error("cron admin-daily-report misslyckades:", (e as Error).message)),
      );
      return;
    }
    // 0 * * * *: timvis SMHI 6h-moln + aktuellt väder (och var 6:e timme: Artportalen + prewarm + notiser)
    const utcHour = new Date(scheduledTime).getUTCHours();
    const tasks: Promise<unknown>[] = [
      bakeLiveCloudsStep(env, scheduledTime)
        .then((r) => console.log(`cron live-clouds klar: ${JSON.stringify(r)}`))
        .catch((e) => console.error("cron live-clouds misslyckades:", (e as Error).message)),
    ];
    if (utcHour % 6 === 0) {
      tasks.push(
        syncArtportalenRecent(env)
          .then((r) => console.log(`cron artportalen klar: ${JSON.stringify(r)}`))
          .catch((e) => console.error("cron artportalen misslyckades:", (e as Error).message)),
        syncBerriesArtportalenRecent(env)
          .then((r) => console.log(`cron berries-artportalen klar: ${JSON.stringify(r)}`))
          .catch((e) => console.error("cron berries-artportalen misslyckades:", (e as Error).message)),
        prewarmHotCaches(env)
          .then((r) => console.log(`cron prewarm klar: ${JSON.stringify(r)}`))
          .catch((e) => console.error("cron prewarm misslyckades:", (e as Error).message)),
        runSeasonAlertDispatch(env)
          .then((r) => console.log(`cron season-alerts klar: ${JSON.stringify(r)}`))
          .catch((e) => console.error("cron season-alerts misslyckades:", (e as Error).message)),
      );
    }
    ctx.waitUntil(Promise.allSettled(tasks));
  },
};

// ---------- edge-/api/meta payload (delas av /api/meta och /api/v1/bootstrap) ----------
// AppModels.swift kräver icke-optional `meta` i BootstrapResponse — utan den failar hela
// bootstrap-dekodningen med "The data couldn't be read because it is missing" (keyNotFound).
async function edgeMetaPayload(env: Env, req: Request): Promise<Record<string, unknown> | null> {
  const url = new URL(req.url);
  const cat = await catalog(env);
  if (!cat) return null;
  const ents = new Set(await resolveEnts(req, env));
  const key = canonicalSpeciesId((url.searchParams.get("species") ?? "kantarell").split(",")[0] ?? "") || "kantarell";
  const sp = cat.species.find((s) => s.id === key) ?? cat.species[0];
  const unlocked = unlockedIds(cat, ents);
  const now = new Date();
  const currentYear = now.getFullYear();
  const passYear = Math.max(currentYear, 2027);
  const isEarlyBird = now.getTime() < Date.parse("2027-04-01T00:00:00+02:00");
  return {
    species: sp.id,
    label: sp.label,
    eatScore: sp.eatScore,
    protected: sp.protected,
    season: sp.season,
    entitlements: [...ents],
    topSpots: {
      capped: !canSeeTopSpots(ents) && !isTrial(url, ents),
      trial: isTrial(url, ents),
      topHiddenFraction: freeHideFraction(env),
      passId: `topspots:${passYear}`,
      passLabel: currentYear <= 2026 ? "Årskort 2027 (inkl. dec 2026)" : `Årskort ${passYear}`,
      passPriceSek: isEarlyBird ? 199 : 249,
    },
    packs: cat.packs.map((pk) => ({ id: pk.id, label: pk.label, priceSek: pk.priceSek, speciesCount: pk.species.length })),
    freeSpecies: cat.freeSpecies,
    reviewRewardSpecies: (cat as unknown as { reviewRewardSpecies?: string[] }).reviewRewardSpecies ?? [],
    speciesList: cat.species.map((s) => ({
      id: s.id, label: s.label, eatScore: s.eatScore, season: s.season,
      protected: s.protected, pack: s.pack, rainWindowDays: s.rainWindowDays,
      locked: !unlocked.has(s.id),
    })),
    rain14: null, rainFactor: 0.5, seasonFactor: null, gdd5: null, minTemp48h: null, frost: 1, flush: 1,
    lat: Number(url.searchParams.get("lat") ?? 62.5), lon: Number(url.searchParams.get("lon") ?? 15.5),
    nearbyActivity: await buildNearbyActivity(
      env,
      url,
      cat,
      unlocked,
      canSeeTopSpots(ents) ? "annual" : isTrial(url, ents) ? "trial" : "free",
      Number(url.searchParams.get("lat") ?? 59.33) || 59.33,
      Number(url.searchParams.get("lon") ?? 18.07) || 18.07,
      { allowLiveFetch: true },
    ).catch(() => null),
    asOf: new Date().toISOString().slice(0, 10),
    tileRev: tileRev(env),
    forestKnown: true, maskUsed: true,
  };
}

// ---------- bootstrap i Workern (samma kontrakt som Node) ----------
async function bootstrapWorker(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const ents = new Set(await resolveEnts(req, env));
  const cat = await catalog(env);
  const prefix = r2Prefix(env);
  const manifest = (await getR2Json(env, `${prefix}/manifest.json`, 5 * 60_000)) as Record<string, unknown> | null;
  const shop = (await getR2Json(env, `${prefix}/shop.json`, 10 * 60_000)) as Record<string, unknown> | null;
  const rainHistory: Record<string, unknown> = {};
  for (const d of ["14", "21", "28", "42"]) rainHistory[d] = await getR2Json(env, `${prefix}/frames/rain/manifest-${d}d.json`, 5 * 60_000);
  let leaderboardRes: unknown = null;
  try { leaderboardRes = await leaderboardData(env, Number(url.searchParams.get("days") ?? 5) || 5); } catch { /* D1 kan saknas i dev */ }
  // meta krävs av AppModels.swift (BootstrapResponse.meta är icke-optional) — samma payload som /api/meta
  const meta = await edgeMetaPayload(env, req).catch(() => null);
  const unlocked = cat ? [...unlockedIds(cat, ents)] : [];
  // per-art-bundle för ?species=
  const want = [...new Set((url.searchParams.get("species") ?? "").split(",").map(canonicalSpeciesId).filter(Boolean))].slice(0, 6);
  const fungi: Record<string, unknown> = {};
  if (cat) {
    const profile = (await getR2Json(env, `${prefix}/overview/species-pyramid-profile.json`, 10 * 60_000)) as { profiles?: Record<string, unknown> } | null;
    const unlockedSet = new Set(unlocked);
    const lockedF: string[] = [];
    for (const id of want) {
      const sp = cat.species.find((s) => s.id === id);
      if (!sp) continue;
      if (!unlockedSet.has(id)) { lockedF.push(id); continue; }
      const ov = (await getR2Json(env, `${prefix}/overview/${id}.json`, 10 * 60_000)) as OverviewFile | null;
      const cells = (ov?.cells ?? []).slice().sort((a, b) => b.max - a.max).slice(0, 120)
        .map((c) => ({ lon: c.lon, lat: c.lat, score: Math.round(c.max), e: Math.round(c.e), n: Math.round(c.n) }));
      const date = url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
      const st = url.searchParams.get("static") === "1" ? "1" : "0";
      const zone = (await getR2Json(env, `${prefix}/zones/${id}-${date}-${st}.json`, 60_000)) as ZoneFile | null;
      fungi[id] = {
        label: sp.label, season: sp.season, rainWindowDays: sp.rainWindowDays, pack: sp.pack, protected: sp.protected,
        profile: profile?.profiles?.[id] ?? defaultProfile(id, ov),
        overviewCells: cells,
        zone, zonePending: zone ? false : true,
      };
    }
    return Response.json({
      api: "v1",
      tileRev: (manifest?.tileRev as string) ?? tileRev(env),
      serverTime: new Date().toISOString(),
      asOf: new Date().toISOString().slice(0, 10),
      meta,
      rainSpans: [14, 21, 28, 42],
      shop,
      unlocked: { entitlements: [...ents], unlocked, svenskaKlassiker: cat.klassiker, svenskaKlassikerActive: canSeeTopSpots(ents), topSpots: canSeeTopSpots(ents) },
      leaderboard: leaderboardRes,
      rainHistory,
      systemNotice: await getActiveSystemNotice(env, env.APP_ID || "svampradar"),
      fungi: want.length > 0 ? fungi : undefined,
      skippedSpecies: lockedF.length > 0 ? lockedF : undefined,
    }, {
      headers: {
        ...SECURITY_HEADERS,
        "Cache-Control": (url.searchParams.get("device") || url.searchParams.get("ents") || url.searchParams.get("entitlements"))
          ? "private, no-store"
          : "public, max-age=60",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
  // utan katalog: bara manifest-bas
  return Response.json({
    api: "v1", tileRev: (manifest?.tileRev as string) ?? tileRev(env), rainSpans: [14, 21, 28, 42],
    serverTime: new Date().toISOString(), asOf: new Date().toISOString().slice(0, 10),
    rainHistory,
  }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60" } });
}

async function prewarmHotCaches(env: Env): Promise<{ warmed: number }> {
  const prefix = r2Prefix(env);
  const cat = await catalog(env);
  if (!cat) return { warmed: 0 };
  const core = Array.from(new Set([...(cat.freeSpecies ?? []), ...(cat.klassiker ?? [])])).slice(0, 10);
  const keys = [
    `${prefix}/manifest.json`, `${prefix}/shop.json`,
    `${prefix}/overview/species-pyramid-profile.json`,
    ...core.map((sp) => `${prefix}/overview/${sp}.json`),
  ];
  const hubs: [number, number][] = [[17.90, 59.21], [11.97, 57.71], [13.19, 55.70], [17.64, 59.86], [13.27, 61.16], [15.21, 59.27]];
  for (const sp of core.slice(0, 3)) {
    for (const [lon, lat] of hubs) {
      const [e, n] = toSWEREF(lon, lat);
      keys.push(`${prefix}/hotspots/${sp}/${Math.floor(e / BLOCK_M) * BLOCK_M}_${Math.floor(n / BLOCK_M) * BLOCK_M}.json`);
    }
  }
  await Promise.allSettled(keys.map((k) => getR2Json(env, k, 10 * 60_000, 120_000)));
  return { warmed: keys.length };
}

// re-export för test-harness
export { encodePng, putR2Json, getLiveFactor };
