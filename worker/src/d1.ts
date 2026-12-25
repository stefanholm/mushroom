// D1-endpoints i Workern: signaler/topplista/privacy/ents — samma kontrakt som
// Node-originen (src/signals.ts), med kolumnen app_id från dag 1 (systerappar).
import type { D1DatabaseLike, Env } from "./cf-types.js";
import { loadLiveWeatherCells, sampleLiveWeather } from "./smhi.js";

// VIKTIGT: använd ALDRIG env.DB.exec(flerradig SQL) i workern. Riktiga D1 kastar
// "D1_EXEC_ERROR: Error in line 1: ... incomplete input" på flerradiga multi-sats-strängar
// (node:sqlite i test-local.mts accepterar dem — därför passerade detta lokalt men 502:ade live).
// Kör i stället varje sats för sig via prepare().run(), idempotent via try/catch.
const SCHEMA_STATEMENTS: string[] = [
  "CREATE TABLE IF NOT EXISTS signals (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, device TEXT NOT NULL, alias TEXT NOT NULL, species TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, grid_lat REAL NOT NULL, grid_lon REAL NOT NULL, score REAL NOT NULL, kind TEXT NOT NULL DEFAULT 'report', at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS devices (app_id TEXT NOT NULL, device TEXT NOT NULL, ents TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL, PRIMARY KEY (app_id, device))",
  "CREATE TABLE IF NOT EXISTS profiles (app_id TEXT NOT NULL, device TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL, PRIMARY KEY (app_id, device))",
  "CREATE TABLE IF NOT EXISTS reward_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, device TEXT NOT NULL, kind TEXT NOT NULL, species TEXT, at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS referral_codes (app_id TEXT NOT NULL, code TEXT NOT NULL, device TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (app_id, code))",
  "CREATE TABLE IF NOT EXISTS referral_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, code TEXT NOT NULL, owner_device TEXT NOT NULL, claimer_device TEXT NOT NULL, ip_hash TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS nicknames (app_id TEXT NOT NULL, device TEXT NOT NULL, alias TEXT NOT NULL, alias_key TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (app_id, device))",
  "CREATE TABLE IF NOT EXISTS observation_archive (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, source TEXT NOT NULL, ext_key TEXT NOT NULL, species TEXT NOT NULL, scientific_name TEXT, lat REAL NOT NULL, lon REAL NOT NULL, coord_uncertainty_m REAL, observed_at INTEGER NOT NULL, recorded_at INTEGER NOT NULL, locality TEXT, municipality TEXT, county TEXT, kind TEXT NOT NULL DEFAULT 'find', rain14 REAL, rain28 REAL, rain42 REAL, temp_mean_7d REAL, temp_min_3d REAL, thaw_frac_14d REAL)",
  "CREATE TABLE IF NOT EXISTS admin_blocked_devices (app_id TEXT NOT NULL, device TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (app_id, device))",
];
// Själv-helande migration för legacy-tabeller (t.ex. gammal profiles(app_id, device_uuid, username, points, ...)):
// ALTER TABLE ADD COLUMN failar med "duplicate column name" när kolumnen redan finns — fångas och hoppas över.
const MIGRATION_STATEMENTS: string[] = [
  ...["app_id TEXT NOT NULL DEFAULT 'svampradar'", "device TEXT NOT NULL DEFAULT ''", "alias TEXT NOT NULL DEFAULT ''", "species TEXT NOT NULL DEFAULT ''", "lat REAL NOT NULL DEFAULT 0", "lon REAL NOT NULL DEFAULT 0", "grid_lat REAL NOT NULL DEFAULT 0", "grid_lon REAL NOT NULL DEFAULT 0", "score REAL NOT NULL DEFAULT 0", "kind TEXT NOT NULL DEFAULT 'report'", "at INTEGER NOT NULL DEFAULT 0"].map((c) => `ALTER TABLE signals ADD COLUMN ${c}`),
  ...["app_id TEXT NOT NULL DEFAULT 'svampradar'", "device TEXT NOT NULL DEFAULT ''", "ents TEXT NOT NULL DEFAULT '[]'", "updated_at INTEGER NOT NULL DEFAULT 0"].map((c) => `ALTER TABLE devices ADD COLUMN ${c}`),
  ...["app_id TEXT NOT NULL DEFAULT 'svampradar'", "device TEXT NOT NULL DEFAULT ''", "data TEXT NOT NULL DEFAULT '{}'", "updated_at INTEGER NOT NULL DEFAULT 0"].map((c) => `ALTER TABLE profiles ADD COLUMN ${c}`),
  ...["app_id TEXT NOT NULL DEFAULT 'svampradar'", "device TEXT NOT NULL DEFAULT ''", "kind TEXT NOT NULL DEFAULT ''", "species TEXT", "at INTEGER NOT NULL DEFAULT 0"].map((c) => `ALTER TABLE reward_ledger ADD COLUMN ${c}`),
];
// Index sist — efter att kolumnerna garanterat finns (annars "no such column" på legacy-tabeller).
const INDEX_STATEMENTS: string[] = [
  "CREATE INDEX IF NOT EXISTS idx_signals_app ON signals(app_id, at)",
  "CREATE INDEX IF NOT EXISTS idx_signals_grid ON signals(app_id, grid_lat, grid_lon)",
  "CREATE INDEX IF NOT EXISTS idx_reward_app ON reward_ledger(app_id, device)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_ref_codes_device ON referral_codes(app_id, device)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_ref_claims_claimer ON referral_claims(app_id, claimer_device)",
  "CREATE INDEX IF NOT EXISTS idx_ref_claims_owner ON referral_claims(app_id, owner_device)",
  "CREATE INDEX IF NOT EXISTS idx_ref_claims_ip ON referral_claims(app_id, ip_hash, at)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_nicknames_alias_key ON nicknames(app_id, alias_key)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_obs_archive_dedup ON observation_archive(app_id, source, ext_key)",
  "CREATE INDEX IF NOT EXISTS idx_obs_archive_sp_at ON observation_archive(app_id, species, observed_at)",
];

const schemaReady = new WeakSet<object>();
async function ensureSchema(env: Env): Promise<void> {
  if (schemaReady.has(env)) return;
  for (const sql of [...SCHEMA_STATEMENTS, ...MIGRATION_STATEMENTS, ...INDEX_STATEMENTS]) {
    try {
      await env.DB.prepare(sql).run();
    } catch (e) {
      // "already exists" / "duplicate column name" / "index ... already exists" — idempotent, OK att hoppa över.
      console.warn("[d1] hoppade över schema-sats:", sql.slice(0, 70), "—", String(e).slice(0, 100));
    }
  }
  schemaReady.add(env);
}

const DAY_MS = 86400000;
const CELL_DEG = 0.05;
function aliasFor(device: string, appId: string): string {
  // enkel deterministisk alias utan crypto (Workers har crypto.subtle — använd detta i prod)
  let h = 2166136261;
  const s = appId + "|" + device;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (appId === "barradar" ? "bar-" : "svamp-") + (h >>> 0).toString(36);
}


export interface ObservationArchiveInput {
  source: "artportalen" | "user";
  extKey: string;
  species: string;
  scientificName?: string | null;
  lat: number;
  lon: number;
  coordUncertaintyM?: number | null;
  observedAt: number;
  locality?: string | null;
  municipality?: string | null;
  county?: string | null;
  kind?: string;
  rain14?: number | null;
  rain28?: number | null;
  rain42?: number | null;
  tempMean7d?: number | null;
  tempMin3d?: number | null;
  thawFrac14d?: number | null;
}

export async function archiveObservations(env: Env, rows: ObservationArchiveInput[]): Promise<number> {
  if (!rows.length) return 0;
  await ensureSchema(env);
  const appId = env.APP_ID ?? "svampradar";
  const now = Date.now();
  const sql =
    "INSERT OR IGNORE INTO observation_archive(app_id, source, ext_key, species, scientific_name, lat, lon, coord_uncertainty_m, observed_at, recorded_at, locality, municipality, county, kind, rain14, rain28, rain42, temp_mean_7d, temp_min_3d, thaw_frac_14d) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
  let written = 0;
  const CHUNK = 20;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    await Promise.all(
      slice.map(async (r) => {
        try {
          await env.DB.prepare(sql).bind(
            appId,
            r.source,
            r.extKey,
            r.species,
            r.scientificName ?? null,
            r.lat,
            r.lon,
            r.coordUncertaintyM ?? null,
            r.observedAt,
            now,
            r.locality ?? null,
            r.municipality ?? null,
            r.county ?? null,
            r.kind ?? "find",
            r.rain14 ?? null,
            r.rain28 ?? null,
            r.rain42 ?? null,
            r.tempMean7d ?? null,
            r.tempMin3d ?? null,
            r.thawFrac14d ?? null,
          ).run();
          written++;
        } catch {
          // hoppa över enskild rad vid D1-fel
        }
      }),
    );
  }
  return written;
}

export async function getEnts(env: Env, device: string): Promise<string[]> {
  if (!device) return [];
  await ensureSchema(env);
  const row = await env.DB.prepare("SELECT ents FROM devices WHERE app_id=? AND device=?")
    .bind(env.APP_ID ?? "svampradar", device).first<{ ents: string }>();
  try { return row ? JSON.parse(row.ents) : []; } catch { return []; }
}
export async function setEnts(env: Env, device: string, ents: string[]): Promise<void> {
  if (!device) return;
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  // DELETE+INSERT i stället för UPSERT: fungerar oavsett hur en legacy-tabells PK råkar se ut.
  await env.DB.prepare("DELETE FROM devices WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("INSERT INTO devices(app_id, device, ents, updated_at) VALUES(?,?,?,?)")
    .bind(app, device, JSON.stringify(ents), Date.now()).run();
}

// ?ents= från klienten accepteras bara i dev (ORIGIN_URL satt). I prod kommer ents från
// /api/verify-receipt (App Store Server API) -> devices-tabellen.
function expandPackAliases(list: string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const e = /^topspots\.\d{4}$/.test(raw) ? "topspots:" + raw.slice(9) : raw;
    out.push(e);
    if (!e.startsWith("species:") && !e.startsWith("reward:") && !e.startsWith("topspots")) {
      if (e.includes("_")) out.push(e.replace(/_/g, "-"));
      if (e.includes("-")) out.push(e.replace(/-/g, "_"));
    }
  }
  return out;
}

export async function resolveEnts(req: Request, env: Env): Promise<string[]> {
  const url = new URL(req.url);
  const device = url.searchParams.get("device") ?? "";
  const stored = await getEnts(env, device);
  const fromQuery = (url.searchParams.get("ents") ?? url.searchParams.get("entitlements") ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const allowQuery = !!env.ORIGIN_URL || env.ALLOW_QUERY_ENTS === "1"; // dev/sandbox-läge
  const all = new Set<string>(expandPackAliases([...stored, ...(allowQuery ? fromQuery : [])]));
  return [...all];
}

export async function reportSignal(req: Request, env: Env): Promise<Response> {
  await ensureSchema(env);
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const rawDevice = String(body?.device ?? req.headers.get("x-device-id") ?? "").trim();
  const device = rawDevice || "anon-ios";
  const species = String(body?.species ?? "").trim();
  const lat = Number(body?.lat ?? body?.gridLat);
  const lon = Number(body?.lon ?? body?.gridLon);
  if (!species || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return Response.json({ error: "species och lat/lon (eller gridLat/gridLon) krävs" }, { status: 400 });
  }
  const appId = env.APP_ID ?? "svampradar";
  const at = Date.now();
  if (rawDevice) {
    const blk = await env.DB.prepare("SELECT reason FROM admin_blocked_devices WHERE device=? AND (app_id=? OR app_id='all') LIMIT 1").bind(device, appId).first<{ reason: string }>().catch(() => null);
    if (blk) return Response.json({ error: "Enheten är spärrad." }, { status: 403 });
  }
  // anti-cheat (förenklad port av src/signals.ts): travel > 250 km/h -> 403, dygnscap 100
  const allowDevBypass = body?.debugBypass === true && (!!env.ORIGIN_URL || env.ALLOW_QUERY_ENTS === "1");
  if (rawDevice && !allowDevBypass) {
    const last = await env.DB.prepare(
      "SELECT lat, lon, at FROM signals WHERE app_id=? AND device=? ORDER BY at DESC LIMIT 1",
    ).bind(appId, device).first<{ lat: number; lon: number; at: number }>();
    if (last) {
      const dtH = (at - last.at) / 3600000;
      const dLat = lat - last.lat, dLon = (lon - last.lon) * Math.cos((lat * Math.PI) / 180);
      const km = Math.sqrt(dLat * dLat + dLon * dLon) * 111;
      if (dtH > 0 && km / dtH > 250) return Response.json({ error: "Orealistisk förflyttning." }, { status: 403 });
    }
  }
  const dayStart = at - (at % DAY_MS);
  const cnt = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM signals WHERE app_id=? AND device=? AND at>=?",
  ).bind(appId, device, dayStart).first<{ n: number }>();
  if ((cnt?.n ?? 0) >= 100) return Response.json({ error: "Dagsgränsen nådd." }, { status: 429 });
  const score = Math.max(0, Math.min(100, Number(body?.score ?? body?.habitatScore ?? 0) || 0));
  const kind = body?.nothingFound === true ? "nothing" : String(body?.kind ?? "report");
  const rawAlias = sanitizeNickname(String(body?.alias ?? body?.username ?? ""));
  const reservedRow = rawDevice
    ? await env.DB.prepare("SELECT alias FROM nicknames WHERE app_id=? AND device=? LIMIT 1")
        .bind(appId, device).first<{ alias: string }>()
    : null;
  let storedAlias = reservedRow?.alias ?? "";
  if (rawAlias && rawDevice) {
    const key = nicknameKey(rawAlias);
    const takenBy = await env.DB.prepare("SELECT device FROM nicknames WHERE app_id=? AND alias_key=? LIMIT 1")
      .bind(appId, key).first<{ device: string }>();
    if (!takenBy || takenBy.device === device) {
      await env.DB.prepare("DELETE FROM nicknames WHERE app_id=? AND device=?").bind(appId, device).run().catch(() => {});
      await env.DB.prepare("INSERT INTO nicknames(app_id, device, alias, alias_key, updated_at) VALUES(?,?,?,?,?)")
        .bind(appId, device, rawAlias, key, at).run().catch(() => {});
      storedAlias = rawAlias;
    }
  } else if (rawAlias && !storedAlias) {
    storedAlias = rawAlias;
  }
  if (storedAlias && rawDevice) {
    await env.DB.prepare("UPDATE signals SET alias=? WHERE app_id=? AND device=?").bind(storedAlias, appId, device).run().catch(() => {});
  }
  const gridLat = Math.round(lat / CELL_DEG) * CELL_DEG;
  const gridLon = Math.round(lon / CELL_DEG) * CELL_DEG;
  await env.DB.prepare(
    "INSERT INTO signals(app_id, device, alias, species, lat, lon, grid_lat, grid_lon, score, kind, at) VALUES(?,?,?,?,?,?,?,?,?,? ,?)",
  ).bind(
    appId, device, storedAlias, species,
    gridLat, gridLon, gridLat, gridLon,
    score, kind, at,
  ).run();
  // Alternativ A: anonymt säsongsarkiv (endast 0.05°-ruta + väderkontext, ingen PII/exakt GPS)
  try {
    const cells = await loadLiveWeatherCells(env);
    const wx = sampleLiveWeather(cells, gridLat, gridLon);
    await archiveObservations(env, [{
      source: "user",
      extKey: `u:${species}:${gridLat.toFixed(2)}:${gridLon.toFixed(2)}:${at}`,
      species,
      lat: gridLat,
      lon: gridLon,
      coordUncertaintyM: 3500,
      observedAt: at,
      kind,
      rain14: wx?.rain14 ?? null,
      rain28: wx?.rain28 ?? null,
      rain42: wx?.rain42 ?? null,
      tempMean7d: wx?.tempMean7d ?? null,
      tempMin3d: wx?.tempMin3d ?? null,
      thawFrac14d: wx?.thawFrac14d ?? null,
    }]);
  } catch {
    // arkivering får aldrig stoppa signalrapportering
  }
  const since14 = at - 14 * DAY_MS;
  const areaCnt = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM signals WHERE app_id=? AND species=? AND kind!='nothing' AND at>=? AND grid_lat BETWEEN ? AND ? AND grid_lon BETWEEN ? AND ?",
  ).bind(appId, species, since14, gridLat - 0.25, gridLat + 0.25, gridLon - 0.35, gridLon + 0.35)
    .first<{ n: number }>()
    .catch(() => ({ n: 1 }));
  return Response.json({ ok: true, recentAreaReports: areaCnt?.n ?? 1 });
}

function sanitizeNickname(raw: string): string {
  const s = String(raw || "")
    .replace(/[\r\n\t<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
  if (!s) return "";
  const low = s.toLowerCase();
  if (/^svamp-[a-z0-9]+$/i.test(s) || low === "anonym" || low === "anonym medlem" || low === "anon-ios") return "";
  return s;
}

function nicknameKey(alias: string): string {
  return alias.trim().toLowerCase();
}

export async function getTakenNicknames(req: Request, env: Env): Promise<Response> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const url = new URL(req.url);
  const device = (url.searchParams.get("device") ?? "").trim();
  const rows = await env.DB.prepare(
    "SELECT alias FROM nicknames WHERE app_id=? ORDER BY updated_at DESC LIMIT 2000",
  ).bind(app).all<{ alias: string }>();
  let mine: string | null = null;
  if (device.length >= 8) {
    const own = await env.DB.prepare("SELECT alias FROM nicknames WHERE app_id=? AND device=? LIMIT 1")
      .bind(app, device).first<{ alias: string }>();
    mine = own?.alias ?? null;
  }
  return Response.json(
    { ok: true, mine, taken: (rows.results ?? []).map((r) => r.alias) },
    { headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } },
  );
}

export async function reserveNickname(req: Request, env: Env): Promise<Response> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const body = (await req.json().catch(() => ({}))) as { device?: string; username?: string; alias?: string };
  const device = String(body.device ?? "").trim();
  const alias = sanitizeNickname(String(body.alias ?? body.username ?? ""));
  if (device.length < 8 || alias.length < 3) {
    return Response.json({ ok: false, error: "invalid_payload", message: "Välj ett giltigt svampnamn." }, { status: 400 });
  }
  const blkNick = await env.DB.prepare("SELECT reason FROM admin_blocked_devices WHERE device=? AND (app_id=? OR app_id='all') LIMIT 1").bind(device, app).first<{ reason: string }>().catch(() => null);
  if (blkNick) return Response.json({ ok: false, error: "blocked", message: "Enheten är spärrad." }, { status: 403 });
  const key = nicknameKey(alias);
  const existingOwner = await env.DB.prepare(
    "SELECT device, alias FROM nicknames WHERE app_id=? AND alias_key=? LIMIT 1",
  ).bind(app, key).first<{ device: string; alias: string }>();
  if (existingOwner && existingOwner.device !== device) {
    return Response.json(
      { ok: false, error: "taken", message: "Namnet är redan upptaget av en annan svampplockare. Slumpa ett nytt!" },
      { status: 409 },
    );
  }
  const now = Date.now();
  try {
    await env.DB.prepare("DELETE FROM nicknames WHERE app_id=? AND device=?").bind(app, device).run();
    await env.DB.prepare(
      "INSERT INTO nicknames(app_id, device, alias, alias_key, updated_at) VALUES(?,?,?,?,?)",
    ).bind(app, device, alias, key, now).run();
    await env.DB.prepare("UPDATE signals SET alias=? WHERE app_id=? AND device=?").bind(alias, app, device).run();
  } catch {
    return Response.json(
      { ok: false, error: "taken", message: "Namnet blev precis taget. Slumpa ett nytt!" },
      { status: 409 },
    );
  }
  return Response.json({ ok: true, alias, username: alias }, { headers: { "Cache-Control": "no-store" } });
}

function regionLabelForCoords(lat: number, lon: number): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "Sverige";
  if (lat >= 65.2) return "Norrbotten";
  if (lat >= 63.4) return lon < 16.5 ? "Jämtland" : "Västerbotten";
  if (lat >= 62.1) return lon < 16.2 ? "Jämtland" : "Västernorrland";
  if (lat >= 60.5) return lon < 15.8 ? "Dalarna" : "Gävleborg";
  if (lat >= 59.65 && lon >= 16.9) return "Uppsala län";
  if (lat >= 58.85 && lat < 59.75 && lon >= 17.2) return "Stockholms län";
  if (lat >= 59.0 && lon < 14.5) return "Värmland";
  if (lat >= 59.0 && lon < 16.1) return "Örebro län";
  if (lat >= 59.35 && lon < 17.2) return "Västmanland";
  if (lat >= 58.65 && lon >= 15.8) return "Södermanland";
  if (lat >= 58.0 && lon >= 14.7 && lon < 17.0) return "Östergötland";
  if (lat >= 57.3 && lon < 14.4) return "Västra Götaland";
  if (lat >= 56.9 && lat < 58.0 && lon >= 17.9) return "Gotland";
  if (lat >= 56.3 && lon < 13.4) return "Halland";
  if (lat >= 56.4 && lon >= 15.6) return "Kalmar län";
  if (lat >= 56.4 && lon >= 13.4) return "Småland";
  if (lat >= 56.0 && lon >= 14.5) return "Blekinge";
  return "Skåne";
}

export async function leaderboardData(env: Env, days: number): Promise<{
  ok: boolean;
  days: number;
  windowDays: number;
  leaderboard: { alias: string; s: number; n: number }[];
  entries: { username: string; points: number; finds: number; region: string; species: string[] }[];
}> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const d = Math.max(1, Math.min(365, days || 30));
  const since = Date.now() - d * DAY_MS;
  const rows = await env.DB.prepare(
    "SELECT COALESCE(NULLIF(n.alias, ''), s.alias) AS alias, SUM(s.score) AS s, COUNT(*) AS n " +
    "FROM signals s LEFT JOIN nicknames n ON n.app_id = s.app_id AND n.device = s.device " +
    "WHERE s.app_id=? AND s.at>=? " +
    "AND TRIM(COALESCE(NULLIF(n.alias, ''), s.alias)) != '' " +
    "AND LOWER(TRIM(COALESCE(NULLIF(n.alias, ''), s.alias))) NOT LIKE 'svamp-%' " +
    "AND LOWER(TRIM(COALESCE(NULLIF(n.alias, ''), s.alias))) NOT IN ('anonym', 'anonym medlem', 'anon-ios') " +
    "GROUP BY LOWER(TRIM(COALESCE(NULLIF(n.alias, ''), s.alias))) " +
    "ORDER BY s DESC, n DESC LIMIT 15",
  ).bind(app, since).all<{ alias: string; s: number; n: number }>();

  const detailRows = await env.DB.prepare(
    "SELECT COALESCE(NULLIF(n.alias, ''), s.alias) AS alias, s.species AS species, s.grid_lat AS grid_lat, s.grid_lon AS grid_lon, s.at AS at " +
    "FROM signals s LEFT JOIN nicknames n ON n.app_id = s.app_id AND n.device = s.device " +
    "WHERE s.app_id=? AND s.at>=? AND s.kind!='nothing' " +
    "ORDER BY s.at DESC LIMIT 400",
  ).bind(app, since).all<{ alias: string; species: string; grid_lat: number; grid_lon: number; at: number }>();

  const metaByKey = new Map<string, { region: string; species: string[] }>();
  for (const dr of detailRows.results ?? []) {
    const k = String(dr.alias || "").trim().toLowerCase();
    if (!k) continue;
    let m = metaByKey.get(k);
    if (!m) {
      m = { region: regionLabelForCoords(Number(dr.grid_lat), Number(dr.grid_lon)), species: [] };
      metaByKey.set(k, m);
    }
    const sp = String(dr.species || "").trim().toLowerCase();
    if (sp && !m.species.includes(sp) && m.species.length < 4) {
      m.species.push(sp);
    }
  }

  const list = rows.results ?? [];
  const entries = list.map((r) => {
    const m = metaByKey.get(String(r.alias || "").trim().toLowerCase());
    return {
      username: r.alias,
      points: Math.round(Number(r.s) || 0),
      finds: Number(r.n) || 0,
      region: m?.region ?? "Sverige",
      species: m?.species ?? [],
    };
  });
  return { ok: true, days: d, windowDays: d, leaderboard: list, entries };
}

export async function leaderboard(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const days = Math.max(1, Math.min(365, Number(url.searchParams.get("days") ?? 30) || 30));
  return Response.json(await leaderboardData(env, days), {
    headers: { "Cache-Control": "public, max-age=120", "Access-Control-Allow-Origin": "*" },
  });
}

export async function myScore(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const device = url.searchParams.get("device") ?? "";
  if (!device) return Response.json({ error: "device krävs" }, { status: 400 });
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const days = Math.max(1, Math.min(365, Number(url.searchParams.get("days") ?? 30) || 30));
  const since = Date.now() - days * DAY_MS;
  const own = await env.DB.prepare("SELECT alias FROM nicknames WHERE app_id=? AND device=? LIMIT 1")
    .bind(app, device).first<{ alias: string }>();
  const row = await env.DB.prepare(
    "SELECT alias, SUM(score) AS s, COUNT(*) AS n FROM signals WHERE app_id=? AND device=? AND at>=? GROUP BY device",
  ).bind(app, device, since).first<{ alias: string; s: number; n: number }>();
  return Response.json({ days, alias: own?.alias ?? sanitizeNickname(row?.alias ?? ""), score: row?.s ?? 0, finds: row?.n ?? 0 });
}

const MAX_REFERRAL_REWARDS = 5;
const REF_DAY_MS = 86_400_000;
const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function normalizeReferralCode(raw: string): string {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
}

function isValidReferralCode(code: string): boolean {
  return /^SVAMP-[A-Z0-9]{6}$/.test(code);
}

function deterministicCodeForDevice(appId: string, device: string, salt = 0): string {
  let h1 = 2166136261 ^ salt;
  let h2 = 0x9e3779b9 ^ (salt * 131);
  const s = `${appId}|ref-code-v1|${device}|${salt}`;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 16777619);
    h2 = Math.imul(h2 ^ (ch + i), 2246822519);
  }
  let out = "SVAMP-";
  let state = (h1 >>> 0) ^ ((h2 >>> 0) * 31);
  for (let i = 0; i < 6; i++) {
    state = Math.imul(state ^ (state >>> 13) ^ (i + 17), 16777619) >>> 0;
    out += REF_ALPHABET[state % REF_ALPHABET.length];
  }
  return out;
}

function hashedClientIp(req: Request, appId: string): string {
  const raw = (req.headers.get("cf-connecting-ip")
    || req.headers.get("x-forwarded-for")?.split(",")[0]
    || "").trim();
  if (!raw) return "";
  let h1 = 2166136261;
  let h2 = 33554467;
  const s = `${appId}|ref-ip-v1|${raw}`;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (ch * 31 + i), 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

async function ensureReferralCodeForDevice(env: Env, device: string, preferredCode?: string): Promise<string> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const existing = await env.DB.prepare(
    "SELECT code FROM referral_codes WHERE app_id=? AND device=? LIMIT 1"
  ).bind(app, device).first<{ code: string }>();
  if (existing?.code) return existing.code;

  const pref = normalizeReferralCode(preferredCode ?? "");
  const candidates: string[] = [];
  if (isValidReferralCode(pref)) candidates.push(pref);
  for (let salt = 0; salt < 6; salt++) {
    candidates.push(deterministicCodeForDevice(app, device, salt));
  }
  const now = Date.now();
  for (const cand of candidates) {
    const owner = await env.DB.prepare(
      "SELECT device FROM referral_codes WHERE app_id=? AND code=? LIMIT 1"
    ).bind(app, cand).first<{ device: string }>();
    if (!owner) {
      try {
        await env.DB.prepare(
          "INSERT INTO referral_codes (app_id, code, device, created_at) VALUES (?, ?, ?, ?)"
        ).bind(app, cand, device, now).run();
        return cand;
      } catch {
        const retry = await env.DB.prepare(
          "SELECT code FROM referral_codes WHERE app_id=? AND device=? LIMIT 1"
        ).bind(app, device).first<{ code: string }>();
        if (retry?.code) return retry.code;
      }
    } else if (owner.device === device) {
      return cand;
    }
  }
  return deterministicCodeForDevice(app, device, now & 0xffff);
}

export async function registerReferralCode(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { device?: string; code?: string };
  const device = String(body.device || "").trim();
  if (device.length < 8) {
    return Response.json({ ok: false, error: "invalid_device" }, { status: 400 });
  }
  const code = await ensureReferralCodeForDevice(env, device, body.code);
  return Response.json({ ok: true, code }, { headers: { "Cache-Control": "no-store" } });
}

export async function claimReferral(req: Request, env: Env): Promise<Response> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const body = (await req.json().catch(() => ({}))) as { code?: string; device?: string };
  const code = normalizeReferralCode(body.code ?? "");
  const claimer = String(body.device || "").trim();
  if (!isValidReferralCode(code) || claimer.length < 8) {
    return Response.json({ ok: false, error: "invalid_payload" }, { status: 400 });
  }

  const ownerRow = await env.DB.prepare(
    "SELECT device FROM referral_codes WHERE app_id=? AND code=? LIMIT 1"
  ).bind(app, code).first<{ device: string }>();
  if (!ownerRow?.device) {
    return Response.json({ ok: false, error: "unknown_code" }, { status: 404 });
  }

  if (ownerRow.device === claimer) {
    return Response.json({ ok: false, error: "self_referral" }, { status: 403 });
  }

  const existing = await env.DB.prepare(
    "SELECT id FROM referral_claims WHERE app_id=? AND claimer_device=? LIMIT 1"
  ).bind(app, claimer).first<{ id: number }>();
  if (existing) {
    return Response.json({ ok: true, alreadyClaimed: true }, { headers: { "Cache-Control": "no-store" } });
  }

  const ipHash = hashedClientIp(req, app);
  const now = Date.now();
  if (ipHash) {
    const ip24 = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM referral_claims WHERE app_id=? AND ip_hash=? AND at>=?"
    ).bind(app, ipHash, now - REF_DAY_MS).first<{ cnt: number }>();
    if (Number(ip24?.cnt ?? 0) >= 3) {
      return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
    }
    const ownerIp30 = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM referral_claims WHERE app_id=? AND owner_device=? AND ip_hash=? AND at>=?"
    ).bind(app, ownerRow.device, ipHash, now - 30 * REF_DAY_MS).first<{ cnt: number }>();
    if (Number(ownerIp30?.cnt ?? 0) >= 2) {
      return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
    }
  }

  try {
    await env.DB.prepare(
      "INSERT INTO referral_claims (app_id, code, owner_device, claimer_device, ip_hash, at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(app, code, ownerRow.device, claimer, ipHash, now).run();
  } catch {
    return Response.json({ ok: true, alreadyClaimed: true }, { headers: { "Cache-Control": "no-store" } });
  }
  return Response.json({ ok: true, alreadyClaimed: false }, { headers: { "Cache-Control": "no-store" } });
}

export async function referralStatus(req: Request, env: Env): Promise<Response> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const url = new URL(req.url);
  const device = (url.searchParams.get("device") ?? "").trim();
  const rawCode = normalizeReferralCode(url.searchParams.get("code") ?? "");

  if (device.length >= 8) {
    const code = await ensureReferralCodeForDevice(env, device, rawCode || undefined);
    const cntRow = await env.DB.prepare(
      "SELECT COUNT(DISTINCT claimer_device) AS cnt FROM referral_claims WHERE app_id=? AND owner_device=?"
    ).bind(app, device).first<{ cnt: number }>();
    const verifiedCount = Number(cntRow?.cnt ?? 0);

    const ledger = await env.DB.prepare(
      "SELECT species FROM reward_ledger WHERE app_id=? AND device=? AND kind='referral_reward' ORDER BY at ASC"
    ).bind(app, device).all<{ species: string | null }>();
    const claimedSpecies = [...new Set((ledger.results ?? []).map((r) => r.species ?? "").filter(Boolean))];
    const earnedClaims = Math.min(MAX_REFERRAL_REWARDS, verifiedCount);
    const availableClaims = Math.max(0, earnedClaims - claimedSpecies.length);

    return Response.json(
      {
        ok: true,
        code,
        count: verifiedCount,
        verifiedCount,
        claimedSpecies,
        earnedClaims,
        availableClaims,
        maxClaims: MAX_REFERRAL_REWARDS,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  if (isValidReferralCode(rawCode)) {
    const cntRow = await env.DB.prepare(
      "SELECT COUNT(DISTINCT claimer_device) AS cnt FROM referral_claims WHERE app_id=? AND code=?"
    ).bind(app, rawCode).first<{ cnt: number }>();
    const count = Number(cntRow?.cnt ?? 0);
    return Response.json({ ok: true, code: rawCode, count, verifiedCount: count }, { headers: { "Cache-Control": "no-store" } });
  }

  return Response.json({ ok: false, count: 0, error: "device_or_code_required" }, { status: 400 });
}

export async function redeemReferralReward(req: Request, env: Env, allowedSpecies?: Set<string>): Promise<Response> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const body = (await req.json().catch(() => ({}))) as { device?: string; deviceId?: string; species?: string };
  const device = String(body.device || body.deviceId || "").trim();
  const species = String(body.species || "").trim().toLowerCase();
  if (device.length < 8 || !/^[a-z0-9-]+$/.test(species)) {
    return Response.json({ ok: false, error: "invalid_payload", message: app === "barradar" ? "Ogiltig enhet eller bärart." : "Ogiltig enhet eller svampart." }, { status: 400 });
  }
  if (allowedSpecies && allowedSpecies.size > 0 && !allowedSpecies.has(species)) {
    return Response.json({ ok: false, error: "ineligible_species", message: "Vald art kan inte lösas in som belöningsart." }, { status: 400 });
  }

  const cntRow = await env.DB.prepare(
    "SELECT COUNT(DISTINCT claimer_device) AS cnt FROM referral_claims WHERE app_id=? AND owner_device=?"
  ).bind(app, device).first<{ cnt: number }>();
  const verifiedCount = Number(cntRow?.cnt ?? 0);

  const ledger = await env.DB.prepare(
    "SELECT species FROM reward_ledger WHERE app_id=? AND device=? AND kind='referral_reward' ORDER BY at ASC"
  ).bind(app, device).all<{ species: string | null }>();
  const claimedSpecies = [...new Set((ledger.results ?? []).map((r) => r.species ?? "").filter(Boolean))];

  if (claimedSpecies.includes(species)) {
    return Response.json({ ok: false, error: "already_unlocked", message: "Den här arten är redan upplåst." }, { status: 409 });
  }
  if (claimedSpecies.length >= MAX_REFERRAL_REWARDS) {
    return Response.json({ ok: false, error: "limit_reached", message: "Du har redan löst in alla 5 belöningsarter." }, { status: 403 });
  }
  const earnedClaims = Math.min(MAX_REFERRAL_REWARDS, verifiedCount);
  if (claimedSpecies.length >= earnedClaims) {
    return Response.json(
      { ok: false, error: "insufficient_referrals", message: app === "barradar" ? "Bjud in en vän först — varje verifierad nedladdning ger 1 valfritt belöningsbär." : "Bjud in en vän först — varje verifierad nedladdning ger 1 valfri belöningssvamp." },
      { status: 403 },
    );
  }

  await env.DB.prepare(
    "INSERT INTO reward_ledger (app_id, device, kind, species, at) VALUES (?, ?, 'referral_reward', ?, ?)"
  ).bind(app, device, species, Date.now()).run();

  const ent = `reward:${species}`;
  const currentEnts = await getEnts(env, device);
  if (!currentEnts.includes(ent)) {
    await setEnts(env, device, [...currentEnts, ent]);
  }

  const nextClaimed = [...claimedSpecies, species];
  const availableClaims = Math.max(0, earnedClaims - nextClaimed.length);
  return Response.json(
    {
      ok: true,
      entitlement: ent,
      entitlements: ent,
      verifiedCount,
      claimedSpecies: nextClaimed,
      availableClaims,
      maxClaims: MAX_REFERRAL_REWARDS,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function clearDeviceSignals(req: Request, env: Env): Promise<Response> {
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  const url = new URL(req.url);
  const body = req.method === "POST"
    ? ((await req.json().catch(() => ({}))) as { device?: string })
    : {};
  const device = String(body.device ?? url.searchParams.get("device") ?? "").trim();
  if (device.length < 8) {
    return Response.json({ ok: false, error: "device krävs" }, { status: 400 });
  }
  const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM signals WHERE app_id=? AND device=?")
    .bind(app, device).first<{ n: number }>();
  await env.DB.prepare("DELETE FROM signals WHERE app_id=? AND device=?").bind(app, device).run();
  return Response.json(
    { ok: true, deleted: Number(before?.n ?? 0) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function deleteDevice(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const device = url.searchParams.get("device") ?? "";
  if (!device) return Response.json({ error: "device krävs" }, { status: 400 });
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  await env.DB.prepare("DELETE FROM signals WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM devices WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM profiles WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM nicknames WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM reward_ledger WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM referral_codes WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM referral_claims WHERE app_id=? AND (owner_device=? OR claimer_device=?)").bind(app, device, device).run();
  return Response.json({ ok: true, deleted: true }); // idempotent
}

export type { D1DatabaseLike };
