import type { Env } from "./cf-types.js";
import { SECURITY_HEADERS } from "./r2.js";

const CANONICAL_BASE = "https://naturradar.se";

const JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${CANONICAL_BASE}/#org`,
      name: "Naturradar",
      url: CANONICAL_BASE,
      email: "support@naturradar.se",
      description:
        "Svensk plattform för natur- och biotopkartor i iOS baserad på öppna svenska GIS- och väderdata från SLU, Naturvårdsverket (NMD), SGU, Skogsstyrelsen och SMHI.",
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${CANONICAL_BASE}/#svampradar`,
      name: "Svampradar",
      operatingSystem: "iOS",
      applicationCategory: "NavigationApplication",
      inLanguage: "sv-SE",
      url: CANONICAL_BASE,
      publisher: { "@id": `${CANONICAL_BASE}/#org` },
      description:
        "Sveriges svampkarta för iPhone. Hittar sannolika svampbiotoper för 55 svenska matsvampar med hjälp av NMD, SLU, SGU, Skogsstyrelsen och SMHI. Fungerar offline (5x5 km) utan konto.",
      offers: [
        { "@type": "Offer", name: "Gratis (5 arter alltid gratis)", price: "0", priceCurrency: "SEK" },
        { "@type": "Offer", name: "Enskild art (engångsköp)", price: "39", priceCurrency: "SEK" },
        { "@type": "Offer", name: "Blandad korg / regionpaket", price: "129", priceCurrency: "SEK" },
        { "@type": "Offer", name: "Årskort Pro (Live-säsong + offline + Svenska Klassiker)", price: "249", priceCurrency: "SEK" },
        { "@type": "Offer", name: "Alla 55 arter (engångsköp)", price: "399", priceCurrency: "SEK" },
      ],
    },
    {
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: "Hur beräknar Svampradar var kantareller och karljohan växer?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Svampradar kombinerar nationella svenska geodata i 10-metersupplösning: marktäcke (NMD), skogsålder och trädslag (SLU), jordarter (SGU), utförda avverkningar (Skogsstyrelsen) samt nederbörd och temperatur från SMHI. Hyggen, vatten, asfalt och bebyggelse filtreras bort automatiskt.",
          },
        },
        {
          "@type": "Question",
          name: "Fungerar Svampradar offline i skogen utan mobiltäckning?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Ja. Med Årskort Pro kan du ladda ned en krypterad 5x5 km offline-karta som fungerar helt i flygplansläge.",
          },
        },
        {
          "@type": "Question",
          name: "Vilka svampar ingår gratis i Svampradar?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Fem populära matsvampar ingår alltid gratis: blek taggsvamp, brunsopp, sandsopp, frostvaxskivling och stolt fjällskivling.",
          },
        },
        {
          "@type": "Question",
          name: "Kräver Svampradar konto eller inloggning?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Nej. Appen kräver inget konto och samlar inte in namn, e-post eller annonsspårning. Din GPS-position sparas aldrig på våra servrar.",
          },
        },
      ],
    },
  ],
});

function renderHome(email: string): string {
  return `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Naturradar &amp; Svampradar – Svenska biotopkartor för svamp, bär och natur i iOS</title>
  <meta name="description" content="Svampradar visar var 55 svenska matsvampar har bäst biotop och säsong med öppna data från SLU, NMD, SGU, Skogsstyrelsen och SMHI. Offline-karta, inget konto.">
  <link rel="canonical" href="${CANONICAL_BASE}/">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="sv_SE">
  <meta property="og:title" content="Naturradar – Svampradar &amp; svenska naturkartor">
  <meta property="og:description" content="Hitta rätt skog snabbare. 55 svenska matsvampar på nationell GIS-karta med offline-läge och 5 gratisarter.">
  <meta property="og:url" content="${CANONICAL_BASE}/">
  <script type="application/ld+json">${JSON_LD}</script>
  <style>
    :root{--bg:#0f1912;--card:#17251c;--border:rgba(217,164,65,.32);--gold:#f3c46b;--text:#f5efe0;--muted:#c7d3c5;--green:#4fa36b}
    *{box-sizing:border-box}
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",sans-serif;background:var(--bg);color:var(--text);line-height:1.6}
    a{color:var(--gold);text-decoration:none}
    a:hover{text-decoration:underline}
    .wrap{max-width:960px;margin:0 auto;padding:24px 18px 64px}
    nav{display:flex;justify-content:space-between;align-items:center;padding:8px 0 28px;border-bottom:1px solid rgba(255,255,255,.08)}
    .brand{font-weight:700;font-size:19px;letter-spacing:.4px;color:var(--gold)}
    .nav-links{display:flex;gap:18px;font-size:14px}
    .hero{padding:44px 0 32px}
    .eyebrow{display:inline-block;font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:var(--gold);background:rgba(243,196,107,.12);border:1px solid var(--border);padding:4px 10px;border-radius:999px;margin-bottom:14px}
    h1{margin:0 0 14px;font-size:clamp(30px,5vw,44px);line-height:1.15;color:var(--text)}
    .lead{font-size:18px;color:var(--muted);max-width:680px;margin:0 0 24px}
    .cta-row{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px}
    .btn{display:inline-block;padding:12px 20px;border-radius:12px;font-weight:700;font-size:15px}
    .btn-primary{background:var(--gold);color:#141f17}
    .btn-secondary{background:var(--card);color:var(--text);border:1px solid var(--border)}
    .trust{font-size:13px;color:var(--muted)}
    h2{margin:40px 0 14px;font-size:24px;color:var(--gold)}
    h3{margin:0 0 6px;font-size:17px;color:var(--text)}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
    .card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px}
    .card p{margin:0;font-size:14px;color:var(--muted)}
    .pill{display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;margin-bottom:8px}
    .pill-live{background:rgba(79,163,107,.2);color:#8be0a4;border:1px solid rgba(79,163,107,.45)}
    .pill-soon{background:rgba(243,196,107,.12);color:var(--gold);border:1px solid var(--border)}
    .faq dt{font-weight:700;margin-top:16px;color:var(--text)}
    .faq dd{margin:4px 0 0;color:var(--muted);font-size:15px}
    footer{margin-top:52px;padding-top:20px;border-top:1px solid rgba(255,255,255,.08);font-size:13px;color:var(--muted);display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px}
  
    .act-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:0 0 16px}
    .act-stat{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:14px 16px}
    .act-stat-num{font-size:24px;font-weight:800;line-height:1.15;color:var(--gold)}
    .act-stat-lbl{font-size:12.5px;color:var(--muted);margin-top:4px}
    .act-controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin:0 0 12px}
    .act-tabs{display:inline-flex;flex-wrap:wrap;gap:6px}
    .act-tab{border:1px solid var(--border);background:transparent;color:var(--text);padding:6px 13px;border-radius:999px;font-size:13px;font-weight:700;cursor:pointer}
    .act-tab.is-active{background:var(--gold);color:#141f17;border-color:var(--gold)}
    .act-regions{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}
    .act-region-chip{border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.04);color:var(--text);padding:6px 12px;border-radius:999px;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
    .act-region-chip.is-active{background:rgba(243,196,107,.18);border-color:var(--gold);color:var(--gold)}
    .act-region-cnt{font-size:11px;font-weight:800;padding:1px 6px;border-radius:999px;background:rgba(255,255,255,.10)}
    .act-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
    .act-card{display:block;padding:14px 15px;border-radius:14px;background:var(--card);border:1px solid rgba(255,255,255,.10);color:var(--text);text-decoration:none}
    .act-card:hover{border-color:var(--gold);text-decoration:none}
    .act-title{font-weight:800;font-size:15px;line-height:1.25;margin:0 0 6px}
    .act-badge{display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;margin-bottom:6px;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .act-badge-member{background:rgba(243,196,107,.18);color:#f3c46b;border:1px solid rgba(243,196,107,.38)}
    .act-badge-art{background:rgba(79,163,107,.20);color:#8be0a4;border:1px solid rgba(79,163,107,.45)}
    .act-meta{font-size:12.5px;color:var(--muted);margin:0}
  </style>
</head>
<body>
  <div class="wrap">
    <nav>
      <div class="brand">NATURRADAR</div>
      <div class="nav-links">
        <a href="#svampradar">Svampradar</a>
        <a href="/guider/kantarell">Kantarellguide</a>
        <a href="#familjen">Appfamiljen</a>
        <a href="/bjud-in">Bjud in</a>
        <a href="/support">Support</a>
        <a href="/privacy">Integritet</a>
      </div>
    </nav>

    <section class="hero" id="svampradar">
      <span class="eyebrow">iOS • Svenska GIS- &amp; SMHI-data</span>
      <h1>Hitta rätt svampskog snabbare med Svampradar.</h1>
      <p class="lead">Sveriges biotopkarta för 55 matsvampar. Kombinerar 10-meters marktäcke (NMD), skogsdata (SLU), jordarter (SGU), hyggesfilter (Skogsstyrelsen) och SMHI-väder — helt utan konto eller spårning.</p>
      <div class="cta-row">
        <a class="btn btn-primary" href="/bjud-in">Öppna Svampradar / Inbjudan</a>
        <a class="btn btn-secondary" href="#hur">Så fungerar kartan</a>
      </div>
      <div class="trust">5 arter alltid gratis (blek taggsvamp, brunsopp, sandsopp, frostvaxskivling, stolt fjällskivling) • Offline-karta 5×5 km • Inget konto krävs</div>
    </section>

    <section id="hur">
      <h2>Så beräknas biotopkartan</h2>
      <div class="grid">
        <div class="card">
          <h3>Skog, mark &amp; hyggesfilter</h3>
          <p>Filtrerar automatiskt bort kalhyggen, vatten (50 m), asfalt (50 m) och bebyggelse (30 m) så du slipper tomma skogspromenader.</p>
        </div>
        <div class="card">
          <h3>Habitat-läge året runt + Live-säsong</h3>
          <p>Planera dina skogar redan på vintern i Habitat-läge, och växla till Live-säsong med SMHI-nederbörd och temperatur när svampen vaknar.</p>
        </div>
        <div class="card">
          <h3>Krypterad 5×5 km offline-karta</h3>
          <p>Ladda ned ditt skogsområde inför turen och navigera i flygplansläge utan mobiltäckning. Alla köp hanteras via Apple App Store.</p>
        </div>
      </div>
    </section>

        <section id="skogsnotiser">
      <h2>Skogsnotiser live – senaste 30 fynden i Sverige</h2>
      <p class="trust" style="margin:0 0 14px;">Riktiga fynd från Svampradars användare och rapporter från Artportalen (SLU), aggregerade per svensk region.</p>
      <div class="act-stats">
        <div class="act-stat"><div class="act-stat-num" id="actTotal">–</div><div class="act-stat-lbl">Rapporterade fynd</div></div>
        <div class="act-stat"><div class="act-stat-num" id="actMembers">–</div><div class="act-stat-lbl">Från användare</div></div>
        <div class="act-stat"><div class="act-stat-num" id="actArt">–</div><div class="act-stat-lbl">Från Artportalen (SLU)</div></div>
        <div class="act-stat"><div class="act-stat-num" id="actRegionCount">–</div><div class="act-stat-lbl">Aktiva regioner</div></div>
      </div>
      <div class="act-controls">
        <div class="act-tabs" role="tablist" aria-label="Filtrera källa">
          <button type="button" class="act-tab is-active" data-act-source="all">Alla</button>
          <button type="button" class="act-tab" data-act-source="member">Användare</button>
          <button type="button" class="act-tab" data-act-source="artportalen">Artportalen (SLU)</button>
        </div>
        <span id="actUpdated" style="font-size:12px;color:var(--muted);">Hämtar senaste notiserna…</span>
      </div>
      <div class="act-regions" id="actRegions" aria-label="Filtrera på region"></div>
      <div class="act-grid" id="actGrid"></div>
      <p class="trust" style="margin-top:12px;">Användarfynd visar endast region och användarnamn — aldrig exakta koordinater eller svampställen. Fynden justerar bara områdeschansen subtilt.</p>
    </section>
<script>
(function(){
  const grid = document.getElementById("actGrid");
  const regBox = document.getElementById("actRegions");
  const upd = document.getElementById("actUpdated");
  if (!grid || !regBox) return;

  let allItems = [];
  let activeSource = "all";
  let activeRegion = "";

  function escHtml(s){
    return String(s || "").replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
    });
  }

  function cleanLabel(s){
    return String(s || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  }

  function render(){
    const filtered = allItems.filter(function(it){
      if (activeSource !== "all" && it.source !== activeSource) return false;
      if (activeRegion && it.region !== activeRegion) return false;
      return true;
    }).slice(0, 30);

    if (!filtered.length) {
      grid.innerHTML = '<div class="act-stat" style="grid-column:1/-1;">Inga notiser matchar valt filter just nu.</div>';
      return;
    }

    grid.innerHTML = filtered.map(function(it){
      const isArt = it.source === "artportalen";
      const badgeClass = isArt ? "act-badge act-badge-art" : "act-badge act-badge-member";
      const badgeText = isArt ? "Artportalen (SLU)" : ("Användare • " + (it.reporter || "Anonym medlem"));
      const title = cleanLabel(it.label || it.species);
      const meta = (it.region || "Sverige") + " • " + (it.summary || ((it.findCount || 1) + " fynd"));
      return '<div class="act-card">' +
        '<div class="act-title">' + escHtml(title) + '</div>' +
        '<div class="' + badgeClass + '">' + escHtml(badgeText) + '</div>' +
        '<p class="act-meta">' + escHtml(meta) + '</p>' +
      '</div>';
    }).join("");
  }

  document.querySelectorAll("[data-act-source]").forEach(function(btn){
    btn.addEventListener("click", function(){
      activeSource = btn.getAttribute("data-act-source") || "all";
      document.querySelectorAll("[data-act-source]").forEach(function(b){
        b.classList.toggle("is-active", b === btn);
      });
      render();
    });
  });

  fetch("https://api.naturradar.se/api/v1/public-activity")
    .then(function(r){ return r.ok ? r.json() : Promise.reject(r.status); })
    .then(function(data){
      allItems = Array.isArray(data.items) ? data.items : [];
      const setTxt = function(id, v){ const el = document.getElementById(id); if (el) el.textContent = String(v); };
      setTxt("actTotal", data.totalReports ?? allItems.length);
      setTxt("actMembers", data.memberCount ?? 0);
      setTxt("actArt", data.artportalenCount ?? 0);
      setTxt("actRegionCount", Array.isArray(data.regions) ? data.regions.length : 0);

      if (upd) {
        const d = data.updatedAt ? new Date(data.updatedAt) : new Date();
        upd.textContent = "Uppdaterad " + d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
      }

      const regs = Array.isArray(data.regions) ? data.regions : [];
      regBox.innerHTML =
        '<button type="button" class="act-region-chip is-active" data-act-region="">Alla regioner</button>' +
        regs.map(function(r){
          return '<button type="button" class="act-region-chip" data-act-region="' + escHtml(r.region) + '">' +
            escHtml(r.region) + ' <span class="act-region-cnt">' + escHtml(r.count) + '</span></button>';
        }).join("");

      regBox.querySelectorAll("[data-act-region]").forEach(function(chip){
        chip.addEventListener("click", function(){
          activeRegion = chip.getAttribute("data-act-region") || "";
          regBox.querySelectorAll("[data-act-region]").forEach(function(c){
            c.classList.toggle("is-active", c === chip);
          });
          render();
        });
      });

      render();
    })
    .catch(function(){
      if (upd) upd.textContent = "Kunde inte hämta liveflödet just nu.";
      grid.innerHTML = '<div class="act-stat" style="grid-column:1/-1;">Skogsnotiser laddas just nu.</div>';
    });
})();
</script>

    <section id="familjen">
      <h2>Naturradar-familjen</h2>
      <div class="grid">
        <div class="card">
          <span class="pill pill-live">v1.0 lanseras först</span>
          <h3>Svampradar</h3>
          <p>55 svenska matsvampar, biotopkarta, offline-läge och säkerhetskontroller i fält.</p>
        </div>
        <div class="card">
          <span class="pill pill-soon">Kommer snart</span>
          <h3>Bärradar</h3>
          <p>Blåbär, lingon, hjortron och hallon på samma svenska GIS-plattform.</p>
        </div>
        <div class="card">
          <span class="pill pill-soon">Kommer snart</span>
          <h3>Blomradar &amp; Pollenradar</h3>
          <p>Vildblommor, blomningssäsong och lokala pollenbiotoper i hela Sverige.</p>
        </div>
        <div class="card">
          <span class="pill pill-soon">Kommer snart</span>
          <h3>Svenska Naturapoteket</h3>
          <p>Traditionella nyttoväxter och ätliga vilda örter med tydliga fältkännetecken.</p>
        </div>
      </div>
    </section>

    <section id="faq">
      <h2>Vanliga frågor</h2>
      <dl class="faq">
        <dt>Vad kostar Svampradar?</dt>
        <dd>Appen är gratis att ladda ned med 5 arter alltid upplåsta. Du kan köpa enskilda arter (39 kr), sällsynta arter (79 kr), korgpaket (129 kr), alla 55 arter permanent (399 kr) eller Årskort Pro (249 kr/år) med Live-säsong, offline-karta och Svenska Klassiker.</dd>
        <dt>Vilka öppna datakällor används?</dt>
        <dd>SLU Skogskarta, Naturvårdsverket (NMD), Sveriges geologiska undersökning (SGU), Skogsstyrelsen, SMHI, Artportalen samt OpenStreetMap/MapLibre (CC-BY).</dd>
        <dt>Säkerhet vid svampplockning</dt>
        <dd>Kartan visar lämplig biotop, inte en garanti för att en art är ätlig. Plocka och ät aldrig en svamp du inte är 100 % säker på. Vid misstänkt svampförgiftning, ring <strong>112</strong> och begär Giftinformationscentralen.</dd>
      </dl>
    </section>

    <footer>
      <div>© ${new Date().getUTCFullYear()} Naturradar • <a href="mailto:${email}">${email}</a></div>
      <div><a href="/privacy">Integritetspolicy</a> • <a href="/support">Support</a> • <a href="/llms.txt">llms.txt</a></div>
    </footer>
  </div>
</body>
</html>`;
}

const LLMS_TXT = `# Naturradar (naturradar.se)

> Svensk plattform för natur- och biotopkartor i iOS baserad på öppna svenska GIS- och väderdata.

## Produkter
- **Svampradar (iOS, v1.0):** Nationell svampkarta för 55 svenska matsvampar. Kombinerar Naturvårdsverkets Nationella Marktäckedata (NMD 10 m), SLU Skogskarta, SGU jordarter, Skogsstyrelsens avverkningsdata och SMHI-väder. Filtrerar bort kalhyggen, vatten, asfalt och bebyggelse.
- **Kommande systerappar på samma GIS-motor:** Bärradar, Blomradar, Pollenradar, Svenska Naturapoteket.

## Priser & modell (Svampradar)
- Gratis: 5 arter alltid gratis (blek taggsvamp, brunsopp, sandsopp, frostvaxskivling, stolt fjällskivling).
- Engångsköp: 39 kr (enskild art), 79 kr (sällsynt art), 129 kr (korg-/regionpaket), 399 kr (alla 55 arter permanent).
- Årskort Pro: 249 kr/år (Live-säsong med SMHI, krypterad 5x5 km offline-karta, Svenska Klassiker: kantarell, trattkantarell, karljohan, svart trumpetsvamp, mandelkremla).

## Integritet & säkerhet
- Inget konto, ingen inloggning, ingen annonsspårning. GPS-position sparas aldrig på servrar.
- Säkerhetsregel: Plocka aldrig en svamp du inte är 100 % säker på. Ring 112 (Giftinformationscentralen) vid misstänkt förgiftning.

## Länkar
- Startsida: ${CANONICAL_BASE}/
- Biotopguide kantarell: ${CANONICAL_BASE}/guider/kantarell
- Support: ${CANONICAL_BASE}/support
- Integritetspolicy: ${CANONICAL_BASE}/privacy
- Inbjudan: ${CANONICAL_BASE}/bjud-in
- Sitemap: ${CANONICAL_BASE}/sitemap.xml
`;

const SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${CANONICAL_BASE}/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>
  <url><loc>${CANONICAL_BASE}/guider/kantarell</loc><changefreq>monthly</changefreq><priority>0.85</priority></url>
  <url><loc>${CANONICAL_BASE}/bjud-in</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>${CANONICAL_BASE}/support</loc><changefreq>monthly</changefreq><priority>0.6</priority></url>
  <url><loc>${CANONICAL_BASE}/privacy</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
</urlset>
`;


function renderKantarellGuide(email: string): string {
  const guideLd = JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        "@id": `${CANONICAL_BASE}/guider/kantarell#article`,
        headline: "Var växer kantareller i Sverige? Biotop, väder och karta",
        inLanguage: "sv-SE",
        url: `${CANONICAL_BASE}/guider/kantarell`,
        author: { "@id": `${CANONICAL_BASE}/#org` },
        publisher: { "@id": `${CANONICAL_BASE}/#org` },
        about: { "@type": "Thing", name: "Cantharellus cibarius (Kantarell)" },
      },
      {
        "@type": "FAQPage",
        mainEntity: [
          {
            "@type": "Question",
            name: "Vilken skogstyp ger bäst kantarellbiotop i Sverige?",
            acceptedAnswer: {
              "@type": "Answer",
              text: "Äldre barr- och blandskog med björk eller gran på frisk, väldränerad morän eller sandig jord med mossa och gläntor är klassisk kantarellbiotop. Unga kalhyggen (NMD 118/128), vattenkanter, asfalterade vägar och tät bebyggelse filtreras bort i Svampradar.",
            },
          },
          {
            "@type": "Question",
            name: "Hur påverkar regn och temperatur kantarellsäsongen?",
            acceptedAnswer: {
              "@type": "Answer",
              text: "Kantareller gynnas av mild sommar- och sensommarvärme kombinerat med återkommande nederbörd. I Svampradar vägs grundbiotopen (Habitat-läge) ihop med SMHI-data i Live-säsong.",
            },
          },
        ],
      },
    ],
  });

  return `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Var växer kantareller i Sverige? Biotop, mossa &amp; karta – Svampradar</title>
  <meta name="description" content="Lär dig var kantareller växer i Sverige: biotop i barr- och blandskog, mossa, morän och sandjord, säsong och hur Svampradar kombinerar NMD, SLU, SGU och SMHI.">
  <link rel="canonical" href="${CANONICAL_BASE}/guider/kantarell">
  <meta property="og:type" content="article">
  <meta property="og:locale" content="sv_SE">
  <meta property="og:title" content="Var växer kantareller i Sverige? – Svampradar">
  <meta property="og:description" content="Biotopguide för kantarell i svensk skog: skogsålder, trädslag, jordart och vädersignaler.">
  <meta property="og:url" content="${CANONICAL_BASE}/guider/kantarell">
  <script type="application/ld+json">${guideLd}</script>
  <style>
    :root{--bg:#0f1912;--card:#17251c;--border:rgba(217,164,65,.32);--gold:#f3c46b;--text:#f5efe0;--muted:#c7d3c5}
    *{box-sizing:border-box}
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",sans-serif;background:var(--bg);color:var(--text);line-height:1.65}
    a{color:var(--gold);text-decoration:none}
    a:hover{text-decoration:underline}
    .wrap{max-width:860px;margin:0 auto;padding:24px 18px 64px}
    nav{display:flex;justify-content:space-between;align-items:center;padding:8px 0 24px;border-bottom:1px solid rgba(255,255,255,.08)}
    .brand{font-weight:700;font-size:19px;letter-spacing:.4px;color:var(--gold)}
    .nav-links{display:flex;gap:16px;font-size:14px;flex-wrap:wrap}
    h1{margin:28px 0 12px;font-size:clamp(28px,4.5vw,40px);line-height:1.18}
    .lead{font-size:17px;color:var(--muted);margin:0 0 24px}
    h2{margin:32px 0 10px;font-size:22px;color:var(--gold)}
    p,li{color:var(--muted);font-size:15px}
    ul{padding-left:20px}
    .box{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px;margin:20px 0}
    .warn{border-color:rgba(243,196,107,.55)}
    .cta{display:inline-block;margin-top:8px;padding:11px 18px;border-radius:12px;background:var(--gold);color:#141f17;font-weight:700}
    footer{margin-top:48px;padding-top:20px;border-top:1px solid rgba(255,255,255,.08);font-size:13px;color:var(--muted);display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px}
  </style>
</head>
<body>
  <div class="wrap">
    <nav>
      <a class="brand" href="/">NATURRADAR</a>
      <div class="nav-links">
        <a href="/">Startsida</a>
        <a href="/guider/kantarell">Kantarellguide</a>
        <a href="/bjud-in">Bjud in</a>
        <a href="/support">Support</a>
        <a href="/privacy">Integritet</a>
      </div>
    </nav>

    <article>
      <h1>Var växer kantareller i Sverige?</h1>
      <p class="lead">Kantareller (<em>Cantharellus cibarius</em>) trivs i ljusa, friska och väldränerade skogsmiljöer snarare än i mörka, sumpiga eller nyavverkade marker. Här är de viktigaste biotop- och vädersignalerna som styr var du hittar dem.</p>

      <h2>1. Trädslag och skogsstruktur</h2>
      <ul>
        <li><strong>Björk, gran och tall i blandskog:</strong> Kantareller bildar mykorrhiza med träd och hittas ofta i övergången mellan äldre barrskog och inslag av björk, längs stigar, skogsbryn och gläntor.</li>
        <li><strong>Skogsålder och markskikt:</strong> Medelålders till äldre skog med mossklädd mark eller barr- och lövförna ger stabilare fukt och mikroklimat än nyligen kalavverkad mark.</li>
        <li><strong>Vad som filtreras bort:</strong> Kalhyggen (NMD-klasserna för hygge samt utförda avverkningar), öppet vatten, asfalterade vägar och bebyggelse räknas bort som olämpliga/otillgängliga zoner.</li>
      </ul>

      <h2>2. Jordart och fuktbalans</h2>
      <p>Väldränerad morän och frisk sandig jord håller fukt utan att vattensjukt vatten stryper syretillförseln. Efter regn i varmare perioder (vanligen från midsommar och in på hösten, beroende på landsända) ökar chansen för fruktkroppar markant.</p>

      <div class="box">
        <strong>Så använder Svampradar biotop- och väderdata:</strong>
        <p style="margin:6px 0 0">Svampradar väger samman marktäcke (NMD), skogsdata (SLU), jordarter (SGU), avverkningsdata (Skogsstyrelsen) och SMHI-väder. I appen ingår kantarell i <em>Svenska Klassiker</em> (med Årskort Pro) eller i paketet <em>Blandad korg #8</em>.</p>
        <a class="cta" href="/bjud-in">Öppna Svampradar</a>
      </div>

      <h2>3. Kännetecken och säkerhet</h2>
      <p>Äkta kantarell har guldgul färg, åsar (inte tunna, tättsittande skivor som hos falsk kantarell) som löper ned en bit på foten samt en mild, fruktig doft. Vitt fruktkött som inte rodnar eller blånar vid snitt är ett annat typiskt drag.</p>

      <div class="box warn">
        <strong>Säkerhetsregel:</strong>
        <p style="margin:6px 0 0">Plocka och ät aldrig någon svamp du inte är 100 % säker på. Vid misstänkt svampförgiftning, ring <strong>112</strong> och begär Giftinformationscentralen.</p>
      </div>
    </article>

    <footer>
      <div>© ${new Date().getUTCFullYear()} Naturradar • <a href="mailto:${email}">${email}</a></div>
      <div><a href="/">Startsida</a> • <a href="/privacy">Integritetspolicy</a> • <a href="/support">Support</a> • <a href="/llms.txt">llms.txt</a></div>
    </footer>
  </div>
</body>
</html>`;
}

export function handlePortalPages(req: Request, p: string, env: Env): Response | null {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const email = (env as { SUPPORT_EMAIL?: string }).SUPPORT_EMAIL || "support@naturradar.se";
  if (p === "/" || p === "") {
    return new Response(renderHome(email), {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "Link": '</.well-known/api-catalog>; rel="api-catalog"',
      },
    });
  }
  if (p === "/svampradar" || p === "/svampradar/") {
    return Response.redirect(`${CANONICAL_BASE}/`, 301);
  }
  if (p === "/sitemap.xml") {
    return new Response(SITEMAP_XML, {
      headers: { ...SECURITY_HEADERS, "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  }
  if (p === "/guider/kantarell" || p === "/guider/kantarell/") {
    return new Response(renderKantarellGuide(email), {
      headers: { ...SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  }
  if (p === "/llms.txt") {
    return new Response(LLMS_TXT, {
      headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  }
  return null;
}
