// Isolerade D1-, Artportalen-, bootstrap-, smeknamns-, toppliste- och bjud-in-endpoints för Bärradar.
// All lagring sker under app_id = "barradar" så data hålls helt åtskild från Svampradar.
import type { Env } from "./cf-types.js";
import { getActiveSystemNotice } from "./admin-console.js";
import { getR2Json, r2DomainPrefix, r2Prefix, SECURITY_HEADERS } from "./r2.js";
import { swedishRegionName } from "./activity.js";
import {
  BERRIES_APP_ID,
  BERRIES_DEFAULT_REV,
  BERRY_CATALOG_FALLBACK,
  BERRY_SHOP_FALLBACK,
  getBerryPricing,
  buildBerryShopPayload,
} from "./berries.js";
import {
  reportSignal,
  leaderboard,
  leaderboardData,
  myScore,
  deleteDevice,
  registerReferralCode,
  claimReferral,
  referralStatus,
  redeemReferralReward,
  getTakenNicknames,
  reserveNickname,
  clearDeviceSignals,
  resolveEnts,
} from "./d1.js";
import { handleVerifyReceipt } from "./apple-jws.js";

const GBIF_OCC_URL = "https://api.gbif.org/v1/occurrence/search";
const ARTPORTALEN_DATASET = "38b4c89f-584c-41bb-bd8f-cd1def33e92f";
const ART_CACHE_TTL_MS = 6 * 3600_000;
const ART_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
const MAX_FEED_ITEMS = 30;

const BERRY_SCI_TO_ID: Record<string, string> = {
  "vaccinium myrtillus": "blabar",
  "vaccinium vitis-idaea": "lingon",
  "rubus idaeus": "hallon",
  "fragaria vesca": "smultron",
  "rubus chamaemorus": "hjortron",
  "rubus arcticus": "akerbar",
  "vaccinium oxycoccos": "tranbar",
  "vaccinium uliginosum": "odon",
  "rubus saxatilis": "stenbar",
  "rubus fruticosus": "bjornbar",
  "rubus plicatus": "bjornbar",
  "rubus nessensis": "bjornbar",
  "rubus caesius": "blahallon",
  "prunus spinosa": "slanbar",
  "hippophae rhamnoides": "havtorn",
  "sorbus aucuparia": "ronnbar",
  "sambucus nigra": "fladerbar",
  "empetrum nigrum": "krakbar",
  "rosa canina": "nypon",
  "rosa dumalis": "nypon",
  "rosa rugosa": "nypon",
  "rosa majalis": "nypon",
};

const BERRY_TARGET_SCI = Object.keys(BERRY_SCI_TO_ID).map((k) => k.charAt(0).toUpperCase() + k.slice(1));
const BERRY_BY_ID = new Map(BERRY_CATALOG_FALLBACK.map((b) => [b.id, b]));
const BERRY_FREE_IDS = new Set(BERRY_SHOP_FALLBACK.freeSpecies);
const BERRY_REWARD_ALLOWED = new Set(
  BERRY_CATALOG_FALLBACK.filter((b) => !BERRY_FREE_IDS.has(b.id)).map((b) => b.id),
);

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Device-Id",
};

const SOCIAL_PATHS = new Set([
  "/api/v1/berries/activity",
  "/api/v1/berries/public-activity",
  "/api/v1/berries/bootstrap",
  "/api/v1/berries/meta",
  "/api/v1/berries/finds",
  "/api/v1/berries/report-signal",
  "/api/v1/berries/signals/clear",
  "/api/v1/berries/leaderboard",
  "/api/v1/berries/leaderboard/score",
  "/api/v1/berries/profile/nicknames",
  "/api/v1/berries/profile/nickname",
  "/api/v1/berries/referral/register",
  "/api/v1/berries/referral/claim",
  "/api/v1/berries/referral/status",
  "/api/v1/berries/referral/redeem",
  "/api/v1/berries/privacy/delete",
  "/api/v1/berries/unlocked",
  "/api/v1/berries/verify-receipt",
]);

const BERRY_ANNUAL_BONUS_IDS = ["hjortron", "akerbar", "havtorn", "smultron", "tranbar"];

const berriesEnvCache = new WeakMap<Env, Env>();
function berriesEnv(env: Env): Env {
  const cached = berriesEnvCache.get(env);
  if (cached) return cached;
  const wrapped = new Proxy(env, {
    get(target, prop) {
      if (prop === "APP_ID") return BERRIES_APP_ID;
      if (prop === "APP_BUNDLE_ID") return "se.naturradar.barradar";
      return Reflect.get(target, prop, target);
    },
  }) as Env;
  berriesEnvCache.set(env, wrapped);
  return wrapped;
}

async function resolveBerryEntitlementState(
  request: Request,
  bEnv: Env,
): Promise<{ entitlements: string[]; unlocked: Set<string>; topSpots: boolean }> {
  const entsList = await resolveEnts(request, bEnv);
  const ents = new Set<string>(entsList);
  const unlocked = new Set<string>(BERRY_SHOP_FALLBACK.freeSpecies);
  const hasPass =
    ents.has("pro") ||
    ents.has("topspots") ||
    [...ents].some(
      (e) => e.startsWith("topspots:") || e.startsWith("topspots.") || e.startsWith("barradar.arskort."),
    );
  const hasAll = ents.has("all") || ents.has("barradar.alla_arter");

  if (hasAll) {
    for (const b of BERRY_CATALOG_FALLBACK) unlocked.add(b.id);
  } else {
    if (hasPass) {
      for (const id of BERRY_ANNUAL_BONUS_IDS) unlocked.add(id);
    }
    for (const prod of BERRY_SHOP_FALLBACK.products) {
      if (ents.has(prod.id) && Array.isArray(prod.species)) {
        for (const sp of prod.species) unlocked.add(sp);
      }
    }
    for (const e of ents) {
      if (e.startsWith("species:") || e.startsWith("reward:")) {
        const sp = (e.startsWith("species:") ? e.slice(8) : e.slice(7)).trim().toLowerCase();
        if (BERRY_BY_ID.has(sp)) unlocked.add(sp);
      } else if (BERRY_BY_ID.has(e)) {
        unlocked.add(e);
      }
    }
  }
  return {
    entitlements: entsList,
    unlocked,
    topSpots: hasPass || hasAll || unlocked.size >= BERRY_CATALOG_FALLBACK.length,
  };
}

function jsonCors(body: unknown, status = 200, cacheControl = "no-store"): Response {
  return Response.json(body, {
    status,
    headers: { ...SECURITY_HEADERS, ...CORS_HEADERS, "Cache-Control": cacheControl },
  });
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  const body = res.status === 204 || res.status === 304 ? null : res.body;
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

function relTimeSv(atMs: number, nowMs: number): string {
  const diffMin = Math.max(0, Math.floor((nowMs - atMs) / 60000));
  if (diffMin < 5) return "Nyss";
  if (diffMin < 60) return `${diffMin} min sedan`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH} tim sedan`;
  const diffD = Math.floor(diffH / 24);
  return `${diffD} d sedan`;
}

function mapBerrySci(raw?: string): string | null {
  if (!raw) return null;
  const parts = raw.trim().toLowerCase().split(/\s+/);
  if (parts.length < 2) return null;
  return BERRY_SCI_TO_ID[`${parts[0]} ${parts[1]}`] ?? null;
}

interface BerryArtRec {
  species: string;
  lat: number;
  lon: number;
  at: number;
  region: string;
}

interface BerryArtCache {
  updatedAt: number;
  records: BerryArtRec[];
}

function berryArtCacheKey(env: Env): string {
  return `${r2DomainPrefix(env, "berries", BERRIES_DEFAULT_REV)}/activity/artportalen-recent.json`;
}

export async function syncBerriesArtportalenRecent(env: Env): Promise<{ ok: boolean; count: number }> {
  const now = Date.now();
  const fromIso = new Date(now - ART_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);
  const toIso = new Date(now).toISOString().slice(0, 10);
  const recs: BerryArtRec[] = [];

  // 2 kompakta batchar mot GBIF (SLU Artportalen) för att hålla subrequests nere
  const half = Math.ceil(BERRY_TARGET_SCI.length / 2);
  const batches = [BERRY_TARGET_SCI.slice(0, half), BERRY_TARGET_SCI.slice(half)];

  for (const batch of batches) {
    const u = new URL(GBIF_OCC_URL);
    u.searchParams.set("datasetKey", ARTPORTALEN_DATASET);
    u.searchParams.set("country", "SE");
    u.searchParams.set("hasCoordinate", "true");
    u.searchParams.set("eventDate", `${fromIso},${toIso}`);
    u.searchParams.set("limit", "150");
    for (const sci of batch) u.searchParams.append("scientificName", sci);

    try {
      const r = await fetch(u.toString(), { headers: { Accept: "application/json", "User-Agent": "Naturradar-Barradar/1.0" } });
      if (!r.ok) continue;
      const data = (await r.json()) as { results?: Array<Record<string, unknown>> };
      for (const row of data.results ?? []) {
        const sp = mapBerrySci(String(row.species ?? row.scientificName ?? ""));
        const lat = Number(row.decimalLatitude);
        const lon = Number(row.decimalLongitude);
        const rawDate = String(row.eventDate ?? "").split("/")[0].trim().slice(0, 19);
        const parsedAt = rawDate ? Date.parse(rawDate) : NaN;
        if (!Number.isFinite(parsedAt)) continue;
        const at = Math.min(parsedAt, now);
        if (!sp || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        recs.push({ species: sp, lat, lon, at, region: swedishRegionName(lat, lon) });
      }
    } catch {
      // Fortsätt med nästa batch
    }
  }

  recs.sort((a, b) => b.at - a.at);
  const payload: BerryArtCache = { updatedAt: now, records: recs.slice(0, 300) };
  if (env.TILES) {
    await env.TILES.put(berryArtCacheKey(env), new TextEncoder().encode(JSON.stringify(payload)).buffer, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    }).catch(() => {});
  }
  return { ok: true, count: payload.records.length };
}

async function loadBerryArtRecords(env: Env, forceRefresh = false): Promise<BerryArtRec[]> {
  const key = berryArtCacheKey(env);
  if (!forceRefresh) {
    const cached = (await getR2Json(env, key, 10 * 60_000)) as BerryArtCache | null;
    if (cached && Array.isArray(cached.records) && Date.now() - Number(cached.updatedAt || 0) < ART_CACHE_TTL_MS) {
      return cached.records;
    }
  }
  await syncBerriesArtportalenRecent(env).catch(() => {});
  const fresh = (await getR2Json(env, key, 0)) as BerryArtCache | null;
  return Array.isArray(fresh?.records) ? fresh.records : [];
}

function parseUnlockedBerryIds(entsParam: string): Set<string> {
  const out = new Set<string>(BERRY_FREE_IDS);
  const tokens = entsParam
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (
    tokens.some((t) =>
      t === "all" ||
      t === "annual" ||
      t === "barradar.arskort.2027" ||
      t === "barradar.alla_arter" ||
      t.includes("arskort") ||
      t.includes("alla_arter"),
    )
  ) {
    for (const b of BERRY_CATALOG_FALLBACK) out.add(b.id);
    return out;
  }
  for (const t of tokens) {
    if (t.startsWith("species:") || t.startsWith("reward:")) {
      const id = t.split(":")[1] || "";
      if (BERRY_BY_ID.has(id)) out.add(id);
    } else if (BERRY_BY_ID.has(t)) {
      out.add(t);
    } else {
      for (const p of BERRY_SHOP_FALLBACK.products) {
        if (t === p.id.toLowerCase() || t === p.id.toLowerCase().replace("barradar.korg.", "")) {
          for (const id of p.species) out.add(id);
        }
      }
    }
  }
  return out;
}

type SignalRow = {
  alias: string;
  species: string;
  grid_lat: number;
  grid_lon: number;
  score: number;
  at: number;
};

async function loadRecentBerrySignals(env: Env, limit = 60): Promise<SignalRow[]> {
  if (!env.DB) return [];
  try {
    const res = await env.DB.prepare(
      "SELECT alias, species, grid_lat, grid_lon, score, at FROM signals WHERE app_id = ?1 AND kind != 'nothing' ORDER BY at DESC LIMIT ?2",
    )
      .bind(BERRIES_APP_ID, limit)
      .all<SignalRow>();
    return (res.results ?? []).filter((r) => BERRY_BY_ID.has(String(r.species || "").toLowerCase()));
  } catch {
    return [];
  }
}

interface AggItem {
  species: string;
  label: string;
  findCount: number;
  sources: string[];
  source: "member" | "artportalen";
  region: string;
  reporter: string | null;
  summary: string;
  timestamp: string;
  at: number;
}

async function collectBerriesFeed(env: Env, forceRefresh = false) {
  const now = Date.now();
  const [userRows, artRows] = await Promise.all([
    loadRecentBerrySignals(env, 60),
    loadBerryArtRecords(env, forceRefresh),
  ]);

  const items: AggItem[] = [];
  for (const r of userRows) {
    const sp = String(r.species).toLowerCase();
    const info = BERRY_BY_ID.get(sp);
    const region = swedishRegionName(r.grid_lat, r.grid_lon);
    items.push({
      species: sp,
      label: info?.swedishName ?? sp,
      findCount: 1,
      sources: ["user"],
      source: "member",
      region,
      reporter: r.alias || "Bärplockare",
      summary: `1 rapport · ${relTimeSv(r.at, now)}`,
      timestamp: new Date(r.at).toISOString(),
      at: r.at,
    });
  }

  // Aggregera Artportalen per (species, region) så listan blir luftig precis som Svampradar
  const artBuckets = new Map<string, { sp: string; region: string; count: number; latest: number }>();
  for (const a of artRows) {
    const k = `${a.species}|${a.region}`;
    const ex = artBuckets.get(k);
    if (ex) {
      ex.count += 1;
      if (a.at > ex.latest) ex.latest = a.at;
    } else {
      artBuckets.set(k, { sp: a.species, region: a.region, count: 1, latest: a.at });
    }
  }
  for (const b of artBuckets.values()) {
    const info = BERRY_BY_ID.get(b.sp);
    items.push({
      species: b.sp,
      label: info?.swedishName ?? b.sp,
      findCount: b.count,
      sources: ["artportalen"],
      source: "artportalen",
      region: b.region,
      reporter: null,
      summary: `${b.count} ${b.count === 1 ? "rapport" : "rapporter"} · ${relTimeSv(b.latest, now)}`,
      timestamp: new Date(b.latest).toISOString(),
      at: b.latest,
    });
  }

  items.sort((a, b) => b.at - a.at);
  const top = items.slice(0, MAX_FEED_ITEMS);
  return {
    items: top,
    totalReports: userRows.length + artRows.length,
    memberCount: userRows.length,
    artportalenCount: artRows.length,
  };
}

export async function buildBerriesPublicActivity(env: Env, forceRefresh = false) {
  const { items, totalReports, memberCount, artportalenCount } = await collectBerriesFeed(env, forceRefresh);
  const regionCounts = new Map<string, number>();
  const speciesCounts = new Map<string, { species: string; label: string; count: number; sources: Set<string> }>();
  for (const it of items) {
    regionCounts.set(it.region, (regionCounts.get(it.region) ?? 0) + it.findCount);
    const sp = speciesCounts.get(it.species) ?? { species: it.species, label: it.label, count: 0, sources: new Set<string>() };
    sp.count += it.findCount;
    sp.sources.add(it.source);
    speciesCounts.set(it.species, sp);
  }
  return {
    ok: true,
    appId: BERRIES_APP_ID,
    domain: "berries",
    updatedAt: new Date().toISOString(),
    totalReports,
    memberCount,
    artportalenCount,
    regions: [...regionCounts.entries()].map(([region, count]) => ({ region, count })).sort((a, b) => b.count - a.count).slice(0, 10),
    topSpecies: [...speciesCounts.values()].map((s) => ({ species: s.species, label: s.label, count: s.count, sources: [...s.sources] })).sort((a, b) => b.count - a.count).slice(0, 10),
    items: items.map(({ at: _a, ...pub }) => pub),
  };
}

export async function buildBerriesFindsPayload(env: Env, forceRefresh = false) {
  const now = Date.now();
  const { items, totalReports } = await collectBerriesFeed(env, forceRefresh);
  const finds = items.map((it) => ({
    species: it.species,
    name: it.label,
    county: it.region,
    when: relTimeSv(it.at, now),
    source: it.source,
    reporter: it.reporter ?? "Artportalen (SLU)",
    findCount: it.findCount,
    at: it.at,
  }));
  return {
    ok: true,
    appId: BERRIES_APP_ID,
    domain: "berries",
    rev: BERRIES_DEFAULT_REV,
    totalCount: totalReports,
    finds,
    observations: [],
    source: finds.length > 0 ? "d1-and-artportalen-berries" : "barradar-no-finds-yet",
  };
}

export async function buildBerriesNearbyActivity(env: Env, url: URL) {
  const now = Date.now();
  const unlocked = parseUnlockedBerryIds(url.searchParams.get("ents") || "");
  const { items, totalReports } = await collectBerriesFeed(env, false);

  const highlights = items.slice(0, 15).map((it) => {
    const info = BERRY_BY_ID.get(it.species);
    return {
      species: it.species,
      findCount: it.findCount,
      sources: it.sources,
      scope: "national",
      scopeLabel: it.region,
      region: it.region,
      reporter: it.reporter,
      habitatScore: 80,
      isUnlocked: unlocked.has(it.species),
      packId: info?.basket ?? null,
      summary: it.summary,
      timestamp: it.timestamp,
    };
  });

  const cutoff48h = now - 48 * 3600 * 1000;
  const feed48h = highlights.filter((_, idx) => (items[idx]?.at ?? 0) >= cutoff48h);

  return {
    hasRecentFinds: highlights.length > 0,
    totalRecentFinds: totalReports,
    radiusKm: 60,
    scope: "national",
    scopeLabel: highlights.length > 0 ? "Bärnotiser i Sverige" : "Inga bärfynd senaste 30 d",
    sources: ["user", "artportalen"],
    tierMode: "berries",
    ctaType: "none",
    highlights,
    feed48h,
  };
}

export async function handleBerriesSocialRoute(
  request: Request,
  env: Env,
  url: URL,
  p: string,
): Promise<Response | null> {
  if (!SOCIAL_PATHS.has(p)) return null;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...CORS_HEADERS } });
  }

  const bEnv = berriesEnv(env);

  if (request.method === "GET" && p === "/api/v1/berries/public-activity") {
    const force = url.searchParams.get("refresh") === "1";
    return jsonCors(await buildBerriesPublicActivity(env, force), 200, "public, max-age=120");
  }
  if (request.method === "GET" && p === "/api/v1/berries/finds") {
    const force = url.searchParams.get("refresh") === "1";
    return jsonCors(await buildBerriesFindsPayload(env, force), 200, "no-store");
  }
  if (request.method === "GET" && p === "/api/v1/berries/activity") {
    const nearbyActivity = await buildBerriesNearbyActivity(env, url);
    return jsonCors({ ok: true, appId: BERRIES_APP_ID, domain: "berries", nearbyActivity }, 200, "no-store");
  }
  if (request.method === "GET" && p === "/api/v1/berries/meta") {
    const nearbyActivity = await buildBerriesNearbyActivity(env, url);
    const bp = getBerryPricing();
    return jsonCors(
      {
        tileVersion: BERRIES_DEFAULT_REV,
        capped: false,
        trial: false,
        goldPeaks: 0,
        goldCells: 0,
        passId: bp.passId,
        passLabel: bp.passLabel,
        passPriceSek: bp.passPriceSek,
        passRegularPriceSek: bp.passRegularPriceSek,
        earlyBirdActive: bp.earlyBirdActive,
        nearbyActivity,
      },
      200,
      "no-store",
    );
  }
  if (request.method === "GET" && p === "/api/v1/berries/unlocked") {
    const berryState = await resolveBerryEntitlementState(request, bEnv);
    return jsonCors(
      {
        ok: true,
        appId: BERRIES_APP_ID,
        entitlements: berryState.entitlements,
        unlocked: [...berryState.unlocked],
        topSpots: berryState.topSpots,
      },
      200,
      "private, no-store",
    );
  }
  if (request.method === "GET" && p === "/api/v1/berries/bootstrap") {
    const berryState = await resolveBerryEntitlementState(request, bEnv);
    const unlockedSet = berryState.unlocked;
    const nearbyActivity = await buildBerriesNearbyActivity(env, url);
    const rainHistory: Record<string, unknown> = {};
    const sharedPrefix = r2Prefix(env);
    for (const d of ["14", "21", "28", "42"]) {
      rainHistory[d] = await getR2Json(env, `${sharedPrefix}/frames/rain/manifest-${d}d.json`, 5 * 60_000);
    }
    let lb: unknown = null;
    try {
      lb = await leaderboardData(bEnv, 30);
    } catch {
      lb = null;
    }
    return jsonCors(
      {
        api: "v1",
        appId: BERRIES_APP_ID,
        tileRev: BERRIES_DEFAULT_REV,
        serverTime: new Date().toISOString(),
        asOf: new Date().toISOString().slice(0, 10),
        meta: (() => {
          const bp = getBerryPricing();
          return {
            tileVersion: BERRIES_DEFAULT_REV,
            capped: false,
            trial: false,
            goldPeaks: 0,
            goldCells: 0,
            passId: bp.passId,
            passLabel: bp.passLabel,
            passPriceSek: bp.passPriceSek,
            passRegularPriceSek: bp.passRegularPriceSek,
            earlyBirdActive: bp.earlyBirdActive,
            nearbyActivity,
          };
        })(),
        rainSpans: [14, 21, 28, 42],
        shop: buildBerryShopPayload(),
        unlocked: {
          entitlements: berryState.entitlements,
          unlocked: [...unlockedSet],
          topSpots: berryState.topSpots,
        },
        leaderboard: lb,
        rainHistory,
        systemNotice: await getActiveSystemNotice(env, BERRIES_APP_ID),
      },
      200,
      "private, no-store",
    );
  }
  if (request.method === "POST" && p === "/api/v1/berries/report-signal") {
    const rawText = await request.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const sp = String(parsed?.species ?? "").trim().toLowerCase();
    if (!parsed || !BERRY_BY_ID.has(sp)) {
      return jsonCors(
        {
          ok: false,
          error: "invalid_berry_species",
          message: "Endast Bärradars 17 bärarter kan rapporteras i Bärradar.",
        },
        400,
      );
    }
    const reqCopy = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: rawText,
    });
    return withCors(await reportSignal(reqCopy, bEnv));
  }
  if ((request.method === "POST" || request.method === "DELETE") && p === "/api/v1/berries/signals/clear") {
    return withCors(await clearDeviceSignals(request, bEnv));
  }
  if (request.method === "GET" && p === "/api/v1/berries/leaderboard") {
    return withCors(await leaderboard(request, bEnv));
  }
  if (request.method === "GET" && p === "/api/v1/berries/leaderboard/score") {
    return withCors(await myScore(request, bEnv));
  }
  if (request.method === "GET" && p === "/api/v1/berries/profile/nicknames") {
    return withCors(await getTakenNicknames(request, bEnv));
  }
  if (request.method === "POST" && p === "/api/v1/berries/profile/nickname") {
    return withCors(await reserveNickname(request, bEnv));
  }
  if (request.method === "POST" && p === "/api/v1/berries/referral/register") {
    return withCors(await registerReferralCode(request, bEnv));
  }
  if (request.method === "POST" && p === "/api/v1/berries/referral/claim") {
    return withCors(await claimReferral(request, bEnv));
  }
  if (request.method === "GET" && p === "/api/v1/berries/referral/status") {
    return withCors(await referralStatus(request, bEnv));
  }
  if (request.method === "POST" && p === "/api/v1/berries/referral/redeem") {
    return withCors(await redeemReferralReward(request, bEnv, BERRY_REWARD_ALLOWED));
  }
  if ((request.method === "DELETE" || request.method === "POST") && p === "/api/v1/berries/privacy/delete") {
    return withCors(await deleteDevice(request, bEnv));
  }
  if (request.method === "POST" && p === "/api/v1/berries/verify-receipt") {
    return withCors(await handleVerifyReceipt(request, bEnv, SECURITY_HEADERS));
  }

  return null;
}

export function handleBarInviteHtml(url: URL): Response {
  const ref = (url.searchParams.get("ref") || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const deepLink = ref ? `barradar://bjud-in?ref=${encodeURIComponent(ref)}` : "barradar://bjud-in";
  const shareUrl = ref
    ? `https://naturradar.se/bar/bjud-in?ref=${encodeURIComponent(ref)}`
    : "https://naturradar.se/bar/bjud-in";
  const html = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bärradar – Inbjudan</title><meta property="og:type" content="website"><meta property="og:site_name" content="Naturradar"><meta property="og:title" content="Inbjudan till Bärradar"><meta property="og:description" content="Du har blivit inbjuden till Sveriges bärkarta med 17 vilda bärarter och svenska geodata."><meta property="og:url" content="${shareUrl}"><meta name="twitter:card" content="summary_large_image"><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#171B2E;color:#FFFDF8;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}.card{max-width:420px;width:100%;background:#202744;border:1px solid rgba(223,148,56,.42);border-radius:18px;padding:24px;text-align:center}.badge{display:inline-block;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#DF9438;font-weight:700;margin-bottom:8px}h1{margin:0 0 8px;font-size:24px}p{color:#DCE0EC;font-size:15px;line-height:1.45}.code{display:inline-block;margin:12px 0 18px;padding:8px 14px;border-radius:10px;background:rgba(223,148,56,.18);color:#F7DA96;font-weight:700;letter-spacing:1px}a.btn{display:block;text-decoration:none;padding:13px 16px;border-radius:12px;font-weight:700;margin-top:10px}.primary{background:#C43E52;color:#FFFDF8}.secondary{background:rgba(255,255,255,.12);color:#FFFDF8}</style></head><body><div class="card"><div class="badge">Bärradar · Naturradar</div><h1>Inbjudan till Bärradar</h1><p>Du har blivit inbjuden till Sveriges bärkarta med 17 vilda bärarter och riktiga skogs-, mark- och väderdata.</p>${ref ? `<div class="code">${ref}</div>` : ""}<a class="btn primary" href="https://apps.apple.com/se/app/barradar/id6850561445">1. Ladda ner Bärradar på App Store</a><a class="btn secondary" href="${deepLink}">2. Aktivera inbjudan i Bärradar</a></div></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

// === Tidsavklingande fynd-boost för Bärradar Live-läge (samma princip som smhi.ts) ===
const BERRY_ART_FULL_DAYS = 4;
const BERRY_ART_DECAY_DAYS = 21;
const BERRY_USER_FULL_DAYS = 3;
const BERRY_USER_DECAY_DAYS = 14;
const BERRY_ART_BOOST_CAP = 0.14;
const BERRY_USER_BOOST_CAP = 0.10;
const BERRY_COMBINED_OBS_CAP = 0.18;
const BERRY_OBS_SIGMA_KM = 55;
const BERRY_OBS_MAX_KM = 140;

export interface BerryObsIndex {
  art: Array<{ species: string; lat: number; lon: number; at: number }>;
  user: Array<{ species: string; lat: number; lon: number; at: number }>;
  total: number;
}

export async function loadBerryObsIndex(env: Env, speciesList: string[]): Promise<BerryObsIndex> {
  const spSet = new Set(speciesList.map((s) => s.toLowerCase()));
  const [userRows, artRows] = await Promise.all([
    loadRecentBerrySignals(env, 120),
    loadBerryArtRecords(env, false),
  ]);
  const art = artRows
    .filter((r) => spSet.size === 0 || spSet.has(r.species))
    .map((r) => ({ species: r.species, lat: r.lat, lon: r.lon, at: r.at }));
  const user = userRows
    .filter((r) => spSet.size === 0 || spSet.has(String(r.species).toLowerCase()))
    .map((r) => ({ species: String(r.species).toLowerCase(), lat: r.grid_lat, lon: r.grid_lon, at: r.at }));
  return { art, user, total: art.length + user.length };
}

export function computeBerryObsBoost(
  obs: BerryObsIndex | null,
  species: string,
  lat: number,
  lon: number,
  asOfMs: number,
): number {
  if (!obs || obs.total === 0) return 0;
  const sp = species.toLowerCase();
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const inv2Sig2 = 1 / (2 * BERRY_OBS_SIGMA_KM * BERRY_OBS_SIGMA_KM);

  let artWeightSum = 0;
  for (const r of obs.art) {
    if (r.species !== sp) continue;
    const ageDays = (asOfMs - r.at) / DAY_MS;
    if (ageDays < -1 || ageDays >= BERRY_ART_DECAY_DAYS) continue;
    const dKm = Math.hypot((r.lat - lat) * 111.32, (r.lon - lon) * 111.32 * cosLat);
    if (dKm > BERRY_OBS_MAX_KM) continue;
    const timeW = ageDays <= BERRY_ART_FULL_DAYS
      ? 1
      : Math.max(0, 1 - (ageDays - BERRY_ART_FULL_DAYS) / (BERRY_ART_DECAY_DAYS - BERRY_ART_FULL_DAYS));
    const spaceW = Math.exp(-(dKm * dKm) * inv2Sig2);
    artWeightSum += timeW * spaceW;
  }

  let userWeightSum = 0;
  for (const r of obs.user) {
    if (r.species !== sp) continue;
    const ageDays = (asOfMs - r.at) / DAY_MS;
    if (ageDays < -1 || ageDays >= BERRY_USER_DECAY_DAYS) continue;
    const dKm = Math.hypot((r.lat - lat) * 111.32, (r.lon - lon) * 111.32 * cosLat);
    if (dKm > BERRY_OBS_MAX_KM) continue;
    const timeW = ageDays <= BERRY_USER_FULL_DAYS
      ? 1
      : Math.max(0, 1 - (ageDays - BERRY_USER_FULL_DAYS) / (BERRY_USER_DECAY_DAYS - BERRY_USER_FULL_DAYS));
    const spaceW = Math.exp(-(dKm * dKm) * inv2Sig2);
    userWeightSum += timeW * spaceW;
  }

  const artBoost = artWeightSum > 0 ? BERRY_ART_BOOST_CAP * (1 - Math.exp(-0.95 * artWeightSum)) : 0;
  const userBoost = userWeightSum > 0 ? BERRY_USER_BOOST_CAP * (1 - Math.exp(-0.85 * userWeightSum)) : 0;
  return Math.min(BERRY_COMBINED_OBS_CAP, artBoost + userBoost);
}
