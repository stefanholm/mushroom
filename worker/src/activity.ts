// Skogsnotiser (nearbyActivity & public-activity) i Cloudflare Workern:
// - Endast svensk region (aldrig avstånd i km eller koordinater)
// - Tydligt separerade poster för Användare (med SvampNick) och Artportalen (SLU)
// - Senaste 30 notiserna i kronologisk ordning
import { getR2Json, r2Prefix } from "./r2.js";
import { archiveObservations } from "./d1.js";
import { loadLiveWeatherCells, sampleLiveWeather } from "./smhi.js";
import type { Env } from "./cf-types.js";

const GBIF_OCC_URL = "https://api.gbif.org/v1/occurrence/search";
const ARTPORTALEN_DATASET = "38b4c89f-584c-41bb-bd8f-cd1def33e92f";
const ARTPORTALEN_CACHE_TTL_MS = 6 * 3600_000;
const ARTPORTALEN_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
const MAX_FEED_ITEMS = 30;

export interface ActivityCatalogSpecies {
  id: string;
  label: string;
  pack: string | null;
}

export interface ActivityCatalog {
  species: ActivityCatalogSpecies[];
}

interface ArtportalenRecord {
  species: string;
  lat: number;
  lon: number;
  at: number;
  locality?: string;
  gbifKey?: string;
  scientificName?: string;
  coordUncertaintyM?: number;
  municipality?: string;
  county?: string;
}

interface ArtportalenCacheFile {
  updatedAt: number;
  windowDays: number;
  records: ArtportalenRecord[];
}

interface D1SignalRow {
  device: string;
  alias: string;
  species: string;
  grid_lat: number;
  grid_lon: number;
  score: number;
  kind: string;
  at: number;
}

const SCIENTIFIC_TO_SPECIES: Record<string, string> = {
  "cantharellus cibarius": "kantarell",
  "craterellus tubaeformis": "trattkantarell",
  "cantharellus tubaeformis": "trattkantarell",
  "boletus edulis": "karljohan",
  "craterellus cornucopioides": "svart-trumpetsvamp",
  "tricholoma matsutake": "jattemusseron",
  "macrolepiota procera": "stolt-fjallskivling",
  "craterellus lutescens": "rodgul-trumpetsvamp",
  "cantharellus lutescens": "rodgul-trumpetsvamp",
  "hydnum repandum": "blek-taggsvamp",
  "calocybe gambosa": "varmusseron",
  "imleria badia": "brunsopp",
  "boletus badius": "brunsopp",
  "suillus variegatus": "sandsopp",
  "suillus luteus": "smorsopp",
  "sparassis crispa": "blomkalssvamp",
  "albatrellus ovinus": "farticka",
  "hydnum rufescens": "rodgul-taggsvamp",
  "hygrophorus hypothejus": "frostvaxing",
  "leccinum leucopodium": "aspsopp",
  "leccinum albostipitatum": "aspsopp",
  "leccinum aurantiacum": "aspsopp",
  "leccinum versipelle": "tegelsopp",
  "cantharellus pallens": "blek-kantarell",
  "craterellus undulatus": "kruskantarell",
  "lactifluus volemus": "mandelriska",
  "lactarius volemus": "mandelriska",
  "lactarius deliciosus": "tallblodriska",
  "lactarius deterrimus": "granblodriska",
  "suillus granulatus": "grynsopp",
  "boletus pinophilus": "rodbrun-stensopp",
  "leccinum vulpinum": "tallskrubb",
  "leccinum scabrum": "bjorksopp",
  "lactarius fennoscandicus": "zonerad-granblodriska",
  "laetiporus sulphureus": "svavelticka",
  "pleurotus ostreatus": "ostronmussling",
  "auricularia auricula-judae": "judasora",
  "boletus reticulatus": "finluden-stensopp",
  "neoboletus praestigiator": "blodsopp",
  "neoboletus luridiformis": "blodsopp",
  "suillus grevillei": "larksopp",
  "grifola frondosa": "korallticka",
  "coprinus comatus": "fjallig-blacksvamp",
  "calvatia gigantea": "jatteroksvamp",
  "morchella elata": "toppmurkla",
  "morchella esculenta": "rund-toppmurkla",
  "russula xerampelina": "sillkremla",
  "russula vesca": "mandelkremla",
  "russula aeruginea": "gronkremla",
  "hypholoma capnoides": "rokslojskivling",
  "hygrophorus camarophyllus": "sotvaxing",
  "flammulina velutipes": "vinterskivling",
  "cortinarius caperatus": "rimskivling",
  "tuber aestivum": "sommartryffel",
  "lepista nuda": "blamusseron",
  "collybia nuda": "blamusseron",
  "agaricus arvensis": "snobolischampinjon",
  "gomphidius glutinosus": "citronslemskivling",
  "tricholoma portentosum": "streckmusseron",
  "xerocomus subtomentosus": "gulsopp",
  "gyroporus cyanescens": "blasopp",
  "albatrellus confluens": "brodticka",
  "pleurotus pulmonarius": "blek-ostronmussling",
};

const TARGET_SCIENTIFIC_NAMES: string[] = Object.keys(SCIENTIFIC_TO_SPECIES).map(
  (k) => k.charAt(0).toUpperCase() + k.slice(1),
);

function artCacheKey(env: Env): string {
  return `${r2Prefix(env)}/activity/artportalen-recent.json`;
}

function normalizeSpeciesId(id: string): string {
  return id === "goliatmusseron" ? "jattemusseron" : id;
}

function mapGbifScientificName(raw?: string): string | null {
  if (!raw) return null;
  const parts = raw.trim().toLowerCase().split(/\s+/);
  if (parts.length < 2) return null;
  return SCIENTIFIC_TO_SPECIES[`${parts[0]} ${parts[1]}`] ?? null;
}

export function swedishRegionName(lat: number, lon: number): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "Sverige";
  if (lat < 56.42) return "Skåne";
  if (lat >= 56.95 && lat <= 57.95 && lon >= 18.1 && lon <= 19.35) return "Gotland";
  if (lat >= 56.18 && lat <= 57.4 && lon >= 16.3 && lon <= 17.2) return "Öland";
  if (lat < 57.55 && lon < 13.35) return "Halland";
  if (lat < 57.85 && lon >= 13.35 && lon < 16.35) return "Småland & Blekinge";
  if (lat < 59.1 && lon < 14.35) return "Västra Götaland";
  if (lat < 58.9 && lon >= 14.35) return "Östergötland & Östra Götaland";
  if (lat < 60.35 && lon < 14.6) return "Värmland";
  if (lat < 60.45 && lon >= 14.6) return "Mälardalen & Stockholm";
  if (lat < 61.95 && lon < 15.8) return "Dalarna";
  if (lat < 62.1 && lon >= 15.8) return "Gävleborg";
  if (lat < 63.75 && lon < 15.5) return "Jämtland & Härjedalen";
  if (lat < 63.8 && lon >= 15.5) return "Västernorrland";
  if (lat < 65.4) return "Västerbotten";
  return "Norrbotten";
}

function cleanReporterName(raw?: string | null): string {
  const s = String(raw ?? "").split(/[\r\n\t<>]+/).join(" ").trim();
  if (
    !s ||
    /^svamp-[a-z0-9]+$/i.test(s) ||
    s.toLowerCase() === "anon-ios" ||
    s.toLowerCase() === "anonym" ||
    s.toLowerCase() === "anonym medlem"
  ) {
    return "Anonym medlem";
  }
  return s.slice(0, 32);
}

function formatAgeLabel(latestMs: number, nowMs: number): string {
  const ageH = Math.max(0, (nowMs - latestMs) / 3_600_000);
  if (ageH < 2) return "nyss";
  if (ageH < 24) return "idag";
  if (ageH < 48) return "igår";
  const days = Math.max(2, Math.round(ageH / 24));
  return `${days} d sedan`;
}

async function fetchGbifBatch(
  sciNames: string[],
  fromIso: string,
  toIso: string,
  timeoutMs = 6000,
): Promise<ArtportalenRecord[]> {
  const params = new URLSearchParams({
    datasetKey: ARTPORTALEN_DATASET,
    country: "SE",
    hasCoordinate: "true",
    eventDate: `${fromIso},${toIso}`,
    limit: "300",
  });
  for (const name of sciNames) params.append("scientificName", name);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${GBIF_OCC_URL}?${params.toString()}`, {
      headers: { "User-Agent": "Svampradar/1.0 (https://naturradar.se)" },
      signal: ctrl.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: {
        key?: number;
        species?: string;
        scientificName?: string;
        decimalLatitude?: number;
        decimalLongitude?: number;
        coordinateUncertaintyInMeters?: number;
        eventDate?: string;
        locality?: string;
        municipality?: string;
        stateProvince?: string;
      }[];
    };
    const out: ArtportalenRecord[] = [];
    for (const r of data.results ?? []) {
      const sp = mapGbifScientificName(r.species) ?? mapGbifScientificName(r.scientificName);
      if (!sp) continue;
      if (typeof r.decimalLatitude !== "number" || typeof r.decimalLongitude !== "number") continue;
      const at = r.eventDate ? Date.parse(r.eventDate) : NaN;
      if (!Number.isFinite(at)) continue;
      const loc = r.locality || r.municipality || r.stateProvince;
      const unc = typeof r.coordinateUncertaintyInMeters === "number" && Number.isFinite(r.coordinateUncertaintyInMeters)
        ? Math.round(r.coordinateUncertaintyInMeters)
        : undefined;
      out.push({
        species: sp,
        lat: Math.round(r.decimalLatitude * 100000) / 100000,
        lon: Math.round(r.decimalLongitude * 100000) / 100000,
        at,
        locality: loc ? String(loc).slice(0, 80) : undefined,
        gbifKey: r.key !== undefined ? String(r.key) : undefined,
        scientificName: (r.species || r.scientificName || "").slice(0, 80) || undefined,
        coordUncertaintyM: unc,
        municipality: r.municipality ? String(r.municipality).slice(0, 60) : undefined,
        county: r.stateProvince ? String(r.stateProvince).slice(0, 60) : undefined,
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function syncArtportalenRecent(env: Env): Promise<{ ok: boolean; count: number; updatedAt: number }> {
  const now = Date.now();
  const toIso = new Date(now).toISOString().slice(0, 10);
  const from30 = new Date(now - ARTPORTALEN_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);
  const from60 = new Date(now - 60 * DAY_MS).toISOString().slice(0, 10);

  const chunks: string[][] = [];
  for (let i = 0; i < TARGET_SCIENTIFIC_NAMES.length; i += 22) {
    chunks.push(TARGET_SCIENTIFIC_NAMES.slice(i, i + 22));
  }

  let fetched = (await Promise.all(chunks.map((c) => fetchGbifBatch(c, from30, toIso)))).flat();
  if (fetched.length < 15) {
    const older = (await Promise.all(chunks.map((c) => fetchGbifBatch(c, from60, toIso)))).flat();
    fetched = [...fetched, ...older];
  }

  const dedup = new Map<string, ArtportalenRecord>();
  for (const r of fetched) {
    const key = r.gbifKey
      ? `gbif:${r.gbifKey}`
      : `${r.species}|${r.lat.toFixed(4)}|${r.lon.toFixed(4)}|${new Date(r.at).toISOString().slice(0, 10)}`;
    const prev = dedup.get(key);
    if (!prev || r.at > prev.at) dedup.set(key, r);
  }

  const records = [...dedup.values()].sort((a, b) => b.at - a.at).slice(0, 600);
  const payload: ArtportalenCacheFile = {
    updatedAt: now,
    windowDays: ARTPORTALEN_WINDOW_DAYS,
    records,
  };

  try {
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    await env.TILES.put(artCacheKey(env), bytes.buffer as ArrayBuffer, {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=1800" },
    });
  } catch {
    // ignore R2 write error in dev
  }

  // Arkivera exakta Artportalen-fynd + vädersnapshot permanent i D1 för nästa säsongs kalibrering
  try {
    const cells = await loadLiveWeatherCells(env);
    await archiveObservations(
      env,
      records.map((r) => {
        const wx = sampleLiveWeather(cells, r.lat, r.lon);
        const dayKey = new Date(r.at).toISOString().slice(0, 10);
        return {
          source: "artportalen" as const,
          extKey: r.gbifKey ? `gbif:${r.gbifKey}` : `ap:${r.species}:${r.lat.toFixed(5)}:${r.lon.toFixed(5)}:${dayKey}`,
          species: r.species,
          scientificName: r.scientificName ?? null,
          lat: r.lat,
          lon: r.lon,
          coordUncertaintyM: r.coordUncertaintyM ?? null,
          observedAt: r.at,
          locality: r.locality ?? null,
          municipality: r.municipality ?? null,
          county: r.county ?? null,
          kind: "artportalen",
          rain14: wx?.rain14 ?? null,
          rain28: wx?.rain28 ?? null,
          rain42: wx?.rain42 ?? null,
          tempMean7d: wx?.tempMean7d ?? null,
          tempMin3d: wx?.tempMin3d ?? null,
          thawFrac14d: wx?.thawFrac14d ?? null,
        };
      }),
    );
  } catch {
    // arkivering får aldrig blockera R2-synk
  }
  return { ok: true, count: records.length, updatedAt: now };
}

async function loadArtportalenRecords(env: Env, allowLiveFetch: boolean): Promise<ArtportalenRecord[]> {
  const cached = (await getR2Json(env, artCacheKey(env), 10 * 60_000, 60_000)) as ArtportalenCacheFile | null;
  const now = Date.now();
  if (cached && Array.isArray(cached.records)) {
    const fresh = now - (cached.updatedAt ?? 0) < ARTPORTALEN_CACHE_TTL_MS;
    if (fresh || !allowLiveFetch) {
      return cached.records.filter((r) => now - r.at <= 65 * DAY_MS);
    }
  }
  if (!allowLiveFetch) return cached?.records ?? [];
  await syncArtportalenRecent(env);
  const reloaded = (await getR2Json(env, artCacheKey(env), 5_000, 5_000)) as ArtportalenCacheFile | null;
  return (reloaded?.records ?? cached?.records ?? []).filter((r) => now - r.at <= 65 * DAY_MS);
}

interface AggregatedFeedItem {
  species: string;
  label: string;
  findCount: number;
  sources: ("mine" | "member" | "artportalen")[];
  scope: string;
  scopeLabel: string;
  region: string;
  reporter: string | null;
  habitatScore: number | null;
  isUnlocked: boolean;
  packId: string | null;
  summary: string;
  timestamp: string;
  _latest: number;
}

async function collectAggregatedFeed(
  env: Env,
  cat: ActivityCatalog,
  unlocked: Set<string>,
  reqDevice: string,
  userLat: number,
  userLon: number,
  allowLiveFetch: boolean,
): Promise<{
  items: AggregatedFeedItem[];
  totalReports: number;
  memberCount: number;
  artportalenCount: number;
}> {
  const now = Date.now();
  const appId = env.APP_ID ?? "svampradar";
  const cutoff60 = now - 60 * DAY_MS;

  const [d1Res, artRecords] = await Promise.all([
    env.DB.prepare(
      "SELECT device, alias, species, grid_lat, grid_lon, score, kind, at FROM signals WHERE app_id = ? AND kind != 'nothing' AND at >= ? ORDER BY at DESC LIMIT 500",
    )
      .bind(appId, cutoff60)
      .all<D1SignalRow>()
      .catch(() => ({ results: [] as D1SignalRow[] })),
    loadArtportalenRecords(env, allowLiveFetch),
  ]);

  const catById = new Map(cat.species.map((s) => [s.id, s]));
  const groups = new Map<
    string,
    {
      species: string;
      source: "mine" | "member" | "artportalen";
      region: string;
      reporter: string | null;
      count: number;
      latest: number;
    }
  >();

  let memberCount = 0;
  let artportalenCount = 0;

  // 1. Medlems- & egna fynd (grupperas per art + region + användare + dag så inget röjer exakt plats)
  for (const r of d1Res?.results ?? []) {
    const sp = normalizeSpeciesId(r.species);
    if (!catById.has(sp)) continue;
    memberCount++;
    const isMine = reqDevice.length > 0 && r.device === reqDevice;
    const source: "mine" | "member" = isMine ? "mine" : "member";
    const lat = Number.isFinite(r.grid_lat) ? r.grid_lat : userLat;
    const lon = Number.isFinite(r.grid_lon) ? r.grid_lon : userLon;
    const region = swedishRegionName(lat, lon);
    const reporter = cleanReporterName(r.alias);
    const dayKey = new Date(r.at).toISOString().slice(0, 10);
    const key = `${source}|${sp}|${region}|${reporter}|${dayKey}`;
    const g = groups.get(key) ?? { species: sp, source, region, reporter, count: 0, latest: 0 };
    g.count++;
    if (r.at > g.latest) g.latest = r.at;
    groups.set(key, g);
  }

  // 2. Artportalen-rapporter (separata rader, grupperade per art + region)
  for (const a of artRecords) {
    const sp = normalizeSpeciesId(a.species);
    if (!catById.has(sp)) continue;
    artportalenCount++;
    const region = swedishRegionName(a.lat, a.lon);
    const key = `artportalen|${sp}|${region}`;
    const g = groups.get(key) ?? { species: sp, source: "artportalen", region, reporter: null, count: 0, latest: 0 };
    g.count++;
    if (a.at > g.latest) g.latest = a.at;
    groups.set(key, g);
  }

  const items: AggregatedFeedItem[] = [...groups.values()].map((g) => {
    const meta = catById.get(g.species);
    const ageLabel = formatAgeLabel(g.latest, now);
    const summary =
      g.source === "artportalen"
        ? `${g.count === 1 ? "1 rapport" : `${g.count} rapporter`} • ${ageLabel}`
        : `${g.count === 1 ? "1 fynd" : `${g.count} fynd`} • ${ageLabel}`;
    return {
      species: g.species,
      label: meta?.label ?? g.species,
      findCount: g.count,
      sources: [g.source],
      scope: "region",
      scopeLabel: g.region,
      region: g.region,
      reporter: g.reporter,
      habitatScore: null,
      isUnlocked: unlocked.has(g.species),
      packId: meta?.pack ?? null,
      summary,
      timestamp: new Date(g.latest).toISOString(),
      _latest: g.latest,
    };
  });

  // Strikt kronologisk ordning: färskaste notiserna överst, senaste 30
  items.sort((a, b) => b._latest - a._latest || b.findCount - a.findCount);

  return {
    items: items.slice(0, MAX_FEED_ITEMS),
    totalReports: memberCount + artportalenCount,
    memberCount,
    artportalenCount,
  };
}

export async function buildNearbyActivity(
  env: Env,
  url: URL,
  cat: ActivityCatalog,
  unlocked: Set<string>,
  tierMode: "annual" | "trial" | "free",
  userLat: number,
  userLon: number,
  opts: { allowLiveFetch?: boolean; forceRefresh?: boolean } = {},
): Promise<Record<string, unknown>> {
  if (opts.forceRefresh) {
    await syncArtportalenRecent(env);
  }
  const reqDevice = (url.searchParams.get("device") ?? "").trim();
  const { items, totalReports, memberCount, artportalenCount } = await collectAggregatedFeed(
    env,
    cat,
    unlocked,
    reqDevice,
    userLat,
    userLon,
    opts.allowLiveFetch ?? false,
  );

  const userRegion = swedishRegionName(userLat, userLon);
  const canSeeDetails = tierMode === "annual" || tierMode === "trial";
  const cleanItems = items.map(({ _latest: _l, label: _lb, ...rest }) => rest);

  const sources: string[] = [];
  if (memberCount > 0) sources.push("member");
  if (artportalenCount > 0) sources.push("artportalen");

  return {
    hasRecentFinds: totalReports > 0,
    totalRecentFinds: totalReports,
    radiusKm: null,
    scope: "region",
    scopeLabel: userRegion,
    sources,
    tierMode,
    ctaType: canSeeDetails ? "none" : "annual_pass",
    highlights: canSeeDetails ? cleanItems.slice(0, 8) : [],
    feed48h: canSeeDetails ? cleanItems : [],
  };
}

export async function buildPublicActivityFeed(
  env: Env,
  cat: ActivityCatalog,
  forceRefresh = false,
): Promise<Record<string, unknown>> {
  if (forceRefresh) {
    await syncArtportalenRecent(env);
  }
  const { items, totalReports, memberCount, artportalenCount } = await collectAggregatedFeed(
    env,
    cat,
    new Set<string>(),
    "",
    59.33,
    18.07,
    true,
  );

  const regionCounts = new Map<string, number>();
  const speciesCounts = new Map<string, { species: string; label: string; count: number; sources: Set<string> }>();
  for (const it of items) {
    regionCounts.set(it.region, (regionCounts.get(it.region) ?? 0) + it.findCount);
    const sp = speciesCounts.get(it.species) ?? { species: it.species, label: it.label, count: 0, sources: new Set<string>() };
    sp.count += it.findCount;
    for (const s of it.sources) sp.sources.add(s === "mine" ? "member" : s);
    speciesCounts.set(it.species, sp);
  }

  return {
    updatedAt: new Date().toISOString(),
    totalReports,
    memberCount,
    artportalenCount,
    regions: [...regionCounts.entries()]
      .map(([region, count]) => ({ region, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10),
    topSpecies: [...speciesCounts.values()]
      .map((s) => ({ species: s.species, label: s.label, count: s.count, sources: [...s.sources] }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10),
    items: items.map(({ _latest: _l, isUnlocked: _u, packId: _p, habitatScore: _h, ...pub }) => ({
      ...pub,
      source: pub.sources[0] === "artportalen" ? "artportalen" : "member",
    })),
  };
}
