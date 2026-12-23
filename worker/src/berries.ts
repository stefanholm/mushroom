// Icke-brytande domänmodul för Bärradar (/api/v1/berries/*).
// Rör aldrig Svampradars live-endpoints eller domains/fungi/r17.
import type { Env } from "./cf-types.js";
import { getR2, r2DomainPrefix, r2Response, SECURITY_HEADERS } from "./r2.js";
import { loadLiveContext } from "./smhi.js";
import { computeBerryLiveFactor } from "./berries-weather.js";
import { loadBerryObsIndex, computeBerryObsBoost } from "./berries-social.js";

export const BERRIES_APP_ID = "barradar";
export const BERRIES_DEFAULT_REV = "r3";

export interface BerryCatalogEntry {
  id: string;
  swedishName: string;
  latinName: string;
  basket: string;
  tier: "free" | "basket" | "premium";
  usage: "rawEdible" | "cookingRequired" | "frostOrCook";
  season: string;
  pinAsset: string;
}

export const BERRY_CATALOG_FALLBACK: BerryCatalogEntry[] = [
  // Gratis startkorg (3)
  { id: "blabar", swedishName: "Blåbär", latinName: "Vaccinium myrtillus", basket: "gratis-startkorg", tier: "free", usage: "rawEdible", season: "Juli–sept", pinAsset: "pin-blabar" },
  { id: "nypon", swedishName: "Nypon", latinName: "Rosa spp.", basket: "gratis-startkorg", tier: "free", usage: "cookingRequired", season: "Sept–nov", pinAsset: "pin-nypon" },
  { id: "krakbar", swedishName: "Kråkbär", latinName: "Empetrum nigrum", basket: "gratis-startkorg", tier: "free", usage: "rawEdible", season: "Aug–okt", pinAsset: "pin-krakbar" },
  // Skogens klassiker (3)
  { id: "lingon", swedishName: "Lingon", latinName: "Vaccinium vitis-idaea", basket: "skogens-klassiker", tier: "basket", usage: "rawEdible", season: "Aug–okt", pinAsset: "pin-lingon" },
  { id: "hallon", swedishName: "Hallon", latinName: "Rubus idaeus", basket: "skogens-klassiker", tier: "basket", usage: "rawEdible", season: "Juli–aug", pinAsset: "pin-hallon" },
  { id: "smultron", swedishName: "Smultron", latinName: "Fragaria vesca", basket: "skogens-klassiker", tier: "basket", usage: "rawEdible", season: "Juni–juli", pinAsset: "pin-smultron" },
  // Myr & nordiskt guld (4)
  { id: "hjortron", swedishName: "Hjortron", latinName: "Rubus chamaemorus", basket: "myr-nordiskt-guld", tier: "premium", usage: "rawEdible", season: "Juli–aug", pinAsset: "pin-hjortron" },
  { id: "akerbar", swedishName: "Åkerbär", latinName: "Rubus arcticus", basket: "myr-nordiskt-guld", tier: "premium", usage: "rawEdible", season: "Juli–aug", pinAsset: "pin-akerbar" },
  { id: "tranbar", swedishName: "Tranbär", latinName: "Vaccinium oxycoccos", basket: "myr-nordiskt-guld", tier: "basket", usage: "cookingRequired", season: "Sept–okt", pinAsset: "pin-tranbar" },
  { id: "odon", swedishName: "Odon", latinName: "Vaccinium uliginosum", basket: "myr-nordiskt-guld", tier: "basket", usage: "cookingRequired", season: "Juli–sept", pinAsset: "pin-odon" },
  // Kust & södra snår (4)
  { id: "bjornbar", swedishName: "Björnbär", latinName: "Rubus fruticosus", basket: "kust-sodra-snar", tier: "basket", usage: "rawEdible", season: "Juli–sept", pinAsset: "pin-bjornbar" },
  { id: "blahallon", swedishName: "Blåhallon", latinName: "Rubus caesius", basket: "kust-sodra-snar", tier: "basket", usage: "rawEdible", season: "Juli–sept", pinAsset: "pin-blahallon" },
  { id: "havtorn", swedishName: "Havtorn", latinName: "Hippophae rhamnoides", basket: "kust-sodra-snar", tier: "basket", usage: "cookingRequired", season: "Sept–okt", pinAsset: "pin-havtorn" },
  { id: "fladerbar", swedishName: "Fläderbär", latinName: "Sambucus nigra", basket: "kust-sodra-snar", tier: "basket", usage: "cookingRequired", season: "Aug–sept", pinAsset: "pin-fladerbar" },
  // Bryn, backe & höstskörd (3)
  { id: "slanbar", swedishName: "Slånbär", latinName: "Prunus spinosa", basket: "bryn-backe-hostskord", tier: "basket", usage: "frostOrCook", season: "Okt–nov", pinAsset: "pin-slanbar" },
  { id: "ronnbar", swedishName: "Rönnbär", latinName: "Sorbus aucuparia", basket: "bryn-backe-hostskord", tier: "basket", usage: "frostOrCook", season: "Aug–okt", pinAsset: "pin-ronnbar" },
  { id: "stenbar", swedishName: "Stenbär", latinName: "Rubus saxatilis", basket: "bryn-backe-hostskord", tier: "basket", usage: "rawEdible", season: "Juli–aug", pinAsset: "pin-stenbar" },
];

export function getBerryPricing(now: Date = new Date()) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value ?? now.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === "month")?.value ?? (now.getUTCMonth() + 1));
  const earlyBirdActive = month === 12 || month <= 5;
  const passYear = month === 12 ? Math.max(year + 1, 2027) : Math.max(year, 2027);
  const passPriceSek = earlyBirdActive ? 139 : 179;
  const passRegularPriceSek = 179;
  const allPriceSek = earlyBirdActive ? 199 : 249;
  const allRegularPriceSek = 249;
  const passLabel = year <= 2026
    ? "Årskort Pro 2027 (inkl. dec 2026)"
    : `Årskort Pro ${passYear}`;
  return {
    year,
    month,
    passYear,
    passId: "barradar.arskort.2027",
    passLabel,
    earlyBirdActive,
    earlyBirdEnds: "31 maj",
    regularFrom: "1 juni",
    singleSpeciesPriceSek: 39,
    passPriceSek,
    passRegularPriceSek,
    allPriceSek,
    allRegularPriceSek,
  };
}

export function buildBerryShopPayload(now: Date = new Date()) {
  const pr = getBerryPricing(now);
  return {
    appId: BERRIES_APP_ID,
    domain: "berries",
    freeSpecies: ["blabar", "nypon", "krakbar"],
    singleSpeciesPriceSek: pr.singleSpeciesPriceSek,
    earlyBirdActive: pr.earlyBirdActive,
    earlyBirdEnds: pr.earlyBirdEnds,
    regularFrom: pr.regularFrom,
    products: [
      { id: "barradar.arskort.2027", label: pr.passLabel, priceSek: pr.passPriceSek, regularPriceSek: pr.passRegularPriceSek, kind: "annual_pass", species: [] },
      { id: "barradar.alla_arter", label: "Alla 17 bärarter", priceSek: pr.allPriceSek, regularPriceSek: pr.allRegularPriceSek, kind: "all", species: BERRY_CATALOG_FALLBACK.map((s) => s.id) },
      { id: "barradar.korg.skogens_klassiker", label: "Skogens klassiker", priceSek: 79, kind: "basket", species: ["lingon", "hallon", "smultron"] },
      { id: "barradar.korg.myr_nordiskt_guld", label: "Myr & nordiskt guld", priceSek: 99, kind: "premium_basket", species: ["hjortron", "akerbar", "tranbar", "odon"] },
      { id: "barradar.korg.kust_sodra_snar", label: "Kust & södra snår", priceSek: 89, kind: "basket", species: ["bjornbar", "blahallon", "havtorn", "fladerbar"] },
      { id: "barradar.korg.bryn_backe_hostskord", label: "Bryn, backe & höstskörd", priceSek: 69, kind: "basket", species: ["slanbar", "ronnbar", "stenbar"] },
      { id: "barradar.enskild_art", label: "Enskild bärart", priceSek: 39, kind: "single_species", species: [] },
    ],
  };
}

export const BERRY_SHOP_FALLBACK = buildBerryShopPayload();

function jsonRes(body: unknown, cacheControl = "public, max-age=300", status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "Cache-Control": cacheControl,
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export async function handleBerriesRoute(request: Request, env: Env, p: string): Promise<Response | null> {
  if (!p.startsWith("/api/v1/berries/")) return null;
  const prefix = r2DomainPrefix(env, "berries", BERRIES_DEFAULT_REV);

  if (p === "/api/v1/berries/manifest") {
    const o = await getR2(env, `${prefix}/manifest.json`);
    if (o) return r2Response(o, 200);
    return jsonRes({
      api: "v1",
      appId: BERRIES_APP_ID,
      domain: "berries",
      tileRev: BERRIES_DEFAULT_REV,
      r2Prefix: prefix,
      speciesCount: BERRY_CATALOG_FALLBACK.length,
      freeSpecies: BERRY_SHOP_FALLBACK.freeSpecies,
      generatedAt: new Date().toISOString(),
      bounds: [10.5, 55.2, 24.3, 69.1],
    });
  }

  if (p === "/api/v1/berries/catalog") {
    const o = await getR2(env, `${prefix}/catalog.json`);
    if (o) return r2Response(o, 200);
    return jsonRes({
      appId: BERRIES_APP_ID,
      domain: "berries",
      rev: BERRIES_DEFAULT_REV,
      source: "fallback",
      species: BERRY_CATALOG_FALLBACK,
    });
  }

  if (p === "/api/v1/berries/shop") {
    const o = await getR2(env, `${prefix}/shop.json`);
    if (o) return r2Response(o, 200);
    return jsonRes(buildBerryShopPayload(), "public, max-age=300");
  }

  if (p === "/api/v1/berries/hotspots") {
    const url = new URL(request.url);
    const sp = (url.searchParams.get("species") ?? url.searchParams.get("sp") ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    const speciesList = sp.length > 0 ? sp : [
      "blabar", "nypon", "krakbar", "lingon", "hallon", "smultron",
      "bjornbar", "blahallon", "slanbar", "havtorn", "ronnbar", "fladerbar",
      "tranbar", "odon", "stenbar", "hjortron", "akerbar",
    ];

    const r2Result = await loadBerryHotspotBlocksR2(
      env as unknown as Record<string, unknown>,
      speciesList,
      url,
    );

    if (r2Result.ready) {
      const staticOnly = url.searchParams.get("static") === "1";
      const [liveCtx, berryObs] = staticOnly
        ? [null, null]
        : await Promise.all([
            loadLiveContext(env, url.searchParams.get("date")).catch(() => null),
            loadBerryObsIndex(env, speciesList).catch(() => null),
          ]);
      const asOfMs = liveCtx?.asOf ? liveCtx.asOf.getTime() : Date.now();
      const hotspots: Array<{ species: string; block: string; lon: number; lat: number; s: number; score: number; gold: boolean }> = [];
      let blockCount = 0;
      let boostedCount = 0;
      for (const [species, byBlock] of Object.entries(r2Result.blocks)) {
        for (const [block, pins] of Object.entries(byBlock)) {
          blockCount++;
          for (const pin of pins) {
            const baseScore = Math.round((pin.s ?? 0) * 100);
            const obsBoost = !staticOnly && berryObs ? computeBerryObsBoost(berryObs, species, pin.lat, pin.lon, asOfMs) : 0;
            if (obsBoost > 0.005) boostedCount++;
            const lf = liveCtx ? Math.min(1.0, computeBerryLiveFactor(liveCtx, pin.lat, pin.lon, species) + obsBoost) : 1.0;
            const score = Math.min(100, Math.round(baseScore * lf));
            hotspots.push({ species, block, lon: pin.lon, lat: pin.lat, s: Number((score / 100).toFixed(2)), score, gold: score >= 76 });
          }
        }
      }
      return jsonRes({
        ok: true,
        appId: BERRIES_APP_ID,
        domain: "berries",
        rev: BERRIES_DEFAULT_REV,
        r2Prefix: prefix,
        source: "r2",
        ready: true,
        requestedSpecies: sp,
        blocks: r2Result.blocks,
        hotspots,
        meta: {
          capped: false,
          blockCount,
          hotspotCount: hotspots.length,
          obsRecords: berryObs?.total ?? 0,
          obsBoostedPins: boostedCount,
        },
      }, "public, max-age=60");
    }

    return jsonRes({
      ok: true,
      appId: BERRIES_APP_ID,
      domain: "berries",
      rev: BERRIES_DEFAULT_REV,
      r2Prefix: prefix,
      source: "fallback",
      ready: false,
      requestedSpecies: sp,
      blocks: {},
      hotspots: [],
      meta: {
        capped: false,
        note: "Bär-tiles är ännu inte bakade till domains/berries/r3.",
      },
    }, "public, max-age=60");
  }

  if (p === "/api/v1/berries/optimal-zone") {
    const reqUrl = new URL(request.url);
    const species = (reqUrl.searchParams.get("species") || "blabar").trim().toLowerCase();
    const bucket = (env.TILES) as
      | { get?: (key: string) => Promise<{ json?: () => Promise<unknown> } | null> }
      | undefined;
    let optimalZone: unknown = null;
    if (bucket && typeof bucket.get === "function") {
      for (const k of [`${prefix}/weather/optimal-zone.json`, `${prefix}/zones/${species}.json`]) {
        try {
          const obj = await bucket.get(k);
          if (obj && typeof obj.json === "function") {
            const data = (await obj.json()) as { optimalZone?: unknown };
            if (data && "optimalZone" in data) {
              optimalZone = data.optimalZone;
              break;
            }
          }
        } catch {
          // Ignorera saknad R2-nyckel för bär
        }
      }
    }
    return jsonRes(
      {
        ok: true,
        appId: BERRIES_APP_ID,
        domain: "berries",
        rev: BERRIES_DEFAULT_REV,
        species,
        optimalZone,
        liveGated: optimalZone === null,
      },
      "public, max-age=60",
    );
  }

  if (p === "/api/v1/berries/finds") {
    return jsonRes(
      {
        ok: true,
        appId: BERRIES_APP_ID,
        domain: "berries",
        rev: BERRIES_DEFAULT_REV,
        finds: [],
        observations: [],
        source: "artportalen-berries-pending",
      },
      "public, max-age=60",
    );
  }

  return null;
}

const BERRY_R2_PREFIX = "domains/berries/r3/hotspots";

type BerryHotspotPin = { lon: number; lat: number; s: number };
type BerryBlockPayload = { block?: string; species?: string; rev?: string; pins?: BerryHotspotPin[] };

function deriveBerryBlockKeys(url: URL): string[] {
  const explicit = (url.searchParams.get("blocks") || url.searchParams.get("block") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (explicit.length > 0) return explicit.slice(0, 16);

  const bboxRaw = url.searchParams.get("bbox");
  if (!bboxRaw) return [];
  const parts = bboxRaw.split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return [];
  const [minLon, minLat, maxLon, maxLat] = parts;
  const blockM = 10000;
  // Snabb SWEREF-approximation för 10 km-nycklar (E_N) om proj4 inte används i Workern
  const toApproxE = (lon: number, lat: number) =>
    500000 + (lon - 15) * 111320 * Math.cos((lat * Math.PI) / 180);
  const toApproxN = (lat: number) => {
    const phi = (lat * Math.PI) / 180;
    return 0.9996 * (111132.954 * lat - 16038.509 * Math.sin(2 * phi) + 16.833 * Math.sin(4 * phi));
  };

  const e0 = Math.floor(toApproxE(minLon, minLat) / blockM) * blockM;
  const e1 = Math.floor(toApproxE(maxLon, maxLat) / blockM) * blockM;
  const n0 = Math.floor(toApproxN(minLat) / blockM) * blockM;
  const n1 = Math.floor(toApproxN(maxLat) / blockM) * blockM;

  const keys: string[] = [];
  for (let n = n0; n <= n1 && keys.length < 16; n += blockM) {
    for (let e = e0; e <= e1 && keys.length < 16; e += blockM) {
      keys.push(`${e}_${n}`);
    }
  }
  return keys;
}

async function loadBerryHotspotBlocksR2(
  env: Record<string, unknown>,
  speciesList: string[],
  url: URL,
): Promise<{ ready: boolean; blocks: Record<string, Record<string, BerryHotspotPin[]>> }> {
  const bucket = (env.TILES) as
    | { get?: (key: string) => Promise<{ json?: () => Promise<BerryBlockPayload> } | null> }
    | undefined;
  if (!bucket || typeof bucket.get !== "function") {
    return { ready: false, blocks: {} };
  }

  const keys = deriveBerryBlockKeys(url);
  if (keys.length === 0) return { ready: false, blocks: {} };

  const blocks: Record<string, Record<string, BerryHotspotPin[]>> = {};
  let hits = 0;

  for (const sp of speciesList.slice(0, 17)) {
    const byBlock: Record<string, BerryHotspotPin[]> = {};
    for (const k of keys) {
      const r2Key = `${BERRY_R2_PREFIX}/${sp}/${k}.json`;
      try {
        const obj = await bucket.get(r2Key);
        if (!obj || typeof obj.json !== "function") continue;
        const data = await obj.json();
        if (Array.isArray(data?.pins) && data.pins.length > 0) {
          byBlock[k] = data.pins;
          hits++;
        }
      } catch {
        // Ignorera enskilt saknat/ogiltigt block och behåll fallback för övriga
      }
    }
    if (Object.keys(byBlock).length > 0) blocks[sp] = byBlock;
  }

  return { ready: hits > 0, blocks };
}
