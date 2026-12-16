import { loadLiveWeatherCells, sampleLiveWeather } from "./smhi";
import type { Env, ExecutionContextLike } from "./cf-types";

type WorkerEnv = Parameters<typeof loadLiveWeatherCells>[0] & Partial<Env>;

type CountyDef = {
  slug: string;
  name: string;
  lat: number;
  lon: number;
  zone: "south" | "mid" | "north" | "subalpine";
};

const COUNTIES: CountyDef[] = [
  { slug: "stockholm", name: "Stockholms län", lat: 59.33, lon: 18.07, zone: "mid" },
  { slug: "uppsala", name: "Uppsala län", lat: 59.86, lon: 17.64, zone: "mid" },
  { slug: "sodermanland", name: "Södermanlands län", lat: 58.75, lon: 17.01, zone: "mid" },
  { slug: "ostergotland", name: "Östergötlands län", lat: 58.41, lon: 15.62, zone: "mid" },
  { slug: "jonkoping", name: "Jönköpings län", lat: 57.78, lon: 14.16, zone: "south" },
  { slug: "kronoberg", name: "Kronobergs län", lat: 56.88, lon: 14.81, zone: "south" },
  { slug: "kalmar", name: "Kalmar län", lat: 56.66, lon: 16.36, zone: "south" },
  { slug: "gotland", name: "Gotlands län", lat: 57.64, lon: 18.30, zone: "south" },
  { slug: "blekinge", name: "Blekinge län", lat: 56.16, lon: 15.59, zone: "south" },
  { slug: "skane", name: "Skåne län", lat: 55.99, lon: 13.59, zone: "south" },
  { slug: "halland", name: "Hallands län", lat: 56.67, lon: 12.86, zone: "south" },
  { slug: "vastra-gotaland", name: "Västra Götalands län", lat: 57.71, lon: 11.97, zone: "south" },
  { slug: "varmland", name: "Värmlands län", lat: 59.38, lon: 13.50, zone: "mid" },
  { slug: "orebro", name: "Örebro län", lat: 59.27, lon: 15.21, zone: "mid" },
  { slug: "vastmanland", name: "Västmanlands län", lat: 59.61, lon: 16.55, zone: "mid" },
  { slug: "dalarna", name: "Dalarnas län", lat: 60.61, lon: 15.63, zone: "north" },
  { slug: "gavleborg", name: "Gävleborgs län", lat: 60.67, lon: 17.14, zone: "north" },
  { slug: "vasternorrland", name: "Västernorrlands län", lat: 62.63, lon: 17.94, zone: "north" },
  { slug: "jamtland", name: "Jämtlands län", lat: 63.18, lon: 14.64, zone: "subalpine" },
  { slug: "vasterbotten", name: "Västerbottens län", lat: 63.83, lon: 20.26, zone: "north" },
  { slug: "norrbotten", name: "Norrbottens län", lat: 65.58, lon: 22.15, zone: "subalpine" },
];

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function findCounty(slug: string | null): CountyDef {
  const s = (slug || "stockholm").trim().toLowerCase();
  return COUNTIES.find((c) => c.slug === s) || COUNTIES[0];
}

function baselineMonthScore(county: CountyDef, month: number): number {
  const byMonth: Record<number, number> = {
    1: 1, 2: 1, 3: 1, 4: 3, 5: 4, 6: 5, 7: 7, 8: 8, 9: 9, 10: 7, 11: 3, 12: 1,
  };
  let sc = byMonth[month] ?? 1;
  if (county.zone === "south" && (month === 12 || month === 3 || month === 4 || month === 11)) {
    sc = Math.min(9, sc + 1);
  }
  if (county.zone === "subalpine" && (month === 11 || month === 12 || month === 1 || month === 2)) {
    sc = 1;
  }
  return sc;
}

function generateUnsubscribeToken(): string {
  return (
    crypto.randomUUID().replace(/-/g, "") +
    crypto.randomUUID().replace(/-/g, "").slice(0, 16)
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function ensureSeasonSubscriptionSchema(db: NonNullable<WorkerEnv["DB"]>): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS season_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL,
        county TEXT NOT NULL,
        county_name TEXT NOT NULL,
        species TEXT NOT NULL DEFAULT 'all',
        unsubscribe_token TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(email, county, species)
      )`,
    )
    .run();

  try {
    await db.prepare("ALTER TABLE season_subscriptions ADD COLUMN unsubscribe_token TEXT").run();
  } catch {
    // Kolumnen finns redan
  }

  try {
    await db
      .prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_season_sub_token ON season_subscriptions(unsubscribe_token)")
      .run();
  } catch {
    // Indexet finns redan
  }
}

async function sendResendConfirmation(
  env: WorkerEnv,
  params: {
    email: string;
    county: CountyDef;
    species: string;
    unsubscribeToken: string;
    origin: string;
  },
): Promise<{ sent: boolean; status?: number; error?: string }> {
  const apiKey = (env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    console.warn("RESEND_API_KEY saknas – hoppar över bekräftelsemejl");
    return { sent: false, error: "RESEND_API_KEY saknas" };
  }

  const from = (env.RESEND_FROM || "Naturradar <noreply@naturradar.se>").trim();
  const replyTo = (env.SUPPORT_EMAIL || "support@naturradar.se").trim();
  const countyUrl = `https://naturradar.se/lan/${params.county.slug}/`;
  const unsubUrl = `${params.origin}/api/v1/season-unsubscribe?token=${encodeURIComponent(params.unsubscribeToken)}`;
  const scopeLabel =
    params.species === "all"
      ? "alla matsvampar"
      : params.species.replace(/-/g, " ");

  const subject = `Säsongsbevakning aktiverad för ${params.county.name} – Naturradar`;

  const textBody = [
    `Hej!`,
    ``,
    `Din länsbevakning för ${params.county.name} (${scopeLabel}) är nu aktiverad hos Naturradar.`,
    ``,
    `Vi hör av oss när SMHI-nederbörd, temperatur och graddagar (GDD5) pekar på att säsongen tar fart i ${params.county.name}.`,
    ``,
    `Följ läget i ditt län: ${countyUrl}`,
    ``,
    `Vill du avsluta bevakningen när som helst? Klicka här:`,
    `${unsubUrl}`,
    ``,
    `Hälsningar,`,
    `Naturradar / Svampradar`,
  ].join("\n");

  const htmlBody = `<!doctype html>
<html lang="sv">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 14px;background:#101b14;color:#f5efe0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.55;">
  <div style="max-width:560px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,0.38);border-radius:16px;padding:24px;">
    <p style="margin:0 0 8px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#f3c46b;">Naturradar · Länsbevakning</p>
    <h1 style="margin:0 0 14px;font-size:22px;color:#f5efe0;">Bevakning aktiverad för ${escapeHtml(params.county.name)}</h1>
    <p style="margin:0 0 12px;color:#d6dfd3;font-size:15px;">
      Vi har registrerat din bevakning för <strong>${escapeHtml(params.county.name)}</strong> (${escapeHtml(scopeLabel)}).
    </p>
    <p style="margin:0 0 18px;color:#d6dfd3;font-size:15px;">
      Du får ett mejl när SMHI-regn, temperatur och graddagar (GDD5) visar att svampsäsongen drar igång i länet.
    </p>
    <p style="margin:0 0 22px;">
      <a href="${countyUrl}" style="display:inline-block;background:#d9a441;color:#101b14;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:10px;">
        Se prognos för ${escapeHtml(params.county.name)}
      </a>
    </p>
    <hr style="border:none;border-top:1px solid rgba(255,255,255,0.12);margin:18px 0;">
    <p style="margin:0;font-size:13px;color:#9fb09c;">
      Vill du sluta få säsongsnotiser för ${escapeHtml(params.county.name)}?
      <a href="${unsubUrl}" style="color:#f3c46b;">Avregistrera dig med ett klick</a>.
    </p>
  </div>
</body>
</html>`;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [params.email],
      reply_to: replyTo,
      subject,
      html: htmlBody,
      text: textBody,
      headers: {
        "List-Unsubscribe": `<${unsubUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    }),
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    console.error(`Resend-utskick misslyckades (${res.status}): ${errTxt.slice(0, 300)}`);
    return { sent: false, status: res.status, error: errTxt.slice(0, 300) };
  }
  return { sent: true, status: res.status };
}

function unsubscribeHtmlPage(
  title: string,
  heading: string,
  bodyHtml: string,
  status: number,
  securityHeaders: Record<string, string>,
): Response {
  const html = `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)} – Naturradar</title>
  <style>
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#101b14;color:#f5efe0;padding:28px 18px;line-height:1.55}
    .wrap{max-width:560px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,.38);border-radius:16px;padding:24px}
    h1{margin:0 0 12px;font-size:22px;color:#f3c46b}
    p{color:#d6dfd3;font-size:15px;margin:0 0 14px}
    a.btn{display:inline-block;background:#d9a441;color:#101b14;text-decoration:none;font-weight:600;padding:10px 16px;border-radius:10px;margin-top:6px}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>${escapeHtml(heading)}</h1>
    ${bodyHtml}
  </div>
</body>
</html>`;

  return new Response(html, {
    status,
    headers: {
      ...securityHeaders,
      ...CORS_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function handleCountyCors(securityHeaders: Record<string, string>): Response {
  return new Response(null, { status: 204, headers: { ...securityHeaders, ...CORS_HEADERS } });
}

export async function handleCountyForecast(
  url: URL,
  env: WorkerEnv,
  securityHeaders: Record<string, string>,
): Promise<Response> {
  const county = findCounty(url.searchParams.get("county"));
  const month = new Date().getUTCMonth() + 1;
  let score = baselineMonthScore(county, month);
  let rain14Mm: number | null = null;
  let tempMean7d: number | null = null;
  let source: "smhi-live" | "seasonal" = "seasonal";

  try {
    const cells = await loadLiveWeatherCells(env);
    const snap = cells.length ? sampleLiveWeather(cells, county.lat, county.lon) : null;
    if (snap && (snap.rain14 !== null || snap.tempMean7d !== null)) {
      source = "smhi-live";
      rain14Mm = snap.rain14 !== null ? Math.round(snap.rain14 * 10) / 10 : null;
      tempMean7d = snap.tempMean7d !== null ? Math.round(snap.tempMean7d * 10) / 10 : null;

      if (tempMean7d !== null && tempMean7d <= 1.0) {
        score = 1;
      } else if (tempMean7d !== null && tempMean7d <= 4.0) {
        score = Math.min(score, 2);
      } else if (rain14Mm !== null) {
        if (rain14Mm >= 30) score = Math.min(10, score + 1);
        else if (rain14Mm < 8) score = Math.max(1, score - 2);
      }
    }
  } catch {
    // Fallback till säsongsmodell om SMHI-celler saknas i R2
  }

  const summary =
    score <= 2
      ? (tempMean7d !== null
          ? `Vinterläge (${tempMean7d} °C i snitt senaste 7 d) – ostronmussling, vinterskivling och frostvaxskivling är det som går vid barmark.`
          : "Ostronmussling, vinterskivling och frostvaxskivling är det som går vid milt väder och barmark.")
      : (rain14Mm !== null
          ? `SMHI-nederbörd 14 d: ${rain14Mm} mm${tempMean7d !== null ? ` · ${tempMean7d} °C snitt` : ""} – temperatur och säsong vägs samman.`
          : "Säsongsmodell – slå på Habitat-läge i appen för att hitta rätt skog året runt.");

  return Response.json(
    {
      ok: true,
      county: county.slug,
      countyName: county.name,
      score,
      rain14Mm,
      tempMean7d,
      source,
      summary,
      updatedAt: new Date().toISOString(),
    },
    {
      headers: {
        ...securityHeaders,
        ...CORS_HEADERS,
        "Cache-Control": "public, max-age=900",
      },
    },
  );
}

export async function handleSeasonSubscribe(
  request: Request,
  env: WorkerEnv,
  securityHeaders: Record<string, string>,
  ctx?: ExecutionContextLike,
): Promise<Response> {
  if (!env.DB) {
    return Response.json(
      { ok: false, error: "Databas ej konfigurerad" },
      { status: 503, headers: { ...securityHeaders, ...CORS_HEADERS } },
    );
  }

  let body: { email?: string; county?: string; countyName?: string; species?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, error: "Ogiltig JSON" },
      { status: 400, headers: { ...securityHeaders, ...CORS_HEADERS } },
    );
  }

  const email = String(body.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 180) {
    return Response.json(
      { ok: false, error: "Ogiltig e-postadress" },
      { status: 400, headers: { ...securityHeaders, ...CORS_HEADERS } },
    );
  }

  const county = findCounty(body.county || "stockholm");
  const species = String(body.species || "all").trim().toLowerCase().slice(0, 64) || "all";
  const nowIso = new Date().toISOString();

  await ensureSeasonSubscriptionSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT unsubscribe_token FROM season_subscriptions WHERE email = ?1 AND county = ?2 AND species = ?3",
  )
    .bind(email, county.slug, species)
    .first<{ unsubscribe_token?: string | null }>();

  const unsubscribeToken =
    existing?.unsubscribe_token && existing.unsubscribe_token.length >= 16
      ? existing.unsubscribe_token
      : generateUnsubscribeToken();

  await env.DB.prepare(
    `INSERT INTO season_subscriptions (email, county, county_name, species, unsubscribe_token, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
     ON CONFLICT(email, county, species) DO UPDATE SET
       updated_at = excluded.updated_at,
       county_name = excluded.county_name,
       unsubscribe_token = COALESCE(season_subscriptions.unsubscribe_token, excluded.unsubscribe_token)`,
  )
    .bind(email, county.slug, county.name, species, unsubscribeToken, nowIso)
    .run();

  const origin = new URL(request.url).origin || "https://api.naturradar.se";
  const mailResult = await sendResendConfirmation(env, {
    email,
    county,
    species,
    unsubscribeToken,
    origin,
  }).catch((err) => {
    console.error("Oväntat fel vid Resend-utskick:", err);
    return { sent: false, error: String(err) };
  });

  return Response.json(
    {
      ok: true,
      county: county.slug,
      countyName: county.name,
      species,
      emailSent: mailResult.sent,
      ...(mailResult.error ? { emailError: mailResult.error, resendStatus: mailResult.status } : {}),
    },
    { status: 201, headers: { ...securityHeaders, ...CORS_HEADERS, "Cache-Control": "no-store" } },
  );
}

export async function handleSeasonUnsubscribe(
  request: Request,
  url: URL,
  env: WorkerEnv,
  securityHeaders: Record<string, string>,
): Promise<Response> {
  const wantsJson =
    request.method === "POST" ||
    (request.headers.get("Accept") || "").includes("application/json");

  if (!env.DB) {
    if (wantsJson) {
      return Response.json(
        { ok: false, error: "Databas ej konfigurerad" },
        { status: 503, headers: { ...securityHeaders, ...CORS_HEADERS } },
      );
    }
    return unsubscribeHtmlPage(
      "Tillfälligt fel",
      "Kunde inte nå databasen",
      "<p>Försök igen om en stund.</p>",
      503,
      securityHeaders,
    );
  }

  let token = (url.searchParams.get("token") || "").trim();
  if (!token && request.method === "POST") {
    const ct = request.headers.get("Content-Type") || "";
    if (ct.includes("application/json")) {
      const body = (await request.json().catch(() => ({}))) as { token?: string };
      token = String(body.token || "").trim();
    } else if (ct.includes("application/x-www-form-urlencoded")) {
      const form = await request.formData().catch(() => null);
      token = String(form?.get("token") || "").trim();
    }
  }

  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(token)) {
    if (wantsJson) {
      return Response.json(
        { ok: false, error: "Ogiltig avregistreringslänk" },
        { status: 400, headers: { ...securityHeaders, ...CORS_HEADERS } },
      );
    }
    return unsubscribeHtmlPage(
      "Ogiltig länk",
      "Avregistreringslänken är ogiltig",
      `<p>Kontrollera att hela länken från mejlet kom med.</p><p><a class="btn" href="https://naturradar.se/">Till Naturradar</a></p>`,
      400,
      securityHeaders,
    );
  }

  await ensureSeasonSubscriptionSchema(env.DB);

  const row = await env.DB.prepare(
    "SELECT id, county, county_name FROM season_subscriptions WHERE unsubscribe_token = ?1",
  )
    .bind(token)
    .first<{ id: number; county: string; county_name: string }>();

  if (!row) {
    if (wantsJson) {
      return Response.json(
        { ok: true, alreadyUnsubscribed: true },
        { status: 200, headers: { ...securityHeaders, ...CORS_HEADERS, "Cache-Control": "no-store" } },
      );
    }
    return unsubscribeHtmlPage(
      "Redan avregistrerad",
      "Bevakningen är redan avslutad",
      `<p>Den här avregistreringslänken har redan använts och inga fler utskick kommer att skickas.</p><p><a class="btn" href="https://naturradar.se/">Gå till Naturradar</a></p>`,
      200,
      securityHeaders,
    );
  }

  await env.DB.prepare("DELETE FROM season_subscriptions WHERE unsubscribe_token = ?1")
    .bind(token)
    .run();

  if (wantsJson) {
    return Response.json(
      { ok: true, unsubscribed: true, county: row.county, countyName: row.county_name },
      { status: 200, headers: { ...securityHeaders, ...CORS_HEADERS, "Cache-Control": "no-store" } },
    );
  }

  return unsubscribeHtmlPage(
    "Avregistrerad",
    "Du är nu avregistrerad",
    `<p>Säsongsbevakningen för <strong>${escapeHtml(row.county_name)}</strong> är avslutad och din e-postadress har raderats från utskickslistan.</p><p><a class="btn" href="https://naturradar.se/lan/${escapeHtml(row.county)}/">Tillbaka till ${escapeHtml(row.county_name)}</a></p>`,
    200,
    securityHeaders,
  );
}
