import type { Env } from "./cf-types.js";
import { SECURITY_HEADERS } from "./r2.js";
import { handlePortalPages } from "./portal-pages.js";

const BOT_UA = /curl|wget|python|scrapy|go-http|node-fetch|axios|aiohttp|libwww|playwright|puppeteer/i;
const hits = new Map<string, { n: number; reset: number }>();

function rateLimited(ip: string, bucket: string, limit: number): boolean {
  const now = Date.now(), key = `${bucket}:${ip}`;
  if (hits.size > 5000) hits.clear();
  const cur = hits.get(key);
  if (!cur || now > cur.reset) { hits.set(key, { n: 1, reset: now + 60_000 }); return false; }
  cur.n += 1;
  return cur.n > limit;
}

function tileInSweden(z: number, x: number, y: number): boolean {
  if (z < 5) return true;
  const n = Math.pow(2, z);
  const west = (x / n) * 360 - 180, east = ((x + 1) / n) * 360 - 180;
  const lat = (ty: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;
  return east >= 9.5 && west <= 25.5 && lat(y) >= 54.0 && lat(y + 1) <= 70.0;
}

export function guardApiRequest(req: Request, p: string): Response | null {
  const isBmTile = p.startsWith("/api/v1/basemap/tiles/");
  const isTile = isBmTile || p.startsWith("/api/tiles/");
  const isWebPreview = p === "/api/v1/web-preview/hotspots";
  const isHotspot = p === "/api/hotspots" || p === "/api/v1/fungi/hotspots" || isWebPreview;
  if (!isTile && !isHotspot) return null;

  const ua = req.headers.get("User-Agent") || "";
  if (!ua || BOT_UA.test(ua)) return new Response("Forbidden", { status: 403, headers: SECURITY_HEADERS });

  if (isBmTile) {
    const m = /^\/api\/v1\/basemap\/tiles\/(\d+)\/(\d+)\/(\d+)\.mvt$/.exec(p);
    if (m && !tileInSweden(Number(m[1]), Number(m[2]), Number(m[3]))) {
      return new Response(null, { status: 204, headers: SECURITY_HEADERS });
    }
  }
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  if (rateLimited(ip, isTile ? "t" : isWebPreview ? "wp" : "h", isTile ? 450 : isWebPreview ? 30 : 120)) {
    return new Response("Too Many Requests", { status: 429, headers: { ...SECURITY_HEADERS, "Retry-After": "60" } });
  }
  return null;
}

const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} – Svampradar</title><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#101b14;color:#f5efe0;padding:28px 18px;line-height:1.55}.wrap{max-width:680px;margin:0 auto;background:#18281e;border:1px solid rgba(217,164,65,.35);border-radius:16px;padding:24px}h1{margin:0 0 12px;font-size:24px;color:#f3c46b}h2{margin:20px 0 6px;font-size:17px;color:#f5efe0}p,li{color:#cfd8cc;font-size:15px}a{color:#f3c46b}</style></head><body><div class="wrap">${body}</div></body></html>`,
    { headers: { ...SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" } },
  );

export function handlePublicPages(req: Request, p: string, env: Env): Response | null {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const email = (env as { SUPPORT_EMAIL?: string }).SUPPORT_EMAIL || "support@svampradar.se";
  const portal = handlePortalPages(req, p, env);
  if (portal) return portal;
  if (p === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /api/\nAllow: /\nSitemap: https://naturradar.se/sitemap.xml\n", { headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  }
  if (p === "/privacy") {
    return page("Integritetspolicy", `<h1>Integritetspolicy – Svampradar</h1><p>Svampradar kräver inget konto och samlar inte in namn, e-post eller annonsspårning.</p><h2>Platsdata</h2><p>Din GPS-position används endast för att visa var du är på kartan, räkna avstånd och ge närhetsvarningar. Positionen sparas aldrig på våra servrar.</p><h2>Anonymt ID &amp; belöningar</h2><p>Ett slumpat anonymt ID sparas i din iCloud-nyckelring för att hålla reda på topplista, poäng och inbjudningsbelöningar. Du kan när som helst radera ditt anonyma ID och all serverdata direkt i appen under <strong>Om appen → Radera mitt anonyma ID och mina poäng</strong>.</p><h2>Köp</h2><p>Alla köp och prenumerationer hanteras helt via Apple App Store (StoreKit 2).</p><h2>Öppna datakällor</h2><p>SLU, Naturvårdsverket (NMD), SGU, Skogsstyrelsen, SMHI, Artportalen och OpenStreetMap/MapLibre (CC-BY).</p><h2>Kontakt</h2><p>Frågor om integritet: <a href="mailto:${email}">${email}</a></p>`);
  }
  if (p === "/support") {
    return page("Support", `<h1>Support – Svampradar</h1><p>Behöver du hjälp med appen, köp eller offline-kartor? Mejla <a href="mailto:${email}">${email}</a>.</p><h2>Vanliga frågor</h2><ul><li><strong>Återställa köp:</strong> Öppna Butiken i appen och tryck på <em>Återställ köp</em>.</li><li><strong>Offline-karta (5×5 km):</strong> Kräver Årskort Pro. En aktiv 5×5 km-ruta kan lagras åt gången och fungerar i flygplansläge.</li><li><strong>Radera data:</strong> Gå till <em>Om appen → Radera mitt anonyma ID och mina poäng</em>.</li></ul><h2>Säkerhet i skogen</h2><p>Plocka och ät aldrig en svamp du inte är 100 % säker på. Vid misstänkt svampförgiftning, ring <strong>112</strong> och begär Giftinformationscentralen.</p><p><a href="/privacy">Integritetspolicy</a></p>`);
  }
  const barPage = (title: string, body: string) =>
    new Response(
      `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} – Bärradar</title><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#171B2E;color:#FFFDF8;padding:28px 18px;line-height:1.55}.wrap{max-width:680px;margin:0 auto;background:#202744;border:1px solid rgba(223,148,56,.38);border-radius:16px;padding:24px}h1{margin:0 0 12px;font-size:24px;color:#DF9438}h2{margin:20px 0 6px;font-size:17px;color:#FFFDF8}p,li{color:#DCE0EC;font-size:15px}a{color:#DF9438}</style></head><body><div class="wrap">${body}</div></body></html>`,
      { headers: { ...SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" } },
    );
  if (p === "/bar/privacy" || p === "/bar/privacy/") {
    return barPage("Integritetspolicy", `<h1>Integritetspolicy – Bärradar</h1><p>Bärradar kräver inget konto och samlar inte in namn, e-post eller annonsspårning.</p><h2>Platsdata</h2><p>Din GPS-position används endast för att visa var du är på kartan, räkna avstånd och ge närhetsvarningar. Positionen sparas aldrig på våra servrar.</p><h2>Anonymt ID &amp; belöningar</h2><p>Ett slumpat anonymt ID sparas i din iCloud-nyckelring för att hålla reda på topplista, poäng och inbjudningsbelöningar. Du kan när som helst radera ditt anonyma ID och all serverdata direkt i appen under <strong>Om appen → Radera mitt anonyma ID och mina poäng</strong>.</p><h2>Köp</h2><p>Alla köp hanteras helt via Apple App Store (StoreKit 2).</p><h2>Öppna datakällor</h2><p>SLU, Naturvårdsverket (NMD), SGU, Skogsstyrelsen, SMHI, Artportalen och OpenStreetMap/MapLibre (CC-BY).</p><h2>Kontakt</h2><p>Frågor om integritet: <a href="mailto:${email}">${email}</a></p>`);
  }
  if (p === "/bar/support" || p === "/bar/support/") {
    return barPage("Support", `<h1>Support – Bärradar</h1><p>Behöver du hjälp med appen, köp eller offline-kartor? Mejla <a href="mailto:${email}">${email}</a>.</p><h2>Vanliga frågor</h2><ul><li><strong>Återställa köp:</strong> Öppna Butiken i appen och tryck på <em>Återställ köp</em>.</li><li><strong>Offline-karta (5×5 km):</strong> Kräver Årskort Pro. En aktiv 5×5 km-ruta kan lagras åt gången och fungerar i flygplansläge.</li><li><strong>Radera data:</strong> Gå till <em>Om appen → Radera mitt anonyma ID och mina poäng</em>.</li></ul><h2>Säkerhet i skogen</h2><p>Ät aldrig ett bär du inte är helt säker på. Kontrollera varje fynd noga och se upp för giftiga förväxlingsarter som trolldruva, tibast och liljekonvalj. Vid misstänkt förgiftning, ring <strong>112</strong> och begär Giftinformationscentralen.</p><p><a href="/bar/privacy">Integritetspolicy</a></p>`);
  }
  return null;
}
