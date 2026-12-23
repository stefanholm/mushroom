import type { Env } from "./cf-types.js";
type WorkerEnv = Env;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const BAR_ALERT_LABELS: Record<string, string> = {
  launch: "App Store-lansering",
  gdd5: "Mognadsprognos & säsong (GDD5)",
  frost: "Första frosten (slånbär/tranbär)",
  finds: "Nya bärfynd i länet",
};

function genToken(): string {
  const buf = new Uint8Array(24);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function barHtmlPage(title: string, heading: string, bodyHtml: string, status: number, sec: Record<string, string>): Response {
  const html = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)} – Bärradar</title></head>
<body style="margin:0;background:#171B2E;color:#FFFDF8;font-family:system-ui,-apple-system,sans-serif;padding:40px 20px;">
  <div style="max-width:560px;margin:0 auto;background:#202744;border:1px solid rgba(223,148,56,0.32);border-radius:16px;padding:28px;">
    <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#DF9438;font-weight:700;margin-bottom:8px;">Bärradar · Naturradar</div>
    <h1 style="margin:0 0 12px;font-size:24px;">${escHtml(heading)}</h1>
    <div style="color:#E7E3D8;line-height:1.6;">${bodyHtml}</div>
    <p style="margin:22px 0 0;"><a href="https://naturradar.se/bar/" style="display:inline-block;background:#C43E52;color:#FFFDF8;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600;">Tillbaka till Bärradar →</a></p>
  </div>
</body></html>`;
  return new Response(html, { status, headers: { ...sec, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function ensureBarSubSchema(db: NonNullable<WorkerEnv["DB"]>): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS bar_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    county TEXT NOT NULL,
    county_name TEXT NOT NULL,
    species TEXT NOT NULL DEFAULT 'all',
    alert_types TEXT NOT NULL DEFAULT 'launch,gdd5,frost',
    unsubscribe_token TEXT NOT NULL,
    verify_token TEXT NOT NULL,
    verified_at TEXT,
    last_notified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(email, county, species)
  )`).run();
}

export function handleBarSubscribeCors(sec: Record<string, string>): Response {
  return new Response(null, { status: 204, headers: { ...sec, ...CORS_HEADERS } });
}

export async function handleBarSubscribe(
  request: Request,
  env: WorkerEnv,
  sec: Record<string, string>,
): Promise<Response> {
  if (!env.DB) {
    return Response.json({ ok: false, error: "Databas ej konfigurerad" }, { status: 503, headers: { ...sec, ...CORS_HEADERS } });
  }

  let body: { email?: string; county?: string; countyName?: string; species?: string | string[]; alertTypes?: string | string[] };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Ogiltig JSON" }, { status: 400, headers: { ...sec, ...CORS_HEADERS } });
  }

  const email = String(body.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 180) {
    return Response.json({ ok: false, error: "Ogiltig e-postadress" }, { status: 400, headers: { ...sec, ...CORS_HEADERS } });
  }

  const county = String(body.county || "all").trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || "all";
  const countyName = String(body.countyName || (county === "all" ? "Hela Sverige" : county)).trim().slice(0, 80);

  const rawSp = Array.isArray(body.species) ? body.species : String(body.species || "all").split(",");
  const spClean = [...new Set(rawSp.map((s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "")).filter(Boolean))];
  const species = !spClean.length || spClean.includes("all") ? "all" : spClean.sort().slice(0, 20).join(",");

  const rawAlerts = Array.isArray(body.alertTypes) ? body.alertTypes : String(body.alertTypes || "launch,gdd5,frost").split(",");
  const allowedAlerts = new Set(["launch", "gdd5", "frost", "finds"]);
  const alertList = [...new Set(rawAlerts.map((a) => String(a || "").trim().toLowerCase()).filter((a) => allowedAlerts.has(a)))];
  const alertTypes = (alertList.length ? alertList : ["launch", "gdd5", "frost"]).join(",");

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  await ensureBarSubSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT unsubscribe_token, verify_token, verified_at, updated_at FROM bar_subscriptions WHERE email = ?1 AND county = ?2 AND species = ?3"
  ).bind(email, county, species).first<{ unsubscribe_token?: string; verify_token?: string; verified_at?: string | null; updated_at?: string | null }>();

  if (!existing) {
    const unverified = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM bar_subscriptions WHERE email = ?1 AND verified_at IS NULL"
    ).bind(email).first<{ c: number }>();
    if ((unverified?.c ?? 0) >= 3) {
      return Response.json(
        { ok: false, error: "Det finns redan flera obekräftade Bärradar-bevakningar för den här adressen. Bekräfta ett av mejlen i inkorgen först." },
        { status: 429, headers: { ...sec, ...CORS_HEADERS } },
      );
    }
  }

  const isAlreadyVerified = Boolean(existing?.verified_at);
  const unsubToken = existing?.unsubscribe_token || genToken();
  const verifyToken = existing?.verify_token || genToken();
  const lastMs = existing?.updated_at ? Date.parse(existing.updated_at) : NaN;
  const recentlySent = Boolean(existing) && !isAlreadyVerified && !Number.isNaN(lastMs) && nowMs - lastMs < 180_000;

  await env.DB.prepare(
    `INSERT INTO bar_subscriptions (email, county, county_name, species, alert_types, unsubscribe_token, verify_token, verified_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?8)
     ON CONFLICT(email, county, species) DO UPDATE SET
       updated_at = excluded.updated_at,
       county_name = excluded.county_name,
       alert_types = excluded.alert_types`
  ).bind(email, county, countyName, species, alertTypes, unsubToken, verifyToken, nowIso).run();

  if (recentlySent) {
    return Response.json({ ok: true, app: "barradar", county, countyName, species, verificationRequired: true, emailSent: true, throttled: true }, { status: 201, headers: { ...sec, ...CORS_HEADERS, "Cache-Control": "no-store" } });
  }

  const origin = new URL(request.url).origin || "https://api.naturradar.se";
  const verifyUrl = `${origin}/api/v1/berries/verify?token=${encodeURIComponent(verifyToken)}`;
  const unsubUrl = `${origin}/api/v1/berries/unsubscribe?token=${encodeURIComponent(unsubToken)}`;
  const targetUrl = county === "all" ? "https://naturradar.se/bar/" : `https://naturradar.se/bar/lan/${county}/`;
  const spLabel = species === "all" ? "alla 17 bärarter" : species.replace(/,/g, ", ");
  const alertsLabel = alertTypes.split(",").map((k) => BAR_ALERT_LABELS[k] || k).join(", ");

  const subject = isAlreadyVerified
    ? `Bärradar-bevakning uppdaterad för ${countyName}`
    : `Bekräfta din Bärradar-bevakning för ${countyName}`;

  const html = `<div style="background:#171B2E;color:#FFFDF8;padding:28px;font-family:system-ui,-apple-system,sans-serif;border-radius:14px;max-width:560px;">
    <div style="color:#DF9438;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;">Bärradar · Naturradar</div>
    <h2 style="margin:8px 0 12px;color:#FFFDF8;">${escHtml(isAlreadyVerified ? "Din Bärradar-bevakning är uppdaterad" : "Bekräfta din bevakning i Bärradar")}</h2>
    <p style="color:#E7E3D8;line-height:1.6;">Län: <strong>${escHtml(countyName)}</strong><br>Bärarter: <strong>${escHtml(spLabel)}</strong><br>Aviseringar: <strong>${escHtml(alertsLabel)}</strong></p>
    <p style="margin:22px 0;"><a href="${escHtml(isAlreadyVerified ? targetUrl : verifyUrl)}" style="display:inline-block;background:#C43E52;color:#FFFDF8;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;">${isAlreadyVerified ? "Öppna Bärradar →" : "Bekräfta min Bärradar-bevakning →"}</a></p>
    <p style="font-size:12px;color:#AEB6CE;">Avsluta bevakningen när som helst: <a href="${escHtml(unsubUrl)}" style="color:#DF9438;">Avregistrera</a></p>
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
        text: `Hej! Bekräfta din Bärradar-bevakning för ${countyName} (${spLabel}): ${isAlreadyVerified ? targetUrl : verifyUrl}\n\nAvregistrera: ${unsubUrl}`,
      }),
    });
    emailSent = r.ok;
  }

  return Response.json(
    { ok: true, app: "barradar", county, countyName, species, verificationRequired: !isAlreadyVerified, emailSent },
    { status: 201, headers: { ...sec, ...CORS_HEADERS, "Cache-Control": "no-store" } },
  );
}

export async function handleBarVerify(url: URL, env: WorkerEnv, sec: Record<string, string>): Promise<Response> {
  const token = (url.searchParams.get("token") || "").trim();
  if (!env.DB || token.length < 16) {
    return barHtmlPage("Ogiltig länk", "Länken kunde inte verifieras", "<p>Kontrollera att du klickade på hela länken i mejlet.</p>", 400, sec);
  }
  await ensureBarSubSchema(env.DB);
  const nowIso = new Date().toISOString();
  const res = await env.DB.prepare("UPDATE bar_subscriptions SET verified_at = COALESCE(verified_at, ?1), updated_at = ?1 WHERE verify_token = ?2")
    .bind(nowIso, token).run();
  const changes = (res as { meta?: { changes?: number } } | null)?.meta?.changes;
  if (!changes) {
    return barHtmlPage("Länk saknas", "Bevakningen hittades inte", "<p>Länken kan redan vara avslutad.</p>", 404, sec);
  }
  return barHtmlPage("Bekräftad", "Din Bärradar-bevakning är aktiv!", "<p>Vi hör av oss när Bärradar lanseras och när bärsäsongen tar fart i ditt län.</p>", 200, sec);
}

export async function handleBarUnsubscribe(url: URL, env: WorkerEnv, sec: Record<string, string>): Promise<Response> {
  const token = (url.searchParams.get("token") || "").trim();
  if (!env.DB || token.length < 16) {
    return barHtmlPage("Ogiltig länk", "Kunde inte avregistrera", "<p>Ogiltig avregistreringslänk.</p>", 400, sec);
  }
  await ensureBarSubSchema(env.DB);
  await env.DB.prepare("DELETE FROM bar_subscriptions WHERE unsubscribe_token = ?1").bind(token).run();
  return barHtmlPage("Avregistrerad", "Du är nu avregistrerad från Bärradar", "<p>Din e-postadress har tagits bort från Bärradars bevakningslista.</p>", 200, sec);
}
