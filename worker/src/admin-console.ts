import type { Env } from "./cf-types.js";
import { runAdminDailyReport } from "./county_api";
import { getEnts, setEnts } from "./d1.js";
import { getAdminUiScript } from "./admin-console-ui.js";

const ADMIN_ORIGIN = "https://naturradar.se";
const RP_ID = "naturradar.se";
const COOKIE_NAME = "nr_adm_sess";
const SESSION_TTL_SEC = 7200;
const POW_DIFFICULTY = 16;

export const ADMIN_APPS = [
  { id: "svampradar", name: "Svampradar", subKind: "season", defaultStoreId: "6843344740", bg: "#112018", card: "#18281E", accent: "#C8922A", url: "https://naturradar.se/svamp/" },
  { id: "barradar", name: "Bärradar", subKind: "bar", defaultStoreId: "6850561445", bg: "#171B2E", card: "#202744", accent: "#C43E52", url: "https://naturradar.se/bar/" },
  { id: "blomradar", name: "Blomradar", subKind: "app", appSlugs: ["blommor", "blomradar"], defaultStoreId: "", bg: "#192B24", card: "#223A31", accent: "#C75B7A", url: "https://naturradar.se/blommor/" },
  { id: "ortradar", name: "Örtradar", subKind: "app", appSlugs: ["naturapoteket", "ortradar", "orter"], defaultStoreId: "", bg: "#1B271F", card: "#25352A", accent: "#B86B43", url: "https://naturradar.se/naturapoteket/" },
  { id: "pollenradar", name: "Pollenradar", subKind: "app", appSlugs: ["pollen", "pollenradar"], defaultStoreId: "", bg: "#12263A", card: "#1A344E", accent: "#D9822B", url: "https://naturradar.se/pollen/" },
] as const;

const VALID_APP_IDS = new Set<string>(["all", ...ADMIN_APPS.map((a) => a.id)]);

const enc = new TextEncoder();
const dec = new TextDecoder();
const toBuf = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(str: string): Uint8Array {
  const pad = str.replace(/-/g, "+").replace(/_/g, "/");
  const padded = pad + "===".slice((pad.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function randomToken(byteLen = 32): string {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return b64urlEncode(b);
}

async function sha256Bytes(data: Uint8Array | string): Promise<Uint8Array> {
  const raw = typeof data === "string" ? enc.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", toBuf(raw)));
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const h = await sha256Bytes(data);
  return Array.from(h).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSign(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", toBuf(enc.encode(secret)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, toBuf(enc.encode(msg)));
  return b64urlEncode(new Uint8Array(sig));
}

function constantTimeEq(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length || ab.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function hasLeadingZeroBits(hash: Uint8Array, bits: number): boolean {
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (hash[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = 0xff << (8 - remBits);
    if ((hash[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

function maskIp(ip: string): string {
  if (!ip) return "unknown";
  if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":") + "::*";
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.*` : "masked";
}

function escHtml(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function decodeCborItem(buf: Uint8Array, offset = 0): { val: any; next: number } {
  if (offset >= buf.length) throw new Error("CBOR EOF");
  const ib = buf[offset++];
  const major = ib >> 5;
  const info = ib & 0x1f;
  const readLen = (): number => {
    if (info < 24) return info;
    if (info === 24) return buf[offset++];
    if (info === 25) { const v = (buf[offset] << 8) | buf[offset + 1]; offset += 2; return v; }
    if (info === 26) { const v = new DataView(buf.buffer, buf.byteOffset + offset, 4).getUint32(0, false); offset += 4; return v; }
    if (info === 27) {
      const dv = new DataView(buf.buffer, buf.byteOffset + offset, 8);
      offset += 8;
      return dv.getUint32(0, false) * 4294967296 + dv.getUint32(4, false);
    }
    throw new Error("CBOR unsupported length");
  };
  if (major === 0) return { val: readLen(), next: offset };
  if (major === 1) return { val: -1 - readLen(), next: offset };
  if (major === 2) { const l = readLen(); const out = buf.slice(offset, offset + l); offset += l; return { val: out, next: offset }; }
  if (major === 3) { const l = readLen(); const out = dec.decode(buf.slice(offset, offset + l)); offset += l; return { val: out, next: offset }; }
  if (major === 4) {
    const arr: any[] = [];
    if (info === 31) {
      while (buf[offset] !== 0xff) { const r = decodeCborItem(buf, offset); arr.push(r.val); offset = r.next; }
      return { val: arr, next: offset + 1 };
    }
    const l = readLen();
    for (let i = 0; i < l; i++) { const r = decodeCborItem(buf, offset); arr.push(r.val); offset = r.next; }
    return { val: arr, next: offset };
  }
  if (major === 5) {
    const map = new Map<any, any>();
    if (info === 31) {
      while (buf[offset] !== 0xff) {
        const k = decodeCborItem(buf, offset);
        const v = decodeCborItem(buf, k.next);
        map.set(k.val, v.val);
        offset = v.next;
      }
      return { val: map, next: offset + 1 };
    }
    const l = readLen();
    for (let i = 0; i < l; i++) {
      const k = decodeCborItem(buf, offset);
      const v = decodeCborItem(buf, k.next);
      map.set(k.val, v.val);
      offset = v.next;
    }
    return { val: map, next: offset };
  }
  if (major === 6) { readLen(); return decodeCborItem(buf, offset); }
  if (major === 7) {
    if (info === 20) return { val: false, next: offset };
    if (info === 21) return { val: true, next: offset };
    if (info === 22 || info === 23) return { val: null, next: offset };
    if (info === 25) return { val: 0, next: offset + 2 };
    if (info === 26) return { val: 0, next: offset + 4 };
    if (info === 27) return { val: 0, next: offset + 8 };
    return { val: info, next: offset };
  }
  throw new Error("CBOR unknown major");
}

function derToP1363(der: Uint8Array): Uint8Array {
  let pos = 0;
  if (der[pos++] !== 0x30) throw new Error("Invalid DER sequence");
  const seqLen = der[pos++];
  if (seqLen & 0x80) pos += seqLen & 0x7f;
  const readInt32 = (): Uint8Array => {
    if (der[pos++] !== 0x02) throw new Error("Invalid DER int");
    const len = der[pos++];
    let slice = der.slice(pos, pos + len);
    pos += len;
    while (slice.length > 32 && slice[0] === 0x00) slice = slice.slice(1);
    if (slice.length > 32) throw new Error("ECDSA coordinate > 32 bytes");
    const out = new Uint8Array(32);
    out.set(slice, 32 - slice.length);
    return out;
  };
  const r = readInt32();
  const s = readInt32();
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(s, 32);
  return out;
}

let adminSchemaReady = false;
async function ensureAdminSchema(env: Env): Promise<void> {
  if (adminSchemaReady || !env.DB) return;
  const stmts = [
    "CREATE TABLE IF NOT EXISTS admin_passkeys (cred_id TEXT PRIMARY KEY, label TEXT NOT NULL, pub_key_b64 TEXT NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, purpose TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', ip_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, cred_id TEXT NOT NULL, ip_hash TEXT NOT NULL, ua_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_rate_limits (ip_hash TEXT PRIMARY KEY, ip_masked TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, window_start INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_security_log (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', ip_hash TEXT NOT NULL, ip_masked TEXT NOT NULL, country TEXT NOT NULL DEFAULT '', ua TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_apple_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, code_kind TEXT NOT NULL, tier_key TEXT NOT NULL, tier_label TEXT NOT NULL, code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'available', recipient_email TEXT, personal_note TEXT, redeem_url TEXT, batch_note TEXT, created_at INTEGER NOT NULL, sent_at INTEGER, UNIQUE(app_id, code))",
    "CREATE TABLE IF NOT EXISTS admin_app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS admin_blocked_devices (app_id TEXT NOT NULL, device TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (app_id, device))",
    "CREATE TABLE IF NOT EXISTS admin_report_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, date_sv TEXT NOT NULL, time_sv TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, headline TEXT NOT NULL, html_body TEXT NOT NULL, text_body TEXT NOT NULL, metrics_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL)",
  ];
  for (const sql of stmts) {
    await env.DB.prepare(sql).run();
  }
  const now = Date.now();
  for (const app of ADMIN_APPS) {
    if (app.defaultStoreId) {
      await env.DB.prepare("INSERT OR IGNORE INTO admin_app_config (key, value, updated_at) VALUES (?1, ?2, ?3)")
        .bind(`appstore_id:${app.id}`, app.defaultStoreId, now).run();
    }
  }
  adminSchemaReady = true;
}

let noticeCache: { at: number; map: Record<string, any> } | null = null;
export async function getActiveSystemNotice(env: Env, appId: string): Promise<Record<string, unknown> | null> {
  if (!env.DB) return null;
  const now = Date.now();
  if (!noticeCache || now - noticeCache.at > 30_000) {
    try {
      const rows = (await env.DB.prepare("SELECT key, value FROM admin_app_config WHERE key LIKE 'notice:%'").all<{ key: string; value: string }>()).results || [];
      const m: Record<string, any> = {};
      for (const r of rows) {
        try { m[r.key.slice(7)] = JSON.parse(r.value); } catch {}
      }
      noticeCache = { at: now, map: m };
    } catch {
      noticeCache = { at: now, map: {} };
    }
  }
  const specific = noticeCache.map[appId];
  if (specific && specific.enabled && specific.message) return specific;
  const globalN = noticeCache.map["all"];
  if (globalN && globalN.enabled && globalN.message) return globalN;
  return null;
}

function adminHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": ADMIN_ORIGIN,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-NR-Admin",
    "Vary": "Origin",
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    ...(extra || {}),
  };
}

function adminJson(payload: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...adminHeaders(extraHeaders) },
  });
}

async function clientContext(req: Request, env: Env) {
  const rawIp = (req.headers.get("CF-Connecting-IP") || "0.0.0.0").trim();
  const salt = (env.ADMIN_REPORT_SECRET || "nr-admin-salt").slice(0, 16);
  const ipHash = (await sha256Hex(`${salt}:ip:${rawIp}`)).slice(0, 24);
  const ua = (req.headers.get("User-Agent") || "").slice(0, 140);
  const uaHash = (await sha256Hex(`${salt}:ua:${ua}`)).slice(0, 24);
  const country = String((req as any).cf?.country || "").slice(0, 8);
  return { rawIp, ipMasked: maskIp(rawIp), ipHash, ua, uaHash, country };
}

async function logAdminSecurity(env: Env, ctx: { ipHash: string; ipMasked: string; country: string; ua: string }, kind: string, detail: string, penalty = 1): Promise<void> {
  if (!env.DB) return;
  const now = Date.now();
  await env.DB.prepare("INSERT INTO admin_security_log (kind, detail, ip_hash, ip_masked, country, ua, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(kind, detail.slice(0, 180), ctx.ipHash, ctx.ipMasked, ctx.country, ctx.ua, now).run().catch(() => {});
  if (penalty > 0) {
    const cur = await env.DB.prepare("SELECT fails, window_start, locked_until FROM admin_rate_limits WHERE ip_hash = ?1").bind(ctx.ipHash).first<{ fails: number; window_start: number; locked_until: number }>().catch(() => null);
    const inWin = cur && now - cur.window_start < 15 * 60_000;
    const fails = (inWin ? cur.fails : 0) + penalty;
    const winStart = inWin ? cur.window_start : now;
    const lockMs = fails >= 10 ? 6 * 3600_000 : (fails >= 5 ? 30 * 60_000 : 0);
    const lockedUntil = lockMs > 0 ? Math.max(cur?.locked_until || 0, now + lockMs) : (cur?.locked_until || 0);
    await env.DB.prepare(
      "INSERT INTO admin_rate_limits (ip_hash, ip_masked, fails, window_start, locked_until, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(ip_hash) DO UPDATE SET fails=excluded.fails, window_start=excluded.window_start, locked_until=excluded.locked_until, updated_at=excluded.updated_at"
    ).bind(ctx.ipHash, ctx.ipMasked, fails, winStart, lockedUntil, now).run().catch(() => {});
  }
}

async function isRateLimited(env: Env, ipHash: string): Promise<number> {
  const row = await env.DB.prepare("SELECT locked_until FROM admin_rate_limits WHERE ip_hash = ?1").bind(ipHash).first<{ locked_until: number }>().catch(() => null);
  const now = Date.now();
  return row && row.locked_until > now ? Math.ceil((row.locked_until - now) / 1000) : 0;
}

function getPowSecret(env: Env): string {
  return `${env.ADMIN_REPORT_SECRET || "nr-pow-fallback"}::pow-v1`;
}

async function verifyPow(env: Env, pow: any, ipHash: string): Promise<boolean> {
  if (!pow || typeof pow !== "object") return false;
  const seed = String(pow.seed || "");
  const nonce = String(pow.nonce ?? "");
  const expiresAt = Number(pow.expiresAt || 0);
  const sig = String(pow.sig || "");
  if (!seed || !nonce || !sig || Date.now() > expiresAt) return false;
  const expectedSig = await hmacSign(getPowSecret(env), `${seed}:${ipHash}:${POW_DIFFICULTY}:${expiresAt}`);
  if (!constantTimeEq(sig, expectedSig)) return false;
  const digest = await sha256Bytes(`${seed}:${nonce}`);
  return hasLeadingZeroBits(digest, POW_DIFFICULTY);
}

function readCookie(req: Request, name: string): string {
  const raw = req.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0 && part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return "";
}

async function getValidSession(req: Request, env: Env, ctx: { ipHash: string; uaHash: string }): Promise<{ credId: string; tokenHash: string } | null> {
  const tok = readCookie(req, COOKIE_NAME);
  if (!tok || tok.length < 24) return null;
  const tokenHash = await sha256Hex(`sess:${tok}`);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT cred_id, ua_hash, expires_at FROM admin_sessions WHERE token_hash = ?1").bind(tokenHash).first<{ cred_id: string; ua_hash: string; expires_at: number }>().catch(() => null);
  if (!row || row.expires_at < now || row.ua_hash !== ctx.uaHash) return null;
  await env.DB.prepare("UPDATE admin_sessions SET last_seen_at = ?1 WHERE token_hash = ?2").bind(now, tokenHash).run().catch(() => {});
  return { credId: row.cred_id, tokenHash };
}

async function createAdminSessionCookie(env: Env, credId: string, ctx: { ipHash: string; uaHash: string }): Promise<string> {
  const rawToken = randomToken(32);
  const tokenHash = await sha256Hex(`sess:${rawToken}`);
  const now = Date.now();
  await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at < ?1").bind(now).run().catch(() => {});
  await env.DB.prepare("INSERT INTO admin_sessions (token_hash, cred_id, ip_hash, ua_hash, expires_at, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)")
    .bind(tokenHash, credId, ctx.ipHash, ctx.uaHash, now + SESSION_TTL_SEC * 1000, now).run();
  return `${COOKIE_NAME}=${rawToken}; Path=/api/v1/admin; Max-Age=${SESSION_TTL_SEC}; HttpOnly; Secure; SameSite=Strict`;
}

async function getAppStoreIds(env: Env): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const a of ADMIN_APPS) out[a.id] = a.defaultStoreId;
  const rows = (await env.DB.prepare("SELECT key, value FROM admin_app_config WHERE key LIKE 'appstore_id:%'").all<{ key: string; value: string }>()).results || [];
  for (const r of rows) out[r.key.slice(12)] = r.value;
  return out;
}

export async function handleAdminConsoleRoute(
  request: Request,
  env: Env,
  url: URL,
  p: string,
  _bg: (task: Promise<unknown>) => void,
): Promise<Response> {
  if (p === "/api/v1/system-notice") {
    const appQ = (url.searchParams.get("app") || "all").trim().toLowerCase();
    const notice = await getActiveSystemNotice(env, VALID_APP_IDS.has(appQ) ? appQ : "all");
    return new Response(JSON.stringify({ ok: true, systemNotice: notice }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=30" },
    });
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: adminHeaders() });
  }
  if (!env.DB) return adminJson({ ok: false, error: "db_unavailable" }, 503);
  await ensureAdminSchema(env);

  const ctx = await clientContext(request, env);
  const origin = (request.headers.get("Origin") || "").trim();
  const referer = (request.headers.get("Referer") || "").trim();
  const isCsvDownload = request.method === "GET" && p === "/api/v1/admin/subscribers.csv";
  const hdrOk = (origin === ADMIN_ORIGIN && request.headers.get("X-NR-Admin") === "1") ||
    (isCsvDownload && referer.startsWith("https://naturradar.se/"));

  if (!hdrOk) {
    await logAdminSecurity(env, ctx, "bad_origin", `${request.method} ${p} origin=${origin || "-"}`, 2);
    return adminJson({ ok: false, error: "forbidden" }, 403);
  }

  const lockSec = await isRateLimited(env, ctx.ipHash);
  if (lockSec > 0) {
    return adminJson({ ok: false, error: "rate_limited", retryAfterSec: lockSec }, 429);
  }

  const pkCountRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM admin_passkeys").first<{ c: number }>();
  const bootstrapped = (pkCountRow?.c ?? 0) > 0;
  const session = await getValidSession(request, env, ctx);

  if (request.method === "GET" && p === "/api/v1/admin/session") {
    return adminJson({ ok: true, authenticated: Boolean(session), bootstrapped });
  }

  if (request.method === "POST" && p === "/api/v1/admin/pow") {
    const seed = randomToken(18);
    const expiresAt = Date.now() + 120_000;
    const sig = await hmacSign(getPowSecret(env), `${seed}:${ctx.ipHash}:${POW_DIFFICULTY}:${expiresAt}`);
    return adminJson({ ok: true, seed, difficulty: POW_DIFFICULTY, expiresAt, sig });
  }

  if (request.method === "POST" && p === "/api/v1/admin/webauthn/register-options") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    if (String(body.website || body.trap || "").trim() !== "") {
      await logAdminSecurity(env, ctx, "decoy_triggered", "Register decoy filled", 10);
      return adminJson({ ok: false, error: "blocked" }, 403);
    }
    if (!(await verifyPow(env, body.pow, ctx.ipHash))) {
      await logAdminSecurity(env, ctx, "pow_invalid", "Register PoW invalid", 2);
      return adminJson({ ok: false, error: "pow_failed" }, 400);
    }
    if (!session) {
      if (bootstrapped) {
        await logAdminSecurity(env, ctx, "bootstrap_locked", "Attempted register after bootstrap", 3);
        return adminJson({ ok: false, error: "bootstrap_locked" }, 403);
      }
      const expectedSecret = (env.ADMIN_REPORT_SECRET || "").trim();
      const givenSecret = String(body.bootstrapSecret || "").trim();
      if (expectedSecret.length < 16 || !constantTimeEq(givenSecret, expectedSecret)) {
        await logAdminSecurity(env, ctx, "bad_secret", "Wrong ADMIN_REPORT_SECRET during bootstrap", 3);
        return adminJson({ ok: false, error: "unauthorized" }, 401);
      }
    }
    const challenge = randomToken(32);
    const challengeId = randomToken(16);
    const label = String(body.label || "Mac / iPhone Passkey").trim().slice(0, 60) || "Passkey";
    const now = Date.now();
    await env.DB.prepare("DELETE FROM admin_challenges WHERE expires_at < ?1").bind(now).run();
    await env.DB.prepare("INSERT INTO admin_challenges (id, challenge, purpose, label, ip_hash, expires_at, created_at) VALUES (?1, ?2, 'register', ?3, ?4, ?5, ?6)")
      .bind(challengeId, challenge, label, ctx.ipHash, now + 120_000, now).run();
    const existing = (await env.DB.prepare("SELECT cred_id FROM admin_passkeys").all<{ cred_id: string }>()).results || [];
    return adminJson({
      ok: true,
      challengeId,
      publicKey: {
        rp: { id: RP_ID, name: "Naturradar Drift" },
        user: { id: b64urlEncode(enc.encode("naturradar-owner-v1")), name: "drift@naturradar.se", displayName: "Naturradar Admin" },
        challenge,
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        timeout: 60000,
        attestation: "none",
        excludeCredentials: existing.map((r) => ({ type: "public-key", id: r.cred_id, transports: ["internal", "hybrid"] })),
        authenticatorSelection: session
          ? { userVerification: "required", residentKey: "preferred" }
          : { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
      },
    });
  }

  if (request.method === "POST" && p === "/api/v1/admin/webauthn/register-verify") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const chId = String(body.challengeId || "");
    const now = Date.now();
    const ch = await env.DB.prepare("SELECT challenge, label, ip_hash, expires_at FROM admin_challenges WHERE id = ?1 AND purpose = 'register'")
      .bind(chId).first<{ challenge: string; label: string; ip_hash: string; expires_at: number }>();
    await env.DB.prepare("DELETE FROM admin_challenges WHERE id = ?1").bind(chId).run();
    if (!ch || ch.expires_at < now || ch.ip_hash !== ctx.ipHash) {
      await logAdminSecurity(env, ctx, "webauthn_reg_expired", "Invalid register challenge", 2);
      return adminJson({ ok: false, error: "challenge_expired" }, 400);
    }
    try {
      const clientBytes = b64urlDecode(String(body.clientDataJSON || ""));
      const clientObj = JSON.parse(dec.decode(clientBytes));
      if (clientObj.type !== "webauthn.create" || clientObj.origin !== ADMIN_ORIGIN || clientObj.challenge !== ch.challenge) {
        throw new Error("clientData mismatch");
      }
      const attBytes = b64urlDecode(String(body.attestationObject || ""));
      const attMap = decodeCborItem(attBytes, 0).val as Map<any, any>;
      const authData = attMap.get("authData") as Uint8Array;
      if (!(authData instanceof Uint8Array) || authData.length < 56) throw new Error("short authData");
      const expRpHash = await sha256Bytes(RP_ID);
      for (let i = 0; i < 32; i++) if (authData[i] !== expRpHash[i]) throw new Error("rpIdHash mismatch");
      const flags = authData[32];
      if ((flags & 0x01) === 0 || (flags & 0x04) === 0 || (flags & 0x40) === 0) throw new Error("UP/UV/AT flags missing");
      const signCount = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0, false);
      const credIdLen = new DataView(authData.buffer, authData.byteOffset + 53, 2).getUint16(0, false);
      const credIdBytes = authData.slice(55, 55 + credIdLen);
      const credIdB64 = b64urlEncode(credIdBytes);
      if (body.rawId && String(body.rawId) !== credIdB64) throw new Error("credId mismatch");
      const coseMap = decodeCborItem(authData.slice(55 + credIdLen), 0).val as Map<any, any>;
      if (coseMap.get(1) !== 2 || coseMap.get(3) !== -7 || coseMap.get(-1) !== 1) throw new Error("COSE not ES256 P-256");
      const x = coseMap.get(-2) as Uint8Array;
      const y = coseMap.get(-3) as Uint8Array;
      if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error("Invalid EC coords");
      const pubRaw = new Uint8Array(65);
      pubRaw[0] = 0x04;
      pubRaw.set(x, 1);
      pubRaw.set(y, 33);
      await crypto.subtle.importKey("raw", toBuf(pubRaw), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const rawTransports = Array.isArray(body.transports)
        ? body.transports.filter((t: unknown): t is string => typeof t === "string" && t.length < 24)
        : [];
      const transports = JSON.stringify([...new Set([...rawTransports, "internal", "hybrid"])].slice(0, 6));
      await env.DB.prepare("INSERT INTO admin_passkeys (cred_id, label, pub_key_b64, sign_count, transports, created_at, last_used_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)")
        .bind(credIdB64, ch.label, b64urlEncode(pubRaw), signCount, transports, now).run();
      await env.DB.prepare("DELETE FROM admin_rate_limits WHERE ip_hash = ?1").bind(ctx.ipHash).run().catch(() => {});
      const cookie = await createAdminSessionCookie(env, credIdB64, ctx);
      return adminJson({ ok: true, authenticated: true }, 200, { "Set-Cookie": cookie });
    } catch (e) {
      await logAdminSecurity(env, ctx, "webauthn_reg_failed", (e as Error).message, 2);
      return adminJson({ ok: false, error: "attestation_invalid" }, 400);
    }
  }

  if (request.method === "POST" && p === "/api/v1/admin/webauthn/login-options") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    if (String(body.website || body.trap || "").trim() !== "") {
      await logAdminSecurity(env, ctx, "decoy_triggered", "Login decoy filled", 10);
      return adminJson({ ok: false, error: "blocked" }, 403);
    }
    if (!(await verifyPow(env, body.pow, ctx.ipHash))) {
      await logAdminSecurity(env, ctx, "pow_invalid", "Login PoW invalid", 2);
      return adminJson({ ok: false, error: "pow_failed" }, 400);
    }
    if (!bootstrapped) return adminJson({ ok: false, error: "not_bootstrapped" }, 400);
    const pks = (await env.DB.prepare("SELECT cred_id, transports FROM admin_passkeys").all<{ cred_id: string; transports: string }>()).results || [];
    const challenge = randomToken(32);
    const challengeId = randomToken(16);
    const now = Date.now();
    await env.DB.prepare("DELETE FROM admin_challenges WHERE expires_at < ?1").bind(now).run();
    await env.DB.prepare("INSERT INTO admin_challenges (id, challenge, purpose, label, ip_hash, expires_at, created_at) VALUES (?1, ?2, 'login', '', ?3, ?4, ?5)")
      .bind(challengeId, challenge, ctx.ipHash, now + 120_000, now).run();
    return adminJson({
      ok: true,
      challengeId,
      publicKey: {
        rpId: RP_ID,
        challenge,
        timeout: 60000,
        userVerification: "required",
        allowCredentials: pks.map((k) => {
          let parsedTr: string[] = [];
          try {
            const parsed = JSON.parse(k.transports);
            if (Array.isArray(parsed)) parsedTr = parsed.filter((t: unknown): t is string => typeof t === "string" && t.length < 24);
          } catch {}
          const tr = [...new Set([...parsedTr, "internal", "hybrid"])];
          return { type: "public-key", id: k.cred_id, transports: tr };
        }),
      },
    });
  }

  if (request.method === "POST" && p === "/api/v1/admin/webauthn/login-verify") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const chId = String(body.challengeId || "");
    const now = Date.now();
    const ch = await env.DB.prepare("SELECT challenge, ip_hash, expires_at FROM admin_challenges WHERE id = ?1 AND purpose = 'login'")
      .bind(chId).first<{ challenge: string; ip_hash: string; expires_at: number }>();
    await env.DB.prepare("DELETE FROM admin_challenges WHERE id = ?1").bind(chId).run();
    if (!ch || ch.expires_at < now || ch.ip_hash !== ctx.ipHash) {
      await logAdminSecurity(env, ctx, "webauthn_login_expired", "Invalid login challenge", 2);
      return adminJson({ ok: false, error: "challenge_expired" }, 400);
    }
    try {
      const credId = String(body.rawId || body.id || "");
      const pk = await env.DB.prepare("SELECT cred_id, pub_key_b64, sign_count FROM admin_passkeys WHERE cred_id = ?1")
        .bind(credId).first<{ cred_id: string; pub_key_b64: string; sign_count: number }>();
      if (!pk) throw new Error("unknown_credential");
      const clientBytes = b64urlDecode(String(body.clientDataJSON || ""));
      const clientObj = JSON.parse(dec.decode(clientBytes));
      if (clientObj.type !== "webauthn.get" || clientObj.origin !== ADMIN_ORIGIN || clientObj.challenge !== ch.challenge) {
        throw new Error("clientData mismatch");
      }
      const authData = b64urlDecode(String(body.authenticatorData || ""));
      if (authData.length < 37) throw new Error("short authData");
      const expRpHash = await sha256Bytes(RP_ID);
      for (let i = 0; i < 32; i++) if (authData[i] !== expRpHash[i]) throw new Error("rpIdHash mismatch");
      const flags = authData[32];
      if ((flags & 0x01) === 0 || (flags & 0x04) === 0) throw new Error("UP/UV missing");
      const isBackupEligible = (flags & 0x08) !== 0;
      const newCount = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0, false);
      if (!isBackupEligible && (pk.sign_count > 0 || newCount > 0) && newCount <= pk.sign_count) throw new Error("signCount replay");
      const pubRaw = b64urlDecode(pk.pub_key_b64);
      const cryptoKey = await crypto.subtle.importKey("raw", toBuf(pubRaw), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const clientHash = await sha256Bytes(clientBytes);
      const signed = new Uint8Array(authData.length + 32);
      signed.set(authData, 0);
      signed.set(clientHash, authData.length);
      const sigP1363 = derToP1363(b64urlDecode(String(body.signature || "")));
      const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, cryptoKey, toBuf(sigP1363), toBuf(signed));
      if (!valid) throw new Error("invalid ECDSA signature");
      await env.DB.prepare("UPDATE admin_passkeys SET sign_count = ?1, last_used_at = ?2 WHERE cred_id = ?3")
        .bind(Math.max(pk.sign_count, newCount), now, pk.cred_id).run();
      await env.DB.prepare("DELETE FROM admin_rate_limits WHERE ip_hash = ?1").bind(ctx.ipHash).run().catch(() => {});
      const cookie = await createAdminSessionCookie(env, pk.cred_id, ctx);
      return adminJson({ ok: true, authenticated: true }, 200, { "Set-Cookie": cookie });
    } catch (e) {
      await logAdminSecurity(env, ctx, "webauthn_login_failed", (e as Error).message, 2);
      return adminJson({ ok: false, error: "assertion_invalid" }, 401);
    }
  }

  if (!session) {
    await logAdminSecurity(env, ctx, "admin_unauth", `${request.method} ${p}`, 1);
    return adminJson({ ok: false, error: "unauthorized" }, 401);
  }

  if (request.method === "POST" && p === "/api/v1/admin/logout") {
    await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?1").bind(session.tokenHash).run();
    return adminJson({ ok: true }, 200, { "Set-Cookie": `${COOKIE_NAME}=; Path=/api/v1/admin; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
  }

  if (request.method === "GET" && p === "/api/v1/admin/ui.js") {
    return new Response(getAdminUiScript(), {
      status: 200,
      headers: { "Content-Type": "application/javascript; charset=utf-8", ...adminHeaders() },
    });
  }

  const appParam = (url.searchParams.get("app") || "all").trim().toLowerCase();
  const appFilter = VALID_APP_IDS.has(appParam) ? appParam : "all";

  if (request.method === "GET" && p === "/api/v1/admin/overview") {
    const now = Date.now();
    const c24 = now - 86_400_000, c7 = now - 7 * 86_400_000, c30 = now - 30 * 86_400_000;
    const whereApp = appFilter === "all" ? "" : " AND app_id = ?4";
    const bindsBase: any[] = appFilter === "all" ? [c24, c7, c30] : [c24, c7, c30, appFilter];

    const pulse = await env.DB.prepare(
      `SELECT COUNT(*) AS txTotal, COALESCE(SUM(catalog_price_sek),0) AS sekTotal,
       COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?1 THEN 1 ELSE 0 END),0) AS tx24h,
       COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?1 THEN COALESCE(catalog_price_sek,0) ELSE 0 END),0) AS sek24h,
       COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?2 THEN 1 ELSE 0 END),0) AS tx7d,
       COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?2 THEN COALESCE(catalog_price_sek,0) ELSE 0 END),0) AS sek7d,
       COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?3 THEN 1 ELSE 0 END),0) AS tx30d,
       COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?3 THEN COALESCE(catalog_price_sek,0) ELSE 0 END),0) AS sek30d
       FROM purchase_log WHERE environment = 'Production'${whereApp}`
    ).bind(...bindsBase).first<any>().catch(() => ({}));

    const perAppPurchases = (await env.DB.prepare(
      "SELECT app_id, COUNT(*) AS tx, COALESCE(SUM(catalog_price_sek),0) AS sek FROM purchase_log WHERE environment = 'Production' GROUP BY app_id"
    ).all<any>().catch(() => ({ results: [] }))).results || [];

    const recentPurchases = (await env.DB.prepare(
      appFilter === "all"
        ? "SELECT app_id, transaction_id, device, product_id, entitlement, catalog_price_sek, currency, storefront, COALESCE(purchased_at, first_logged_at) AS ts FROM purchase_log WHERE environment = 'Production' ORDER BY ts DESC LIMIT 25"
        : "SELECT app_id, transaction_id, device, product_id, entitlement, catalog_price_sek, currency, storefront, COALESCE(purchased_at, first_logged_at) AS ts FROM purchase_log WHERE environment = 'Production' AND app_id = ?1 ORDER BY ts DESC LIMIT 25"
    ).bind(...(appFilter === "all" ? [] : [appFilter])).all<any>().catch(() => ({ results: [] }))).results || [];

    const latestSnap = await env.DB.prepare("SELECT id, date_sv, time_sv, kind, subject, headline, html_body, metrics_json, created_at FROM admin_report_snapshots ORDER BY id DESC LIMIT 1").first<any>().catch(() => null);
    const snapList = (await env.DB.prepare("SELECT id, date_sv, time_sv, kind, subject, created_at FROM admin_report_snapshots ORDER BY id DESC LIMIT 12").all<any>().catch(() => ({ results: [] }))).results || [];

    const codeBalances = (await env.DB.prepare(
      appFilter === "all"
        ? "SELECT app_id, code_kind, tier_key, tier_label, SUM(CASE WHEN status='available' THEN 1 ELSE 0 END) AS available, SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent FROM admin_apple_codes GROUP BY app_id, code_kind, tier_key ORDER BY app_id, tier_label"
        : "SELECT app_id, code_kind, tier_key, tier_label, SUM(CASE WHEN status='available' THEN 1 ELSE 0 END) AS available, SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent FROM admin_apple_codes WHERE app_id = ?1 GROUP BY app_id, code_kind, tier_key ORDER BY tier_label"
    ).bind(...(appFilter === "all" ? [] : [appFilter])).all<any>()).results || [];

    const sentCodes = (await env.DB.prepare(
      appFilter === "all"
        ? "SELECT id, app_id, code_kind, tier_label, code, recipient_email, personal_note, sent_at FROM admin_apple_codes WHERE status='sent' ORDER BY sent_at DESC LIMIT 20"
        : "SELECT id, app_id, code_kind, tier_label, code, recipient_email, personal_note, sent_at FROM admin_apple_codes WHERE status='sent' AND app_id = ?1 ORDER BY sent_at DESC LIMIT 20"
    ).bind(...(appFilter === "all" ? [] : [appFilter])).all<any>()).results || [];

    const storeIds = await getAppStoreIds(env);
    const noticesRows = (await env.DB.prepare("SELECT key, value FROM admin_app_config WHERE key LIKE 'notice:%'").all<{ key: string; value: string }>()).results || [];
    const notices: Record<string, any> = {};
    for (const r of noticesRows) { try { notices[r.key.slice(7)] = JSON.parse(r.value); } catch {} }

    const sSv = await env.DB.prepare("SELECT COUNT(*) AS tot, COALESCE(SUM(CASE WHEN verified_at IS NOT NULL THEN 1 ELSE 0 END),0) AS ver FROM season_subscriptions").first<any>().catch(() => ({ tot: 0, ver: 0 }));
    const sBar = await env.DB.prepare("SELECT COUNT(*) AS tot, COALESCE(SUM(CASE WHEN verified_at IS NOT NULL THEN 1 ELSE 0 END),0) AS ver FROM bar_subscriptions").first<any>().catch(() => ({ tot: 0, ver: 0 }));
    const sApps = (await env.DB.prepare("SELECT app_slug, COUNT(*) AS tot, COALESCE(SUM(CASE WHEN verified_at IS NOT NULL THEN 1 ELSE 0 END),0) AS ver FROM app_subscriptions GROUP BY app_slug").all<any>().catch(() => ({ results: [] }))).results || [];

    const subSummary: Record<string, { total: number; verified: number }> = {
      svampradar: { total: sSv?.tot ?? 0, verified: sSv?.ver ?? 0 },
      barradar: { total: sBar?.tot ?? 0, verified: sBar?.ver ?? 0 },
      blomradar: { total: 0, verified: 0 },
      ortradar: { total: 0, verified: 0 },
      pollenradar: { total: 0, verified: 0 },
    };
    for (const r of sApps) {
      const sl = String(r.app_slug || "").toLowerCase();
      const target = sl.startsWith("blom") ? "blomradar" : ((sl.startsWith("natur") || sl.startsWith("ort")) ? "ortradar" : (sl.startsWith("pollen") ? "pollenradar" : ""));
      if (target) { subSummary[target].total += Number(r.tot || 0); subSummary[target].verified += Number(r.ver || 0); }
    }

    return adminJson({
      ok: true,
      appFilter,
      apps: ADMIN_APPS,
      pulse,
      perAppPurchases,
      recentPurchases,
      latestSnapshot: latestSnap,
      snapshots: snapList,
      codeBalances,
      sentCodes,
      storeIds,
      notices,
      subSummary,
    });
  }

  if (request.method === "GET" && p === "/api/v1/admin/report/snapshot") {
    const id = Number(url.searchParams.get("id") || 0);
    const snap = id > 0
      ? await env.DB.prepare("SELECT * FROM admin_report_snapshots WHERE id = ?1").bind(id).first<any>()
      : await env.DB.prepare("SELECT * FROM admin_report_snapshots ORDER BY id DESC LIMIT 1").first<any>();
    return adminJson({ ok: true, snapshot: snap });
  }

  if (request.method === "POST" && p === "/api/v1/admin/report/run") {
    const body = (await request.json().catch(() => ({}))) as { sendEmail?: boolean };
    const sendEmail = body.sendEmail === true;
    const res = await runAdminDailyReport(env, { force: true, skipEmail: !sendEmail });
    const latest = await env.DB.prepare("SELECT * FROM admin_report_snapshots ORDER BY id DESC LIMIT 1").first<any>();
    return adminJson({ ok: true, reportResult: res, snapshot: latest });
  }

  if (request.method === "POST" && p === "/api/v1/admin/codes/import") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const appId = String(body.appId || "").trim().toLowerCase();
    if (!VALID_APP_IDS.has(appId) || appId === "all") return adminJson({ ok: false, error: "Välj en specifik app" }, 400);
    const codeKind = body.codeKind === "promo" ? "promo" : "offer";
    const tierKey = String(body.tierKey || "arskort_2027").trim().toLowerCase().replace(/[^a-z0-9._:-]/g, "_").slice(0, 64) || "arskort_2027";
    const tierLabel = String(body.tierLabel || tierKey).trim().slice(0, 80);
    const batchNote = String(body.batchNote || "").trim().slice(0, 120);
    const extracted: string[] = [];
    const headerSkip = new Set(["CODE", "CODES", "OFFERCODE", "OFFERCODES", "PROMOCODE", "REDEMPTIONURL", "REDEEMURL", "URL", "EXPIRES", "EXPIRATIONDATE"]);
    for (const rawLine of String(body.codesText || "").split(/\r?\n/)) {
      const ln = rawLine.trim();
      if (!ln) continue;
      const urlCodeMatch = /[?&]code=([A-Za-z0-9-]{6,64})/i.exec(ln);
      if (urlCodeMatch) {
        extracted.push(urlCodeMatch[1].toUpperCase());
        continue;
      }
      const cols = ln.split(/[,;\t]+/).map((c) => c.trim().replace(/^["']|["']$/g, ""));
      if (cols.length >= 2 && /https?:\/\//i.test(cols[1])) {
        const c0 = cols[0].toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (c0.length >= 6 && c0.length <= 64 && !headerSkip.has(c0.replace(/-/g, ""))) extracted.push(c0);
        continue;
      }
      for (const tok of cols) {
        if (/https?:\/\/|apple\.com/i.test(tok)) continue;
        const clean = tok.toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (clean.length >= 6 && clean.length <= 64 && /[A-Z]/.test(clean) && !/^\d{4}-\d{2}-\d{2}/.test(clean) && !headerSkip.has(clean.replace(/-/g, ""))) {
          extracted.push(clean);
        }
      }
    }
    const unique = [...new Set(extracted)];
    if (!unique.length) return adminJson({ ok: false, error: "Inga giltiga koder hittades i texten/CSV-filen" }, 400);
    let imported = 0, skipped = 0;
    const now = Date.now();
    const CHUNK = 16;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const placeholders = slice.map(() => `(?, ?, ?, ?, ?, 'available', ?, ${now})`).join(", ");
      const binds: string[] = [];
      for (const code of slice) {
        binds.push(appId, codeKind, tierKey, tierLabel, code, batchNote);
      }
      const r = await env.DB.prepare(
        `INSERT OR IGNORE INTO admin_apple_codes (app_id, code_kind, tier_key, tier_label, code, status, batch_note, created_at) VALUES ${placeholders}`
      ).bind(...binds).run() as { meta?: { changes?: number } };
      const chg = Number(r?.meta?.changes ?? 0);
      imported += chg;
      skipped += Math.max(0, slice.length - chg);
    }
    return adminJson({ ok: true, imported, skipped });
  }

  const buildGiftCopy = (opts: {
    appId: string;
    appMeta: (typeof ADMIN_APPS)[number];
    codeKind: string;
    tierKey: string;
    tierLabel: string;
    code: string;
    greeting: string;
    storeId: string;
    supportEmail: string;
  }) => {
    const { appId, appMeta, codeKind, tierKey, tierLabel, code, greeting, storeId, supportEmail } = opts;
    const redeemUrl = codeKind === "offer" && storeId
      ? `https://apps.apple.com/redeem?ctx=offercodes&id=${encodeURIComponent(storeId)}&code=${encodeURIComponent(code)}`
      : `https://apps.apple.com/redeem?code=${encodeURIComponent(code)}`;
    const appDownloadUrl = appId === "svampradar"
      ? "https://naturradar.se/r/appstore?src=gift"
      : (appId === "barradar"
          ? "https://naturradar.se/r/bar-appstore?src=gift"
          : (storeId ? `https://apps.apple.com/se/app/id${encodeURIComponent(storeId)}` : appMeta.url));

    const tk = tierKey.toLowerCase();
    const tierBenefit = (tk.includes("topspots") || tk.includes("arskort"))
      ? "Ger dig alla toppställen i kartan, aktuella regn- & säsongsprognoser samt offlinekartor som fungerar utan mobiltäckning."
      : ((tk.includes("all_") || tk.includes("alla_arter"))
          ? "Låser upp samtliga arter i hela katalogen permanent på ditt Apple-ID – ett engångstillägg utan utgångsdatum."
          : "Låser upp din gåva permanent på ditt Apple-ID helt utan kostnad.");

    const appStory = appId === "svampradar"
      ? "Svampradar hjälper dig att hitta lovande svampskogar utifrån skogstyp, markfukt och regn, spara dina egna hemliga svampställen privat på telefonen (utan konto) och hitta tillbaka till bilen med kompassen i iPhone eller Apple Watch."
      : (appId === "barradar"
          ? "Bärradar visar vägen till bärrika myrar, soliga skogsbryn, tallhedar och kustsnår med mognads- och frostkoll, privata favoritställen på din egen telefon (utan konto) och kompass direkt i iPhone och Apple Watch."
          : `${appMeta.name} guidar dig rätt i svensk natur med lokala prognoser och privata favoritställen utan krav på konto.`);

    const sisterPromoSms = appId === "svampradar"
      ? "Tips! Plockar du även bär? Prova vår systerapp Bärradar gratis i App Store (3 bärarter ingår från start) och se fria svenska artguider & länsprognoser på https://naturradar.se"
      : (appId === "barradar"
          ? "Tips! Plockar du även svamp? Prova systerappen Svampradar gratis i App Store (5 svamparter ingår från start) och se fria svenska artguider & länsprognoser på https://naturradar.se"
          : "Tips! Upptäck våra svenska naturappar Svampradar & Bärradar gratis i App Store samt artguider och länsprognoser på https://naturradar.se");

    const appLogoMap: Record<string, string> = {
      svampradar: "https://naturradar.se/assets/brand/appicon-svampradar.png?v=1",
      barradar: "https://naturradar.se/assets/brand/appicon-barradar.png?v=1",
      blomradar: "https://naturradar.se/assets/brand/logo-blomradar.png?v=3",
      ortradar: "https://naturradar.se/assets/brand/logo-ortradar.png?v=3",
      pollenradar: "https://naturradar.se/assets/brand/logo-pollenradar.png?v=3",
    };
    const appLogoUrl = appLogoMap[appId] || appLogoMap.svampradar;

    const sisterCardHtml = appId === "svampradar"
      ? `<div style="margin-top:10px;padding:12px 14px;background:rgba(0,0,0,0.22);border-radius:12px;border:1px solid rgba(255,253,248,0.12);">
           <table role="presentation" style="width:100%;border-collapse:collapse;"><tr>
             <td style="width:58px;vertical-align:top;padding:2px 12px 0 0;">
               <img src="${appLogoMap.barradar}" width="50" height="50" alt="Bärradar" style="display:block;width:50px;height:50px;border-radius:12px;border:1px solid rgba(247,218,150,0.32);">
             </td>
             <td style="vertical-align:top;padding:0;">
               <div style="font-weight:700;color:#F7DA96;margin-bottom:4px;">Plockar du även vilda bär? Prova nya Bärradar gratis!</div>
               <p style="margin:0 0 8px;font-size:13px;color:rgba(255,253,248,0.88);">Vår nya systerapp <strong>Bärradar</strong> visar vägen till 17 vilda svenska bärarter – från sommarens smultron och hjortron till frostnupna slånbär och tranbär. Blåbär, nypon och kråkbär ingår gratis direkt vid nedladdning.</p>
               <a href="https://naturradar.se/r/bar-appstore?src=gift_promo" style="color:#F7DA96;font-weight:700;font-size:13px;text-decoration:underline;">Hämta Bärradar gratis i App Store →</a>
             </td>
           </tr></table>
         </div>`
      : (appId === "barradar"
          ? `<div style="margin-top:10px;padding:12px 14px;background:rgba(0,0,0,0.22);border-radius:12px;border:1px solid rgba(255,253,248,0.12);">
               <table role="presentation" style="width:100%;border-collapse:collapse;"><tr>
                 <td style="width:58px;vertical-align:top;padding:2px 12px 0 0;">
                   <img src="${appLogoMap.svampradar}" width="50" height="50" alt="Svampradar" style="display:block;width:50px;height:50px;border-radius:12px;border:1px solid rgba(247,218,150,0.32);">
                 </td>
                 <td style="vertical-align:top;padding:0;">
                   <div style="font-weight:700;color:#F7DA96;margin-bottom:4px;">Plockar du även svamp? Prova Svampradar gratis!</div>
                   <p style="margin:0 0 8px;font-size:13px;color:rgba(255,253,248,0.88);">Systerappen <strong>Svampradar</strong> täcker 55 svenska svamparter med regn- och säsongsprognoser samt förväxlingsöversikt. 5 svamparter ingår gratis direkt från start.</p>
                   <a href="https://naturradar.se/r/appstore?src=gift_promo" style="color:#F7DA96;font-weight:700;font-size:13px;text-decoration:underline;">Hämta Svampradar gratis i App Store →</a>
                 </td>
               </tr></table>
             </div>`
          : `<div style="margin-top:10px;padding:12px 14px;background:rgba(0,0,0,0.22);border-radius:12px;border:1px solid rgba(255,253,248,0.12);">
               <div style="font-weight:700;color:#F7DA96;margin-bottom:4px;">Upptäck Svampradar &amp; Bärradar gratis på App Store</div>
               <p style="margin:0;font-size:13px;color:rgba(255,253,248,0.88);">Prova <a href="https://naturradar.se/r/appstore?src=gift_promo" style="color:#F7DA96;font-weight:700;">Svampradar</a> (55 svamparter) och <a href="https://naturradar.se/r/bar-appstore?src=gift_promo" style="color:#F7DA96;font-weight:700;">Bärradar</a> (17 vilda bärarter) kostnadsfritt på iPhone.</p>
             </div>`);

    const isSingleGift = tk.includes("single") || tk.includes("enskild");
    const smsIntro = greeting || `Hej! Här får du en personlig gåva från Naturradar.se: ${tierLabel} i ${appMeta.name} för iPhone & Apple Watch (0 kr, inget abonnemang).`;
    const smsStep3 = isSingleGift
      ? `3. Öppna ${appMeta.name} – en gåvoväljare öppnas automatiskt där du själv väljer vilken art du vill låsa upp permanent (0 kr)!`
      : `3. Öppna ${appMeta.name} – din gåva aktiveras automatiskt utan att du behöver trycka på någon prisknapp! (Syns den inte direkt: öppna Affär → Återställ köp.)`;
    const smsText = [
      smsIntro,
      tierBenefit,
      "",
      "Så här aktiverar du gåvan direkt på din iPhone:",
      "",
      `1. Hämta först ${appMeta.name} gratis i App Store (hoppa över om du redan har appen):`,
      appDownloadUrl,
      "",
      "2. Tryck på din personliga gåvolänk:",
      redeemUrl,
      `(App Store visar 0,00 kr – godkänn med Face ID eller Touch ID. Kod vid behov: ${code})`,
      "",
      smsStep3,
      "",
      sisterPromoSms,
    ].join("\n");

    const greetingHtml = greeting
      ? `<div style="background:rgba(255,253,248,0.08);border-left:3px solid ${appMeta.accent};padding:13px 15px;border-radius:10px;margin:0 0 18px;font-size:15px;color:#FFFDF8;">${escHtml(greeting).replace(/\n/g, "<br>")}</div>`
      : `<p style="margin:0 0 14px;font-size:15px;color:#FFFDF8;">Hej och varmt välkommen ut i skog och mark!</p>`;

    const subject = `Din gåva till ${appMeta.name}: ${tierLabel} (0 kr)`;
    const html = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 12px;background:${appMeta.bg};color:#FFFDF8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.58;">
  <div style="max-width:560px;margin:0 auto;background:${appMeta.card};border:1px solid rgba(255,253,248,0.18);border-radius:18px;padding:26px;">
    <table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 16px;">
      <tr>
        <td style="width:82px;vertical-align:middle;padding:0 14px 0 0;">
          <img src="${escHtml(appLogoUrl)}" width="68" height="68" alt="${escHtml(appMeta.name)} appikon" style="display:block;width:68px;height:68px;border-radius:16px;border:1px solid rgba(247,218,150,0.40);box-shadow:0 6px 16px rgba(0,0,0,0.38);">
        </td>
        <td style="vertical-align:middle;padding:0;">
          <div style="font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:${appMeta.accent};font-weight:700;margin-bottom:4px;">${escHtml(appMeta.name)} · En gåva från Naturradar.se</div>
          <h1 style="margin:0;font-size:21px;line-height:1.24;color:#FFFDF8;">Du har fått ${escHtml(tierLabel)} i ${escHtml(appMeta.name)}!</h1>
        </td>
      </tr>
    </table>
    ${greetingHtml}
    <div style="background:rgba(255,253,248,0.06);border:1px solid rgba(247,218,150,0.26);border-radius:12px;padding:13px 15px;margin:0 0 18px;font-size:14px;color:rgba(255,253,248,0.92);">
      <strong style="color:#F7DA96;">Vad som ingår i din gåva:</strong> ${escHtml(tierBenefit)} Allt är en ren engångsgåva på <strong>0,00 kr</strong> – inget abonnemang och ingen automatisk förnyelse.
    </div>

    <div style="background:rgba(247,218,150,0.12);border:1px solid rgba(247,218,150,0.34);border-radius:10px;padding:10px 13px;margin:0 0 18px;font-size:13.5px;color:#F7DA96;">
      <strong>Tips innan du börjar:</strong> Öppna det här mejlet direkt på din <strong>iPhone</strong> (eller iPad) när du trycker på steg 1 och 2 nedan.
    </div>

    <div style="background:rgba(0,0,0,0.22);border:1px solid rgba(255,253,248,0.14);border-radius:14px;padding:16px;margin:0 0 14px;">
      <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#F7DA96;margin-bottom:4px;">Steg 1 av 3</div>
      <div style="font-size:16px;font-weight:700;color:#FFFDF8;margin-bottom:6px;">Hämta ${escHtml(appMeta.name)} gratis i App Store</div>
      <p style="margin:0 0 12px;font-size:13.5px;color:rgba(255,253,248,0.84);">Har du redan ${escHtml(appMeta.name)} installerad på din iPhone kan du hoppa direkt till Steg 2.</p>
      <a href="${escHtml(appDownloadUrl)}" style="display:inline-block;background:rgba(255,253,248,0.12);border:1px solid rgba(255,253,248,0.28);color:#FFFDF8;text-decoration:none;font-weight:700;font-size:14px;padding:10px 18px;border-radius:10px;">1. Ladda ner ${escHtml(appMeta.name)} (gratis)</a>
    </div>

    <div style="background:rgba(0,0,0,0.28);border:1px solid rgba(247,218,150,0.34);border-radius:14px;padding:18px 16px;margin:0 0 14px;">
      <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#F7DA96;margin-bottom:4px;">Steg 2 av 3</div>
      <div style="font-size:16px;font-weight:700;color:#FFFDF8;margin-bottom:8px;">Aktivera din gåva på ditt Apple-ID (0,00 kr)</div>
      <p style="margin:0 0 14px;font-size:13.5px;color:rgba(255,253,248,0.88);">Tryck på knappen nedan på din iPhone. App Store visar då sin vanliga bekräftelseruta men med priset <strong>0,00 kr</strong> – godkänn med <strong>Face ID eller Touch ID</strong> (dubbelklick på sidoknappen). Ingen kostnad dras.</p>
      <div style="text-align:center;margin:14px 0;">
        <a href="${escHtml(redeemUrl)}" style="display:inline-block;background:${appMeta.accent};color:#FFFDF8;text-decoration:none;font-weight:800;font-size:16px;padding:14px 24px;border-radius:12px;">2. Aktivera min gåva gratis i App Store</a>
      </div>
      <div style="background:rgba(0,0,0,0.30);border:1px dashed rgba(255,253,248,0.24);border-radius:10px;padding:10px;text-align:center;margin-top:12px;">
        <div style="font-size:11.5px;color:rgba(255,253,248,0.68);">Din personliga engångskod (om du vill klistra in den manuellt under Affär → Lös in App Store-kod):</div>
        <div style="font-size:18px;font-weight:800;letter-spacing:0.08em;color:#F7DA96;margin-top:3px;font-family:ui-monospace,SFMono-Regular,monospace;">${escHtml(code)}</div>
      </div>
    </div>

    <div style="background:rgba(0,0,0,0.22);border:1px solid rgba(255,253,248,0.14);border-radius:14px;padding:16px;margin:0 0 20px;">
      <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#F7DA96;margin-bottom:4px;">Steg 3 av 3</div>
      <div style="font-size:16px;font-weight:700;color:#FFFDF8;margin-bottom:6px;">Öppna ${escHtml(appMeta.name)} – klart att ge sig ut!</div>
      <p style="margin:0;font-size:13.5px;color:rgba(255,253,248,0.86);">${isSingleGift
        ? "Öppna appen så visas en <strong>gåvoväljare (0 kr)</strong> automatiskt där du väljer vilken art du vill låsa upp permanent – du ska alltså <strong>inte</strong> trycka på någon 39 kr-knapp."
        : "Öppna appen så aktiveras din gåva automatiskt på ditt Apple-ID – du behöver <strong>inte</strong> trycka på någon prisknapp i appen. <em>(Om upplåsningen inte syns med en gång öppnar du bara <strong>Affär</strong> inne i appen och trycker på <strong>Återställ köp</strong> längst ner.)</em>"}</p>
    </div>

    <div style="background:rgba(255,253,248,0.05);border:1px solid rgba(247,218,150,0.24);border-radius:14px;padding:16px;margin:0 0 16px;font-size:13.5px;color:rgba(255,253,248,0.9);">
      <div style="font-weight:800;font-size:15px;color:#FFFDF8;margin-bottom:6px;">Upptäck mer på Naturradar.se &amp; våra systerappar</div>
      <p style="margin:0 0 10px;">${escHtml(appStory)}</p>
      <p style="margin:0 0 10px;">På <a href="https://naturradar.se" style="color:#F7DA96;font-weight:700;">naturradar.se</a> hittar du fria svenska artguider med fältfoton, förväxlingskoll, utskriftsvänliga säsongskalendrar och lokala länsprognoser – och kan bevaka våra kommande naturappar <strong>Blomradar</strong>, <strong>Örtradar</strong> och <strong>Pollenradar</strong>.</p>
      ${sisterCardHtml}
    </div>

    <p style="margin:14px 0 0;font-size:12px;color:rgba(255,253,248,0.62);border-top:1px solid rgba(255,253,248,0.1);padding-top:10px;">Undrar du över något eller vill ha hjälp att komma igång? Svara direkt på det här mejlet eller skriv till <a href="mailto:${escHtml(supportEmail)}" style="color:#F7DA96;">${escHtml(supportEmail)}</a> så hjälper vi dig gärna.</p>
  </div>
</body></html>`;

    return { subject, redeemUrl, appDownloadUrl, smsText, html };
  };

  if (request.method === "POST" && p === "/api/v1/admin/codes/update-recipient") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const appId = String(body.appId || "").trim().toLowerCase();
    const code = String(body.code || "").trim().toUpperCase();
    const recipient = String(body.recipient || "").trim().slice(0, 120);
    if (!appId || !code || !recipient) {
      return adminJson({ ok: false, error: "App, kod och mottagare krävs" }, 400);
    }
    await env.DB.prepare(
      "UPDATE admin_apple_codes SET recipient_email = ?1 WHERE app_id = ?2 AND code = ?3"
    ).bind(recipient, appId, code).run();
    return adminJson({ ok: true, recipient });
  }

  if (request.method === "POST" && p === "/api/v1/admin/codes/preview") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const appId = String(body.appId || "svampradar").trim().toLowerCase();
    const appMeta = ADMIN_APPS.find((a) => a.id === appId) || ADMIN_APPS[0];
    const codeKind = body.codeKind === "promo" ? "promo" : "offer";
    const tierKey = String(body.tierKey || "topspots_2027").trim().toLowerCase();
    const tierLabel = String(body.tierLabel || "Årskort Pro 2027").trim().slice(0, 80);
    const greeting = String(body.greeting || "").trim().slice(0, 500);
    const storeIds = await getAppStoreIds(env);
    const copy = buildGiftCopy({
      appId: appMeta.id,
      appMeta,
      codeKind,
      tierKey,
      tierLabel,
      code: "EXEMPEL-KOD-2027",
      greeting,
      storeId: (storeIds[appMeta.id] || "").trim(),
      supportEmail: (env.SUPPORT_EMAIL || "support@naturradar.se").trim(),
    });
    return adminJson({ ok: true, ...copy });
  }

  if (request.method === "POST" && p === "/api/v1/admin/codes/send") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const appId = String(body.appId || "").trim().toLowerCase();
    const appMeta = ADMIN_APPS.find((a) => a.id === appId);
    if (!appMeta) return adminJson({ ok: false, error: "Ogiltig app" }, 400);
    const channel = body.channel === "sms" ? "sms" : "email";
    const codeKind = body.codeKind === "promo" ? "promo" : "offer";
    const tierKey = String(body.tierKey || "").trim().toLowerCase();
    const greeting = String(body.greeting || "").trim().slice(0, 500);
    const email = String(body.email || "").trim().toLowerCase();
    const rawPhone = String(body.phone || "").trim();
    const smsLabel = String(body.recipientNote || rawPhone || "SMS-utskick").trim().slice(0, 90);

    if (channel === "email") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return adminJson({ ok: false, error: "Ogiltig e-postadress" }, 400);
      if (!(env.RESEND_API_KEY || "").trim()) return adminJson({ ok: false, error: "RESEND_API_KEY saknas i Worker" }, 503);
    }

    const row = await env.DB.prepare(
      "SELECT id, code, tier_label FROM admin_apple_codes WHERE app_id = ?1 AND code_kind = ?2 AND tier_key = ?3 AND status = 'available' ORDER BY id ASC LIMIT 1"
    ).bind(appId, codeKind, tierKey).first<{ id: number; code: string; tier_label: string }>();
    if (!row) return adminJson({ ok: false, error: "Inga lediga koder kvar i valt saldo" }, 404);

    const storeIds = await getAppStoreIds(env);
    const copy = buildGiftCopy({
      appId,
      appMeta,
      codeKind,
      tierKey,
      tierLabel: row.tier_label,
      code: row.code,
      greeting,
      storeId: (storeIds[appId] || "").trim(),
      supportEmail: (env.SUPPORT_EMAIL || "support@naturradar.se").trim(),
    });

    const now = Date.now();
    const storedRecipient = channel === "sms" ? `SMS: ${smsLabel}` : email;
    const claim = await env.DB.prepare(
      "UPDATE admin_apple_codes SET status='sent', recipient_email=?1, personal_note=?2, redeem_url=?3, sent_at=?4 WHERE id=?5 AND status='available'"
    ).bind(storedRecipient, greeting, copy.redeemUrl, now, row.id).run() as { meta?: { changes?: number } };
    if (!claim?.meta?.changes) return adminJson({ ok: false, error: "Koden hann bokas, försök igen" }, 409);

    if (channel === "sms") {
      return adminJson({
        ok: true,
        channel: "sms",
        code: row.code,
        tierLabel: row.tier_label,
        recipient: storedRecipient,
        redeemUrl: copy.redeemUrl,
        smsText: copy.smsText,
      });
    }

    const apiKey = (env.RESEND_API_KEY || "").trim();
    const mailRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: (env.RESEND_FROM || "Naturradar <noreply@naturradar.se>").trim(),
        to: [email],
        reply_to: (env.SUPPORT_EMAIL || "support@naturradar.se").trim(),
        subject: copy.subject,
        html: copy.html,
        text: copy.smsText,
      }),
    }).catch(() => null);

    if (!mailRes || !mailRes.ok) {
      const errTxt = mailRes ? (await mailRes.text().catch(() => "resend_error")).slice(0, 200) : "network_error";
      await env.DB.prepare("UPDATE admin_apple_codes SET status='available', recipient_email=NULL, personal_note=NULL, redeem_url=NULL, sent_at=NULL WHERE id=?1").bind(row.id).run();
      return adminJson({ ok: false, error: `Resend-fel: ${errTxt}` }, 502);
    }
    const dateSv = new Date(now).toISOString().slice(0, 10);
    await env.DB.prepare("INSERT INTO email_send_log (kind, recipient, subject, status, sent_at, date_sv) VALUES ('apple-code', ?1, ?2, 'sent', ?3, ?4)")
      .bind(email, copy.subject, now, dateSv).run().catch(() => {});
    return adminJson({ ok: true, channel: "email", code: row.code, tierLabel: row.tier_label, recipient: email, redeemUrl: copy.redeemUrl });
  }

  if (request.method === "GET" && p === "/api/v1/admin/users") {
    const q = (url.searchParams.get("q") || "").trim();
    const like = `%${q}%`;
    const rows = q
      ? ((await env.DB.prepare(
          `SELECT d.app_id, d.device, d.ents, d.updated_at, n.alias,
           (SELECT COUNT(*) FROM signals s WHERE s.app_id = d.app_id AND s.device = d.device) AS sig_count,
           (SELECT COUNT(*) FROM verified_transactions v WHERE v.app_id = d.app_id AND v.device = d.device AND v.environment != 'Production') AS sandbox_count,
           (SELECT COUNT(*) FROM verified_transactions v WHERE v.app_id = d.app_id AND v.device = d.device AND v.environment = 'Production') AS prod_count,
           (SELECT reason FROM admin_blocked_devices b WHERE b.device = d.device AND (b.app_id = d.app_id OR b.app_id = 'all') LIMIT 1) AS blocked_reason
           FROM devices d LEFT JOIN nicknames n ON n.app_id = d.app_id AND n.device = d.device
           WHERE (${appFilter === "all" ? "1=1" : "d.app_id = ?2"}) AND (d.device LIKE ?1 OR COALESCE(n.alias,'') LIKE ?1)
           UNION
           SELECT n2.app_id, n2.device, COALESCE(d2.ents,'[]') AS ents, n2.updated_at, n2.alias,
           (SELECT COUNT(*) FROM signals s WHERE s.app_id = n2.app_id AND s.device = n2.device) AS sig_count,
           (SELECT COUNT(*) FROM verified_transactions v WHERE v.app_id = n2.app_id AND v.device = n2.device AND v.environment != 'Production') AS sandbox_count,
           (SELECT COUNT(*) FROM verified_transactions v WHERE v.app_id = n2.app_id AND v.device = n2.device AND v.environment = 'Production') AS prod_count,
           (SELECT reason FROM admin_blocked_devices b WHERE b.device = n2.device AND (b.app_id = n2.app_id OR b.app_id = 'all') LIMIT 1) AS blocked_reason
           FROM nicknames n2 LEFT JOIN devices d2 ON d2.app_id = n2.app_id AND d2.device = n2.device
           WHERE (${appFilter === "all" ? "1=1" : "n2.app_id = ?2"}) AND (n2.device LIKE ?1 OR n2.alias LIKE ?1)
           ORDER BY updated_at DESC LIMIT 40`
        ).bind(...(appFilter === "all" ? [like] : [like, appFilter])).all<any>().catch(() => ({ results: [] }))).results || [])
      : ((await env.DB.prepare(
          `SELECT d.app_id, d.device, d.ents, d.updated_at, n.alias,
           (SELECT COUNT(*) FROM signals s WHERE s.app_id = d.app_id AND s.device = d.device) AS sig_count,
           (SELECT COUNT(*) FROM verified_transactions v WHERE v.app_id = d.app_id AND v.device = d.device AND v.environment != 'Production') AS sandbox_count,
           (SELECT COUNT(*) FROM verified_transactions v WHERE v.app_id = d.app_id AND v.device = d.device AND v.environment = 'Production') AS prod_count,
           (SELECT reason FROM admin_blocked_devices b WHERE b.device = d.device AND (b.app_id = d.app_id OR b.app_id = 'all') LIMIT 1) AS blocked_reason
           FROM devices d LEFT JOIN nicknames n ON n.app_id = d.app_id AND n.device = d.device
           ${appFilter === "all" ? "" : "WHERE d.app_id = ?1"}
           ORDER BY d.updated_at DESC LIMIT 30`
        ).bind(...(appFilter === "all" ? [] : [appFilter])).all<any>().catch(() => ({ results: [] }))).results || []);

    const blockedList = (await env.DB.prepare("SELECT app_id, device, reason, created_at FROM admin_blocked_devices ORDER BY created_at DESC LIMIT 40").all<any>()).results || [];
    return adminJson({ ok: true, users: rows, blockedDevices: blockedList });
  }

  if (request.method === "POST" && p === "/api/v1/admin/users/entitlements") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const appId = String(body.appId || "svampradar").trim().toLowerCase();
    const device = String(body.device || "").trim();
    const action = String(body.action || "");
    if (!VALID_APP_IDS.has(appId) || appId === "all" || device.length < 4) return adminJson({ ok: false, error: "Ogiltig app/enhet" }, 400);
    const scopedEnv: Env = { ...env, APP_ID: appId };
    const cur = new Set<string>(await getEnts(scopedEnv, device));

    if (action === "add_reward") {
      const rawVal = String(body.value || "").trim().toLowerCase();
      if (!rawVal) return adminJson({ ok: false, error: "Ange art eller entitlement" }, 400);
      const ent = rawVal.includes(":") || rawVal.includes(".") || rawVal.startsWith("blandad_") || rawVal === "all" ? rawVal : `reward:${rawVal}`;
      cur.add(ent);
      await setEnts(scopedEnv, device, [...cur]);
      if (ent.startsWith("reward:")) {
        await env.DB.prepare("INSERT INTO reward_ledger (app_id, device, kind, species, at) VALUES (?1, ?2, 'admin_grant', ?3, ?4)")
          .bind(appId, device, ent.slice(7), Date.now()).run().catch(() => {});
      }
      return adminJson({ ok: true, entitlements: [...cur] });
    }

    if (action === "remove_ent") {
      const ent = String(body.value || "").trim();
      cur.delete(ent);
      await setEnts(scopedEnv, device, [...cur]);
      return adminJson({ ok: true, entitlements: [...cur] });
    }

    if (action === "clear_sandbox") {
      const sbRows = (await env.DB.prepare("SELECT entitlement FROM verified_transactions WHERE app_id = ?1 AND device = ?2 AND environment != 'Production'")
        .bind(appId, device).all<{ entitlement: string }>()).results || [];
      const prodRows = (await env.DB.prepare("SELECT entitlement FROM verified_transactions WHERE app_id = ?1 AND device = ?2 AND environment = 'Production'")
        .bind(appId, device).all<{ entitlement: string }>()).results || [];
      const prodSet = new Set(prodRows.map((r) => r.entitlement));
      for (const s of sbRows) {
        if (!prodSet.has(s.entitlement)) cur.delete(s.entitlement);
      }
      await env.DB.prepare("DELETE FROM verified_transactions WHERE app_id = ?1 AND device = ?2 AND environment != 'Production'").bind(appId, device).run();
      await setEnts(scopedEnv, device, [...cur]);
      return adminJson({ ok: true, removedSandboxRows: sbRows.length, entitlements: [...cur] });
    }

    return adminJson({ ok: false, error: "Okänd åtgärd" }, 400);
  }

  if (request.method === "POST" && p === "/api/v1/admin/users/block") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const appId = VALID_APP_IDS.has(String(body.appId || "all")) ? String(body.appId || "all") : "all";
    const device = String(body.device || "").trim();
    if (device.length < 4) return adminJson({ ok: false, error: "Enhets-ID krävs" }, 400);
    if (body.blocked === false) {
      await env.DB.prepare("DELETE FROM admin_blocked_devices WHERE device = ?1 AND (app_id = ?2 OR ?2 = 'all')").bind(device, appId).run();
      return adminJson({ ok: true, blocked: false });
    }
    const reason = String(body.reason || "Missbruk / spam").trim().slice(0, 120);
    await env.DB.prepare("INSERT OR REPLACE INTO admin_blocked_devices (app_id, device, reason, created_at) VALUES (?1, ?2, ?3, ?4)")
      .bind(appId, device, reason, Date.now()).run();
    if (body.purgeSignals === true) {
      if (appId === "all") await env.DB.prepare("DELETE FROM signals WHERE device = ?1").bind(device).run();
      else await env.DB.prepare("DELETE FROM signals WHERE app_id = ?1 AND device = ?2").bind(appId, device).run();
    }
    return adminJson({ ok: true, blocked: true });
  }

  if (request.method === "GET" && p === "/api/v1/admin/signals") {
    const q = (url.searchParams.get("q") || "").trim();
    const like = `%${q}%`;
    const sigs = (await env.DB.prepare(
      q
        ? `SELECT s.id, s.app_id, s.device, s.alias, s.species, s.grid_lat, s.grid_lon, s.score, s.kind, s.at,
           (SELECT reason FROM admin_blocked_devices b WHERE b.device = s.device AND (b.app_id = s.app_id OR b.app_id = 'all') LIMIT 1) AS blocked_reason
           FROM signals s WHERE (${appFilter === "all" ? "1=1" : "s.app_id = ?2"}) AND (s.device LIKE ?1 OR s.alias LIKE ?1 OR s.species LIKE ?1)
           ORDER BY s.at DESC LIMIT 80`
        : `SELECT s.id, s.app_id, s.device, s.alias, s.species, s.grid_lat, s.grid_lon, s.score, s.kind, s.at,
           (SELECT reason FROM admin_blocked_devices b WHERE b.device = s.device AND (b.app_id = s.app_id OR b.app_id = 'all') LIMIT 1) AS blocked_reason
           FROM signals s ${appFilter === "all" ? "" : "WHERE s.app_id = ?1"} ORDER BY s.at DESC LIMIT 80`
    ).bind(...(q ? (appFilter === "all" ? [like] : [like, appFilter]) : (appFilter === "all" ? [] : [appFilter]))).all<any>().catch(() => ({ results: [] }))).results || [];
    return adminJson({ ok: true, signals: sigs });
  }

  if (request.method === "POST" && p === "/api/v1/admin/signals/delete") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    if (body.id) {
      await env.DB.prepare("DELETE FROM signals WHERE id = ?1").bind(Number(body.id)).run();
      return adminJson({ ok: true });
    }
    if (body.device) {
      const appId = String(body.appId || "all");
      if (appId === "all") await env.DB.prepare("DELETE FROM signals WHERE device = ?1").bind(String(body.device)).run();
      else await env.DB.prepare("DELETE FROM signals WHERE app_id = ?1 AND device = ?2").bind(appId, String(body.device)).run();
      return adminJson({ ok: true });
    }
    return adminJson({ ok: false, error: "id eller device krävs" }, 400);
  }

  if (request.method === "GET" && (p === "/api/v1/admin/subscribers" || p === "/api/v1/admin/subscribers.csv")) {
    const rows: { app: string; email: string; county: string; species: string; alerts: string; verified: string; created: string }[] = [];
    if (appFilter === "all" || appFilter === "svampradar") {
      const r = (await env.DB.prepare("SELECT email, county_name, species, COALESCE(alert_types, frequency, '') AS alerts, verified_at, created_at FROM season_subscriptions ORDER BY created_at DESC LIMIT 2000").all<any>().catch(() => ({ results: [] }))).results || [];
      for (const x of r) rows.push({ app: "svampradar", email: x.email, county: x.county_name || "", species: x.species || "all", alerts: x.alerts || "", verified: x.verified_at ? "ja" : "nej", created: x.created_at || "" });
    }
    if (appFilter === "all" || appFilter === "barradar") {
      const r = (await env.DB.prepare("SELECT email, county_name, species, alert_types, verified_at, created_at FROM bar_subscriptions ORDER BY created_at DESC LIMIT 2000").all<any>().catch(() => ({ results: [] }))).results || [];
      for (const x of r) rows.push({ app: "barradar", email: x.email, county: x.county_name || "", species: x.species || "all", alerts: x.alert_types || "", verified: x.verified_at ? "ja" : "nej", created: x.created_at || "" });
    }
    for (const meta of ADMIN_APPS) {
      if (meta.subKind === "app" && (appFilter === "all" || appFilter === meta.id)) {
        const slugs = meta.appSlugs;
        const r = (await env.DB.prepare(`SELECT email, verified_at, created_at FROM app_subscriptions WHERE LOWER(app_slug) IN (${slugs.map((_, i) => `?${i + 1}`).join(",")}) ORDER BY created_at DESC LIMIT 2000`).bind(...slugs).all<any>().catch(() => ({ results: [] }))).results || [];
        for (const x of r) rows.push({ app: meta.id, email: x.email, county: "Hela Sverige", species: "all", alerts: "launch", verified: x.verified_at ? "ja" : "nej", created: x.created_at || "" });
      }
    }
    if (p.endsWith(".csv")) {
      const csvEsc = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const lines = ["\uFEFFapp,email,lan,arter,notiser,verifierad,skapad", ...rows.map((r) => [r.app, r.email, r.county, r.species, r.alerts, r.verified, r.created].map(csvEsc).join(","))];
      return new Response(lines.join("\r\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="naturradar-bevakare-${appFilter}-${new Date().toISOString().slice(0, 10)}.csv"`,
          ...adminHeaders(),
        },
      });
    }
    return adminJson({ ok: true, subscribers: rows.slice(0, 200), totalCount: rows.length });
  }

  if (request.method === "POST" && p === "/api/v1/admin/config") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const now = Date.now();
    if (body.storeIds && typeof body.storeIds === "object") {
      for (const a of ADMIN_APPS) {
        if (a.id in body.storeIds) {
          const val = String(body.storeIds[a.id] || "").trim().replace(/[^0-9]/g, "").slice(0, 16);
          await env.DB.prepare("INSERT OR REPLACE INTO admin_app_config (key, value, updated_at) VALUES (?1, ?2, ?3)")
            .bind(`appstore_id:${a.id}`, val, now).run();
        }
      }
    }
    if (body.systemNotice && typeof body.systemNotice === "object") {
      const targetApp = VALID_APP_IDS.has(String(body.systemNotice.appId || "all")) ? String(body.systemNotice.appId || "all") : "all";
      const payload = {
        appId: targetApp,
        enabled: Boolean(body.systemNotice.enabled),
        level: ["info", "warning", "maintenance"].includes(String(body.systemNotice.level)) ? String(body.systemNotice.level) : "info",
        title: String(body.systemNotice.title || "").trim().slice(0, 90),
        message: String(body.systemNotice.message || "").trim().slice(0, 320),
        updatedAt: new Date(now).toISOString(),
      };
      await env.DB.prepare("INSERT OR REPLACE INTO admin_app_config (key, value, updated_at) VALUES (?1, ?2, ?3)")
        .bind(`notice:${targetApp}`, JSON.stringify(payload), now).run();
      noticeCache = null;
    }
    return adminJson({ ok: true, storeIds: await getAppStoreIds(env) });
  }

  if (request.method === "GET" && p === "/api/v1/admin/security") {
    const logs = (await env.DB.prepare("SELECT id, kind, detail, ip_hash, ip_masked, country, ua, created_at FROM admin_security_log ORDER BY id DESC LIMIT 80").all<any>()).results || [];
    const locks = (await env.DB.prepare("SELECT ip_hash, ip_masked, fails, locked_until, updated_at FROM admin_rate_limits WHERE fails > 0 ORDER BY updated_at DESC LIMIT 30").all<any>()).results || [];
    const passkeys = (await env.DB.prepare("SELECT cred_id, label, sign_count, created_at, last_used_at FROM admin_passkeys ORDER BY created_at ASC").all<any>()).results || [];
    return adminJson({ ok: true, logs, locks, passkeys, currentCredId: session.credId });
  }

  if (request.method === "POST" && p === "/api/v1/admin/security/unlock") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    if (body.clearRateLimits) {
      await env.DB.prepare("DELETE FROM admin_rate_limits").run();
    } else if (body.ipHash) {
      await env.DB.prepare("DELETE FROM admin_rate_limits WHERE ip_hash = ?1").bind(String(body.ipHash)).run();
    }
    if (body.deleteCredId) {
      const cnt = (await env.DB.prepare("SELECT COUNT(*) AS c FROM admin_passkeys").first<{ c: number }>())?.c ?? 0;
      if (cnt <= 1) return adminJson({ ok: false, error: "Minst en Passkey måste finnas kvar" }, 400);
      await env.DB.prepare("DELETE FROM admin_passkeys WHERE cred_id = ?1").bind(String(body.deleteCredId)).run();
    }
    return adminJson({ ok: true });
  }

  return adminJson({ ok: false, error: "not_found" }, 404);
}
