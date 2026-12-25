import { getR2Json, r2Prefix } from "./r2";
import { loadLiveWeatherCells, sampleLiveWeather } from "./smhi";
import type { Env, ExecutionContextLike } from "./cf-types";

type WorkerEnv = Parameters<typeof loadLiveWeatherCells>[0] & Partial<Env>;

type CountyDef = {
  slug: string;
  name: string;
  lat: number;
  lon: number;
  zone: "south" | "mid" | "north" | "subalpine";
  provinces: string[];
};

export type AlertFrequency = "peaks" | "weekly" | "instant";

const FREQUENCY_META: Record<AlertFrequency, { label: string; shortLabel: string; cooldownMs: number }> = {
  peaks: {
    label: "Bara toppar (max 1 mejl var 14:e dag)",
    shortLabel: "Bara toppar · var 14:e dag",
    cooldownMs: 14 * 86_400_000,
  },
  weekly: {
    label: "Veckokoll i säsong (max 1 mejl/vecka)",
    shortLabel: "Veckokoll i säsong",
    cooldownMs: 7 * 86_400_000,
  },
  instant: {
    label: "Direkt vid nya fynd (max 2 mejl/vecka)",
    shortLabel: "Direkt vid nya fynd",
    cooldownMs: 3 * 86_400_000,
  },
};

const ALL_SWEDEN: CountyDef = {
  slug: "all",
  name: "Alla län (Hela Sverige)",
  lat: 60.13,
  lon: 15.63,
  zone: "mid",
  provinces: [],
};

const COUNTIES: CountyDef[] = [
  { slug: "stockholm", name: "Stockholms län", lat: 59.33, lon: 18.07, zone: "mid", provinces: ["Uppland", "Södermanland"] },
  { slug: "uppsala", name: "Uppsala län", lat: 59.86, lon: 17.64, zone: "mid", provinces: ["Uppland"] },
  { slug: "sodermanland", name: "Södermanlands län", lat: 58.75, lon: 17.01, zone: "mid", provinces: ["Södermanland"] },
  { slug: "ostergotland", name: "Östergötlands län", lat: 58.41, lon: 15.62, zone: "mid", provinces: ["Östergötland"] },
  { slug: "jonkoping", name: "Jönköpings län", lat: 57.78, lon: 14.16, zone: "south", provinces: ["Småland"] },
  { slug: "kronoberg", name: "Kronobergs län", lat: 56.88, lon: 14.81, zone: "south", provinces: ["Småland"] },
  { slug: "kalmar", name: "Kalmar län", lat: 56.66, lon: 16.36, zone: "south", provinces: ["Småland", "Öland"] },
  { slug: "gotland", name: "Gotlands län", lat: 57.64, lon: 18.30, zone: "south", provinces: ["Gotland"] },
  { slug: "blekinge", name: "Blekinge län", lat: 56.16, lon: 15.59, zone: "south", provinces: ["Blekinge"] },
  { slug: "skane", name: "Skåne län", lat: 55.99, lon: 13.59, zone: "south", provinces: ["Skåne"] },
  { slug: "halland", name: "Hallands län", lat: 56.67, lon: 12.86, zone: "south", provinces: ["Halland"] },
  { slug: "vastra-gotaland", name: "Västra Götalands län", lat: 57.71, lon: 11.97, zone: "south", provinces: ["Västergötland", "Bohuslän", "Dalsland"] },
  { slug: "varmland", name: "Värmlands län", lat: 59.38, lon: 13.50, zone: "mid", provinces: ["Värmland"] },
  { slug: "orebro", name: "Örebro län", lat: 59.27, lon: 15.21, zone: "mid", provinces: ["Närke", "Västmanland", "Värmland"] },
  { slug: "vastmanland", name: "Västmanlands län", lat: 59.61, lon: 16.55, zone: "mid", provinces: ["Västmanland", "Uppland"] },
  { slug: "dalarna", name: "Dalarnas län", lat: 60.61, lon: 15.63, zone: "north", provinces: ["Dalarna"] },
  { slug: "gavleborg", name: "Gävleborgs län", lat: 60.67, lon: 17.14, zone: "north", provinces: ["Gästrikland", "Hälsingland"] },
  { slug: "vasternorrland", name: "Västernorrlands län", lat: 62.63, lon: 17.94, zone: "north", provinces: ["Medelpad", "Ångermanland"] },
  { slug: "jamtland", name: "Jämtlands län", lat: 63.18, lon: 14.64, zone: "subalpine", provinces: ["Jämtland", "Härjedalen"] },
  { slug: "vasterbotten", name: "Västerbottens län", lat: 63.83, lon: 20.26, zone: "north", provinces: ["Västerbotten", "Lappland"] },
  { slug: "norrbotten", name: "Norrbottens län", lat: 65.58, lon: 22.15, zone: "subalpine", provinces: ["Norrbotten", "Lappland"] },
];

const WINTER_SPECIES = new Set(["ostronmussling", "vinterskivling", "frostvaxing"]);

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function findCounty(slug: string | null): CountyDef {
  const s = (slug || "stockholm").trim().toLowerCase();
  if (s === "all" || s === "alla" || s === "sverige") return ALL_SWEDEN;
  return COUNTIES.find((c) => c.slug === s) || COUNTIES[0];
}

function normalizeFrequency(raw: unknown): AlertFrequency {
  const s = String(raw || "peaks").trim().toLowerCase();
  if (s === "weekly" || s === "instant" || s === "peaks") return s;
  return "peaks";
}

export type AlertType = "weather" | "finds" | "peak" | "basket";

const ALERT_TYPE_LABELS: Record<AlertType, string> = {
  weather: "Regn & graddagar (SMHI)",
  finds: "Nya fynd i länet",
  peak: "Säsongsstart & helgtopp",
  basket: "Veckans 5-artskorg",
};

function normalizeSingleSpecies(raw: unknown): string {
  const s = String(raw || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 48);
  if (!s || s === "alla" || s === "all") return "all";
  return s;
}

function normalizeSpeciesSelection(raw: unknown): string[] {
  const parts: string[] = Array.isArray(raw)
    ? raw.map((x) => normalizeSingleSpecies(x))
    : String(raw || "all")
        .split(",")
        .map((x) => normalizeSingleSpecies(x));
  const cleaned = [...new Set(parts.filter(Boolean))];
  if (!cleaned.length || cleaned.includes("all")) return ["all"];
  return cleaned.sort().slice(0, 30);
}

function formatSpeciesName(slug: string): string {
  if (!slug || slug === "all" || slug === "alla") return "alla matsvampar";
  const titled = slug.replace(/-/g, " ");
  return titled.charAt(0).toUpperCase() + titled.slice(1);
}

function formatSpeciesSelection(stored: string): string {
  const list = normalizeSpeciesSelection(stored);
  if (list.length === 1 && list[0] === "all") return "alla matsvampar";
  const names = list.map((s) => formatSpeciesName(s));
  if (names.length === 1) return names[0];
  if (names.length <= 5) {
    return `${names.slice(0, -1).join(", ")} och ${names[names.length - 1]}`;
  }
  return `${names.slice(0, 4).join(", ")} (+${names.length - 4} till)`;
}

function normalizeAlertTypes(raw: unknown): AlertType[] {
  const allowed = new Set<AlertType>(["weather", "finds", "peak", "basket"]);
  const parts = Array.isArray(raw)
    ? raw.map((x) => String(x || "").trim().toLowerCase())
    : String(raw || "")
        .split(",")
        .map((x) => x.trim().toLowerCase());
  const valid = [...new Set(parts.filter((x): x is AlertType => allowed.has(x as AlertType)))];
  return valid.length ? valid : ["weather", "finds", "peak"];
}

function formatAlertTypes(stored: string | null | undefined): string {
  const list = normalizeAlertTypes(stored);
  return list.map((k) => ALERT_TYPE_LABELS[k]).join(", ");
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

function isoWeekKey(d: Date): string {
  const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((tmp.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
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
        frequency TEXT NOT NULL DEFAULT 'peaks',
        unsubscribe_token TEXT,
        last_notified_at TEXT,
        last_trigger_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(email, county, species)
      )`,
    )
    .run();

  const alters = [
    "ALTER TABLE season_subscriptions ADD COLUMN unsubscribe_token TEXT",
    "ALTER TABLE season_subscriptions ADD COLUMN verify_token TEXT",
    "ALTER TABLE season_subscriptions ADD COLUMN verified_at TEXT",
    "ALTER TABLE season_subscriptions ADD COLUMN frequency TEXT NOT NULL DEFAULT 'peaks'",
    "ALTER TABLE season_subscriptions ADD COLUMN last_notified_at TEXT",
    "ALTER TABLE season_subscriptions ADD COLUMN last_trigger_key TEXT",
    "ALTER TABLE season_subscriptions ADD COLUMN alert_types TEXT NOT NULL DEFAULT 'weather,finds,peak'",
  ];
  for (const sql of alters) {
    try {
      await db.prepare(sql).run();
    } catch {
      // Kolumnen finns redan
    }
  }

  try {
    await db
      .prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_season_sub_token ON season_subscriptions(unsubscribe_token)")
      .run();
  } catch {
    // Indexet finns redan
  }

  try {
    await db
      .prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_season_sub_verify_token ON season_subscriptions(verify_token)")
      .run();
  } catch {
    // Indexet finns redan
  }

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS email_send_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        recipient TEXT NOT NULL,
        county TEXT,
        species TEXT,
        subject TEXT,
        status TEXT NOT NULL,
        error TEXT,
        sent_at INTEGER NOT NULL,
        date_sv TEXT NOT NULL
      )`,
    )
    .run();

  try {
    await db
      .prepare("CREATE INDEX IF NOT EXISTS idx_email_log_date ON email_send_log(date_sv, kind)")
      .run();
  } catch {
    // Indexet finns redan
  }

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_daily_stats (
        date_sv TEXT NOT NULL,
        path TEXT NOT NULL,
        views INTEGER NOT NULL DEFAULT 0,
        uniques INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (date_sv, path)
      )`,
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_ref_stats (
        date_sv TEXT NOT NULL,
        source TEXT NOT NULL,
        visits INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (date_sv, source)
      )`,
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS seo_visibility_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date_sv TEXT NOT NULL,
        run_at INTEGER NOT NULL,
        total_score INTEGER NOT NULL,
        max_score INTEGER NOT NULL,
        top3_count INTEGER NOT NULL,
        top10_count INTEGER NOT NULL,
        ai_mentions INTEGER NOT NULL DEFAULT 0,
        engines TEXT NOT NULL DEFAULT '',
        details_json TEXT NOT NULL DEFAULT '[]'
      )`,
    )
    .run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS usage_daily_stats (date_sv TEXT NOT NULL, kind TEXT NOT NULL, item_key TEXT NOT NULL, item_label TEXT NOT NULL DEFAULT '', hits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (date_sv, kind, item_key))`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS security_events (date_sv TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, country TEXT NOT NULL DEFAULT '', ip_hash TEXT NOT NULL DEFAULT '', status INTEGER NOT NULL DEFAULT 403, hits INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (date_sv, kind, path, ip_hash))`).run();
}

function stockholmParts(ms = Date.now()): { dateSv: string; hourSv: string; timeSv: string } {
  const d = new Date(ms);
  const dateSv = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  const hourSv = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    hour: "2-digit",
    hour12: false,
  }).format(d);
  const timeSv = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
  return { dateSv, hourSv, timeSv };
}

async function logEmailSend(
  env: WorkerEnv,
  entry: {
    kind: string;
    recipient: string;
    county?: string;
    species?: string;
    subject: string;
    sent: boolean;
    error?: string;
  },
): Promise<void> {
  if (!env.DB) return;
  try {
    await ensureSeasonSubscriptionSchema(env.DB);
    const nowMs = Date.now();
    const { dateSv } = stockholmParts(nowMs);
    await env.DB.prepare(
      `INSERT INTO email_send_log (kind, recipient, county, species, subject, status, error, sent_at, date_sv)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    )
      .bind(
        entry.kind,
        entry.recipient,
        entry.county || null,
        entry.species || null,
        entry.subject.slice(0, 180),
        entry.sent ? "sent" : "failed",
        entry.error ? entry.error.slice(0, 280) : null,
        nowMs,
        dateSv,
      )
      .run();
  } catch (e) {
    console.error("Kunde inte skriva till email_send_log:", e);
  }
}

async function sendResendEmail(
  env: WorkerEnv,
  params: {
    to: string;
    subject: string;
    html: string;
    text: string;
    unsubUrl: string;
  },
): Promise<{ sent: boolean; status?: number; error?: string }> {
  const apiKey = (env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    console.warn("RESEND_API_KEY saknas – hoppar över mejlutskick");
    return { sent: false, error: "RESEND_API_KEY saknas" };
  }

  const from = (env.RESEND_FROM || "Naturradar <noreply@naturradar.se>").trim();
  const replyTo = (env.SUPPORT_EMAIL || "support@naturradar.se").trim();

  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        reply_to: replyTo,
        subject: params.subject,
        html: params.html,
        text: params.text,
        headers: {
          "List-Unsubscribe": `<${params.unsubUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      }),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`Resend-fetch kastade fel: ${msg}`);
    return { sent: false, error: msg.slice(0, 300) };
  }

  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    console.error(`Resend-utskick misslyckades (${res.status}): ${errTxt.slice(0, 300)}`);
    return { sent: false, status: res.status, error: errTxt.slice(0, 300) };
  }
  return { sent: true, status: res.status };
}

async function sendResendConfirmation(
  env: WorkerEnv,
  params: {
    email: string;
    county: CountyDef;
    species: string;
    alertTypes: string;
    frequency: AlertFrequency;
    unsubscribeToken: string;
    verifyToken: string;
    isAlreadyVerified: boolean;
    origin: string;
  },
): Promise<{ sent: boolean; status?: number; error?: string }> {
  const isAll = params.county.slug === "all";
  const countyUrl = isAll
    ? "https://naturradar.se/svamp/"
    : `https://naturradar.se/lan/${params.county.slug}/`;
  const verifyUrl = `${params.origin}/api/v1/season-verify?token=${encodeURIComponent(params.verifyToken)}`;
  const unsubUrl = `${params.origin}/api/v1/season-unsubscribe?token=${encodeURIComponent(params.unsubscribeToken)}`;
  const scopeLabel = formatSpeciesSelection(params.species);
  const alertsLabel = formatAlertTypes(params.alertTypes);
  const freqMeta = FREQUENCY_META[params.frequency];

  const primaryUrl = params.isAlreadyVerified ? countyUrl : verifyUrl;
  const primaryLabel = params.isAlreadyVerified
    ? (isAll ? "Öppna säsongsguiden för hela Sverige" : `Se prognos för ${params.county.name}`)
    : "Bekräfta min bevakning";

  const subject = params.isAlreadyVerified
    ? `Bevakning uppdaterad för ${params.county.name} – Naturradar`
    : `Bekräfta din säsongsbevakning för ${params.county.name} – Naturradar`;

  const textBody = params.isAlreadyVerified
    ? [
        `Hej!`,
        ``,
        `Din verifierade bevakning för ${params.county.name} (${scopeLabel}) har uppdaterats.`,
        `Vald utskicksnivå: ${freqMeta.label}.`,
        ``,
        `${primaryLabel}: ${primaryUrl}`,
        ``,
        `Vill du avsluta bevakningen när som helst? Klicka här:`,
        `${unsubUrl}`,
        ``,
        `Hälsningar,`,
        `Naturradar / Svampradar`,
      ].join("\n")
    : [
        `Hej!`,
        ``,
        `Någon har angett din e-postadress för att bevaka ${params.county.name} (${scopeLabel}) hos Naturradar.`,
        `Vald utskicksnivå: ${freqMeta.label}.`,
        ``,
        `För att ingen ska kunna beställa utskick i ditt namn skickar vi inga säsongsnotiser förrän du bekräftar adressen här:`,
        `${verifyUrl}`,
        ``,
        `Beställde du inte detta? Ignorera mejlet (obekräftade anmälningar raderas automatiskt) eller radera adressen direkt:`,
        `${unsubUrl}`,
        ``,
        `Hälsningar,`,
        `Naturradar / Svampradar`,
      ].join("\n");

  const leadParagraph = params.isAlreadyVerified
    ? `Vi har uppdaterat din bevakning för <strong>${escapeHtml(params.county.name)}</strong> (${escapeHtml(scopeLabel)}).`
    : `Någon har angett din e-postadress för att bevaka <strong>${escapeHtml(params.county.name)}</strong> (${escapeHtml(scopeLabel)}).`;

  const subParagraph = params.isAlreadyVerified
    ? `Du får säsongsnotiser när SMHI-regn, temperatur och graddagar (GDD5) eller nya fynd visar att rätt läge slår in.`
    : `För att ingen ska kunna beställa mejl i någon annans namn aktiveras inga utskick förrän du klickar på knappen nedan.`;

  const footerText = params.isAlreadyVerified
    ? `Vill du sluta få säsongsnotiser för ${escapeHtml(params.county.name)}?`
    : `Beställde du inte detta? Ignorera mejlet eller`;

  const footerLinkText = params.isAlreadyVerified
    ? `Avregistrera dig med ett klick`
    : `radera anmälan direkt`;

  const htmlBody = `<!doctype html>
<html lang="sv">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 14px;background:#101b14;color:#f5efe0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.55;">
  <div style="max-width:560px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,0.38);border-radius:16px;padding:24px;">
    <p style="margin:0 0 8px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#f3c46b;">Naturradar · Säsongsbevakning</p>
    <h1 style="margin:0 0 14px;font-size:22px;color:#f5efe0;">${params.isAlreadyVerified ? `Bevakning uppdaterad för ${escapeHtml(params.county.name)}` : `Bekräfta din bevakning för ${escapeHtml(params.county.name)}`}</h1>
    <p style="margin:0 0 12px;color:#d6dfd3;font-size:15px;">${leadParagraph}</p>
    <p style="margin:0 0 8px;color:#d6dfd3;font-size:14px;">
      <strong>Påminnelser:</strong> ${escapeHtml(alertsLabel)}
    </p>
    <p style="margin:0 0 12px;color:#d6dfd3;font-size:14px;">
      <strong>Vald frekvens:</strong> ${escapeHtml(freqMeta.label)}
    </p>
    <p style="margin:0 0 18px;color:#d6dfd3;font-size:15px;">${subParagraph}</p>
    <p style="margin:0 0 22px;">
      <a href="${primaryUrl}" style="display:inline-block;background:#d9a441;color:#101b14;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">
        ${escapeHtml(primaryLabel)}
      </a>
    </p>
    <hr style="border:none;border-top:1px solid rgba(255,255,255,0.12);margin:18px 0;">
    <p style="margin:0;font-size:13px;color:#9fb09c;">
      ${footerText}
      <a href="${unsubUrl}" style="color:#f3c46b;">${footerLinkText}</a>.
    </p>
  </div>
</body>
</html>`;

  const res = await sendResendEmail(env, {
    to: params.email,
    subject,
    html: htmlBody,
    text: textBody,
    unsubUrl,
  });
  await logEmailSend(env, {
    kind: "welcome",
    recipient: params.email,
    county: params.county.slug,
    species: params.species,
    subject,
    sent: res.sent,
    error: res.error,
  });
  return res;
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

type CountyWeatherSnap = {
  score: number;
  rain14Mm: number | null;
  tempMean7d: number | null;
  source: "smhi-live" | "seasonal";
};

function computeCountyWeatherSnap(
  county: CountyDef,
  month: number,
  cells: Awaited<ReturnType<typeof loadLiveWeatherCells>>,
): CountyWeatherSnap {
  let score = baselineMonthScore(county, month);
  let rain14Mm: number | null = null;
  let tempMean7d: number | null = null;
  let source: "smhi-live" | "seasonal" = "seasonal";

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

  return { score, rain14Mm, tempMean7d, source };
}

export async function handleCountyForecast(
  url: URL,
  env: WorkerEnv,
  securityHeaders: Record<string, string>,
): Promise<Response> {
  const county = findCounty(url.searchParams.get("county"));
  if (env.DB && county.slug !== "all") { trackAppUsage(env, { countySlug: county.slug, isAppRequest: false }).catch(() => {}); }
  const month = new Date().getUTCMonth() + 1;
  let snap: CountyWeatherSnap = {
    score: baselineMonthScore(county, month),
    rain14Mm: null,
    tempMean7d: null,
    source: "seasonal",
  };

  try {
    const cells = await loadLiveWeatherCells(env);
    snap = computeCountyWeatherSnap(county, month, cells);
  } catch {
    // Fallback till säsongsmodell om SMHI-celler saknas i R2
  }

  const { score, rain14Mm, tempMean7d, source } = snap;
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
  _ctx?: ExecutionContextLike,
): Promise<Response> {
  if (!env.DB) {
    return Response.json(
      { ok: false, error: "Databas ej konfigurerad" },
      { status: 503, headers: { ...securityHeaders, ...CORS_HEADERS } },
    );
  }

  let body: {
    email?: string;
    county?: string;
    countyName?: string;
    species?: string | string[];
    alertTypes?: string | string[];
    frequency?: string;
  };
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
  const speciesList = normalizeSpeciesSelection(body.species);
  const species = speciesList.join(",");
  const alertTypesList = normalizeAlertTypes(body.alertTypes);
  const alertTypes = alertTypesList.join(",");
  const frequency = normalizeFrequency(body.frequency);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  await ensureSeasonSubscriptionSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT unsubscribe_token, verify_token, verified_at, updated_at FROM season_subscriptions WHERE email = ?1 AND county = ?2 AND species = ?3",
  )
    .bind(email, county.slug, species)
    .first<{
      unsubscribe_token?: string | null;
      verify_token?: string | null;
      verified_at?: string | null;
      updated_at?: string | null;
    }>();

  // Anti-spam: tillåt max 3 obekräftade bevakningar per adress samtidigt
  if (!existing) {
    const unverifiedCount = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM season_subscriptions WHERE email = ?1 AND verified_at IS NULL",
    )
      .bind(email)
      .first<{ c: number }>();
    if ((unverifiedCount?.c ?? 0) >= 3) {
      return Response.json(
        {
          ok: false,
          error: "Det finns redan flera obekräftade bevakningar för den här adressen. Bekräfta ett av mejlen i inkorgen först.",
        },
        { status: 429, headers: { ...securityHeaders, ...CORS_HEADERS } },
      );
    }
  }

  const isAlreadyVerified = Boolean(existing?.verified_at);
  const unsubscribeToken =
    existing?.unsubscribe_token && existing.unsubscribe_token.length >= 16
      ? existing.unsubscribe_token
      : generateUnsubscribeToken();
  const verifyToken =
    existing?.verify_token && existing.verify_token.length >= 16
      ? existing.verify_token
      : generateUnsubscribeToken();

  // Dubblettspärr: om samma obekräftade rad skickades för < 3 min sedan, skicka inte om mejlet
  const lastUpdatedMs = existing?.updated_at ? Date.parse(existing.updated_at) : NaN;
  const recentlySentUnverified =
    Boolean(existing) &&
    !isAlreadyVerified &&
    !Number.isNaN(lastUpdatedMs) &&
    nowMs - lastUpdatedMs < 180_000;

  await env.DB.prepare(
    `INSERT INTO season_subscriptions (email, county, county_name, species, alert_types, frequency, unsubscribe_token, verify_token, verified_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?9)
     ON CONFLICT(email, county, species) DO UPDATE SET
       updated_at = excluded.updated_at,
       county_name = excluded.county_name,
       alert_types = excluded.alert_types,
       frequency = excluded.frequency,
       unsubscribe_token = COALESCE(season_subscriptions.unsubscribe_token, excluded.unsubscribe_token),
       verify_token = COALESCE(season_subscriptions.verify_token, excluded.verify_token)`,
  )
    .bind(email, county.slug, county.name, species, alertTypes, frequency, unsubscribeToken, verifyToken, nowIso)
    .run();

  if (recentlySentUnverified) {
    return Response.json(
      {
        ok: true,
        county: county.slug,
        countyName: county.name,
        species,
        frequency,
        verificationRequired: true,
        emailSent: true,
        throttled: true,
      },
      { status: 201, headers: { ...securityHeaders, ...CORS_HEADERS, "Cache-Control": "no-store" } },
    );
  }

  const origin = new URL(request.url).origin || "https://api.naturradar.se";
  const mailResult: { sent: boolean; status?: number; error?: string } = await sendResendConfirmation(env, {
    email,
    county,
    species,
    alertTypes,
    frequency,
    unsubscribeToken,
    verifyToken,
    isAlreadyVerified,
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
      frequency,
      verificationRequired: !isAlreadyVerified,
      emailSent: mailResult.sent,
      ...(mailResult.error ? { emailError: mailResult.error, resendStatus: mailResult.status } : {}),
    },
    { status: 201, headers: { ...securityHeaders, ...CORS_HEADERS, "Cache-Control": "no-store" } },
  );
}

export async function handleSeasonVerify(
  url: URL,
  env: WorkerEnv,
  securityHeaders: Record<string, string>,
): Promise<Response> {
  if (!env.DB) {
    return unsubscribeHtmlPage(
      "Tillfälligt fel",
      "Kunde inte nå databasen",
      "<p>Försök igen om en stund.</p>",
      503,
      securityHeaders,
    );
  }

  const token = (url.searchParams.get("token") || "").trim();
  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(token)) {
    return unsubscribeHtmlPage(
      "Ogiltig länk",
      "Bekräftelselänken är ogiltig",
      `<p>Kontrollera att hela länken från mejlet kom med, eller registrera din bevakning på nytt.</p><p><a class="btn" href="https://naturradar.se/svamp/">Till Naturradar</a></p>`,
      400,
      securityHeaders,
    );
  }

  await ensureSeasonSubscriptionSchema(env.DB);

  const row = await env.DB.prepare(
    "SELECT id, county, county_name, species, frequency, verified_at FROM season_subscriptions WHERE verify_token = ?1",
  )
    .bind(token)
    .first<{
      id: number;
      county: string;
      county_name: string;
      species: string;
      frequency: string | null;
      verified_at: string | null;
    }>();

  if (!row) {
    return unsubscribeHtmlPage(
      "Länken har gått ut",
      "Bekräftelselänken hittades inte",
      `<p>Länken kan ha gått ut eller redan avregistrerats. Du kan starta en ny bevakning på hemsidan när som helst.</p><p><a class="btn" href="https://naturradar.se/svamp/">Gå till Naturradar</a></p>`,
      404,
      securityHeaders,
    );
  }

  const nowIso = new Date().toISOString();
  if (!row.verified_at) {
    await env.DB.prepare(
      "UPDATE season_subscriptions SET verified_at = ?1, updated_at = ?1 WHERE id = ?2",
    )
      .bind(nowIso, row.id)
      .run();
  }

  const backUrl = row.county === "all" ? "https://naturradar.se/svamp/" : `https://naturradar.se/lan/${escapeHtml(row.county)}/`;
  const scopeLabel = formatSpeciesSelection(row.species);
  const freqLabel = FREQUENCY_META[normalizeFrequency(row.frequency)].shortLabel;

  return unsubscribeHtmlPage(
    "Bevakning bekräftad",
    row.verified_at ? "Bevakningen är redan bekräftad" : "E-postadressen är bekräftad!",
    `<p>Din säsongsbevakning för <strong>${escapeHtml(row.county_name)}</strong> (${escapeHtml(scopeLabel)} · ${escapeHtml(freqLabel)}) är nu aktiv.</p><p>Vi hör av oss när SMHI-väder, graddagar eller färska fynd visar att rätt läge slår in.</p><p><a class="btn" href="${backUrl}">Se prognos för ${escapeHtml(row.county_name)}</a></p>`,
    200,
    securityHeaders,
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

  const backUrl = row.county === "all" ? "https://naturradar.se/svamp/" : `https://naturradar.se/lan/${escapeHtml(row.county)}/`;
  return unsubscribeHtmlPage(
    "Avregistrerad",
    "Du är nu avregistrerad",
    `<p>Säsongsbevakningen för <strong>${escapeHtml(row.county_name)}</strong> är avslutad och din e-postadress har raderats från utskickslistan.</p><p><a class="btn" href="${backUrl}">Tillbaka till ${escapeHtml(row.county_name)}</a></p>`,
    200,
    securityHeaders,
  );
}

// ---------- Schemalagt 6-timmarsutskick (0 */6 * * *) ----------

type SubscriptionRow = {
  id: number;
  email: string;
  county: string;
  county_name: string;
  species: string;
  alert_types: string | null;
  frequency: string | null;
  unsubscribe_token: string | null;
  last_notified_at: string | null;
  last_trigger_key: string | null;
};

type RecentFindRow = {
  species: string;
  county: string | null;
  lat: number;
  lon: number;
  observed_at: number;
};

export async function runSeasonAlertDispatch(
  env: WorkerEnv,
): Promise<{ checked: number; sent: number; skipped: number; errors: number }> {
  if (!env.DB || !(env.RESEND_API_KEY || "").trim()) {
    return { checked: 0, sent: 0, skipped: 0, errors: 0 };
  }

  await ensureSeasonSubscriptionSchema(env.DB);

  // Rensa obekräftade anmälningar äldre än 7 dygn automatiskt
  const staleUnverifiedCutoff = new Date(Date.now() - 7 * 86_400_000).toISOString();
  await env.DB.prepare(
    "DELETE FROM season_subscriptions WHERE verified_at IS NULL AND created_at < ?1",
  )
    .bind(staleUnverifiedCutoff)
    .run();

  const subRes = await env.DB.prepare(
    `SELECT id, email, county, county_name, species, alert_types, frequency, unsubscribe_token, last_notified_at, last_trigger_key
     FROM season_subscriptions
     WHERE verified_at IS NOT NULL
     ORDER BY id ASC
     LIMIT 250`,
  ).all<SubscriptionRow>();

  const subs = subRes.results || [];
  if (!subs.length) {
    return { checked: 0, sent: 0, skipped: 0, errors: 0 };
  }

  const now = new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const weekKey = isoWeekKey(now);
  const month = now.getUTCMonth() + 1;

  // Filtrera bort rader som fortfarande är i cooldown innan vi läser tunga data
  const dueSubs = subs.filter((row) => {
    const freq = normalizeFrequency(row.frequency);
    const cooldown = FREQUENCY_META[freq].cooldownMs;
    if (!row.last_notified_at) return true;
    const lastMs = Date.parse(row.last_notified_at);
    return Number.isNaN(lastMs) || nowMs - lastMs >= cooldown;
  });

  if (!dueSubs.length) {
    return { checked: subs.length, sent: 0, skipped: subs.length, errors: 0 };
  }

  let cells: Awaited<ReturnType<typeof loadLiveWeatherCells>> = [];
  try {
    cells = await loadLiveWeatherCells(env);
  } catch {
    cells = [];
  }

  const weatherByCounty = new Map<string, CountyWeatherSnap>();
  for (const c of COUNTIES) {
    weatherByCounty.set(c.slug, computeCountyWeatherSnap(c, month, cells));
  }

  // Samla nationellt snitt + topp-län för "all"
  const sortedCounties = [...COUNTIES].sort(
    (a, b) => (weatherByCounty.get(b.slug)?.score ?? 0) - (weatherByCounty.get(a.slug)?.score ?? 0),
  );
  const topNationalCounty = sortedCounties[0];
  const topNationalSnap = weatherByCounty.get(topNationalCounty.slug)!;
  weatherByCounty.set("all", topNationalSnap);

  // Hämta senaste 7 dygnens Artportalen-fynd och appsignaler
  const cutoff7d = nowMs - 7 * 86_400_000;
  const obsRes = await env.DB.prepare(
    `SELECT species, county, lat, lon, observed_at
     FROM observation_archive
     WHERE observed_at >= ?1
     ORDER BY observed_at DESC
     LIMIT 600`,
  )
    .bind(cutoff7d)
    .all<RecentFindRow>();
  const recentObs = obsRes.results || [];

  const sigRes = await env.DB.prepare(
    `SELECT species, NULL AS county, lat, lon, at AS observed_at
     FROM signals
     WHERE at >= ?1
     ORDER BY at DESC
     LIMIT 300`,
  )
    .bind(cutoff7d)
    .all<RecentFindRow>();
  const recentSignals = sigRes.results || [];

  let sent = 0;
  let skipped = subs.length - dueSubs.length;
  let errors = 0;
  const MAX_SENDS_PER_RUN = 35;

  for (const row of dueSubs) {
    if (sent >= MAX_SENDS_PER_RUN) {
      skipped++;
      continue;
    }

    const county = findCounty(row.county);
    const isAll = county.slug === "all";
    const selectedSpecies = normalizeSpeciesSelection(row.species);
    const isAllSpecies = selectedSpecies.length === 1 && selectedSpecies[0] === "all";
    const selectedSet = new Set(selectedSpecies);
    const species = selectedSpecies.join(",");
    const alertSet = new Set(normalizeAlertTypes(row.alert_types));
    const freq = normalizeFrequency(row.frequency);
    const wx = weatherByCounty.get(county.slug) || computeCountyWeatherSnap(county, month, cells);

    // Matcha fynd i länet (via Artportalens landskap eller geokoordinater nära länscentrum)
    const provinceSet = new Set(county.provinces.map((p) => p.toLowerCase()));
    const matchesRegion = (f: RecentFindRow): boolean => {
      if (isAll) return true;
      if (f.county && provinceSet.has(f.county.trim().toLowerCase())) return true;
      if (Number.isFinite(f.lat) && Number.isFinite(f.lon) && f.lat !== 0) {
        return Math.abs(f.lat - county.lat) <= 1.25 && Math.abs(f.lon - county.lon) <= 2.1;
      }
      return false;
    };

    const regionFinds = [...recentObs, ...recentSignals].filter(matchesRegion);
    const speciesFinds = isAllSpecies
      ? regionFinds
      : regionFinds.filter((f) => selectedSet.has(normalizeSingleSpecies(f.species)));

    // Räkna vanligaste arterna i regionen senaste 7 dygnen
    const speciesCounts = new Map<string, number>();
    for (const f of regionFinds) {
      const spId = normalizeSingleSpecies(f.species);
      if (spId !== "all") {
        speciesCounts.set(spId, (speciesCounts.get(spId) || 0) + 1);
      }
    }
    const topSpeciesList = [...speciesCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([spId, cnt]) => `${formatSpeciesName(spId)} (${cnt})`);

    // Vintertystnad: inga rutinmejl vid vinterläge <= 2 om inte vinterart eller färska fynd
    const hasWinterSpecies = !isAllSpecies && selectedSpecies.some((id) => WINTER_SPECIES.has(id));
    if (wx.score <= 2 && !hasWinterSpecies && speciesFinds.length === 0 && regionFinds.length < (isAll ? 8 : 3)) {
      skipped++;
      continue;
    }

    let triggerKey = "";
    let headline = "";
    let summaryText = "";

    const minWaveCount = isAll ? 8 : 3;
    const minSpeciesCount = isAll ? 3 : 1;

    if (!isAllSpecies && alertSet.has("finds") && speciesFinds.length >= minSpeciesCount) {
      const matchedNames = [...new Set(speciesFinds.map((f) => normalizeSingleSpecies(f.species)))]
        .filter((id) => id !== "all")
        .slice(0, 4)
        .map((id) => formatSpeciesName(id));
      const spNames = matchedNames.length ? matchedNames.join(", ") : formatSpeciesSelection(species);
      const spKey = selectedSpecies.slice(0, 4).join("+");
      triggerKey = `${weekKey}:sp-finds:${spKey}:${speciesFinds.length >= 5 ? "5plus" : "1plus"}`;
      headline = `${spNames} rapporterad i ${county.name}`;
      summaryText = `Under de senaste 7 dygnen har ${speciesFinds.length} fynd av ${spNames} registrerats i ${county.name}.`;
    } else if (!isAllSpecies && (alertSet.has("weather") || alertSet.has("peak")) && wx.score >= 6) {
      const spNames = formatSpeciesSelection(species);
      const spKey = selectedSpecies.slice(0, 4).join("+");
      triggerKey = `${weekKey}:sp-wx:${spKey}:s${wx.score}`;
      headline = `Fint väderläge för ${spNames} i ${county.name}`;
      summaryText = `Prognosen ligger på ${wx.score}/10${wx.rain14Mm !== null ? ` (${wx.rain14Mm} mm regn senaste 14 d)` : ""} – bra förutsättningar att leta ${spNames} i rätt biotop.`;
    } else if (alertSet.has("finds") && regionFinds.length >= minWaveCount) {
      triggerKey = `${weekKey}:wave:${regionFinds.length >= 10 ? "10plus" : "3plus"}`;
      headline = `Fyndvåg i ${county.name} (${regionFinds.length} nya rapporter)`;
      summaryText = `Senaste 7 dygnen har ${regionFinds.length} svampfynd rapporterats i ${county.name}${topSpeciesList.length ? `, främst ${topSpeciesList.slice(0, 4).join(", ")}` : ""}.`;
    } else if ((alertSet.has("weather") || alertSet.has("peak")) && wx.score >= 6 && (wx.rain14Mm === null || wx.rain14Mm >= 16)) {
      triggerKey = `${weekKey}:wx-peak:s${wx.score}`;
      headline = isAll
        ? `Svampsäsongen tar fart – starkast just nu i ${topNationalCounty.name} (${wx.score}/10)`
        : `Säsongsläge i ${county.name}: ${wx.score}/10`;
      summaryText = isAll
        ? `SMHI-data och graddagar pekar på fina plockförhållanden i flera län, med ${topNationalCounty.name} i topp (${wx.score}/10${wx.rain14Mm !== null ? `, ${wx.rain14Mm} mm regn 14 d` : ""}).`
        : `SMHI-nederbörd (${wx.rain14Mm !== null ? `${wx.rain14Mm} mm på 14 dygn` : "gynnsamt fuktläge"}) och temperatur ger ${wx.score}/10 i ${county.name}.`;
    } else {
      skipped++;
      continue;
    }

    if (alertSet.has("basket") && topSpeciesList.length) {
      summaryText += ` Veckans 5-artskorg i området: ${topSpeciesList.join(", ")}.`;
    }

    if (row.last_trigger_key === triggerKey) {
      skipped++;
      continue;
    }

    const token =
      row.unsubscribe_token && row.unsubscribe_token.length >= 16
        ? row.unsubscribe_token
        : generateUnsubscribeToken();

    const targetUrl = isAll
      ? "https://naturradar.se/svamp/"
      : `https://naturradar.se/lan/${county.slug}/`;
    const ctaLabel = isAll
      ? "Se läget i hela Sverige"
      : `Öppna prognos för ${county.name}`;
    const unsubUrl = `https://api.naturradar.se/api/v1/season-unsubscribe?token=${encodeURIComponent(token)}`;
    const freqShort = FREQUENCY_META[freq].shortLabel;

    const wxLine =
      wx.rain14Mm !== null || wx.tempMean7d !== null
        ? `SMHI-läge: ${wx.score}/10${wx.rain14Mm !== null ? ` · ${wx.rain14Mm} mm regn (14 d)` : ""}${wx.tempMean7d !== null ? ` · ${wx.tempMean7d} °C snitt (7 d)` : ""}`
        : `Säsongsindex: ${wx.score}/10`;

    const textBody = [
      `Hej!`,
      ``,
      headline,
      ``,
      summaryText,
      wxLine,
      topSpeciesList.length ? `Aktuella arter i regionen: ${topSpeciesList.join(", ")}` : "",
      ``,
      `${ctaLabel}: ${targetUrl}`,
      ``,
      `Du får detta utskick enligt ditt val (${freqShort}).`,
      `Avregistrera dig med ett klick: ${unsubUrl}`,
    ]
      .filter(Boolean)
      .join("\n");

    const htmlBody = `<!doctype html>
<html lang="sv">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 14px;background:#101b14;color:#f5efe0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.55;">
  <div style="max-width:560px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,0.38);border-radius:16px;padding:24px;">
    <p style="margin:0 0 8px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#f3c46b;">Naturradar · ${escapeHtml(county.name)}</p>
    <h1 style="margin:0 0 14px;font-size:21px;color:#f5efe0;">${escapeHtml(headline)}</h1>
    <p style="margin:0 0 14px;color:#d6dfd3;font-size:15px;">${escapeHtml(summaryText)}</p>
    <div style="background:rgba(16,27,20,0.65);border:1px solid rgba(255,255,255,0.1);border-radius:12px;padding:12px 14px;margin:0 0 18px;font-size:14px;color:#d6dfd3;">
      <div><strong>${escapeHtml(wxLine)}</strong></div>
      ${topSpeciesList.length ? `<div style="margin-top:6px;">Aktuella arter senaste 7 d: <strong>${escapeHtml(topSpeciesList.join(", "))}</strong></div>` : ""}
    </div>
    <p style="margin:0 0 22px;">
      <a href="${targetUrl}" style="display:inline-block;background:#d9a441;color:#101b14;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:10px;">
        ${escapeHtml(ctaLabel)}
      </a>
    </p>
    <hr style="border:none;border-top:1px solid rgba(255,255,255,0.12);margin:18px 0;">
    <p style="margin:0;font-size:13px;color:#9fb09c;">
      Utskick enligt nivå: ${escapeHtml(freqShort)}.
      <a href="${unsubUrl}" style="color:#f3c46b;">Avregistrera dig med ett klick</a>.
    </p>
  </div>
</body>
</html>`;

    const alertSubject = `${headline} – Naturradar`;
    const mailRes = await sendResendEmail(env, {
      to: row.email,
      subject: alertSubject,
      html: htmlBody,
      text: textBody,
      unsubUrl,
    }).catch((e) => ({ sent: false, error: String(e) }));
    await logEmailSend(env, {
      kind: "season-alert",
      recipient: row.email,
      county: county.slug,
      species,
      subject: alertSubject,
      sent: mailRes.sent,
      error: mailRes.error,
    });

    if (mailRes.sent) {
      sent++;
      await env.DB.prepare(
        `UPDATE season_subscriptions
         SET last_notified_at = ?1,
             last_trigger_key = ?2,
             unsubscribe_token = COALESCE(unsubscribe_token, ?3),
             updated_at = ?1
         WHERE id = ?4`,
      )
        .bind(nowIso, triggerKey, token, row.id)
        .run();
      await new Promise((r) => setTimeout(r, 150));
    } else {
      errors++;
    }
  }

  return { checked: subs.length, sent, skipped, errors };
}


// ---------- Förstaparts besöksstatistik (cookie-fri, aggregerad per dag) ----------

function classifyReferrer(refRaw: string): string {
  const r = refRaw.trim().toLowerCase();
  if (!r) return "Direkt";
  try {
    const host = new URL(r).hostname.replace(/^www\./, "");
    if (!host || host.endsWith("naturradar.se")) return "Direkt";
    if (host.includes("google.")) return "Google";
    if (host.includes("bing.com")) return "Bing";
    if (
      host.includes("chatgpt.com") ||
      host.includes("openai.com") ||
      host.includes("perplexity.ai") ||
      host.includes("gemini.google") ||
      host.includes("claude.ai") ||
      host.includes("copilot.microsoft")
    ) {
      return "AI-sök";
    }
    if (host.includes("facebook.") || host.includes("instagram.") || host.includes("t.co") || host.includes("x.com")) {
      return "Sociala medier";
    }
    return "Övrigt";
  } catch {
    return "Direkt";
  }
}

export async function handlePageview(
  request: Request,
  env: WorkerEnv,
  securityHeaders: Record<string, string>,
): Promise<Response> {
  if (!env.DB) {
    return new Response(null, { status: 204, headers: { ...securityHeaders, ...CORS_HEADERS } });
  }

  let body: { path?: string; ref?: string; isNew?: boolean } = {};
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 204, headers: { ...securityHeaders, ...CORS_HEADERS } });
  }

  let path = String(body.path || "/").trim();
  if (!path.startsWith("/")) path = "/" + path;
  path = path.split("?")[0].split("#")[0].slice(0, 140) || "/";
  const isNew = body.isNew ? 1 : 0;
  const source = classifyReferrer(String(body.ref || ""));
  const { dateSv } = stockholmParts();

  try {
    await ensureSeasonSubscriptionSchema(env.DB);
    await env.DB.prepare(
      `INSERT INTO site_daily_stats (date_sv, path, views, uniques)
       VALUES (?1, ?2, 1, ?3)
       ON CONFLICT(date_sv, path) DO UPDATE SET
         views = views + 1,
         uniques = uniques + excluded.uniques`,
    )
      .bind(dateSv, path, isNew)
      .run();

    if (isNew > 0) {
      await env.DB.prepare(
        `INSERT INTO site_ref_stats (date_sv, source, visits)
         VALUES (?1, ?2, 1)
         ON CONFLICT(date_sv, source) DO UPDATE SET
           visits = visits + 1`,
      )
        .bind(dateSv, source)
        .run();
    }
  } catch (e) {
    console.error("Pageview-fel:", e);
  }

  return new Response(null, {
    status: 204,
    headers: { ...securityHeaders, ...CORS_HEADERS, "Cache-Control": "no-store" },
  });
}

// ---------- Daglig 17:00-rapport till administratören ----------

function formatTrend(curr: number, prev: number): string {
  if (prev === 0 && curr === 0) return "→ 0%";
  if (prev === 0) return `↑ +${curr} (ny)`;
  const pct = Math.round(((curr - prev) / prev) * 100);
  if (pct > 0) return `↑ +${pct}%`;
  if (pct < 0) return `↓ ${pct}%`;
  return "→ 0%";
}

function formatPackName(ent: string): string {
  const map: Record<string, string> = {
    annual: "Årskort Pro (399 kr)",
    "topspots.2026": "Hetaste svampställen 2026",
    klassiker: "Svenska klassiker",
    soppar: "Soppar & rörsvampar",
    kantareller: "Kantareller & trumpetsvampar",
    riskor: "Riskor & kremlor",
    skivlingar: "Ädla skivlingar",
    vinter: "Vinter- & vårsvampar",
  };
  return map[ent] || ent;
}

async function checkSiteHealth(url: string): Promise<{ url: string; ok: boolean; status: number; ms: number }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "User-Agent": "Naturradar-HealthCheck/1.0" },
    });
    return { url, ok: res.ok, status: res.status, ms: Date.now() - t0 };
  } catch {
    return { url, ok: false, status: 0, ms: Date.now() - t0 };
  }
}

async function fetchAppStoreSummary(): Promise<{ rating: number; count: number } | null> {
  try {
    const res = await fetch("https://itunes.apple.com/lookup?id=6843344740&country=se", {
      headers: { "User-Agent": "Svampradar/1.0 (https://naturradar.se)" },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      results?: { averageUserRating?: number; userRatingCount?: number }[];
    };
    const first = json.results?.[0];
    if (!first) return null;
    return {
      rating: Number(first.averageUserRating ?? 0) || 0,
      count: Number(first.userRatingCount ?? 0) || 0,
    };
  } catch {
    return null;
  }
}

async function fetchSmhiBakeStatus(
  env: WorkerEnv,
  nowMs: number,
): Promise<{ rev: string; cells: number; ageHours: number | null; updatedStr: string }> {
  const rev = (env.DEFAULT_TILE_REV || env.TILE_REV || "r17").trim();
  try {
    const prefix = r2Prefix(env as Env);
    const live = (await getR2Json(env as Env, `${prefix}/weather/live.json`, 0)) as Record<string, unknown> | null;
    if (!live) {
      return { rev, cells: 0, ageHours: null, updatedStr: "Saknas i R2" };
    }
    const cells = Array.isArray(live.cells) ? live.cells.length : 0;
    const rawTs = live.updatedAt ?? live.generatedAt ?? live.fetchedAt ?? live.bakedAt ?? live.timestamp;
    let tsMs: number | null = null;
    if (typeof rawTs === "number" && rawTs > 0) {
      tsMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    } else if (typeof rawTs === "string" && rawTs.trim()) {
      const parsed = Date.parse(rawTs);
      if (!Number.isNaN(parsed)) tsMs = parsed;
    }
    if (tsMs === null) {
      return { rev, cells, ageHours: null, updatedStr: `${cells} celler (tidsstämpel saknas)` };
    }
    const ageHours = Math.max(0, Math.round(((nowMs - tsMs) / 3_600_000) * 10) / 10);
    const updatedStr = `${new Date(tsMs).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" })} (${ageHours} h sedan)`;
    return { rev, cells, ageHours, updatedStr };
  } catch {
    return { rev, cells: 0, ageHours: null, updatedStr: "Kunde inte läsa R2" };
  }
}

// ---------- Automatisk SEO- & AI-synlighetskontroll (15 baslinjefrågor -> R2 + D1) ----------

type SeoBaselineItem = {
  id: number;
  category: string;
  query: string;
  targetPath: string;
};

const SEO_BASELINE_QUESTIONS: SeoBaselineItem[] = [
  { id: 1, category: "Varumärke", query: "Svampradar app iPhone", targetPath: "/" },
  { id: 2, category: "Varumärke", query: "Naturradar svampprognos", targetPath: "/svamp/" },
  { id: 3, category: "App & verktyg", query: "bästa svampappen i Sverige", targetPath: "/" },
  { id: 4, category: "App & verktyg", query: "svampkarta med skogsdata och regn Sverige", targetPath: "/" },
  { id: 5, category: "App & verktyg", query: "svampapp med offlinekartor i skogen", targetPath: "/" },
  { id: 6, category: "Art & förväxling", query: "hur skiljer man kantarell från falsk kantarell", targetPath: "/svamp/kantarell/" },
  { id: 7, category: "Art & förväxling", query: "när är säsong för trattkantarell i Sverige", targetPath: "/svamp/trattkantarell/" },
  { id: 8, category: "Art & förväxling", query: "stolt fjällskivling kännetecken och förväxling", targetPath: "/svamp/stolt-fjallskivling/" },
  { id: 9, category: "Art & förväxling", query: "vilken skog växer karljohan i", targetPath: "/svamp/karljohan/" },
  { id: 10, category: "Art & förväxling", query: "svart trumpetsvamp växtplats och säsong", targetPath: "/svamp/svart-trumpetsvamp/" },
  { id: 11, category: "Regionalt & väder", query: "svampprognos Stockholms län", targetPath: "/lan/stockholm/" },
  { id: 12, category: "Regionalt & väder", query: "svampprognos Västra Götalands län", targetPath: "/lan/vastra-gotaland/" },
  { id: 13, category: "Regionalt & väder", query: "svampprognos Skåne län", targetPath: "/lan/skane/" },
  { id: 14, category: "Regionalt & väder", query: "hur mycket regn behövs för att svamp ska växa", targetPath: "/svamp/" },
  { id: 15, category: "Vinter & barmark", query: "vilka matsvampar kan man plocka på vintern i Sverige", targetPath: "/svamp/ostronmussling/" },
];

type SeoQuestionResult = {
  id: number;
  category: string;
  query: string;
  targetPath: string;
  score: number; // 0 = ej topp 10, 1 = topp 10, 2 = topp 3
  rank: number | null;
  matchedUrl: string | null;
  aiCited: boolean | null;
  source: string;
};

type SeoRunSummary = {
  generatedAt: string;
  dateSv: string;
  totalScore: number;
  maxScore: number;
  top3Count: number;
  top10Count: number;
  aiMentionCount: number;
  engines: string[];
  r2LatestKey: string;
  r2HistoryKey: string;
  questions: SeoQuestionResult[];
};

function extractSearchResultUrls(html: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  // 1. DuckDuckGo redirect-länkar (?uddg=https%3A%2F%2F...)
  const uddgRe = /uddg=([^&"'<>]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = uddgRe.exec(html)) !== null) {
    try {
      const decoded = decodeURIComponent(m[1]);
      if (decoded.startsWith("http") && !decoded.includes("duckduckgo.com") && !seen.has(decoded)) {
        seen.add(decoded);
        urls.push(decoded);
      }
    } catch {
      // Ignorera trasig URL-kodning
    }
  }

  // 2. Direkta externa länkar i resultatblock
  if (urls.length < 3) {
    const hrefRe = /href="(https?:\/\/[^"]+)"/gi;
    while ((m = hrefRe.exec(html)) !== null) {
      const u = m[1];
      if (
        !u.includes("duckduckgo.com") &&
        !u.includes("bing.com") &&
        !u.includes("microsoft.com") &&
        !u.includes("w3.org") &&
        !seen.has(u)
      ) {
        seen.add(u);
        urls.push(u);
      }
    }
  }
  return urls.slice(0, 10);
}

async function querySearchRank(
  env: WorkerEnv,
  query: string,
): Promise<{ rank: number | null; matchedUrl: string | null; engine: string }> {
  const serperKey = (env.SERPER_API_KEY || "").trim();
  if (serperKey) {
    try {
      const res = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: {
          "X-API-KEY": serperKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ q: query, gl: "se", hl: "sv", num: 10 }),
      });
      if (res.ok) {
        const data = (await res.json()) as { organic?: { link?: string; position?: number }[] };
        const organic = data.organic || [];
        for (let i = 0; i < organic.length; i++) {
          const link = String(organic[i].link || "");
          if (link.includes("naturradar.se")) {
            return { rank: organic[i].position || i + 1, matchedUrl: link, engine: "Google (Serper)" };
          }
        }
        return { rank: null, matchedUrl: null, engine: "Google (Serper)" };
      }
    } catch {
      // Fallback till webbsökning nedan
    }
  }

  const ddgEndpoints = [
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=se-sv`,
    `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}&kl=se-sv`,
  ];
  for (const ddgUrl of ddgEndpoints) {
    try {
      const res = await fetch(ddgUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
          "Accept-Language": "sv-SE,sv;q=0.9",
        },
      });
      if (res.ok) {
        const html = await res.text();
        const urls = extractSearchResultUrls(html);
        for (let i = 0; i < urls.length; i++) {
          if (urls[i].toLowerCase().includes("naturradar.se")) {
            return { rank: i + 1, matchedUrl: urls[i], engine: "Webbsök (DDG)" };
          }
        }
        if (urls.length > 0) {
          return { rank: null, matchedUrl: null, engine: "Webbsök (DDG)" };
        }
      }
    } catch {
      // Prova nästa endpoint
    }
  }

  return { rank: null, matchedUrl: null, engine: "Webbsök" };
}

async function queryGeminiAiCitation(env: WorkerEnv, query: string): Promise<boolean | null> {
  const apiKey = (env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;
  const payloads = [
    { contents: [{ parts: [{ text: query }] }], tools: [{ google_search: {} }] },
    { contents: [{ parts: [{ text: query }] }] },
  ];
  for (const bodyObj of payloads) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyObj),
      });
      if (!res.ok) continue;
      const raw = (await res.text()).toLowerCase();
      return raw.includes("naturradar.se") || raw.includes("svampradar");
    } catch {
      // Prova nästa payload
    }
  }
  return null;
}

export async function runSeoVisibilityCheck(env: WorkerEnv): Promise<SeoRunSummary> {
  const nowMs = Date.now();
  const { dateSv } = stockholmParts(nowMs);
  const generatedAt = new Date(nowMs).toISOString();
  const results: SeoQuestionResult[] = [];
  const enginesUsed = new Set<string>();

  // Kör sekventiellt med kort paus för att undvika hastighetsbegränsning
  for (let i = 0; i < SEO_BASELINE_QUESTIONS.length; i++) {
    const q = SEO_BASELINE_QUESTIONS[i];
    let searchRes: { rank: number | null; matchedUrl: string | null; engine: string } = { rank: null, matchedUrl: null, engine: "skipped" };
    let aiCited: boolean | null = null;
    try {
      [searchRes, aiCited] = await Promise.all([
        querySearchRank(env, q.query),
        queryGeminiAiCitation(env, q.query),
      ]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`SEO-fråga ${q.id} avbröts: ${msg}`);
      if (msg.toLowerCase().includes("subrequest")) break;
    }
    enginesUsed.add(searchRes.engine);
    if (aiCited !== null) enginesUsed.add("Gemini AI (gratisnivå)");

    let score = 0;
    if (searchRes.rank !== null) {
      score = searchRes.rank <= 3 ? 2 : 1;
    } else if (aiCited === true) {
      score = 1;
    }

    results.push({
      id: q.id,
      category: q.category,
      query: q.query,
      targetPath: q.targetPath,
      score,
      rank: searchRes.rank,
      matchedUrl: searchRes.matchedUrl,
      aiCited,
      source: searchRes.engine,
    });
    if (i + 1 < SEO_BASELINE_QUESTIONS.length) {
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  const totalScore = results.reduce((acc, r) => acc + r.score, 0);
  const maxScore = SEO_BASELINE_QUESTIONS.length * 2;
  const top3Count = results.filter((r) => r.rank !== null && r.rank <= 3).length;
  const top10Count = results.filter((r) => r.rank !== null && r.rank <= 10).length;
  const aiMentionCount = results.filter((r) => r.aiCited === true).length;
  const engines = [...enginesUsed];
  const r2LatestKey = "seo/visibility-latest.json";
  const r2HistoryKey = "seo/visibility-history.json";

  const summary: SeoRunSummary = {
    generatedAt,
    dateSv,
    totalScore,
    maxScore,
    top3Count,
    top10Count,
    aiMentionCount,
    engines,
    r2LatestKey,
    r2HistoryKey,
    questions: results,
  };

  // 1. Spara som JSON-filer i R2-bucketen (natureradar-data)
  const bucket = (env as Env).TILES;
  if (bucket) {
    try {
      const enc = new TextEncoder();
      const latestBuf = enc.encode(JSON.stringify(summary, null, 2)).buffer as ArrayBuffer;
      await bucket.put(r2LatestKey, latestBuf, {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });

      const prevHistory = (await getR2Json(env as Env, r2HistoryKey, 0)) as { runs?: SeoRunSummary[] } | null;
      const runs = Array.isArray(prevHistory?.runs) ? prevHistory!.runs! : [];
      const deduped = runs.filter((r) => r && r.dateSv !== dateSv);
      deduped.push(summary);
      const trimmed = deduped.slice(-180);
      const histBuf = enc.encode(JSON.stringify({ updatedAt: generatedAt, runs: trimmed }, null, 2))
        .buffer as ArrayBuffer;
      await bucket.put(r2HistoryKey, histBuf, {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
    } catch (e) {
      console.error("Kunde inte spara SEO-fil i R2:", e);
    }
  }

  // 2. Spara sammanfattning i D1 för trendberäkning i 17:00-rapporten
  if (env.DB) {
    try {
      await ensureSeasonSubscriptionSchema(env.DB);
      await env.DB.prepare(
        `INSERT INTO seo_visibility_runs (date_sv, run_at, total_score, max_score, top3_count, top10_count, ai_mentions, engines, details_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
        .bind(
          dateSv,
          nowMs,
          totalScore,
          maxScore,
          top3Count,
          top10Count,
          aiMentionCount,
          engines.join(", "),
          JSON.stringify(results.map((r) => ({ id: r.id, q: r.query, s: r.score, r: r.rank, ai: r.aiCited }))),
        )
        .run();
    } catch (e) {
      console.error("Kunde inte spara SEO-körning i D1:", e);
    }
  }

  return summary;
}

export async function handleSeoVisibilityGet(
  env: WorkerEnv,
  securityHeaders: Record<string, string>,
): Promise<Response> {
  const latest = await getR2Json(env as Env, "seo/visibility-latest.json", 0);
  if (!latest) {
    return Response.json(
      { ok: false, error: "Ingen SEO-fil sparad i R2 ännu. Kör POST /api/v1/seo-check-test först." },
      { status: 404, headers: securityHeaders },
    );
  }
  return Response.json(
    { ok: true, file: "r2://natureradar-data/seo/visibility-latest.json", data: latest },
    { status: 200, headers: { ...securityHeaders, "Cache-Control": "no-store" } },
  );
}

async function shortIpHash(ip: string): Promise<string> {
  const clean = ip.trim();
  if (!clean) return "unknown";
  try {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`nr-sec:${clean}`));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
  } catch { return "unknown"; }
}

export async function trackSecurityEvent(env: WorkerEnv, opts: { kind: "api_guard" | "admin_401" | "rate_limit"; path: string; ip?: string; country?: string; status?: number }): Promise<void> {
  if (!env.DB) return;
  try {
    await ensureSeasonSubscriptionSchema(env.DB);
    const nowMs = Date.now();
    const { dateSv } = stockholmParts(nowMs);
    const cleanPath = (opts.path || "/").split("?")[0].slice(0, 120) || "/";
    const country = (opts.country || "").trim().toUpperCase().slice(0, 8);
    const ipHash = await shortIpHash(opts.ip || "");
    const status = Number.isFinite(opts.status) ? Number(opts.status) : 403;
    await env.DB.prepare(
      `INSERT INTO security_events (date_sv, kind, path, country, ip_hash, status, hits, last_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
       ON CONFLICT(date_sv, kind, path, ip_hash) DO UPDATE SET hits = hits + 1, last_at = excluded.last_at, country = CASE WHEN excluded.country != '' THEN excluded.country ELSE security_events.country END`
    ).bind(dateSv, opts.kind, cleanPath, country, ipHash, status, nowMs).run();
  } catch {}
}

function nearestCountyFromCoords(lat: number, lon: number): CountyDef | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 55.0 || lat > 69.5 || lon < 10.5 || lon > 24.5) return null;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best: CountyDef | null = null, bestKm = Infinity;
  for (const c of COUNTIES) {
    const km = Math.hypot((lat - c.lat) * 111, (lon - c.lon) * 111 * cosLat);
    if (km < bestKm) { bestKm = km; best = c; }
  }
  return best && bestKm <= 165 ? best : null;
}

export async function trackAppUsage(env: WorkerEnv, opts: { lat?: number | null; lon?: number | null; countySlug?: string | null; species?: string[]; isAppRequest?: boolean }): Promise<void> {
  if (!env.DB) return;
  try {
    await ensureSeasonSubscriptionSchema(env.DB);
    const { dateSv } = stockholmParts();
    const rows: { kind: string; key: string; label: string }[] = [];
    if (opts.isAppRequest) rows.push({ kind: "app_req", key: "all", label: "App-kartanrop" });
    let county: CountyDef | null = null;
    if (opts.countySlug) { const c = findCounty(opts.countySlug); if (c.slug !== "all") county = c; }
    else if (typeof opts.lat === "number" && typeof opts.lon === "number") county = nearestCountyFromCoords(opts.lat, opts.lon);
    if (county) rows.push({ kind: "app_county", key: county.slug, label: county.name });
    for (const sp of [...new Set((opts.species || []).map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))].slice(0, 5)) {
      rows.push({ kind: "app_species", key: sp, label: formatSpeciesName(sp) });
    }
    for (const r of rows) {
      await env.DB.prepare(
        `INSERT INTO usage_daily_stats (date_sv, kind, item_key, item_label, hits) VALUES (?1, ?2, ?3, ?4, 1)
         ON CONFLICT(date_sv, kind, item_key) DO UPDATE SET hits = hits + 1, item_label = CASE WHEN excluded.item_label != '' THEN excluded.item_label ELSE usage_daily_stats.item_label END`
      ).bind(dateSv, r.kind, r.key, r.label).run();
    }
  } catch {}
}

type CfTrafficBucket = { requests: number; uniques: number; pageViews: number; cacheHitPct: number; savedMb: number; threats: number };

async function fetchCloudflareTraffic(env: WorkerEnv, date30dStartSv: string, date7dStartSv: string, dateSv: string): Promise<{ configured: boolean; error?: string; today?: CfTrafficBucket; d7?: CfTrafficBucket; d30?: CfTrafficBucket }> {
  const token = (env.CF_API_TOKEN || "").trim();
  const zoneId = (env.CF_ZONE_ID || "").trim();
  if (!token || !zoneId) return { configured: false };
  try {
    const query = `query($zoneTag: string!, $since: Date!, $until: Date!) { viewer { zones(filter: { zoneTag: $zoneTag }) { httpRequests1dGroups(limit: 40, orderBy: [date_ASC], filter: { date_geq: $since, date_leq: $until }) { dimensions { date } sum { requests cachedRequests bytes cachedBytes pageViews threats } uniq { uniques } } } } }`;
    const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { zoneTag: zoneId, since: date30dStartSv, until: dateSv } }),
    });
    if (!res.ok) return { configured: true, error: `HTTP ${res.status}` };
    const data = (await res.json()) as any;
    if (Array.isArray(data.errors) && data.errors.length > 0) return { configured: true, error: String(data.errors[0]?.message || "GraphQL-fel") };
    const groups: any[] = data.data?.viewer?.zones?.[0]?.httpRequests1dGroups || [];
    const agg = (items: any[]): CfTrafficBucket => {
      let requests = 0, cachedRequests = 0, cachedBytes = 0, pageViews = 0, uniques = 0, threats = 0;
      for (const g of items) {
        requests += Number(g.sum?.requests || 0); cachedRequests += Number(g.sum?.cachedRequests || 0);
        cachedBytes += Number(g.sum?.cachedBytes || 0); pageViews += Number(g.sum?.pageViews || 0);
        uniques += Number(g.uniq?.uniques || 0); threats += Number(g.sum?.threats || 0);
      }
      return { requests, uniques, pageViews, threats, cacheHitPct: requests > 0 ? Math.round((cachedRequests / requests) * 1000) / 10 : 0, savedMb: Math.round((cachedBytes / 1_048_576) * 10) / 10 };
    };
    return { configured: true, today: agg(groups.filter((g) => String(g.dimensions?.date || "") === dateSv)), d7: agg(groups.filter((g) => String(g.dimensions?.date || "") >= date7dStartSv)), d30: agg(groups) };
  } catch (e) { return { configured: true, error: e instanceof Error ? e.message : "Nätverksfel" }; }
}

function formatCountySlugLabel(p: string): string {
  const clean = p.replace(/^\/lan\//, "").replace(/\/+$/, "").toLowerCase();
  return COUNTIES.find((c) => c.slug === clean)?.name || clean;
}

function formatSpeciesSlugLabel(p: string): string {
  return formatSpeciesName(p.replace(/^\/svamp\//, "").replace(/\/+$/, "").toLowerCase());
}

export async function runAdminDailyReport(
  env: WorkerEnv,
  opts?: { scheduledTime?: number; force?: boolean; skipEmail?: boolean },
): Promise<{ sent: boolean; skipped?: boolean; reason?: string; error?: string }> {
  const recipient = (env.ADMIN_REPORT_EMAIL || "stefan.holm.mail@gmail.com").trim();
  if (!env.DB || (!opts?.skipEmail && (!(env.RESEND_API_KEY || "").trim() || !recipient))) return { sent: false, skipped: true, reason: "missing_config" };

  const nowMs = typeof opts?.scheduledTime === "number" ? opts.scheduledTime : Date.now();
  const { dateSv, hourSv, timeSv } = stockholmParts(nowMs);
  if (!opts?.force && hourSv !== "17") {
    try {
      await ensureSeasonSubscriptionSchema(env.DB);
      const lastSeo = await env.DB.prepare("SELECT run_at FROM seo_visibility_runs ORDER BY run_at DESC LIMIT 1").first<{ run_at: number }>();
      if (!lastSeo || nowMs - lastSeo.run_at >= 3 * 86_400_000) {
        await runSeoVisibilityCheck(env);
        return { sent: false, skipped: true, reason: `seo_refreshed_at_hour_sv_${hourSv}` };
      }
    } catch (e) {
      console.error("Bakgrunds-SEO misslyckades:", e);
    }
    return { sent: false, skipped: true, reason: `hour_sv_${hourSv}_not_17` };
  }

  await ensureSeasonSubscriptionSchema(env.DB);
  if (!opts?.force) {
    const already = await env.DB.prepare("SELECT id FROM email_send_log WHERE kind = 'admin-daily' AND date_sv = ?1 AND status = 'sent' LIMIT 1").bind(dateSv).first<{ id: number }>();
    if (already) return { sent: false, skipped: true, reason: "already_sent_today" };
  }

  const dayMs = 86_400_000;
  const dateYesterdaySv = stockholmParts(nowMs - dayMs).dateSv, date7dStartSv = stockholmParts(nowMs - 6 * dayMs).dateSv;
  const datePrev7dStartSv = stockholmParts(nowMs - 13 * dayMs).dateSv, datePrev7dEndSv = stockholmParts(nowMs - 7 * dayMs).dateSv;
  const date14dStartSv = stockholmParts(nowMs - 13 * dayMs).dateSv, date30dStartSv = stockholmParts(nowMs - 29 * dayMs).dateSv;
  const datePrev30dStartSv = stockholmParts(nowMs - 59 * dayMs).dateSv, datePrev30dEndSv = stockholmParts(nowMs - 30 * dayMs).dateSv;
  const monthPrefix = `${dateSv.slice(0, 7)}-%`;

  const webToday = await env.DB.prepare("SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv = ?1").bind(dateSv).first<{ views: number; uniques: number }>();
  const webYesterday = await env.DB.prepare("SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv = ?1").bind(dateYesterdaySv).first<{ views: number; uniques: number }>();
  const web7d = await env.DB.prepare("SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv >= ?1").bind(date7dStartSv).first<{ views: number; uniques: number }>();
  const webPrev7d = await env.DB.prepare("SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv >= ?1 AND date_sv <= ?2").bind(datePrev7dStartSv, datePrev7dEndSv).first<{ views: number; uniques: number }>();
  const web30d = await env.DB.prepare("SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv >= ?1").bind(date30dStartSv).first<{ views: number; uniques: number }>();
  const webPrev30d = await env.DB.prepare("SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv >= ?1 AND date_sv <= ?2").bind(datePrev30dStartSv, datePrev30dEndSv).first<{ views: number; uniques: number }>();

  const topPages7d = (await env.DB.prepare("SELECT path, SUM(views) AS views FROM site_daily_stats WHERE date_sv >= ?1 GROUP BY path ORDER BY views DESC LIMIT 5").bind(date7dStartSv).all<{ path: string; views: number }>()).results || [];
  const topWebCounties30d = (await env.DB.prepare("SELECT path, SUM(views) AS views FROM site_daily_stats WHERE date_sv >= ?1 AND path LIKE '/lan/%' AND path != '/lan/' GROUP BY path ORDER BY views DESC LIMIT 5").bind(date30dStartSv).all<{ path: string; views: number }>()).results || [];
  const topWebSpecies30d = (await env.DB.prepare("SELECT path, SUM(views) AS views FROM site_daily_stats WHERE date_sv >= ?1 AND path LIKE '/svamp/%' AND path != '/svamp/' GROUP BY path ORDER BY views DESC LIMIT 5").bind(date30dStartSv).all<{ path: string; views: number }>()).results || [];
  const topRefs7d = (await env.DB.prepare("SELECT source, SUM(visits) AS visits FROM site_ref_stats WHERE date_sv >= ?1 GROUP BY source ORDER BY visits DESC LIMIT 5").bind(date7dStartSv).all<{ source: string; visits: number }>()).results || [];

  const appId = (env.APP_ID || "svampradar").trim();
  const cut24h = nowMs - dayMs, cut48h = nowMs - 2 * dayMs, cut7d = nowMs - 7 * dayMs, cut14d = nowMs - 14 * dayMs, cut30d = nowMs - 30 * dayMs, cut60d = nowMs - 60 * dayMs;
  const devStats = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN last_seen >= ?2 THEN 1 ELSE 0 END), 0) AS active24h,
       COALESCE(SUM(CASE WHEN last_seen >= ?3 AND last_seen < ?2 THEN 1 ELSE 0 END), 0) AS prev24h,
       COALESCE(SUM(CASE WHEN last_seen >= ?4 THEN 1 ELSE 0 END), 0) AS active7d,
       COALESCE(SUM(CASE WHEN last_seen >= ?5 AND last_seen < ?4 THEN 1 ELSE 0 END), 0) AS prev7d,
       COALESCE(SUM(CASE WHEN last_seen >= ?6 THEN 1 ELSE 0 END), 0) AS active30d,
       COALESCE(SUM(CASE WHEN last_seen >= ?7 AND last_seen < ?6 THEN 1 ELSE 0 END), 0) AS prev30d
     FROM (SELECT device, MAX(ts) AS last_seen FROM (
       SELECT device, updated_at AS ts FROM devices WHERE app_id = ?1 AND device != ''
       UNION ALL SELECT device, updated_at AS ts FROM profiles WHERE app_id = ?1 AND device != ''
       UNION ALL SELECT device, updated_at AS ts FROM nicknames WHERE app_id = ?1 AND device != ''
       UNION ALL SELECT device, created_at AS ts FROM referral_codes WHERE app_id = ?1 AND device != ''
       UNION ALL SELECT device, at AS ts FROM signals WHERE app_id = ?1 AND device != ''
     ) GROUP BY device)`
  ).bind(appId, cut24h, cut48h, cut7d, cut14d, cut30d, cut60d).first<{ total: number; active24h: number; prev24h: number; active7d: number; prev7d: number; active30d: number; prev30d: number }>();

  await env.DB.prepare("CREATE TABLE IF NOT EXISTS purchase_log (app_id TEXT NOT NULL, bundle_id TEXT NOT NULL, transaction_id TEXT NOT NULL, original_transaction_id TEXT NOT NULL, device TEXT NOT NULL, product_id TEXT NOT NULL, entitlement TEXT NOT NULL, catalog_price_sek INTEGER, apple_price_milli INTEGER, currency TEXT, storefront TEXT, tx_type TEXT, ownership_type TEXT, environment TEXT NOT NULL, purchased_at INTEGER, expires_at INTEGER, first_logged_at INTEGER NOT NULL, last_verified_at INTEGER NOT NULL, verify_count INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (app_id, transaction_id))").run();

  const purchAgg = await env.DB.prepare(
    "SELECT COUNT(*) AS txTotal, COALESCE(SUM(COALESCE(catalog_price_sek, 0)), 0) AS sekTotal, COUNT(DISTINCT app_id || '|' || device) AS payingDevicesAll, COUNT(DISTINCT CASE WHEN app_id = ?1 THEN device END) AS payingDevicesApp, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?2 THEN 1 ELSE 0 END), 0) AS tx24h, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?2 THEN COALESCE(catalog_price_sek, 0) ELSE 0 END), 0) AS sek24h, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?3 THEN 1 ELSE 0 END), 0) AS tx7d, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?3 THEN COALESCE(catalog_price_sek, 0) ELSE 0 END), 0) AS sek7d, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?4 THEN 1 ELSE 0 END), 0) AS tx30d, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?4 THEN COALESCE(catalog_price_sek, 0) ELSE 0 END), 0) AS sek30d FROM purchase_log WHERE environment = 'Production'"
  ).bind(appId, cut24h, cut7d, cut30d).first<{
    txTotal: number; sekTotal: number; payingDevicesAll: number; payingDevicesApp: number;
    tx24h: number; sek24h: number; tx7d: number; sek7d: number; tx30d: number; sek30d: number;
  }>();

  const purchByApp = (await env.DB.prepare(
    "SELECT app_id, COUNT(*) AS txCount, COALESCE(SUM(COALESCE(catalog_price_sek, 0)), 0) AS sekSum, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?1 THEN 1 ELSE 0 END), 0) AS tx24h, COALESCE(SUM(CASE WHEN COALESCE(purchased_at, first_logged_at) >= ?1 THEN COALESCE(catalog_price_sek, 0) ELSE 0 END), 0) AS sek24h FROM purchase_log WHERE environment = 'Production' GROUP BY app_id ORDER BY sekSum DESC"
  ).bind(cut24h).all<{ app_id: string; txCount: number; sekSum: number; tx24h: number; sek24h: number }>()).results || [];

  const purchByItem = (await env.DB.prepare(
    "SELECT app_id, product_id, entitlement, COUNT(*) AS cnt, COALESCE(SUM(COALESCE(catalog_price_sek, 0)), 0) AS sekSum FROM purchase_log WHERE environment = 'Production' GROUP BY app_id, product_id, entitlement ORDER BY sekSum DESC, cnt DESC LIMIT 20"
  ).all<{ app_id: string; product_id: string; entitlement: string; cnt: number; sekSum: number }>()).results || [];

  const recentPurchases = (await env.DB.prepare(
    "SELECT app_id, transaction_id, device, product_id, entitlement, COALESCE(catalog_price_sek, 0) AS sek, COALESCE(currency, 'SEK') AS currency, COALESCE(purchased_at, first_logged_at) AS ts FROM purchase_log WHERE environment = 'Production' ORDER BY COALESCE(purchased_at, first_logged_at) DESC LIMIT 15"
  ).all<{ app_id: string; transaction_id: string; device: string; product_id: string; entitlement: string; sek: number; currency: string; ts: number }>()).results || [];

  const APP_DISPLAY_NAMES: Record<string, string> = {
    svampradar: "Svampradar",
    barradar: "Bärradar",
    blomradar: "Blomradar",
    ortradar: "Örtradar",
    pollenradar: "Pollenradar",
  };
  const BAR_PRODUCT_NAMES: Record<string, string> = {
    "barradar.arskort.2027": "Årskort Pro 2027",
    "barradar.arskort.2026": "Årskort Pro 2026",
    "barradar.alla_arter": "Alla 17 bärarter",
    "barradar.korg.skogens_klassiker": "Skogens klassiker",
    "barradar.korg.myr_nordiskt_guld": "Myr & nordiskt guld",
    "barradar.korg.kust_sodra_snar": "Kust & södra snår",
    "barradar.korg.bryn_backe_hostskord": "Bryn, backe & höstskörd",
    "barradar.enskild_art": "Enskild bärart",
  };
  const formatPurchaseApp = (id: string): string => APP_DISPLAY_NAMES[id] || id;
  const formatPurchaseEntitlement = (ent: string, prodId: string): string => {
    if (ent.startsWith("species:")) {
      const spSlug = ent.slice(8);
      return `Enskild art: ${formatSpeciesName(spSlug)}`;
    }
    if (BAR_PRODUCT_NAMES[ent]) return BAR_PRODUCT_NAMES[ent];
    if (BAR_PRODUCT_NAMES[prodId]) return BAR_PRODUCT_NAMES[prodId];
    return formatPackName(ent);
  };

  const payingDevices = purchAgg?.payingDevicesApp ?? 0;
  const newPaid24h = purchAgg?.tx24h ?? 0, newPaid7d = purchAgg?.tx7d ?? 0, newPaid30d = purchAgg?.tx30d ?? 0;
  const sortedPacks: [string, number][] = purchByItem.map((it) => [it.entitlement, it.cnt]);
  const pTx24h = purchAgg?.tx24h ?? 0, pSek24h = purchAgg?.sek24h ?? 0;
  const pTx7d = purchAgg?.tx7d ?? 0, pSek7d = purchAgg?.sek7d ?? 0;
  const pTx30d = purchAgg?.tx30d ?? 0, pSek30d = purchAgg?.sek30d ?? 0;
  const pTxTot = purchAgg?.txTotal ?? 0, pSekTot = purchAgg?.sekTotal ?? 0;

  let referralsTotal = 0, rewardsTotal = 0, rewards7d = 0;
  try { referralsTotal = (await env.DB.prepare("SELECT COUNT(*) AS c FROM referral_claims WHERE app_id = ?1").bind(appId).first<{ c: number }>())?.c ?? 0; } catch {}
  try {
    const rew = await env.DB.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN at >= ?2 THEN 1 ELSE 0 END), 0) AS r7d FROM reward_ledger WHERE app_id = ?1").bind(appId, cut7d).first<{ total: number; r7d: number }>();
    rewardsTotal = rew?.total ?? 0; rewards7d = rew?.r7d ?? 0;
  } catch {}

  const appTopCounties30d = (await env.DB.prepare("SELECT item_key, item_label, SUM(hits) AS hits FROM usage_daily_stats WHERE kind = 'app_county' AND date_sv >= ?1 GROUP BY item_key ORDER BY hits DESC LIMIT 5").bind(date30dStartSv).all<{ item_key: string; item_label: string; hits: number }>()).results || [];
  const appTopSpecies30d = (await env.DB.prepare("SELECT item_key, item_label, SUM(hits) AS hits FROM usage_daily_stats WHERE kind = 'app_species' AND date_sv >= ?1 GROUP BY item_key ORDER BY hits DESC LIMIT 5").bind(date30dStartSv).all<{ item_key: string; item_label: string; hits: number }>()).results || [];
  const appReqsTodayRow = await env.DB.prepare("SELECT COALESCE(SUM(hits), 0) AS hits FROM usage_daily_stats WHERE kind = 'app_req' AND date_sv = ?1").bind(dateSv).first<{ hits: number }>();
  const appReqs7dRow = await env.DB.prepare("SELECT COALESCE(SUM(hits), 0) AS hits FROM usage_daily_stats WHERE kind = 'app_req' AND date_sv >= ?1").bind(date7dStartSv).first<{ hits: number }>();
  const appReqs30dRow = await env.DB.prepare("SELECT COALESCE(SUM(hits), 0) AS hits FROM usage_daily_stats WHERE kind = 'app_req' AND date_sv >= ?1").bind(date30dStartSv).first<{ hits: number }>();

  const web14Map = new Map(((await env.DB.prepare("SELECT date_sv, COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv >= ?1 GROUP BY date_sv").bind(date14dStartSv).all<{ date_sv: string; views: number; uniques: number }>()).results || []).map((r) => [r.date_sv, r]));
  const appReq14Map = new Map(((await env.DB.prepare("SELECT date_sv, COALESCE(SUM(hits), 0) AS hits FROM usage_daily_stats WHERE kind = 'app_req' AND date_sv >= ?1 GROUP BY date_sv").bind(date14dStartSv).all<{ date_sv: string; hits: number }>()).results || []).map((r) => [r.date_sv, r.hits]));
  const sig14Map = new Map<string, number>();
  for (const r of (await env.DB.prepare("SELECT at FROM signals WHERE app_id = ?1 AND at >= ?2").bind(appId, cut14d).all<{ at: number }>()).results || []) {
    const d = stockholmParts(r.at).dateSv; sig14Map.set(d, (sig14Map.get(d) || 0) + 1);
  }
  const dev14Map = new Map<string, number>();
  for (const r of (await env.DB.prepare("SELECT device, MAX(ts) AS last_seen FROM (SELECT device, updated_at AS ts FROM devices WHERE app_id = ?1 AND device != '' UNION ALL SELECT device, updated_at AS ts FROM profiles WHERE app_id = ?1 AND device != '' UNION ALL SELECT device, updated_at AS ts FROM nicknames WHERE app_id = ?1 AND device != '' UNION ALL SELECT device, created_at AS ts FROM referral_codes WHERE app_id = ?1 AND device != '' UNION ALL SELECT device, at AS ts FROM signals WHERE app_id = ?1 AND device != '') GROUP BY device HAVING last_seen >= ?2").bind(appId, cut14d).all<{ device: string; last_seen: number }>()).results || []) {
    const d = stockholmParts(r.last_seen).dateSv; dev14Map.set(d, (dev14Map.get(d) || 0) + 1);
  }
  const trend14Days: { date: string; webU: number; webV: number; appDev: number; appMap: number; sigs: number }[] = [];
  for (let offset = 13; offset >= 0; offset--) {
    const d = stockholmParts(nowMs - offset * dayMs).dateSv;
    const w = web14Map.get(d);
    trend14Days.push({ date: d, webU: w?.uniques ?? 0, webV: w?.views ?? 0, appDev: dev14Map.get(d) ?? 0, appMap: appReq14Map.get(d) ?? 0, sigs: sig14Map.get(d) ?? 0 });
  }
  const maxActivity14 = Math.max(1, ...trend14Days.map((x) => x.webU + x.appDev + x.sigs));

  const sigStats = await env.DB.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN at >= ?2 THEN 1 ELSE 0 END), 0) AS s24h, COALESCE(SUM(CASE WHEN at >= ?3 AND at < ?2 THEN 1 ELSE 0 END), 0) AS prev24h, COALESCE(SUM(CASE WHEN at >= ?4 THEN 1 ELSE 0 END), 0) AS s7d, COALESCE(SUM(CASE WHEN at >= ?5 AND at < ?4 THEN 1 ELSE 0 END), 0) AS prev7d, COALESCE(SUM(CASE WHEN at >= ?6 THEN 1 ELSE 0 END), 0) AS s30d, COALESCE(SUM(CASE WHEN at >= ?7 AND at < ?6 THEN 1 ELSE 0 END), 0) AS prev30d FROM signals WHERE app_id = ?1").bind(appId, cut24h, cut48h, cut7d, cut14d, cut30d, cut60d).first<{ total: number; s24h: number; prev24h: number; s7d: number; prev7d: number; s30d: number; prev30d: number }>();
  const obsStats = await env.DB.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN recorded_at >= ?2 THEN 1 ELSE 0 END), 0) AS rec24h, COALESCE(SUM(CASE WHEN recorded_at >= ?3 THEN 1 ELSE 0 END), 0) AS rec7d, COALESCE(SUM(CASE WHEN recorded_at >= ?4 THEN 1 ELSE 0 END), 0) AS rec30d, MAX(recorded_at) AS lastSync FROM observation_archive WHERE app_id = ?1").bind(appId, cut24h, cut7d, cut30d).first<{ total: number; rec24h: number; rec7d: number; rec30d: number; lastSync: number | null }>();
  const topSpecies30d = (await env.DB.prepare("SELECT species, COUNT(*) AS cnt FROM (SELECT species FROM signals WHERE app_id = ?1 AND at >= ?2 UNION ALL SELECT species FROM observation_archive WHERE app_id = ?1 AND recorded_at >= ?2) GROUP BY species ORDER BY cnt DESC LIMIT 5").bind(appId, cut30d).all<{ species: string; cnt: number }>()).results || [];

  const mailStats = await env.DB.prepare("SELECT COUNT(*) AS totalSent, COALESCE(SUM(CASE WHEN date_sv = ?1 AND status = 'sent' THEN 1 ELSE 0 END), 0) AS todaySent, COALESCE(SUM(CASE WHEN sent_at >= ?2 AND status = 'sent' THEN 1 ELSE 0 END), 0) AS sent7d, COALESCE(SUM(CASE WHEN date_sv LIKE ?3 AND status = 'sent' THEN 1 ELSE 0 END), 0) AS monthSent, COALESCE(SUM(CASE WHEN kind = 'welcome' AND status = 'sent' THEN 1 ELSE 0 END), 0) AS welcomeSent, COALESCE(SUM(CASE WHEN kind = 'season-alert' AND status = 'sent' THEN 1 ELSE 0 END), 0) AS alertSent, COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failedTotal FROM email_send_log").bind(dateSv, cut7d, monthPrefix).first<{ totalSent: number; todaySent: number; sent7d: number; monthSent: number; welcomeSent: number; alertSent: number; failedTotal: number }>();
  const subs = (await env.DB.prepare("SELECT email, county_name, species, frequency, verified_at, created_at FROM season_subscriptions ORDER BY created_at DESC LIMIT 100").all<{ email: string; county_name: string; species: string; frequency: string | null; verified_at: string | null; created_at: string }>()).results || [];
  const verifiedSubsCount = subs.filter((s) => Boolean(s.verified_at)).length, pendingSubsCount = subs.length - verifiedSubsCount;
  const newSubs24h = subs.filter((s) => s.created_at >= new Date(cut24h).toISOString()).length, newSubs7d = subs.filter((s) => s.created_at >= new Date(cut7d).toISOString()).length, newSubs30d = subs.filter((s) => s.created_at >= new Date(cut30d).toISOString()).length;
  const countyCounts = new Map<string, number>();
  for (const s of subs) countyCounts.set(s.county_name, (countyCounts.get(s.county_name) || 0) + 1);
  const topWatchedCounties = [...countyCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, cnt]) => `${name} (${cnt})`);

  const secTotals = await env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN date_sv = ?1 AND kind = 'api_guard' THEN hits ELSE 0 END), 0) AS guardToday, COALESCE(SUM(CASE WHEN date_sv >= ?2 AND kind = 'api_guard' THEN hits ELSE 0 END), 0) AS guard7d, COALESCE(SUM(CASE WHEN date_sv = ?1 AND kind = 'admin_401' THEN hits ELSE 0 END), 0) AS auth401Today, COALESCE(SUM(CASE WHEN date_sv >= ?2 AND kind = 'admin_401' THEN hits ELSE 0 END), 0) AS auth4017d, COUNT(DISTINCT CASE WHEN date_sv = ?1 THEN ip_hash END) AS uniqueAttackersToday FROM security_events").bind(dateSv, date7dStartSv).first<{ guardToday: number; guard7d: number; auth401Today: number; auth4017d: number; uniqueAttackersToday: number }>();
  const secTopPaths = (await env.DB.prepare("SELECT kind, path, country, SUM(hits) AS hits FROM security_events WHERE date_sv >= ?1 GROUP BY kind, path, country ORDER BY hits DESC LIMIT 5").bind(date7dStartSv).all<{ kind: string; path: string; country: string; hits: number }>()).results || [];

  const latestSeo = await env.DB.prepare("SELECT date_sv, run_at, total_score, max_score, top3_count, top10_count, ai_mentions, engines, details_json FROM seo_visibility_runs ORDER BY run_at DESC LIMIT 1").first<any>();
  const seoHistoryRaw = (await env.DB.prepare("SELECT date_sv, MAX(total_score) AS total_score, MAX(max_score) AS max_score, MAX(top3_count) AS top3_count, MAX(top10_count) AS top10_count, MAX(ai_mentions) AS ai_mentions FROM seo_visibility_runs GROUP BY date_sv ORDER BY date_sv DESC LIMIT 6").all<any>()).results || [];
  const seenSeoDates = new Set<string>();
  const seoHistory = seoHistoryRaw.filter((h: any) => {
    const k = String(h?.date_sv || "");
    if (!k || seenSeoDates.has(k)) return false;
    seenSeoDates.add(k);
    return true;
  });
  const prevSeo = seoHistory.length > 1 ? seoHistory[1] : null;

  // In-process canary-test av R2-katalogen (ingen Cloudflare self-fetch 522-loop)
  const checkCatalogInProcess = async (): Promise<{ url: string; ok: boolean; status: number; ms: number }> => {
    const t0 = Date.now();
    try {
      const cat = await getR2Json(env as Env, `${r2Prefix(env as Env)}/catalog.json`, 0);
      const ok = Boolean(cat && typeof cat === "object" && Array.isArray((cat as any).species) && (cat as any).species.length > 0);
      return { url: "https://api.naturradar.se/api/v1/catalog", ok, status: ok ? 200 : 503, ms: Date.now() - t0 };
    } catch {
      return { url: "https://api.naturradar.se/api/v1/catalog", ok: false, status: 500, ms: Date.now() - t0 };
    }
  };

  // Innehålls-drift-vakt (llms.txt + sitemap.xml hash & <loc>-antal)
  const checkContentDrift = async (): Promise<{
    llmsHash: string;
    sitemapHash: string;
    sitemapUrls: number;
    driftNotice: string | null;
    driftCritical: string | null;
  }> => {
    try {
      await env.DB!.prepare(
        "CREATE TABLE IF NOT EXISTS content_drift_state (id TEXT PRIMARY KEY, llms_hash TEXT NOT NULL, sitemap_hash TEXT NOT NULL, sitemap_urls INTEGER NOT NULL, updated_at INTEGER NOT NULL)"
      ).run();
      const [llmsRes, smRes] = await Promise.all([
        fetch("https://naturradar.se/llms.txt", { headers: { "User-Agent": "Naturradar-DriftGuard/1.0" } }),
        fetch("https://naturradar.se/sitemap.xml", { headers: { "User-Agent": "Naturradar-DriftGuard/1.0" } }),
      ]);
      const llmsTxt = llmsRes.ok ? await llmsRes.text() : "";
      const smTxt = smRes.ok ? await smRes.text() : "";
      const hex = async (s: string) => {
        const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
        return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 12);
      };
      const llmsHash = llmsRes.ok ? await hex(llmsTxt) : "err";
      const sitemapHash = smRes.ok ? await hex(smTxt) : "err";
      const sitemapUrls = smRes.ok ? (smTxt.match(/<loc>/g) || []).length : 0;

      const prev = await env.DB!.prepare(
        "SELECT llms_hash, sitemap_hash, sitemap_urls FROM content_drift_state WHERE id = 'naturradar'"
      ).first<{ llms_hash: string; sitemap_hash: string; sitemap_urls: number }>();

      let driftNotice: string | null = null;
      let driftCritical: string | null = null;
      if (!llmsRes.ok || !smRes.ok || sitemapUrls < 50) {
        driftCritical = `Innehålls-vakt: llms.txt (${llmsRes.status}), sitemap.xml (${smRes.status}, ${sitemapUrls} URL:er)`;
      } else if (prev) {
        const changes: string[] = [];
        if (prev.llms_hash !== llmsHash) changes.push(`llms.txt (${prev.llms_hash} → ${llmsHash})`);
        if (prev.sitemap_hash !== sitemapHash || prev.sitemap_urls !== sitemapUrls) {
          changes.push(`sitemap.xml (${prev.sitemap_urls} → ${sitemapUrls} URL:er, ${prev.sitemap_hash} → ${sitemapHash})`);
        }
        if (changes.length > 0) {
          const msg = `Innehåll ändrat sedan förra kontrollen: ${changes.join(", ")}`;
          if (prev.sitemap_urls - sitemapUrls >= 5) driftCritical = msg;
          else driftNotice = msg;
        }
      }

      if (llmsRes.ok && smRes.ok && sitemapUrls > 0) {
        await env.DB!.prepare(
          "INSERT OR REPLACE INTO content_drift_state (id, llms_hash, sitemap_hash, sitemap_urls, updated_at) VALUES ('naturradar', ?1, ?2, ?3, ?4)"
        ).bind(llmsHash, sitemapHash, sitemapUrls, nowMs).run();
      }
      return { llmsHash, sitemapHash, sitemapUrls, driftNotice, driftCritical };
    } catch {
      return { llmsHash: "n/a", sitemapHash: "n/a", sitemapUrls: 0, driftNotice: null, driftCritical: null };
    }
  };

  // Canary-test av länsprognos ("Bäst just nu") – 1 R2-läsning utan sidoeffekter i usage_daily_stats
  const computeBestCountyNow = async (): Promise<string> => {
    try {
      const cells = await loadLiveWeatherCells(env);
      const month = new Date(nowMs).getUTCMonth() + 1;
      const sampleSlugs = ["skane", "stockholm", "vastra-gotaland", "dalarna", "vasterbotten"];
      let bestLabel = "";
      let bestScore = -1;
      for (const slug of sampleSlugs) {
        const c = findCounty(slug);
        const snap = computeCountyWeatherSnap(c, month, cells);
        if (snap.score > bestScore) {
          bestScore = snap.score;
          const wxInfo = snap.tempMean7d !== null ? `${snap.tempMean7d} °C snitt` : "vintersvampar";
          bestLabel = `${c.name} ${snap.score}/10 · ${wxInfo}`;
        }
      }
      return bestLabel || "Skåne län (canary OK)";
    } catch {
      return "Prognos-canary ej tillgänglig";
    }
  };

  const [healthChecks, smhiStatus, appStore, cfTraffic, driftGuard, bestCountyNow] = await Promise.all([
    Promise.all([
      checkSiteHealth("https://naturradar.se/"),
      checkSiteHealth("https://naturradar.se/svamp/"),
      checkSiteHealth("https://naturradar.se/sitemap.xml"),
      checkCatalogInProcess(),
    ]),
    fetchSmhiBakeStatus(env, nowMs),
    fetchAppStoreSummary(),
    fetchCloudflareTraffic(env, date30dStartSv, date7dStartSv, dateSv),
    checkContentDrift(),
    computeBestCountyNow(),
  ]);

  // Spåra på varandra följande hälsokontroll-missar (flagga [VARNING] redan vid 2:a på varandra följande felet)
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS health_fail_streak (endpoint TEXT PRIMARY KEY, streak INTEGER NOT NULL, last_status INTEGER NOT NULL, updated_at INTEGER NOT NULL)"
  ).run();
  const consecutiveFails: string[] = [];
  const transientFails: string[] = [];
  for (const h of healthChecks) {
    if (h.ok) {
      await env.DB.prepare("INSERT OR REPLACE INTO health_fail_streak (endpoint, streak, last_status, updated_at) VALUES (?1, 0, ?2, ?3)")
        .bind(h.url, h.status, nowMs).run();
    } else {
      const prevRow = await env.DB.prepare("SELECT streak FROM health_fail_streak WHERE endpoint = ?1").bind(h.url).first<{ streak: number }>();
      const nextStreak = (prevRow?.streak ?? 0) + 1;
      await env.DB.prepare("INSERT OR REPLACE INTO health_fail_streak (endpoint, streak, last_status, updated_at) VALUES (?1, ?2, ?3, ?4)")
        .bind(h.url, nextStreak, h.status, nowMs).run();
      if (nextStreak >= 2) {
        consecutiveFails.push(`${h.url} (${h.status}, ${nextStreak}x i rad)`);
      } else {
        transientFails.push(`${h.url} (${h.status}, 1:a missen)`);
      }
    }
  }
  const slowEndpoint = healthChecks.find((h) => h.ms > 2500);

  // /r/appstore-klickstatistik
  const appStoreClicks = await env.DB.prepare(
    "SELECT COALESCE(SUM(CASE WHEN date_sv = ?1 THEN hits ELSE 0 END), 0) AS cToday, COALESCE(SUM(CASE WHEN date_sv >= ?2 THEN hits ELSE 0 END), 0) AS c7d, COALESCE(SUM(CASE WHEN date_sv >= ?3 THEN hits ELSE 0 END), 0) AS c30d FROM usage_daily_stats WHERE kind = 'web_appstore_click'"
  ).bind(dateSv, date7dStartSv, date30dStartSv).first<{ cToday: number; c7d: number; c30d: number }>();
  const topAppStoreSources = (await env.DB.prepare(
    "SELECT item_key, SUM(hits) AS hits FROM usage_daily_stats WHERE kind = 'web_appstore_click' AND date_sv >= ?1 GROUP BY item_key ORDER BY hits DESC LIMIT 4"
  ).bind(date30dStartSv).all<{ item_key: string; hits: number }>()).results || [];

  // Deploy-markörer i D1 + 14-dagarskurva
  const gitSha = ((env as Env).GIT_SHA || "74308ac").trim();
  const deployedAt = ((env as Env).DEPLOYED_AT || "").trim();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS deploy_events (git_sha TEXT PRIMARY KEY, date_sv TEXT NOT NULL, deployed_at TEXT NOT NULL, created_at INTEGER NOT NULL)"
  ).run();
  if (gitSha) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO deploy_events (git_sha, date_sv, deployed_at, created_at) VALUES (?1, ?2, ?3, ?4)"
    ).bind(gitSha, dateSv, deployedAt || new Date(nowMs).toISOString(), nowMs).run();
  }
  const deployRows = (await env.DB.prepare(
    "SELECT date_sv, GROUP_CONCAT(git_sha, ', ') AS shas FROM deploy_events WHERE date_sv >= ?1 GROUP BY date_sv"
  ).bind(date14dStartSv).all<{ date_sv: string; shas: string }>()).results || [];
  const deployByDate = new Map<string, string>(deployRows.map((r) => [r.date_sv, r.shas]));

  const wTodayU = webToday?.uniques ?? 0, wYestU = webYesterday?.uniques ?? 0, wTodayV = webToday?.views ?? 0, wYestV = webYesterday?.views ?? 0;
  const w7U = web7d?.uniques ?? 0, wPrev7U = webPrev7d?.uniques ?? 0, w30U = web30d?.uniques ?? 0, wPrev30U = webPrev30d?.uniques ?? 0;
  const w30V = web30d?.views ?? 0, wPrev30V = webPrev30d?.views ?? 0;
  const convToday = wTodayU > 0 ? `${Math.round((newSubs24h / wTodayU) * 1000) / 10}%` : "0%";
  const storeCtr7d = w7U > 0 ? `${Math.round(((appStoreClicks?.c7d ?? 0) / w7U) * 1000) / 10}%` : "0%";
  const dTot = devStats?.total ?? 0, d24 = devStats?.active24h ?? 0, dPrev24 = devStats?.prev24h ?? 0;
  const d7 = devStats?.active7d ?? 0, dPrev7 = devStats?.prev7d ?? 0, d30 = devStats?.active30d ?? 0, dPrev30 = devStats?.prev30d ?? 0;
  const stickinessPct = d30 > 0 ? `${Math.round((d24 / d30) * 1000) / 10}%` : "0%";
  const paidSharePct = dTot > 0 ? `${Math.round((payingDevices / dTot) * 1000) / 10}%` : "0%";
  const freeDevices = Math.max(0, dTot - payingDevices);
  const sTot = sigStats?.total ?? 0, s24 = sigStats?.s24h ?? 0, sPrev24 = sigStats?.prev24h ?? 0;
  const s7 = sigStats?.s7d ?? 0, sPrev7 = sigStats?.prev7d ?? 0, s30 = sigStats?.s30d ?? 0, sPrev30 = sigStats?.prev30d ?? 0;
  const obsAgeHours = obsStats?.lastSync ? Math.round((nowMs - obsStats.lastSync) / 3_600_000) : null;
  const lastSyncStr = obsStats?.lastSync ? new Date(obsStats.lastSync).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" }) : "Ingen synk loggad";

  const criticalWarnings: string[] = [], securityNotices: string[] = [];
  if (consecutiveFails.length > 0) criticalWarnings.push(`Upprepade driftfel: ${consecutiveFails.join(", ")}`);
  if (slowEndpoint) criticalWarnings.push(`Långsam svarstid: ${slowEndpoint.url} (${slowEndpoint.ms} ms)`);
  if (driftGuard.driftCritical) criticalWarnings.push(driftGuard.driftCritical);
  if (smhiStatus.cells === 0 || (smhiStatus.ageHours !== null && smhiStatus.ageHours > 26)) criticalWarnings.push(`SMHI-väder inaktuellt (${smhiStatus.updatedStr})`);
  const monthNum = Number(dateSv.slice(5, 7));
  const isPeakSeason = monthNum >= 7 && monthNum <= 11;
  if ((obsStats?.total ?? 0) === 0) criticalWarnings.push("Artportalen-tabellen saknar fynd i D1");
  else if (isPeakSeason && obsAgeHours !== null && obsAgeHours > 72) criticalWarnings.push(`Inga nya Artportalen-fynd på ${obsAgeHours} h i säsong`);
  if ((mailStats?.failedTotal ?? 0) > 0) criticalWarnings.push(`${mailStats?.failedTotal} misslyckade mejlutskick`);
  if ((mailStats?.monthSent ?? 0) >= 2400) criticalWarnings.push(`Hög mejlkvot: ${mailStats?.monthSent} / 3 000`);

  const auth401Today = secTotals?.auth401Today ?? 0, guardToday = secTotals?.guardToday ?? 0, guard7d = secTotals?.guard7d ?? 0;
  const webSpike = (web7d?.views ?? 0) / 7 >= 25 && wTodayV > ((web7d?.views ?? 0) / 7) * 4;
  const appSpike = (appReqs7dRow?.hits ?? 0) / 7 >= 40 && (appReqsTodayRow?.hits ?? 0) > ((appReqs7dRow?.hits ?? 0) / 7) * 4;
  if (transientFails.length > 0) securityNotices.push(`Tillfällig miss (bevakas): ${transientFails.join(", ")}`);
  if (driftGuard.driftNotice) securityNotices.push(driftGuard.driftNotice);
  if (auth401Today > 0) securityNotices.push(`${auth401Today} obehöriga admin-försök (401) blockerade idag`);
  if (guardToday >= 25) securityNotices.push(`Förhöjd skrapning: ${guardToday} API-anrop stoppades idag (${secTotals?.uniqueAttackersToday ?? 0} IP-hashar)`);
  else if (guardToday > 0) securityNotices.push(`${guardToday} otillåtna API-/skrapförsök stoppades idag`);
  if (webSpike || appSpike) securityNotices.push("Ovanlig trafiktopp idag (över 400 % av 7-dagarssnittet)");
  if ((cfTraffic.today?.threats ?? 0) > 0) securityNotices.push(`Cloudflare WAF stoppade ${cfTraffic.today?.threats} hot idag`);

  const hasUrgentAlert = criticalWarnings.length > 0 || auth401Today > 0 || guardToday >= 25 || webSpike || appSpike;
  const weekdaySv = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", weekday: "short" })
    .format(new Date(nowMs))
    .replace(".", "")
    .toLowerCase();
  const isFullReport = Boolean(opts?.force) || hasUrgentAlert || weekdaySv === "ons";
  const reportModeLabel = isFullReport ? "Full veckorapport" : "Kompakt daglig puls (full rapport onsdagar)";

  const backlogActions = [
    "Verifiera App Store Connect-inlämningen av Svampradar v1.0 och testa ett StoreKit-köp mot /api/verify-receipt.",
    "Verifiera naturradar.se i Google Search Console och skicka in https://naturradar.se/sitemap.xml.",
    "Uppdatera CTA-knapparna på naturradar.se så de går via https://api.naturradar.se/r/appstore?src=web_hero.",
    "Lägg till CF_API_TOKEN och CF_ZONE_ID via wrangler secret put för att aktivera Edge/WAF-statistik.",
    "Kör en kontroll av topp-5 artsidor (/svamp/kantarell, /svamp/karljohan) och jämför med SEO-baslinjen.",
    "Testa djuplänkning och värvningsflödet (/bjud-in?ref=...) på fysisk iPhone före publik lansering.",
    "Granska de senaste 7 dagarnas populäraste län på webben och prioritera nästa innehållsuppdatering.",
  ];
  const dayNumber = Math.floor(nowMs / dayMs);
  const todayOneThing = backlogActions[dayNumber % backlogActions.length];

  const statusHeadline = hasUrgentAlert
    ? [...criticalWarnings, ...securityNotices].join(" · ")
    : securityNotices.length > 0
      ? `Drift grön · Skydd aktivt (${securityNotices.join(" · ")})`
      : "Allt grönt – sajt, API, SMHI-väder, Artportalen och intrångsskydd är i fas.";
  const bannerBg = hasUrgentAlert ? "rgba(214,69,69,0.20)" : "rgba(217,164,65,0.12)", bannerBorder = hasUrgentAlert ? "rgba(235,107,107,0.65)" : "rgba(217,164,65,0.35)";
  const appStoreText = appStore ? (appStore.count > 0 ? `${appStore.rating.toFixed(1)} ★ (${appStore.count} omdömen)` : "Publicerad (0 omdömen ännu)") : "Inväntar App Store-publicering (v1.0)";
  const subject = `Naturradar${hasUrgentAlert ? " [VARNING]" : ""} · ${isFullReport ? "Veckorapport" : "Daglig puls"} ${dateSv} (Köp 24h: ${pTx24h} st / ${pSek24h} kr · Tot: ${pSekTot} kr · ${wTodayU} besök)`;

  const subsRowsHtml = subs.length ? subs.map((s) => `<tr><td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(s.email)}</td><td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(s.county_name)}</td><td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(!s.species || s.species === "all" ? "Alla arter" : formatSpeciesSelection(s.species))}</td><td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(FREQUENCY_META[normalizeFrequency(s.frequency)].shortLabel)}</td><td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${s.verified_at ? "Verifierad" : "Väntar"} (${escapeHtml((s.created_at || "").slice(0, 10))})</td></tr>`).join("") : `<tr><td colspan="5" style="padding:8px;color:#9fb09c;">Inga registrerade prenumeranter ännu.</td></tr>`;
  const trend14RowsHtml = trend14Days.map((day) => {
    const sc = day.webU + day.appDev + day.sigs;
    const bar = sc > 0 ? "█".repeat(Math.max(1, Math.round((sc / maxActivity14) * 10))) : "·";
    const dep = deployByDate.get(day.date);
    const depTag = dep ? ` <span style="color:#8fd694;font-size:11px;">🚀 ${escapeHtml(dep)}</span>` : "";
    return `<tr><td style="padding:4px 8px;border-bottom:1px solid rgba(255,255,255,0.06);">${escapeHtml(day.date.slice(5))}${depTag}</td><td style="padding:4px 8px;border-bottom:1px solid rgba(255,255,255,0.06);">${day.webU} unika (${day.webV} visn.)</td><td style="padding:4px 8px;border-bottom:1px solid rgba(255,255,255,0.06);">${day.appDev} enheter (${day.appMap} kartanrop)</td><td style="padding:4px 8px;border-bottom:1px solid rgba(255,255,255,0.06);">${day.sigs}</td><td style="padding:4px 8px;border-bottom:1px solid rgba(255,255,255,0.06);color:#f3c46b;letter-spacing:1px;">${bar}</td></tr>`;
  }).join("");

  const cfRowHtml = !cfTraffic.configured
    ? `<tr><td style="padding:8px 10px;">Cloudflare Edge &amp; WAF</td><td style="padding:8px 10px;color:#d6dfd3;">Ej inkopplad ännu (lägg till <code>CF_API_TOKEN</code> och <code>CF_ZONE_ID</code> i Workern för CDN-anrop, cache-% och WAF-hot).</td></tr>`
    : cfTraffic.error ? `<tr><td style="padding:8px 10px;">Cloudflare Edge &amp; WAF</td><td style="padding:8px 10px;color:#d6dfd3;">Kunde inte hämtas (${escapeHtml(cfTraffic.error)}).</td></tr>`
    : `<tr><td style="padding:8px 10px;">Cloudflare Edge &amp; WAF</td><td style="padding:8px 10px;">7 d: <strong>${cfTraffic.d7?.requests.toLocaleString("sv-SE") ?? 0}</strong> anrop, <strong>${cfTraffic.d7?.uniques.toLocaleString("sv-SE") ?? 0}</strong> unika, cache <strong>${cfTraffic.d7?.cacheHitPct ?? 0}%</strong>, hot: <strong>${cfTraffic.d7?.threats ?? 0}</strong> · 30 d: <strong>${cfTraffic.d30?.requests.toLocaleString("sv-SE") ?? 0}</strong> anrop (${cfTraffic.d30?.savedMb ?? 0} MB cachat)</td></tr>`;

  const secPathsLine = secTopPaths.length ? secTopPaths.map((x) => `${x.kind === "admin_401" ? "Admin-401" : "API-skydd"} <code>${escapeHtml(x.path)}</code> (${x.hits} st${x.country ? `, ${escapeHtml(x.country)}` : ""})`).join(" · ") : "Inga blockerade intrångs- eller skrapförsök senaste 7 dygnen";
  const seoDelta = prevSeo && latestSeo ? latestSeo.total_score - prevSeo.total_score : 0;
  const seoDeltaStr = !prevSeo ? "Första baslinjemätningen" : seoDelta > 0 ? `↑ +${seoDelta} p mot ${prevSeo.date_sv}` : seoDelta < 0 ? `↓ ${seoDelta} p mot ${prevSeo.date_sv}` : `→ 0 p mot ${prevSeo.date_sv}`;
  let topHits: any[] = [];
  try { topHits = JSON.parse(latestSeo?.details_json || "[]").filter((x: any) => (typeof x.r === "number" && x.r > 0) || x.ai === true).slice(0, 5); } catch {}
  const seoHitsLine = topHits.length ? topHits.map((h) => `${escapeHtml(h.q)} (${h.r ? `#${h.r}` : "AI"})`).join(" · ") : "Inga topp-10-träffar ännu (indexering pågår)";
  const seoHistLine = seoHistory.length ? seoHistory.map((h: any) => `${escapeHtml(h.date_sv)}: <strong>${h.total_score}/${h.max_score} p</strong> (topp 10: ${h.top10_count}, AI: ${h.ai_mentions})`).join(" · ") : "–";
  const appStoreClicksLine = `Idag: <strong>${appStoreClicks?.cToday ?? 0}</strong> · 7 d: <strong>${appStoreClicks?.c7d ?? 0}</strong> (CTR ${escapeHtml(storeCtr7d)}) · 30 d: <strong>${appStoreClicks?.c30d ?? 0}</strong>${topAppStoreSources.length ? ` · Källor: ${topAppStoreSources.map((s) => `${escapeHtml(s.item_key)} (${s.hits})`).join(", ")}` : ""}`;
  const gscStatusLine = (env as Env).GSC_SERVICE_ACCOUNT_JSON
    ? "Ansluten (Search Analytics & URL Inspection aktiv)"
    : "Redo – lägg in <code>GSC_SERVICE_ACCOUNT_JSON</code> efter domänverifiering i Google Search Console";

  const purchByAppLine = purchByApp.length
    ? purchByApp.map((a) => `<strong>${escapeHtml(formatPurchaseApp(a.app_id))}</strong>: ${a.txCount} köp (${a.sekSum} kr${a.tx24h > 0 ? `, <span style="color:#8fd694;">+${a.tx24h} / +${a.sek24h} kr senaste 24 h</span>` : ""})`).join(" · ")
    : "Inga skarpa köp registrerade ännu";
  const purchByItemLine = purchByItem.length
    ? purchByItem.slice(0, 8).map((it) => `${escapeHtml(formatPurchaseApp(it.app_id))} – ${escapeHtml(formatPurchaseEntitlement(it.entitlement, it.product_id))}: <strong>${it.cnt} st</strong> (${it.sekSum} kr)`).join(" · ")
    : "–";
  const recentPurchaseRowsHtml = recentPurchases.length
    ? recentPurchases.map((r) => {
        const sv = stockholmParts(r.ts);
        const isNew24 = r.ts >= cut24h;
        const badge = isNew24 ? ` <span style="background:rgba(143,214,148,0.22);color:#8fd694;padding:1px 6px;border-radius:6px;font-size:10px;font-weight:700;">NY 24H</span>` : "";
        return `<tr><td style="padding:5px 8px;border-bottom:1px solid rgba(255,255,255,0.07);">${escapeHtml(sv.dateSv)} ${escapeHtml(sv.timeSv)}${badge}</td><td style="padding:5px 8px;border-bottom:1px solid rgba(255,255,255,0.07);">${escapeHtml(formatPurchaseApp(r.app_id))}</td><td style="padding:5px 8px;border-bottom:1px solid rgba(255,255,255,0.07);">${escapeHtml(formatPurchaseEntitlement(r.entitlement, r.product_id))}</td><td style="padding:5px 8px;border-bottom:1px solid rgba(255,255,255,0.07);font-weight:700;color:#f3c46b;">${r.sek} kr</td><td style="padding:5px 8px;border-bottom:1px solid rgba(255,255,255,0.07);color:#9fb09c;font-family:monospace;font-size:11px;">${escapeHtml(r.transaction_id)}</td></tr>`;
      }).join("")
    : `<tr><td colspan="5" style="padding:8px;color:#9fb09c;">Inga skarpa Production-köp loggade ännu.</td></tr>`;

  const dailyPurchasesHtml = `
  <h2 style="margin:0 0 8px;font-size:16px;color:#f3c46b;">💰 Skarpa appköp – alla appar (Production)</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.62);border:1px solid rgba(243,196,107,0.28);border-radius:10px;overflow:hidden;margin-bottom:10px;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>Intäkter (katalogpris)</strong></td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">24 h: <strong style="color:#8fd694;">${pTx24h} st (${pSek24h} kr)</strong> · 7 d: <strong>${pTx7d} st (${pSek7d} kr)</strong> · 30 d: <strong>${pTx30d} st (${pSek30d} kr)</strong> · Totalt: <strong style="color:#f3c46b;">${pTxTot} st (${pSekTot} kr)</strong></td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>Fördelning per app</strong></td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${purchByAppLine}</td></tr>
    <tr><td style="padding:8px 10px;"><strong>Sålda arter &amp; korgar</strong></td><td style="padding:8px 10px;">${purchByItemLine}</td></tr>
  </table>
  <table style="width:100%;border-collapse:collapse;font-size:12px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;margin-bottom:18px;">
    <thead><tr style="text-align:left;color:#f3c46b;border-bottom:1px solid rgba(255,255,255,0.14);"><th style="padding:6px 8px;">Tid (SV)</th><th style="padding:6px 8px;">App</th><th style="padding:6px 8px;">Produkt / Art</th><th style="padding:6px 8px;">Pris</th><th style="padding:6px 8px;">Transaktions-ID</th></tr></thead>
    <tbody>${recentPurchaseRowsHtml}</tbody>
  </table>`;

  const compactSummaryHtml = `
  <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>1. Säkerhet &amp; drift</strong></td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Varningar: <strong>${criticalWarnings.length}</strong> · Guard idag: <strong>${guardToday}</strong> · Admin-401: <strong>${auth401Today}</strong> · Driftvakt: <code>llms:${escapeHtml(driftGuard.llmsHash)}</code> / sitemap <strong>${driftGuard.sitemapUrls}</strong> URL:er</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>2. Webb &amp; /r/appstore</strong></td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Besök idag: <strong>${wTodayU}</strong> (${wTodayV} visn.) · 7 d: <strong>${w7U}</strong> · App Store-klick: <strong>${appStoreClicks?.cToday ?? 0}</strong> idag / <strong>${appStoreClicks?.c7d ?? 0}</strong> (7 d)</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>3. App &amp; köp</strong></td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Enheter: <strong>${dTot}</strong> (DAU <strong>${d24}</strong> / MAU <strong>${d30}</strong>) · Betalande: <strong>${payingDevices}</strong> · ${escapeHtml(appStoreText)}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>4. Geodata &amp; bevakare</strong></td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">SMHI: <strong>${smhiStatus.cells}</strong> celler (${escapeHtml(smhiStatus.rev)}) · Artportalen: <strong>${obsStats?.total ?? 0}</strong> · Bevakare: <strong>${verifiedSubsCount}</strong> verif. (${pendingSubsCount} väntar)</td></tr>
    <tr><td style="padding:8px 10px;"><strong>5. SEO &amp; GSC</strong></td><td style="padding:8px 10px;">Baslinje: <strong>${latestSeo ? `${latestSeo.total_score}/${latestSeo.max_score} p` : "–"}</strong> (${escapeHtml(seoDeltaStr)}) · GSC: ${gscStatusLine}</td></tr>
  </table>`;

  const fullSectionsHtml = `
  <h2 style="margin:18px 0 8px;font-size:16px;color:#f3c46b;">1. Säkerhet, intrångsskydd &amp; driftstatus</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Tekniska driftvarningar</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${criticalWarnings.length === 0 ? "0 varningar (allt fungerar)" : `${criticalWarnings.length} varning(ar)`}</strong>${criticalWarnings.length ? ` – ${escapeHtml(criticalWarnings.join(" · "))}` : ""}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Stoppade API-/skrapförsök</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Idag: <strong>${guardToday}</strong> (${secTotals?.uniqueAttackersToday ?? 0} unika IP-hashar) · 7 d: <strong>${guard7d}</strong></td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Obehöriga admin-försök (401)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Idag: <strong>${auth401Today}</strong> · 7 d: <strong>${secTotals?.auth4017d ?? 0}</strong> · Trafikspik: <strong>${webSpike || appSpike ? "Ja (över 400 %)" : "Nej"}</strong></td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Mest utsatta sökvägar (7 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${secPathsLine}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Innehålls-drift-vakt</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><code>llms.txt</code>: <code>${escapeHtml(driftGuard.llmsHash)}</code> · <code>sitemap.xml</code>: <strong>${driftGuard.sitemapUrls}</strong> URL:er (<code>${escapeHtml(driftGuard.sitemapHash)}</code>)</td></tr>
    <tr><td style="padding:8px 10px;">Live-kontroll (sajt &amp; API)</td><td style="padding:8px 10px;">${healthChecks.map((h) => `${h.url.replace("https://naturradar.se", "").replace("https://api.naturradar.se", "api:") || "/"} (${h.status}, ${h.ms} ms)`).join(" · ")}</td></tr>
  </table>
  <p style="margin:6px 0 0;font-size:12px;color:#b7c6b4;"><em>Så läser du säkerhetssiffrorna:</em> <strong>Stoppade API-/skrapförsök</strong> är botar som försökt hämta kartdata utan appens nyckel – redan blockerade av Workern. <strong>Innehålls-drift-vakten</strong> larmar automatiskt om <code>llms.txt</code> eller <code>sitemap.xml</code> tappar sidor vid en deploy.</p>

  <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">2. Hemsidan (naturradar.se), /r/appstore &amp; Cloudflare</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Unika besökare (idag / 7 d / 30 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Idag: <strong>${wTodayU}</strong> (${escapeHtml(formatTrend(wTodayU, wYestU))}) · 7 d: <strong>${w7U}</strong> (${escapeHtml(formatTrend(w7U, wPrev7U))}) · 30 d: <strong>${w30U}</strong> (${escapeHtml(formatTrend(w30U, wPrev30U))})</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Sidvisningar &amp; bevakningskonv.</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Idag: <strong>${wTodayV}</strong> (${escapeHtml(formatTrend(wTodayV, wYestV))}) · 7 d: <strong>${web7d?.views ?? 0}</strong> · 30 d: <strong>${w30V}</strong> (${escapeHtml(formatTrend(w30V, wPrev30V))}) · Konv. idag: <strong>${escapeHtml(convToday)}</strong></td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">App Store-klick (/r/appstore)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${appStoreClicksLine}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Mest besökta län på webben (30 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${topWebCounties30d.length ? topWebCounties30d.map((c) => `${escapeHtml(formatCountySlugLabel(c.path))} (${c.views})`).join(" · ") : "Inga enskilda länssidor besökta ännu"}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Mest besökta arter på webben (30 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${topWebSpecies30d.length ? topWebSpecies30d.map((s) => `${escapeHtml(formatSpeciesSlugLabel(s.path))} (${s.views})`).join(" · ") : "Inga enskilda artsidor besökta ännu"}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Toppsidor &amp; källor (7 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Sidor: ${topPages7d.length ? topPages7d.map((p) => `${escapeHtml(p.path)} (${p.views})`).join(" · ") : "–"}<br>Källor: ${topRefs7d.length ? topRefs7d.map((r) => `${escapeHtml(r.source)} (${r.visits})`).join(" · ") : "–"}</td></tr>
    ${cfRowHtml}
  </table>

  <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">3. Appen (Svampradar) – Användare, Regioner &amp; Köp</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Totalt registrerade enheter</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${dTot}</strong> enheter (${freeDevices} gratis · <strong>${payingDevices}</strong> betalande, ${escapeHtml(paidSharePct)})</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Aktiva enheter (DAU / WAU / MAU)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">24 h: <strong>${d24}</strong> (${escapeHtml(formatTrend(d24, dPrev24))}) · 7 d: <strong>${d7}</strong> (${escapeHtml(formatTrend(d7, dPrev7))}) · 30 d: <strong>${d30}</strong> (${escapeHtml(formatTrend(d30, dPrev30))})</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Engagemang &amp; kartanrop</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Återkomstgrad (DAU/MAU): <strong>${escapeHtml(stickinessPct)}</strong> · Kartanrop: <strong>${appReqs7dRow?.hits ?? 0}</strong> (7 d) / <strong>${appReqs30dRow?.hits ?? 0}</strong> (30 d)</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Mest tittade regioner i appen (30 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${appTopCounties30d.length ? appTopCounties30d.map((c) => `${escapeHtml(c.item_label || formatCountySlugLabel(c.item_key))} (${c.hits})`).join(" · ") : "Loggas löpande vid kartanrop i appen"}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Mest sökta arter i appen (30 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${appTopSpecies30d.length ? appTopSpecies30d.map((s) => `${escapeHtml(s.item_label || formatSpeciesName(s.item_key))} (${s.hits})`).join(" · ") : "Loggas löpande när arter väljs i appen"}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Betalda konton &amp; värvningar</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Nya betalande: +${newPaid24h} (24 h) · +${newPaid7d} (7 d) · +${newPaid30d} (30 d) · Värvningar: <strong>${referralsTotal}</strong> · Bonusarter: <strong>${rewardsTotal}</strong> (+${rewards7d} på 7 d)</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Köpta paket &amp; Årskort</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${sortedPacks.length ? sortedPacks.map(([k, v]) => `${escapeHtml(formatPackName(k))}: <strong>${v}</strong>`).join(" · ") : "Inga verifierade köp i D1 ännu"}</td></tr>
    <tr><td style="padding:8px 10px;">App Store (SE)</td><td style="padding:8px 10px;"><strong>${escapeHtml(appStoreText)}</strong></td></tr>
  </table>

  <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">4. Utveckling dag för dag (senaste 14 dygnen + deploy-markörer)</h2>
  <table style="width:100%;border-collapse:collapse;font-size:12px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <thead><tr style="text-align:left;color:#f3c46b;border-bottom:1px solid rgba(255,255,255,0.14);"><th style="padding:6px 8px;">Datum / Deploy</th><th style="padding:6px 8px;">Webb (unika / visn.)</th><th style="padding:6px 8px;">App (aktiva / kartanrop)</th><th style="padding:6px 8px;">Fynd</th><th style="padding:6px 8px;">Aktivitet</th></tr></thead>
    <tbody>${trend14RowsHtml}</tbody>
  </table>

  <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">5. Fynd, SMHI &amp; Geodata</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">App-signaler (24 h / 7 d / 30 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">24 h: <strong>${s24}</strong> (${escapeHtml(formatTrend(s24, sPrev24))}) · 7 d: <strong>${s7}</strong> (${escapeHtml(formatTrend(s7, sPrev7))}) · 30 d: <strong>${s30}</strong> (${escapeHtml(formatTrend(s30, sPrev30))}) · Totalt: ${sTot}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Artportalen i D1</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${obsStats?.total ?? 0}</strong> lagrade fynd (+${obsStats?.rec24h ?? 0} 24 h · +${obsStats?.rec7d ?? 0} 7 d · +${obsStats?.rec30d ?? 0} 30 d · synk: ${escapeHtml(lastSyncStr)})</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">SMHI-väder &amp; tiles i R2</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Revision <strong>${escapeHtml(smhiStatus.rev)}</strong> · ${smhiStatus.cells} celler · ${escapeHtml(smhiStatus.updatedStr)}</td></tr>
    <tr><td style="padding:8px 10px;">Topp 5 arter i fynddata (30 d)</td><td style="padding:8px 10px;">${topSpecies30d.length ? topSpecies30d.map((sp) => `${escapeHtml(formatSpeciesName(sp.species))} (${sp.cnt})`).join(" · ") : "Inga nya fynd senaste 30 dygnen"}</td></tr>
  </table>

  <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">6. Mejlutskick &amp; Registrerade bevakare</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;margin-bottom:12px;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Skickade mejl</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${mailStats?.todaySent ?? 0}</strong> idag · <strong>${mailStats?.sent7d ?? 0}</strong> på 7 d · Månadskvot: <strong>${mailStats?.monthSent ?? 0} / 3 000</strong> (Välkomst: ${mailStats?.welcomeSent ?? 0}, Notiser: ${mailStats?.alertSent ?? 0}, Fel: ${mailStats?.failedTotal ?? 0})</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Aktiva bevakare</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${verifiedSubsCount}</strong> verifierade · ${pendingSubsCount} väntar (+${newSubs24h} 24 h · +${newSubs7d} 7 d · +${newSubs30d} 30 d)</td></tr>
    <tr><td style="padding:8px 10px;">Mest bevakade län</td><td style="padding:8px 10px;">${topWatchedCounties.length ? topWatchedCounties.map((c) => escapeHtml(c)).join(" · ") : "–"}</td></tr>
  </table>
  <table style="width:100%;border-collapse:collapse;font-size:12px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <thead><tr style="text-align:left;color:#f3c46b;border-bottom:1px solid rgba(255,255,255,0.14);"><th style="padding:6px 8px;">E-post</th><th style="padding:6px 8px;">Län</th><th style="padding:6px 8px;">Art</th><th style="padding:6px 8px;">Frekvens</th><th style="padding:6px 8px;">Datum</th></tr></thead>
    <tbody>${subsRowsHtml}</tbody>
  </table>

  <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">7. SEO, Google Search Console &amp; AI-synlighet</h2>
  ${latestSeo ? `<table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Synlighetspoäng</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${latestSeo.total_score} / ${latestSeo.max_score} p</strong> (${escapeHtml(seoDeltaStr)})</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Placeringar (15 frågor)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Topp 3: <strong>${latestSeo.top3_count}</strong> · Topp 10: <strong>${latestSeo.top10_count}</strong> · AI-träffar: <strong>${latestSeo.ai_mentions}</strong></td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Träffar just nu</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${seoHitsLine}</td></tr>
    <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Utveckling över tid (distinct datum)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${seoHistLine}</td></tr>
    <tr><td style="padding:8px 10px;">Google Search Console</td><td style="padding:8px 10px;">${gscStatusLine}</td></tr>
  </table>` : `<p style="margin:0;font-size:13px;color:#d6dfd3;">Ingen mätning loggad ännu.</p>`}`;

  const htmlBody = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:22px 12px;background:#101b14;color:#f5efe0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.5;">
<div style="max-width:720px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,0.4);border-radius:16px;padding:24px;">
  <p style="margin:0 0 6px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#f3c46b;">Naturradar &amp; Svampradar · ${escapeHtml(reportModeLabel)} · ${escapeHtml(dateSv)} kl. ${escapeHtml(timeSv)}</p>
  <h1 style="margin:0 0 12px;font-size:22px;color:#f5efe0;">Kvällsrapport, säkerhet &amp; utveckling</h1>
  <div style="background:${bannerBg};border:1px solid ${bannerBorder};border-radius:10px;padding:12px 14px;margin:0 0 10px;font-size:14px;"><strong>${hasUrgentAlert ? "Varning / åtgärd:" : "Status just nu:"}</strong> ${escapeHtml(statusHeadline)}</div>
  <div style="background:rgba(143,214,148,0.10);border:1px solid rgba(143,214,148,0.32);border-radius:10px;padding:10px 14px;margin:0 0 18px;font-size:13px;"><strong>🍄 Bäst just nu (prognos-canary):</strong> ${escapeHtml(bestCountyNow)}</div>
  ${dailyPurchasesHtml}
  ${isFullReport ? fullSectionsHtml : compactSummaryHtml}
  <div style="background:rgba(217,164,65,0.12);border:1px solid rgba(217,164,65,0.35);border-radius:10px;padding:11px 14px;margin:20px 0 12px;font-size:13px;"><strong>🎯 Dagens en sak:</strong> ${escapeHtml(todayOneThing)}</div>
  <p style="margin:12px 0 0;font-size:11px;color:#8fa18c;border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;">Worker <code>api.naturradar.se</code> · Commit <code>${escapeHtml(gitSha)}</code>${deployedAt ? ` · Deployad ${escapeHtml(deployedAt)}` : ""} · Tiles <code>${escapeHtml(smhiStatus.rev)}</code></p>
</div></body></html>`;

  const textBody = `${subject}\n${statusHeadline}\nKöp (Production, alla appar): 24h ${pTx24h} st (${pSek24h} kr) | 7d ${pTx7d} st (${pSek7d} kr) | 30d ${pTx30d} st (${pSek30d} kr) | Totalt ${pTxTot} st (${pSekTot} kr)\nBäst just nu: ${bestCountyNow}\nWebb 24h/7d/30d: ${wTodayU}/${w7U}/${w30U} unika | App Store-klick 7d: ${appStoreClicks?.c7d ?? 0} | App DAU/WAU/MAU: ${d24}/${d7}/${d30}\nDagens en sak: ${todayOneThing}\nCommit: ${gitSha}`;
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_report_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, date_sv TEXT NOT NULL, time_sv TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, headline TEXT NOT NULL, html_body TEXT NOT NULL, text_body TEXT NOT NULL, metrics_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL)").run();
    const snapMetrics = JSON.stringify({ pTx24h, pSek24h, pTx7d, pSek7d, pTx30d, pSek30d, pTxTot, pSekTot, wTodayU, w7U, w30U, d24, d7, d30, dTot, payingDevices, appStoreClicksToday: appStoreClicks?.cToday ?? 0, appStoreClicks7d: appStoreClicks?.c7d ?? 0, bestCountyNow, gitSha });
    const snapKind = opts?.skipEmail ? "snapshot-manual" : (opts?.force ? "admin-daily-test" : "admin-daily");
    const fullSnapshotHtml = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:22px 12px;background:#101b14;color:#f5efe0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.55;">
<div class="nr-rep-box" style="max-width:720px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,0.4);border-radius:16px;padding:24px;">
  <p style="margin:0 0 6px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#f3c46b;">Naturradar · Samtliga appar &amp; webb · 17:00-rapport · ${escapeHtml(dateSv)} kl. ${escapeHtml(timeSv)}</p>
  <h1 style="margin:0 0 12px;font-size:22px;color:#f5efe0;">Kvällsrapport, köp, säkerhet &amp; utveckling (alla appar)</h1>
  <div style="background:${bannerBg};border:1px solid ${bannerBorder};border-radius:10px;padding:12px 14px;margin:0 0 10px;font-size:14px;"><strong>${hasUrgentAlert ? "Varning / åtgärd:" : "Status just nu:"}</strong> ${escapeHtml(statusHeadline)}</div>
  <div style="background:rgba(143,214,148,0.10);border:1px solid rgba(143,214,148,0.32);border-radius:10px;padding:10px 14px;margin:0 0 18px;font-size:13px;"><strong>Prognos-canary bäst just nu:</strong> ${escapeHtml(bestCountyNow)}</div>
  ${dailyPurchasesHtml}
  ${fullSectionsHtml}
  <div style="background:rgba(217,164,65,0.12);border:1px solid rgba(217,164,65,0.35);border-radius:10px;padding:11px 14px;margin:20px 0 12px;font-size:13px;"><strong>Dagens fokus:</strong> ${escapeHtml(todayOneThing)}</div>
  <p style="margin:12px 0 0;font-size:11px;color:#8fa18c;border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;">Worker <code>api.naturradar.se</code> · Commit <code>${escapeHtml(gitSha)}</code>${deployedAt ? ` · Deployad ${escapeHtml(deployedAt)}` : ""} · Tiles <code>${escapeHtml(smhiStatus.rev)}</code></p>
</div></body></html>`;
    await env.DB.prepare("INSERT INTO admin_report_snapshots (date_sv, time_sv, kind, subject, headline, html_body, text_body, metrics_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
      .bind(dateSv, timeSv, snapKind, subject, statusHeadline, fullSnapshotHtml, textBody, snapMetrics, Date.now()).run();
    await env.DB.prepare("DELETE FROM admin_report_snapshots WHERE id NOT IN (SELECT id FROM admin_report_snapshots ORDER BY id DESC LIMIT 60)").run();
  } catch (e) {
    console.error("Kunde inte spara admin_report_snapshots:", e);
  }
  if (opts?.skipEmail) {
    return { sent: true, reason: "snapshot_only" };
  }
  const res = await sendResendEmail(env, { to: recipient, subject, html: htmlBody, text: textBody, unsubUrl: "https://naturradar.se/" });
  await logEmailSend(env, { kind: opts?.force ? "admin-daily-test" : "admin-daily", recipient, subject, sent: res.sent, error: res.error });
  return { sent: res.sent, error: res.error };
}

export async function trackAppStoreClick(
  env: WorkerEnv,
  opts: { source: string; page: string },
): Promise<void> {
  if (!env.DB) return;
  try {
    await ensureSeasonSubscriptionSchema(env.DB);
    const { dateSv } = stockholmParts();
    const src = (opts.source || "direct").slice(0, 48);
    const page = (opts.page || "/").slice(0, 120);
    await env.DB.prepare(
      `INSERT INTO usage_daily_stats (date_sv, kind, item_key, item_label, hits) VALUES (?1, 'web_appstore_click', ?2, ?3, 1)
       ON CONFLICT(date_sv, kind, item_key) DO UPDATE SET hits = hits + 1`
    ).bind(dateSv, src, page).run();
  } catch {}
}
