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
import { getR2, getR2Json, r2Response, r2Prefix, putR2Json, IMMUTABLE, SECURITY_HEADERS, contentTypeFor, listR2 } from "./r2.js";
import { toSWEREF } from "./sweref.js";
import { encodePng } from "./png.js";
import { bakeWeatherCron, getLiveFactor, loadLiveContext, computeLiveFactor } from "./smhi.js";
import { reportSignal, leaderboard, leaderboardData, myScore, deleteDevice, resolveEnts, setEnts, getEnts, registerReferralCode, claimReferral, referralStatus, redeemReferralReward } from "./d1.js";
import type { Env, ExecutionContextLike } from "./cf-types.js";
import { handleBasemapMask, handleBasemapStyle, handleBasemapTile } from "./basemap.js";

const SWEDEN = { minLon: 10.5, minLat: 55.0, maxLon: 24.5, maxLat: 69.5 };
const BLOCK_M = 10000;
const MACRO_SPAN = 1.5;
const MAXP_MACRO = 180;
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
      const claimed = [...ents].filter((e) => e.startsWith("species:") || e.startsWith("reward:")).map((e) => (e.startsWith("species:") ? e.slice(8) : e.slice(7)));
      if (claimed.includes(sp.id)) out.add(sp.id);
    }
  }
  return out;
}
const canSeeTopSpots = (ents: Set<string>) =>
  ents.has("pro") || ents.has("topspots") || [...ents].some((e) => (e.startsWith("topspots:") || e.startsWith("topspots.")));
const isTrial = (url: URL, ents: Set<string>) => url.searchParams.get("trial") === "1" || ents.has("trial");
const freeHideFraction = (env: Env) => Math.max(0, Math.min(0.95, Number(env.FREE_HIDE_FRACTION ?? 0.3) || 0.3));

function applyGoldCap<T extends { score: number; species: string }>(
  pins: T[], ents: Set<string>, url: URL, env: Env,
): { pins: (T & { gold?: boolean })[]; capped: boolean; goldPeaks: number } {
  const paid = canSeeTopSpots(ents);
  const trial = isTrial(url, ents);
  const capped = !paid && !trial;
  const frac = freeHideFraction(env);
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
    const kept = capped ? arr.slice(Math.max(1, hide)) : arr; // minst 1 pin per art vid cap
    for (let i = 0; i < kept.length; i++) {
      const g = paid && i < Math.ceil(kept.length * frac);
      if (g) goldPeaks++;
      out.push({ ...kept[i], gold: g || undefined });
    }
  }
  return { pins: out, capped, goldPeaks };
}

// ---------- /api/hotspots från R2-block ----------
async function hotspotsFromR2(req: Request, env: Env): Promise<Response | null> {
  const url = new URL(req.url);
  const ents = new Set(await resolveEnts(req, env));
  const cat = await catalog(env);
  const keys = (url.searchParams.get("species") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (keys.length === 0 || !cat) return null; // låt origin hantera om ingen katalog
  const openAll = keys.filter((k) => cat.species.some((s) => s.id === k));
  const unlocked = unlockedIds(cat, ents);
  const locked = openAll.filter((k) => !unlocked.has(k));
  const open = openAll.filter((k) => unlocked.has(k));
  if (open.length === 0 && locked.length > 0) {
    return Response.json({ error: "Låst innehåll — köp svamppack eller Pro i appen.", locked }, { status: 403 });
  }
  const bboxParam = url.searchParams.get("bbox");
  const box = bboxParam ? bboxParam.split(",").map(Number) : null;
  if (!box || box.length !== 4 || box.some((n) => !Number.isFinite(n))) {
    return Response.json({ error: "Expected bbox=minLon,minLat,maxLon,maxLat" }, { status: 400 });
  }
  let [minLon, minLat, maxLon, maxLat] = box;
  if (minLon > maxLon) [minLon, maxLon] = [maxLon, minLon];
  if (minLat > maxLat) [minLat, maxLat] = [maxLat, minLat];
  minLon = Math.max(minLon, SWEDEN.minLon); maxLon = Math.min(maxLon, SWEDEN.maxLon);
  minLat = Math.max(minLat, SWEDEN.minLat); maxLat = Math.min(maxLat, SWEDEN.maxLat);
  const staticOnly = url.searchParams.get("static") === "1";
  const minScore = Math.max(0, Math.min(100, Number(url.searchParams.get("minScore") ?? 50) || 50));
  const spanDeg = Math.max(maxLon - minLon, maxLat - minLat);
  const maxAllowed = spanDeg <= 0.12 ? MAXP_CLOSE : MAXP_MACRO;
  const maxP = Math.max(1, Math.min(maxAllowed, Number(url.searchParams.get("maxP") ?? maxAllowed) || maxAllowed));

  const [minE, maxN] = toSWEREF(minLon, maxLat);
  const [maxE, minN] = toSWEREF(maxLon, minLat);
  // block-nycklar är i meter (hela 10 km-tusental), samma som bake-skriptet skriver
  const bx0 = Math.floor(minE / BLOCK_M) * BLOCK_M, bx1 = Math.floor(maxE / BLOCK_M) * BLOCK_M;
  const by0 = Math.floor(minN / BLOCK_M) * BLOCK_M, by1 = Math.floor(maxN / BLOCK_M) * BLOCK_M;
  const prefix = r2Prefix(env);

  // Begränsa antal 10 km-block vid väldigt utzoomat läge (översiktskartan använder /api/v1/fungi/overview)
  const bxList: number[] = [];
  for (let bx = bx0; bx <= bx1; bx += BLOCK_M) bxList.push(bx);
  const byList: number[] = [];
  for (let by = by0; by <= by1; by += BLOCK_M) byList.push(by);
  const totalGrid = bxList.length * byList.length;
  const maxBlocksPerSpecies = Math.max(4, Math.floor(36 / Math.max(1, open.length)));
  const blockCoords: [number, number][] = [];
  if (totalGrid <= maxBlocksPerSpecies) {
    for (const bx of bxList) for (const by of byList) blockCoords.push([bx, by]);
  } else {
    // Sampla jämnt centrerat runt viewport-mitten så Worker aldrig slår i R2-subrequest-taket
    const midE = (minE + maxE) / 2, midN = (minN + maxN) / 2;
    const allCoords: [number, number, number][] = [];
    for (const bx of bxList) {
      for (const by of byList) {
        const d2 = (bx + BLOCK_M / 2 - midE) ** 2 + (by + BLOCK_M / 2 - midN) ** 2;
        allCoords.push([bx, by, d2]);
      }
    }
    allCoords.sort((a, b) => a[2] - b[2]);
    for (const [bx, by] of allCoords.slice(0, maxBlocksPerSpecies)) blockCoords.push([bx, by]);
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
  const all: { lon: number; lat: number; score: number; species: string }[] = [];
  for (const { sp, bf } of fetched) {
    if (!bf?.pins) continue;
    const spMeta = spMetaMap.get(sp);
    for (const p of bf.pins) {
      if (p.lon < minLon || p.lon > maxLon || p.lat < minLat || p.lat > maxLat) continue;
      let score = p.s;
      if (liveCtx) score = Math.min(100, Math.round(score * computeLiveFactor(liveCtx, p.lat, p.lon, spMeta)));
      const effectiveFloor = p.lat >= 62.5 ? Math.max(35, minScore - 14) : minScore;
      if (score >= effectiveFloor) all.push({ lon: p.lon, lat: p.lat, score, species: sp });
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

  const picked: typeof all = [];
  const pickedSet = new Set<(typeof all)[number]>();
  for (const [, arr] of perSpecies) {
    for (const p of spatialPick(arr, quota)) { picked.push(p); pickedSet.add(p); }
  }
  if (picked.length < maxP) {
    const rest = all.filter((p) => !pickedSet.has(p));
    for (const p of spatialPick(rest, maxP - picked.length)) { picked.push(p); pickedSet.add(p); }
  }
  const { pins, capped, goldPeaks } = applyGoldCap(picked, ents, url, env);
  const catById = new Map(cat.species.map((s) => [s.id, s]));
  return Response.json({
    // samma fältshape som Node (HotspotItem: lat, lon, species, label, eatScore, score, gold)
    hotspots: pins.map((p) => ({
      lat: p.lat,
      lon: p.lon,
      species: p.species,
      label: catById.get(p.species)?.label ?? p.species,
      eatScore: catById.get(p.species)?.eatScore ?? null,
      score: p.score,
      gold: p.gold === true ? true : undefined,
    })),
    skipped: locked,
    meta: {
      count: pins.length,
      minScore,
      source: "r2-blocks",
      capped, goldPeaks,
      topHiddenFraction: freeHideFraction(env),
      trial: isTrial(url, ents),
      asOf: new Date().toISOString().slice(0, 10),
    },
  }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", "Access-Control-Allow-Origin": "*" } });
}

// ---------- /api/debug/cell från R2-block + overview (origin-fri kartinspektion) ----------
async function debugCellFromR2(req: Request, env: Env): Promise<Response | null> {
  const url = new URL(req.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const sp = (url.searchParams.get("species") ?? "").split(",")[0]?.trim() ?? "";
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
  const keys = (url.searchParams.get("species") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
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
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "") ? url.searchParams.get("date")! : new Date().toISOString().slice(0, 10);
  return Response.json({
    overviewRevision: `${tileRev(env)}-r2`,
    mode: staticOnly ? "habitat" : "live",
    capped: !canSeeTopSpots(ents) && !isTrial(url, ents),
    trial: isTrial(url, ents),
    goldPeaks,
    skipped: locked,
    profiles,
    tiers, // nycklar "55km"/"18km"/"6km" — samma kontrakt som Node-originen (AppModels: [String: [OverviewTierSpot]])
    asOf,
    minScore,
  }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", "Access-Control-Allow-Origin": "*" } });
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

async function handle(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      // --- statiskt från R2 ---
      if (request.method === "GET" || request.method === "HEAD") {
        if (p === "/api/v1/basemap/style.json") {
          return handleBasemapStyle(url.origin, url.searchParams.get("trails") === "1");
        }
        if (p === "/api/v1/basemap/mask.geojson") {
          return await handleBasemapMask(env);
        }
        const bmTile = /^\/api\/v1\/basemap\/tiles\/(\d+)\/(\d+)\/(\d+)\.mvt$/.exec(p);
        if (bmTile) {
          return await handleBasemapTile(env, Number(bmTile[1]), Number(bmTile[2]), Number(bmTile[3]));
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
            const sp = (url.searchParams.get("species") ?? "kantarell").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6).join("+");
            layerPath = `habitat-multi/${sp}`;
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
        if (p === "/api/v1/weather/clouds/manifest") {
          const o = await getR2(env, `${r2Prefix(env)}/frames/clouds/manifest.json`);
          if (o) return r2Response({ ...o, cacheControl: "public, max-age=300" });
        }
        const cloudFrame = /^\/api\/v1\/weather\/clouds\/frame\/(.+)\.png$/.exec(p);
        if (cloudFrame) {
          const o = await getR2(env, `${r2Prefix(env)}/frames/clouds/${cloudFrame[1]}.png`);
          if (o) return r2Response(o);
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
        // --- API byggt i Workern ---
        if (p === "/api/hotspots") {
          const r = await hotspotsFromR2(request, env);
          if (r) return r;
        }
        if (p === "/api/v1/fungi/overview" || p === "/api/overview") {
          const r = await overviewFromR2(request, env);
          if (r) return r;
        }
        if (p === "/api/v1/fungi/optimal-zone") {
          // förbakade zoner: zones/<art>-<date>-<static>.json (fallback -1/-2 dygn och -latest-<static>.json)
          const spList = (url.searchParams.get("species") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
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
              }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60" } });
            }
            const shop = (await getR2Json(env, `${r2Prefix(env)}/shop.json`, 10 * 60_000)) as Record<string, unknown> | null;
            if (shop) {
              const owned = (id: string) => ents.has("all") || (cat.species.find((s) => s.id === id)?.pack != null && ents.has(cat.species.find((s) => s.id === id)!.pack!));
              const out = { ...shop };
              if (Array.isArray(out.singles)) out.singles = out.singles.filter((s) => !(s as { id: string }).id || !owned((s as { id: string }).id));
              return Response.json(out, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=300" } });
            }
          }
        }
        if (p === "/api/leaderboard") return await leaderboard(request, env);
        if (p === "/api/leaderboard/score") return await myScore(request, env);
      }
      if (request.method === "GET" && p === "/bjud-in") {
        const ref = (url.searchParams.get("ref") || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
        const deepLink = ref ? `svampradar://bjud-in?ref=${encodeURIComponent(ref)}` : "svampradar://bjud-in";
        const appStoreUrl = "https://apps.apple.com/se/app/svampradar";
        const html = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Svampradar – Inbjudan</title><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#101b14;color:#f5efe0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}.card{max-width:420px;width:100%;background:#18281e;border:1px solid rgba(217,164,65,.45);border-radius:18px;padding:24px;text-align:center}h1{margin:0 0 8px;font-size:24px}p{color:#c7d1c4;font-size:15px;line-height:1.45}.code{display:inline-block;margin:12px 0 18px;padding:8px 14px;border-radius:10px;background:rgba(217,164,65,.18);color:#f3c46b;font-weight:700;letter-spacing:1px}a.btn{display:block;text-decoration:none;padding:13px 16px;border-radius:12px;font-weight:700;margin-top:10px}.primary{background:#d9a441;color:#111}.secondary{background:rgba(255,255,255,.12);color:#f5efe0}</style></head><body><div class="card"><h1>Inbjudan till Svampradar</h1><p>Du har blivit inbjuden till Sveriges svampkarta med riktiga skogs- och regndata.</p>${ref ? `<div class="code">${ref}</div>` : ""}<a class="btn primary" href="${appStoreUrl}">1. Ladda ner Svampradar</a><a class="btn secondary" href="${deepLink}">2. Aktivera inbjudan i appen</a></div></body></html>`;
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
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
        const allowed = cat
          ? new Set(cat.species.filter((s) => !cat.freeSpecies.includes(s.id) && !s.protected).map((s) => s.id))
          : undefined;
        return await redeemReferralReward(request, env, allowed);
      }
      if (request.method === "POST" && p === "/api/report-signal") return await reportSignal(request, env);
      if (request.method === "DELETE" && p === "/api/privacy/delete") return await deleteDevice(request, env);
      if (request.method === "POST" && p === "/api/verify-receipt") {
        // DEV: lagra ents per device. PROD: ersätt med App Store Server API (JWS ES256,
        // .p8 som Worker-secret) — se worker/README.md och docs/PROD-READINESS.md.
        const body = await request.json().catch(() => null) as { device?: string; ents?: string[] } | null;
        if (!body?.device || !Array.isArray(body.ents)) return Response.json({ error: "device+ents krävs (dev)" }, { status: 400 });
        await setEnts(env, body.device, body.ents);
        return Response.json({ ok: true, entitlements: body.ents });
      }
      // chat, redeem, reward, admin, debug, tiles-on-demand, optimal-zone live, övrig webb → origin
      return await proxyOrigin(request, env);
    } catch (e) {
      return Response.json({ error: "edge error", detail: (e as Error).message }, { status: 502 });
    }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return withEdgeCache(request, () => handle(request, env));
  },
  async scheduled(_event: unknown, env: Env, ctx: ExecutionContextLike): Promise<void> {
    // SMHI-cron: baka moln/regn-frames + live.json till R2 (kan behöva Workers Paid >10 ms CPU)
    ctx.waitUntil(
      bakeWeatherCron(env)
        .then((r) => console.log(`cron bake klar: ${JSON.stringify(r)}`))
        .catch((e) => console.error("cron bake misslyckades:", (e as Error).message)),
    );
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
  const key = (url.searchParams.get("species") ?? "kantarell").split(",")[0].trim() || "kantarell";
  const sp = cat.species.find((s) => s.id === key) ?? cat.species[0];
  const unlocked = unlockedIds(cat, ents);
  const year = new Date().getFullYear();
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
      passId: `topspots:${year}`,
      passLabel: `Årskort ${year}`,
      passPriceSek: 249,
    },
    packs: cat.packs.map((pk) => ({ id: pk.id, label: pk.label, priceSek: pk.priceSek, speciesCount: pk.species.length })),
    freeSpecies: cat.freeSpecies,
    speciesList: cat.species.map((s) => ({
      id: s.id, label: s.label, eatScore: s.eatScore, season: s.season,
      protected: s.protected, pack: s.pack, rainWindowDays: s.rainWindowDays,
      locked: !unlocked.has(s.id),
    })),
    rain14: null, rainFactor: 0.5, seasonFactor: null, gdd5: null, minTemp48h: null, frost: 1, flush: 1,
    lat: Number(url.searchParams.get("lat") ?? 62.5), lon: Number(url.searchParams.get("lon") ?? 15.5),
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
  const clouds = await getR2Json(env, `${prefix}/frames/clouds/manifest.json`, 5 * 60_000);
  const rainHistory: Record<string, unknown> = {};
  for (const d of ["14", "21", "28", "42"]) rainHistory[d] = await getR2Json(env, `${prefix}/frames/rain/manifest-${d}d.json`, 5 * 60_000);
  let leaderboardRes: unknown = null;
  try { leaderboardRes = await leaderboardData(env, Number(url.searchParams.get("days") ?? 5) || 5); } catch { /* D1 kan saknas i dev */ }
  // meta krävs av AppModels.swift (BootstrapResponse.meta är icke-optional) — samma payload som /api/meta
  const meta = await edgeMetaPayload(env, req).catch(() => null);
  const unlocked = cat ? [...unlockedIds(cat, ents)] : [];
  // per-art-bundle för ?species=
  const want = (url.searchParams.get("species") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6);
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
      clouds,
      rainHistory,
      fungi: want.length > 0 ? fungi : undefined,
      skippedSpecies: lockedF.length > 0 ? lockedF : undefined,
    }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60", "Access-Control-Allow-Origin": "*" } });
  }
  // utan katalog: bara manifest-bas
  return Response.json({
    api: "v1", tileRev: (manifest?.tileRev as string) ?? tileRev(env), rainSpans: [14, 21, 28, 42],
    serverTime: new Date().toISOString(), asOf: new Date().toISOString().slice(0, 10),
    clouds, rainHistory,
  }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=60" } });
}

// re-export för test-harness
export { encodePng, putR2Json, getLiveFactor };
