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

  const res = await fetch("https://api.resend.com/emails", {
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
    const [searchRes, aiCited] = await Promise.all([
      querySearchRank(env, q.query),
      queryGeminiAiCitation(env, q.query),
    ]);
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
      runs.push(summary);
      const trimmed = runs.slice(-180);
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

export async function runAdminDailyReport(
  env: WorkerEnv,
  opts?: { scheduledTime?: number; force?: boolean },
): Promise<{ sent: boolean; skipped?: boolean; reason?: string; error?: string }> {
  const recipient = (env.ADMIN_REPORT_EMAIL || "stefan.holm.mail@gmail.com").trim();
  if (!env.DB || !(env.RESEND_API_KEY || "").trim() || !recipient) {
    return { sent: false, skipped: true, reason: "missing_config" };
  }

  const nowMs = typeof opts?.scheduledTime === "number" ? opts.scheduledTime : Date.now();
  const { dateSv, hourSv, timeSv } = stockholmParts(nowMs);

  if (!opts?.force && hourSv !== "17") {
    return { sent: false, skipped: true, reason: `hour_sv_${hourSv}_not_17` };
  }

  await ensureSeasonSubscriptionSchema(env.DB);

  if (!opts?.force) {
    const already = await env.DB.prepare(
      "SELECT id FROM email_send_log WHERE kind = 'admin-daily' AND date_sv = ?1 AND status = 'sent' LIMIT 1",
    )
      .bind(dateSv)
      .first<{ id: number }>();
    if (already) {
      return { sent: false, skipped: true, reason: "already_sent_today" };
    }
  }

  const dayMs = 86_400_000;
  const dateYesterdaySv = stockholmParts(nowMs - dayMs).dateSv;
  const date7dStartSv = stockholmParts(nowMs - 6 * dayMs).dateSv;
  const datePrev7dStartSv = stockholmParts(nowMs - 13 * dayMs).dateSv;
  const datePrev7dEndSv = stockholmParts(nowMs - 7 * dayMs).dateSv;
  const monthPrefix = `${dateSv.slice(0, 7)}-%`;

  // 1. Webbstatistik (naturradar.se)
  const webToday = await env.DB.prepare(
    "SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv = ?1",
  )
    .bind(dateSv)
    .first<{ views: number; uniques: number }>();

  const webYesterday = await env.DB.prepare(
    "SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv = ?1",
  )
    .bind(dateYesterdaySv)
    .first<{ views: number; uniques: number }>();

  const web7d = await env.DB.prepare(
    "SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv >= ?1",
  )
    .bind(date7dStartSv)
    .first<{ views: number; uniques: number }>();

  const webPrev7d = await env.DB.prepare(
    "SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(uniques), 0) AS uniques FROM site_daily_stats WHERE date_sv >= ?1 AND date_sv <= ?2",
  )
    .bind(datePrev7dStartSv, datePrev7dEndSv)
    .first<{ views: number; uniques: number }>();

  const topPagesRes = await env.DB.prepare(
    "SELECT path, views, uniques FROM site_daily_stats WHERE date_sv = ?1 ORDER BY views DESC LIMIT 5",
  )
    .bind(dateSv)
    .all<{ path: string; views: number; uniques: number }>();
  const topPages = topPagesRes.results || [];

  const refRes = await env.DB.prepare(
    "SELECT source, visits FROM site_ref_stats WHERE date_sv = ?1 ORDER BY visits DESC LIMIT 5",
  )
    .bind(dateSv)
    .all<{ source: string; visits: number }>();
  const topRefs = refRes.results || [];

  // 2. App-användare (gratis + betalande över alla tabeller) & köpta paket
  const appId = (env.APP_ID || "svampradar").trim();
  const cut24h = nowMs - dayMs;
  const cut48h = nowMs - 2 * dayMs;
  const cut7d = nowMs - 7 * dayMs;
  const cut14d = nowMs - 14 * dayMs;

  const devStats = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN last_seen >= ?2 THEN 1 ELSE 0 END), 0) AS active24h,
       COALESCE(SUM(CASE WHEN last_seen >= ?3 AND last_seen < ?2 THEN 1 ELSE 0 END), 0) AS prev24h,
       COALESCE(SUM(CASE WHEN last_seen >= ?4 THEN 1 ELSE 0 END), 0) AS active7d,
       COALESCE(SUM(CASE WHEN last_seen >= ?5 AND last_seen < ?4 THEN 1 ELSE 0 END), 0) AS prev7d
     FROM (
       SELECT device, MAX(ts) AS last_seen FROM (
         SELECT device, updated_at AS ts FROM devices WHERE app_id = ?1 AND device != ''
         UNION ALL
         SELECT device, updated_at AS ts FROM profiles WHERE app_id = ?1 AND device != ''
         UNION ALL
         SELECT device, updated_at AS ts FROM nicknames WHERE app_id = ?1 AND device != ''
         UNION ALL
         SELECT device, created_at AS ts FROM referral_codes WHERE app_id = ?1 AND device != ''
         UNION ALL
         SELECT device, at AS ts FROM signals WHERE app_id = ?1 AND device != ''
       )
       GROUP BY device
     )`,
  )
    .bind(appId, cut24h, cut48h, cut7d, cut14d)
    .first<{ total: number; active24h: number; prev24h: number; active7d: number; prev7d: number }>();

  const paidDevRes = await env.DB.prepare(
    "SELECT ents, updated_at FROM devices WHERE app_id = ?1 AND ents IS NOT NULL AND ents != '[]' AND ents != ''",
  )
    .bind(appId)
    .all<{ ents: string; updated_at: number }>();

  const packCounts = new Map<string, number>();
  let payingDevices = 0;
  let newPaid24h = 0;
  let newPaid7d = 0;

  for (const row of paidDevRes.results || []) {
    try {
      const arr = JSON.parse(row.ents);
      if (Array.isArray(arr) && arr.length > 0) {
        payingDevices++;
        if (row.updated_at >= cut24h) newPaid24h++;
        if (row.updated_at >= cut7d) newPaid7d++;
        for (const item of arr) {
          const key = String(item || "").trim();
          if (key) packCounts.set(key, (packCounts.get(key) || 0) + 1);
        }
      }
    } catch {
      // Ignorera ogiltig JSON i legacy-rad
    }
  }
  const sortedPacks = [...packCounts.entries()].sort((a, b) => b[1] - a[1]);

  let referralsTotal = 0;
  try {
    const refClaim = await env.DB.prepare("SELECT COUNT(*) AS c FROM referral_claims WHERE app_id = ?1")
      .bind(appId)
      .first<{ c: number }>();
    referralsTotal = refClaim?.c ?? 0;
  } catch {
    referralsTotal = 0;
  }

  let rewardsTotal = 0;
  let rewards7d = 0;
  try {
    const rew = await env.DB.prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN at >= ?2 THEN 1 ELSE 0 END), 0) AS r7d
       FROM reward_ledger
       WHERE app_id = ?1`,
    )
      .bind(appId, cut7d)
      .first<{ total: number; r7d: number }>();
    rewardsTotal = rew?.total ?? 0;
    rewards7d = rew?.r7d ?? 0;
  } catch {
    rewardsTotal = 0;
  }

  // 3. Fynd & rapporter (signals + observation_archive via recorded_at)
  const sigStats = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN at >= ?2 THEN 1 ELSE 0 END), 0) AS s24h,
       COALESCE(SUM(CASE WHEN at >= ?3 AND at < ?2 THEN 1 ELSE 0 END), 0) AS prev24h,
       COALESCE(SUM(CASE WHEN at >= ?4 THEN 1 ELSE 0 END), 0) AS s7d,
       COALESCE(SUM(CASE WHEN at >= ?5 AND at < ?4 THEN 1 ELSE 0 END), 0) AS prev7d
     FROM signals
     WHERE app_id = ?1`,
  )
    .bind(appId, cut24h, cut48h, cut7d, cut14d)
    .first<{ total: number; s24h: number; prev24h: number; s7d: number; prev7d: number }>();

  const obsStats = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN recorded_at >= ?2 THEN 1 ELSE 0 END), 0) AS rec24h,
       COALESCE(SUM(CASE WHEN recorded_at >= ?3 THEN 1 ELSE 0 END), 0) AS rec7d,
       MAX(recorded_at) AS lastSync
     FROM observation_archive
     WHERE app_id = ?1`,
  )
    .bind(appId, cut24h, cut7d)
    .first<{ total: number; rec24h: number; rec7d: number; lastSync: number | null }>();

  const topSpeciesRes = await env.DB.prepare(
    `SELECT species, COUNT(*) AS cnt
     FROM (
       SELECT species FROM signals WHERE app_id = ?1 AND at >= ?2
       UNION ALL
       SELECT species FROM observation_archive WHERE app_id = ?1 AND recorded_at >= ?2
     )
     GROUP BY species
     ORDER BY cnt DESC
     LIMIT 5`,
  )
    .bind(appId, cut7d)
    .all<{ species: string; cnt: number }>();
  const topSpecies = topSpeciesRes.results || [];

  // 4. Mejllogg & prenumeranter
  const mailStats = await env.DB.prepare(
    `SELECT
       COUNT(*) AS totalSent,
       COALESCE(SUM(CASE WHEN date_sv = ?1 AND status = 'sent' THEN 1 ELSE 0 END), 0) AS todaySent,
       COALESCE(SUM(CASE WHEN sent_at >= ?2 AND status = 'sent' THEN 1 ELSE 0 END), 0) AS sent7d,
       COALESCE(SUM(CASE WHEN date_sv LIKE ?3 AND status = 'sent' THEN 1 ELSE 0 END), 0) AS monthSent,
       COALESCE(SUM(CASE WHEN kind = 'welcome' AND status = 'sent' THEN 1 ELSE 0 END), 0) AS welcomeSent,
       COALESCE(SUM(CASE WHEN kind = 'season-alert' AND status = 'sent' THEN 1 ELSE 0 END), 0) AS alertSent,
       COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failedTotal
     FROM email_send_log`,
  )
    .bind(dateSv, cut7d, monthPrefix)
    .first<{
      totalSent: number;
      todaySent: number;
      sent7d: number;
      monthSent: number;
      welcomeSent: number;
      alertSent: number;
      failedTotal: number;
    }>();

  const subsRes = await env.DB.prepare(
    "SELECT email, county_name, species, frequency, verified_at, created_at FROM season_subscriptions ORDER BY created_at DESC LIMIT 100",
  ).all<{ email: string; county_name: string; species: string; frequency: string | null; verified_at: string | null; created_at: string }>();
  const subs = subsRes.results || [];
  const verifiedSubsCount = subs.filter((s) => Boolean(s.verified_at)).length;
  const pendingSubsCount = subs.length - verifiedSubsCount;

  const cut24hIso = new Date(cut24h).toISOString();
  const cut7dIso = new Date(cut7d).toISOString();
  const newSubs24h = subs.filter((s) => s.created_at >= cut24hIso).length;
  const newSubs7d = subs.filter((s) => s.created_at >= cut7dIso).length;

  const countyCounts = new Map<string, number>();
  for (const s of subs) {
    countyCounts.set(s.county_name, (countyCounts.get(s.county_name) || 0) + 1);
  }
  const topWatchedCounties = [...countyCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, cnt]) => `${name} (${cnt})`);

  // 5. Automatisk SEO-kontroll (var 72:e timme) & läs senaste + föregående körning
  let latestSeo = await env.DB.prepare(
    "SELECT date_sv, run_at, total_score, max_score, top3_count, top10_count, ai_mentions, engines, details_json FROM seo_visibility_runs ORDER BY run_at DESC LIMIT 1",
  ).first<{
    date_sv: string;
    run_at: number;
    total_score: number;
    max_score: number;
    top3_count: number;
    top10_count: number;
    ai_mentions: number;
    engines: string;
    details_json: string;
  }>();

  if (!latestSeo || nowMs - latestSeo.run_at >= 3 * dayMs) {
    try {
      const freshSeo = await runSeoVisibilityCheck(env);
      latestSeo = {
        date_sv: freshSeo.dateSv,
        run_at: nowMs,
        total_score: freshSeo.totalScore,
        max_score: freshSeo.maxScore,
        top3_count: freshSeo.top3Count,
        top10_count: freshSeo.top10Count,
        ai_mentions: freshSeo.aiMentionCount,
        engines: freshSeo.engines.join(", "),
        details_json: JSON.stringify(
          freshSeo.questions.map((r) => ({ id: r.id, q: r.query, s: r.score, r: r.rank, ai: r.aiCited })),
        ),
      };
    } catch (e) {
      console.error("Automatisk SEO-körning misslyckades:", e);
    }
  }

  const prevSeo = latestSeo
    ? await env.DB.prepare(
        "SELECT total_score, top10_count, date_sv FROM seo_visibility_runs WHERE run_at < ?1 ORDER BY run_at DESC LIMIT 1",
      )
        .bind(latestSeo.run_at)
        .first<{ total_score: number; top10_count: number; date_sv: string }>()
    : null;

  // 6. Live hälsokontroll, SMHI R2 & App Store
  const [healthChecks, smhiStatus, appStore] = await Promise.all([
    Promise.all([
      checkSiteHealth("https://naturradar.se/"),
      checkSiteHealth("https://naturradar.se/svamp/"),
      checkSiteHealth("https://naturradar.se/sitemap.xml"),
    ]),
    fetchSmhiBakeStatus(env, nowMs),
    fetchAppStoreSummary(),
  ]);
  const allHealthy = healthChecks.every((h) => h.ok);

  const wTodayU = webToday?.uniques ?? 0;
  const wYestU = webYesterday?.uniques ?? 0;
  const wTodayV = webToday?.views ?? 0;
  const wYestV = webYesterday?.views ?? 0;
  const w7U = web7d?.uniques ?? 0;
  const wPrev7U = webPrev7d?.uniques ?? 0;
  const convToday = wTodayU > 0 ? `${Math.round((newSubs24h / wTodayU) * 1000) / 10}%` : "–";

  const dTot = devStats?.total ?? 0;
  const d24 = devStats?.active24h ?? 0;
  const dPrev24 = devStats?.prev24h ?? 0;
  const d7 = devStats?.active7d ?? 0;
  const dPrev7 = devStats?.prev7d ?? 0;

  const sTot = sigStats?.total ?? 0;
  const s24 = sigStats?.s24h ?? 0;
  const sPrev24 = sigStats?.prev24h ?? 0;
  const s7 = sigStats?.s7d ?? 0;
  const sPrev7 = sigStats?.prev7d ?? 0;

  const lastSyncStr = obsStats?.lastSync
    ? new Date(obsStats.lastSync).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" })
    : "Ingen synk loggad";

  // 6. Snabbstatus & larm högst upp
  const alerts: string[] = [];
  if (!allHealthy) alerts.push("En eller flera sidor på naturradar.se svarade inte 200 OK.");
  if (smhiStatus.cells === 0 || (smhiStatus.ageHours !== null && smhiStatus.ageHours > 26)) {
    alerts.push(`SMHI-väder i R2 behöver kontroll (${smhiStatus.updatedStr}).`);
  }
  if ((mailStats?.failedTotal ?? 0) > 0) {
    alerts.push(`${mailStats?.failedTotal} misslyckade mejlutskick loggade i D1.`);
  }
  if (newPaid24h > 0) alerts.push(`+${newPaid24h} nytt betalt konto senaste 24 h!`);
  if (newSubs24h > 0) alerts.push(`+${newSubs24h} ny länsbevakare senaste 24 h.`);

  const statusHeadline =
    alerts.length === 0
      ? "Allt rullar grönt – sajt, SMHI-pipeline, Artportalen och Resend är i fas."
      : alerts.join(" · ");

  const appStoreText = appStore
    ? (appStore.count > 0
        ? `${appStore.rating.toFixed(1)} ★ (${appStore.count} omdömen)`
        : "Publicerad (0 omdömen ännu)")
    : "Ej tillgänglig i App Store-API just nu";

  const subject = `Naturradar & Svampradar · Kvällsrapport ${dateSv} (${wTodayU} besök, ${dTot} appanvändare, ${subs.length} bevakare)`;

  const subsRowsHtml = subs.length
    ? subs
        .map((s) => {
          const sp = !s.species || s.species === "all" ? "Alla arter" : formatSpeciesSelection(s.species);
          const fq = FREQUENCY_META[normalizeFrequency(s.frequency)].shortLabel;
          const st = s.verified_at ? "Verifierad" : "Väntar";
          const dt = (s.created_at || "").slice(0, 10);
          return `<tr>
            <td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(s.email)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(s.county_name)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(sp)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(fq)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid rgba(255,255,255,0.08);">${escapeHtml(st)} (${escapeHtml(dt)})</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" style="padding:8px;color:#9fb09c;">Inga registrerade prenumeranter ännu.</td></tr>`;

  const htmlBody = `<!doctype html>
<html lang="sv">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:22px 12px;background:#101b14;color:#f5efe0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.5;">
  <div style="max-width:680px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,0.4);border-radius:16px;padding:24px;">
    <p style="margin:0 0 6px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#f3c46b;">Naturradar &amp; Svampradar · Daglig puls ${escapeHtml(dateSv)} kl. ${escapeHtml(timeSv)}</p>
    <h1 style="margin:0 0 12px;font-size:22px;color:#f5efe0;">Kvällsrapport &amp; tendenser</h1>

    <div style="background:rgba(217,164,65,0.12);border:1px solid rgba(217,164,65,0.35);border-radius:10px;padding:10px 14px;margin:0 0 18px;font-size:14px;color:#f5efe0;">
      <strong>Status:</strong> ${escapeHtml(statusHeadline)}
    </div>

    <h2 style="margin:18px 0 8px;font-size:16px;color:#f3c46b;">1. Hemsidan (naturradar.se)</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Unika besökare idag</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${wTodayU}</strong> (igår: ${wYestU} · ${escapeHtml(formatTrend(wTodayU, wYestU))})</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Unika besökare 7 dygn</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${w7U}</strong> (föreg. 7 d: ${wPrev7U} · ${escapeHtml(formatTrend(w7U, wPrev7U))})</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Sidvisningar &amp; konvertering</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${wTodayV}</strong> visn. idag (${escapeHtml(formatTrend(wTodayV, wYestV))}) · <strong>${web7d?.views ?? 0}</strong> på 7 d · Konvertering idag: <strong>${escapeHtml(convToday)}</strong></td></tr>
      <tr><td style="padding:8px 10px;">Driftstatus &amp; svarstid</td><td style="padding:8px 10px;"><strong>${allHealthy ? "Alla sidor gröna (200 OK)" : "Avvikelse upptäckt"}</strong> · ${healthChecks.map((h) => `${h.url.replace("https://naturradar.se", "") || "/"} (${h.status}, ${h.ms} ms)`).join(" · ")}</td></tr>
    </table>
    ${topPages.length ? `<p style="margin:8px 0 4px;font-size:13px;color:#d6dfd3;"><strong>Toppsidor idag:</strong> ${topPages.map((p) => `${escapeHtml(p.path)} (${p.views} visn.)`).join(" · ")}</p>` : ""}
    ${topRefs.length ? `<p style="margin:4px 0 0;font-size:13px;color:#d6dfd3;"><strong>Trafikkällor idag:</strong> ${topRefs.map((r) => `${escapeHtml(r.source)} (${r.visits})`).join(" · ")}</p>` : ""}

    <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">2. Appen (Svampradar) &amp; Köp</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Registrerade appanvändare</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${dTot}</strong> unika enheter totalt</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Aktiva enheter 24 h / 7 d</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${d24}</strong> senaste 24 h (${escapeHtml(formatTrend(d24, dPrev24))}) · <strong>${d7}</strong> senaste 7 d (${escapeHtml(formatTrend(d7, dPrev7))})</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Betalda konton &amp; belöningar</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Betalda: <strong>${payingDevices}</strong> (+${newPaid24h} på 24 h · +${newPaid7d} på 7 d) · Värvningar: <strong>${referralsTotal}</strong> · Bonusarter: <strong>${rewardsTotal}</strong> (+${rewards7d} på 7 d)</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Köpta paket &amp; Årskort</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${sortedPacks.length ? sortedPacks.map(([k, v]) => `${escapeHtml(formatPackName(k))}: <strong>${v}</strong>`).join(" · ") : "Inga registrerade köp i D1 ännu"}</td></tr>
      <tr><td style="padding:8px 10px;">App Store (SE)</td><td style="padding:8px 10px;"><strong>${escapeHtml(appStoreText)}</strong></td></tr>
    </table>

    <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">3. Fynd, SMHI &amp; Geodata</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">App-signaler (24 h / 7 d)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${s24}</strong> senaste 24 h (${escapeHtml(formatTrend(s24, sPrev24))}) · <strong>${s7}</strong> senaste 7 d (${escapeHtml(formatTrend(s7, sPrev7))}) · Totalt: ${sTot}</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Artportalen i D1</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${obsStats?.total ?? 0}</strong> lagrade fynd (+${obsStats?.rec24h ?? 0} på 24 h · +${obsStats?.rec7d ?? 0} på 7 d · synk: ${escapeHtml(lastSyncStr)})</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">SMHI-väder &amp; tiles i R2</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Revision <strong>${escapeHtml(smhiStatus.rev)}</strong> · ${smhiStatus.cells} celler · ${escapeHtml(smhiStatus.updatedStr)}</td></tr>
      <tr><td style="padding:8px 10px;">Topp 5 arter (7 d)</td><td style="padding:8px 10px;">${topSpecies.length ? topSpecies.map((sp) => `${escapeHtml(formatSpeciesName(sp.species))} (${sp.cnt})`).join(" · ") : "Inga nya fynd senaste 7 dygnen"}</td></tr>
    </table>

    <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">4. Mejlutskick &amp; Registrerade bevakare</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;margin-bottom:12px;">
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Skickade mejl</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${mailStats?.todaySent ?? 0}</strong> idag · <strong>${mailStats?.sent7d ?? 0}</strong> på 7 d · Månadskvot: <strong>${mailStats?.monthSent ?? 0} / 3 000</strong> (Välkomst: ${mailStats?.welcomeSent ?? 0}, Notiser: ${mailStats?.alertSent ?? 0}, Fel: ${mailStats?.failedTotal ?? 0})</td></tr>
      <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Aktiva bevakare</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${verifiedSubsCount}</strong> verifierade · ${pendingSubsCount} väntar på bekräftelse (+${newSubs24h} senaste 24 h)</td></tr>
      <tr><td style="padding:8px 10px;">Mest bevakade län</td><td style="padding:8px 10px;">${topWatchedCounties.length ? topWatchedCounties.map((c) => escapeHtml(c)).join(" · ") : "–"}</td></tr>
    </table>

    <table style="width:100%;border-collapse:collapse;font-size:12px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
      <thead>
        <tr style="text-align:left;color:#f3c46b;border-bottom:1px solid rgba(255,255,255,0.14);">
          <th style="padding:6px 8px;">E-post</th>
          <th style="padding:6px 8px;">Län</th>
          <th style="padding:6px 8px;">Art</th>
          <th style="padding:6px 8px;">Frekvens</th>
          <th style="padding:6px 8px;">Datum</th>
        </tr>
      </thead>
      <tbody>${subsRowsHtml}</tbody>
    </table>

    <h2 style="margin:22px 0 8px;font-size:16px;color:#f3c46b;">5. SEO &amp; AI-synlighet (15 baslinjefrågor)</h2>
    ${(() => {
      if (!latestSeo) {
        return `<p style="margin:0;font-size:13px;color:#d6dfd3;">Ingen mätning loggad ännu.</p>`;
      }
      const delta = prevSeo ? latestSeo.total_score - prevSeo.total_score : 0;
      const deltaStr = !prevSeo
        ? "Första baslinjemätningen"
        : delta > 0
          ? `↑ +${delta} p mot ${prevSeo.date_sv}`
          : delta < 0
            ? `↓ ${delta} p mot ${prevSeo.date_sv}`
            : `→ 0 p mot ${prevSeo.date_sv}`;
      let topHits: { q: string; r: number | null; ai?: boolean | null }[] = [];
      try {
        const parsed = JSON.parse(latestSeo.details_json || "[]");
        if (Array.isArray(parsed)) {
          topHits = parsed.filter((x) => (typeof x.r === "number" && x.r > 0) || x.ai === true).slice(0, 5);
        }
      } catch {}
      const hitsLine = topHits.length
        ? topHits.map((h) => `${escapeHtml(h.q)} (${h.r ? `#${h.r}` : "AI"})`).join(" · ")
        : "Inga topp-10-träffar ännu (indexering pågår)";
      return `<table style="width:100%;border-collapse:collapse;font-size:14px;background:rgba(16,27,20,0.55);border-radius:10px;overflow:hidden;">
        <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Synlighetspoäng</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);"><strong>${latestSeo.total_score} / ${latestSeo.max_score} p</strong> (${escapeHtml(deltaStr)})</td></tr>
        <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Placeringar (15 frågor)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Topp 3: <strong>${latestSeo.top3_count}</strong> · Topp 10: <strong>${latestSeo.top10_count}</strong> · AI-träffar: <strong>${latestSeo.ai_mentions}</strong></td></tr>
        <tr><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">Träffar just nu</td><td style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.08);">${hitsLine}</td></tr>
        <tr><td style="padding:8px 10px;">Fil på servern (R2)</td><td style="padding:8px 10px;"><code>seo/visibility-latest.json</code> &amp; <code>seo/visibility-history.json</code> (mätt ${escapeHtml(latestSeo.date_sv)})</td></tr>
      </table>`;
    })()}
  </div>
</body>
</html>`;

  const textBody = [
    `Naturradar & Svampradar · Kvällsrapport ${dateSv} kl. ${timeSv}`,
    `Status: ${statusHeadline}`,
    ``,
    `1. HEMSIDAN (naturradar.se)`,
    `- Unika besökare idag: ${wTodayU} (igår: ${wYestU}, ${formatTrend(wTodayU, wYestU)})`,
    `- Unika besökare 7 d: ${w7U} (föreg. 7 d: ${wPrev7U}, ${formatTrend(w7U, wPrev7U)})`,
    `- Sidvisningar idag / 7 d: ${wTodayV} / ${web7d?.views ?? 0} · Konvertering: ${convToday}`,
    `- Drift: ${allHealthy ? "OK" : "Avvikelse"} (${healthChecks.map((h) => `${h.status} ${h.ms}ms`).join(", ")})`,
    ``,
    `2. APPEN & KÖP`,
    `- Registrerade appanvändare: ${dTot}`,
    `- Aktiva enheter 24 h / 7 d: ${d24} (${formatTrend(d24, dPrev24)}) / ${d7} (${formatTrend(d7, dPrev7)})`,
    `- Betalda konton: ${payingDevices} (+${newPaid24h} 24h, +${newPaid7d} 7d) · Värvningar: ${referralsTotal} · Bonusarter: ${rewardsTotal}`,
    `- Paket: ${sortedPacks.length ? sortedPacks.map(([k, v]) => `${formatPackName(k)}: ${v}`).join(", ") : "Inga ännu"}`,
    `- App Store (SE): ${appStoreText}`,
    ``,
    `3. FYND, SMHI & GEODATA`,
    `- App-signaler 24 h / 7 d: ${s24} (${formatTrend(s24, sPrev24)}) / ${s7} (${formatTrend(s7, sPrev7)}) · Totalt: ${sTot}`,
    `- Artportalen totalt: ${obsStats?.total ?? 0} (+${obsStats?.rec24h ?? 0} 24h, +${obsStats?.rec7d ?? 0} 7d)`,
    `- SMHI R2 (${smhiStatus.rev}): ${smhiStatus.cells} celler · ${smhiStatus.updatedStr}`,
    `- Topp 5 arter (7 d): ${topSpecies.length ? topSpecies.map((sp) => `${formatSpeciesName(sp.species)} (${sp.cnt})`).join(", ") : "Inga"}`,
    ``,
    `4. MEJL & BEVAKARE`,
    `- Skickade mejl idag / 7 d / månad: ${mailStats?.todaySent ?? 0} / ${mailStats?.sent7d ?? 0} / ${mailStats?.monthSent ?? 0} av 3 000`,
    `- Aktiva bevakare: ${subs.length} (+${newSubs24h} 24h, +${newSubs7d} 7d)`,
    ...subs.map((s) => `  * ${s.email} | ${s.county_name} | ${s.species} | ${s.frequency || "peaks"}`),
  ].join("\n");

  const res = await sendResendEmail(env, {
    to: recipient,
    subject,
    html: htmlBody,
    text: textBody,
    unsubUrl: "https://naturradar.se/",
  });

  await logEmailSend(env, {
    kind: opts?.force ? "admin-daily-test" : "admin-daily",
    recipient,
    subject,
    sent: res.sent,
    error: res.error,
  });

  return { sent: res.sent, error: res.error };
}
