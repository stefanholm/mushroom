import { loadLiveWeatherCells, sampleLiveWeather } from "./smhi";

type WorkerEnv = Parameters<typeof loadLiveWeatherCells>[0] & {
  DB?: { prepare(q: string): { bind(...v: unknown[]): { run(): Promise<unknown> }; run(): Promise<unknown> } };
};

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

  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS season_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      county TEXT NOT NULL,
      county_name TEXT NOT NULL,
      species TEXT NOT NULL DEFAULT 'all',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(email, county, species)
    )`,
  ).run();

  await env.DB.prepare(
    `INSERT INTO season_subscriptions (email, county, county_name, species, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5)
     ON CONFLICT(email, county, species) DO UPDATE SET updated_at = excluded.updated_at, county_name = excluded.county_name`,
  )
    .bind(email, county.slug, county.name, species, nowIso)
    .run();

  return Response.json(
    { ok: true, county: county.slug, countyName: county.name, species },
    { status: 201, headers: { ...securityHeaders, ...CORS_HEADERS, "Cache-Control": "no-store" } },
  );
}
