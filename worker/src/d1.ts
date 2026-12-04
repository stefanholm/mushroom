// D1-endpoints i Workern: signaler/topplista/privacy/ents — samma kontrakt som
// Node-originen (src/signals.ts), med kolumnen app_id från dag 1 (systerappar).
import type { D1DatabaseLike, Env } from "./cf-types.js";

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
  return "svamp-" + (h >>> 0).toString(36);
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
export async function resolveEnts(req: Request, env: Env): Promise<string[]> {
  const url = new URL(req.url);
  const device = url.searchParams.get("device") ?? "";
  const stored = await getEnts(env, device);
  const fromQuery = (url.searchParams.get("ents") ?? url.searchParams.get("entitlements") ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean)
    .map((e) => (/^topspots\.\d{4}$/.test(e) ? "topspots:" + e.slice(9) : e)); // samma normalisering som Node
  const allowQuery = !!env.ORIGIN_URL || env.ALLOW_QUERY_ENTS === "1"; // dev/sandbox-läge
  const all = new Set<string>([...stored, ...(allowQuery ? fromQuery : [])]);
  return [...all];
}

export async function reportSignal(req: Request, env: Env): Promise<Response> {
  await ensureSchema(env);
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const device = String(body?.device ?? "");
  const species = String(body?.species ?? "");
  const lat = Number(body?.lat), lon = Number(body?.lon);
  if (!device || !species || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return Response.json({ error: "device, species, lat, lon krävs" }, { status: 400 });
  }
  const at = Date.now();
  // anti-cheat (förenklad port av src/signals.ts): travel > 250 km/h -> 403, dygnscap 100
  const last = await env.DB.prepare(
    "SELECT lat, lon, at FROM signals WHERE app_id=? AND device=? ORDER BY at DESC LIMIT 1",
  ).bind(env.APP_ID ?? "svampradar", device).first<{ lat: number; lon: number; at: number }>();
  if (last) {
    const dtH = (at - last.at) / 3600000;
    const dLat = lat - last.lat, dLon = (lon - last.lon) * Math.cos((lat * Math.PI) / 180);
    const km = Math.sqrt(dLat * dLat + dLon * dLon) * 111;
    if (dtH > 0 && km / dtH > 250) return Response.json({ error: "Orealistisk förflyttning." }, { status: 403 });
  }
  const dayStart = at - (at % DAY_MS);
  const cnt = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM signals WHERE app_id=? AND device=? AND at>=?",
  ).bind(env.APP_ID ?? "svampradar", device, dayStart).first<{ n: number }>();
  if ((cnt?.n ?? 0) >= 100) return Response.json({ error: "Dagsgränsen nådd." }, { status: 429 });
  const score = Math.max(0, Math.min(100, Number(body?.score ?? 0) || 0));
  await env.DB.prepare(
    "INSERT INTO signals(app_id, device, alias, species, lat, lon, grid_lat, grid_lon, score, kind, at) VALUES(?,?,?,?,?,?,?,?,?,? ,?)",
  ).bind(
    env.APP_ID ?? "svampradar", device, aliasFor(device, env.APP_ID ?? "svampradar"), species,
    lat, lon, Math.round(lat / CELL_DEG) * CELL_DEG, Math.round(lon / CELL_DEG) * CELL_DEG,
    score, String(body?.kind ?? "report"), at,
  ).run();
  return Response.json({ ok: true });
}

export async function leaderboardData(env: Env, days: number): Promise<{ days: number; leaderboard: { alias: string; s: number; n: number }[] }> {
  await ensureSchema(env);
  const d = Math.max(1, Math.min(30, days || 5));
  const since = Date.now() - d * DAY_MS;
  const rows = await env.DB.prepare(
    "SELECT alias, SUM(score) AS s, COUNT(*) AS n FROM signals WHERE app_id=? AND at>=? GROUP BY alias ORDER BY s DESC LIMIT 10",
  ).bind(env.APP_ID ?? "svampradar", since).all<{ alias: string; s: number; n: number }>();
  return { days: d, leaderboard: rows.results };
}

export async function leaderboard(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const days = Math.max(1, Math.min(30, Number(url.searchParams.get("days") ?? 5) || 5));
  return Response.json(await leaderboardData(env, days));
}

export async function myScore(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const device = url.searchParams.get("device") ?? "";
  if (!device) return Response.json({ error: "device krävs" }, { status: 400 });
  await ensureSchema(env);
  const days = Math.max(1, Math.min(30, Number(url.searchParams.get("days") ?? 5) || 5));
  const since = Date.now() - days * DAY_MS;
  const row = await env.DB.prepare(
    "SELECT alias, SUM(score) AS s, COUNT(*) AS n FROM signals WHERE app_id=? AND device=? AND at>=? GROUP BY alias",
  ).bind(env.APP_ID ?? "svampradar", device, since).first<{ alias: string; s: number; n: number }>();
  return Response.json({ days, alias: aliasFor(device, env.APP_ID ?? "svampradar"), score: row?.s ?? 0, finds: row?.n ?? 0 });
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
    return Response.json({ ok: false, error: "invalid_payload", message: "Ogiltig enhet eller svampart." }, { status: 400 });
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
      { ok: false, error: "insufficient_referrals", message: "Bjud in en vän först — varje verifierad nedladdning ger 1 valfri belöningssvamp." },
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

export async function deleteDevice(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const device = url.searchParams.get("device") ?? "";
  if (!device) return Response.json({ error: "device krävs" }, { status: 400 });
  await ensureSchema(env);
  const app = env.APP_ID ?? "svampradar";
  await env.DB.prepare("DELETE FROM signals WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM devices WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM profiles WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM reward_ledger WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM referral_codes WHERE app_id=? AND device=?").bind(app, device).run();
  await env.DB.prepare("DELETE FROM referral_claims WHERE app_id=? AND (owner_device=? OR claimer_device=?)").bind(app, device, device).run();
  return Response.json({ ok: true, deleted: true }); // idempotent
}

export type { D1DatabaseLike };
