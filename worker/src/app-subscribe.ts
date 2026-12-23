import type { Env } from "./cf-types.js";
type WorkerEnv = Env;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const APP_META: Record<string, { name: string; url: string; accent: string; bg: string }> = {
  blommor: { name: "Blomradar", url: "https://naturradar.se/blommor/", accent: "#D9778F", bg: "#221826" },
  pollen: { name: "Pollenradar", url: "https://naturradar.se/pollen/", accent: "#E0B43C", bg: "#142233" },
  naturapoteket: { name: "Örtradar", url: "https://naturradar.se/naturapoteket/", accent: "#6CA678", bg: "#17261D" },
  ortradar: { name: "Örtradar", url: "https://naturradar.se/naturapoteket/", accent: "#6CA678", bg: "#17261D" },
};

function genToken(): string {
  const buf = new Uint8Array(24);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function appHtmlPage(appName: string, appUrl: string, accent: string, bg: string, heading: string, bodyHtml: string, status: number, sec: Record<string, string>): Response {
  const html = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(heading)} – ${escHtml(appName)}</title></head>
<body style="margin:0;background:${bg};color:#FFFDF8;font-family:system-ui,-apple-system,sans-serif;padding:40px 20px;">
  <div style="max-width:560px;margin:0 auto;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.16);border-radius:16px;padding:28px;">
    <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:${accent};font-weight:700;margin-bottom:8px;">${escHtml(appName)} · Naturradar</div>
    <h1 style="margin:0 0 12px;font-size:24px;">${escHtml(heading)}</h1>
    <div style="color:#E7E3D8;line-height:1.6;">${bodyHtml}</div>
    <p style="margin:22px 0 0;"><a href="${escHtml(appUrl)}" style="display:inline-block;background:${accent};color:#121820;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:700;">Tillbaka till ${escHtml(appName)} →</a></p>
  </div>
</body></html>`;
  return new Response(html, { status, headers: { ...sec, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function ensureAppSubSchema(db: NonNullable<WorkerEnv["DB"]>): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS app_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    app_slug TEXT NOT NULL,
    email TEXT NOT NULL,
    unsubscribe_token TEXT NOT NULL,
    verify_token TEXT NOT NULL,
    verified_at TEXT,
    last_notified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(app_slug, email)
  )`).run();
}

export function handleAppSubscribeCors(sec: Record<string, string>): Response {
  return new Response(null, { status: 204, headers: { ...sec, ...CORS_HEADERS } });
}

export async function handleAppSubscribe(
  request: Request,
  env: WorkerEnv,
  sec: Record<string, string>,
): Promise<Response> {
  if (!env.DB) {
    return Response.json({ ok: false, error: "Databas ej konfigurerad" }, { status: 503, headers: { ...sec, ...CORS_HEADERS } });
  }

  let body: { app?: string; email?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Ogiltig JSON" }, { status: 400, headers: { ...sec, ...CORS_HEADERS } });
  }

  const appSlug = String(body.app || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
  const meta = APP_META[appSlug];
  if (!meta) {
    return Response.json({ ok: false, error: "Okänd app" }, { status: 400, headers: { ...sec, ...CORS_HEADERS } });
  }

  const email = String(body.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 180) {
    return Response.json({ ok: false, error: "Ogiltig e-postadress" }, { status: 400, headers: { ...sec, ...CORS_HEADERS } });
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await ensureAppSubSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT unsubscribe_token, verify_token, verified_at, updated_at FROM app_subscriptions WHERE app_slug = ?1 AND email = ?2"
  ).bind(appSlug, email).first<{ unsubscribe_token?: string; verify_token?: string; verified_at?: string | null; updated_at?: string | null }>();

  const isAlreadyVerified = Boolean(existing?.verified_at);
  const unsubToken = existing?.unsubscribe_token || genToken();
  const verifyToken = existing?.verify_token || genToken();
  const lastMs = existing?.updated_at ? Date.parse(existing.updated_at) : NaN;
  const recentlySent = Boolean(existing) && !isAlreadyVerified && !Number.isNaN(lastMs) && nowMs - lastMs < 180_000;

  await env.DB.prepare(
    `INSERT INTO app_subscriptions (app_slug, email, unsubscribe_token, verify_token, verified_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?5)
     ON CONFLICT(app_slug, email) DO UPDATE SET updated_at = excluded.updated_at`
  ).bind(appSlug, email, unsubToken, verifyToken, nowIso).run();

  if (recentlySent) {
    return Response.json({ ok: true, app: appSlug, verificationRequired: true, emailSent: true, throttled: true }, { status: 201, headers: { ...sec, ...CORS_HEADERS, "Cache-Control": "no-store" } });
  }

  const origin = new URL(request.url).origin || "https://api.naturradar.se";
  const verifyUrl = `${origin}/api/v1/app-verify?token=${encodeURIComponent(verifyToken)}`;
  const unsubUrl = `${origin}/api/v1/app-unsubscribe?token=${encodeURIComponent(unsubToken)}`;

  const subject = isAlreadyVerified
    ? `Du bevakar redan ${meta.name} – Naturradar`
    : `Bekräfta din bevakning för ${meta.name} – Naturradar`;

  const html = `<div style="background:${meta.bg};color:#FFFDF8;padding:28px;font-family:system-ui,-apple-system,sans-serif;border-radius:14px;max-width:560px;">
    <div style="color:${meta.accent};font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;">${escHtml(meta.name)} · Naturradar</div>
    <h2 style="margin:8px 0 12px;color:#FFFDF8;">${escHtml(isAlreadyVerified ? `Du står på listan för ${meta.name}` : `Bekräfta din lanseringsbevakning för ${meta.name}`)}</h2>
    <p style="color:#E7E3D8;line-height:1.6;">Vi skickar ett mejl så fort <strong>${escHtml(meta.name)}</strong> finns i App Store.</p>
    <p style="margin:22px 0;"><a href="${escHtml(isAlreadyVerified ? meta.url : verifyUrl)}" style="display:inline-block;background:${meta.accent};color:#121820;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;">${isAlreadyVerified ? `Öppna ${escHtml(meta.name)} →` : `Bekräfta bevakning för ${escHtml(meta.name)} →`}</a></p>
    <p style="font-size:12px;color:#AEB6CE;">Avregistrera när som helst: <a href="${escHtml(unsubUrl)}" style="color:${meta.accent};">Avregistrera</a></p>
  </div>`;

  let emailSent = false;
  if (env.RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.RESEND_FROM || "Naturradar <noreply@naturradar.se>",
        to: [email],
        subject,
        html,
        text: `Hej! Bekräfta din lanseringsbevakning för ${meta.name}: ${isAlreadyVerified ? meta.url : verifyUrl}

Avregistrera: ${unsubUrl}`,
      }),
    });
    emailSent = r.ok;
  }

  return Response.json(
    { ok: true, app: appSlug, verificationRequired: !isAlreadyVerified, emailSent },
    { status: 201, headers: { ...sec, ...CORS_HEADERS, "Cache-Control": "no-store" } },
  );
}

export async function handleAppVerify(url: URL, env: WorkerEnv, sec: Record<string, string>): Promise<Response> {
  const token = (url.searchParams.get("token") || "").trim();
  if (!env.DB || token.length < 16) {
    return appHtmlPage("Naturradar", "https://naturradar.se/", "#DF9438", "#171B2E", "Länken kunde inte verifieras", "<p>Kontrollera att du klickade på hela länken i mejlet.</p>", 400, sec);
  }
  await ensureAppSubSchema(env.DB);
  const row = await env.DB.prepare("SELECT app_slug FROM app_subscriptions WHERE verify_token = ?1").bind(token).first<{ app_slug: string }>();
  if (!row) {
    return appHtmlPage("Naturradar", "https://naturradar.se/", "#DF9438", "#171B2E", "Bevakningen hittades inte", "<p>Länken kan redan vara avslutad.</p>", 404, sec);
  }
  const nowIso = new Date().toISOString();
  await env.DB.prepare("UPDATE app_subscriptions SET verified_at = COALESCE(verified_at, ?1), updated_at = ?1 WHERE verify_token = ?2").bind(nowIso, token).run();
  const meta = APP_META[row.app_slug] || { name: "Naturradar", url: "https://naturradar.se/", accent: "#DF9438", bg: "#171B2E" };
  return appHtmlPage(meta.name, meta.url, meta.accent, meta.bg, `Din bevakning för ${meta.name} är aktiv!`, `<p>Vi hör av oss så fort ${escHtml(meta.name)} lanseras i App Store.</p>`, 200, sec);
}

export async function handleAppUnsubscribe(url: URL, env: WorkerEnv, sec: Record<string, string>): Promise<Response> {
  const token = (url.searchParams.get("token") || "").trim();
  if (!env.DB || token.length < 16) {
    return appHtmlPage("Naturradar", "https://naturradar.se/", "#DF9438", "#171B2E", "Kunde inte avregistrera", "<p>Ogiltig avregistreringslänk.</p>", 400, sec);
  }
  await ensureAppSubSchema(env.DB);
  await env.DB.prepare("DELETE FROM app_subscriptions WHERE unsubscribe_token = ?1").bind(token).run();
  return appHtmlPage("Naturradar", "https://naturradar.se/", "#DF9438", "#171B2E", "Du är nu avregistrerad", "<p>Din e-postadress har tagits bort från bevakningslistan.</p>", 200, sec);
}
