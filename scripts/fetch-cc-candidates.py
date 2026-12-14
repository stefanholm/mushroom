#!/usr/bin/env python3
"""
Hämtar licens- och länkverifierade CC0 / CC BY / CC BY-SA-foton för Svampradars arter
från iNaturalist (Sverige/Norden/fallback), GBIF (SE/NO) och Wikimedia Commons,
och bygger en lokal QA-kontaktkarta (site/qa_photos.html) som slår ihop valen med
site/data/photos_manifest.json.
"""
import argparse, concurrent.futures, json, os, re, sys, time, urllib.parse, urllib.request

SPECIES_JSON = "/Users/stefanh/Projects/mushroom/site/dist/data/species.json"
MANIFEST_PATH = "/Users/stefanh/Projects/mushroom/site/data/photos_manifest.json"
OUT_CANDIDATES = "/Users/stefanh/Projects/mushroom/site/data/cc_candidates.json"
OUT_QA_HTML = "/Users/stefanh/Projects/mushroom/site/qa_photos.html"

TOP12_SLUGS = [
    "kantarell", "trattkantarell", "karljohan", "blek-taggsvamp",
    "svart-trumpetsvamp", "brunsopp", "sandsopp", "frostvaxing",
    "stolt-fjallskivling", "finluden-stensopp", "rodbrun-stensopp", "goliatmusseron",
]

PRIORITY_NEXT_SLUGS = [
    "mandelkremla", "ostronmussling", "vinterskivling", "judasora",
    "rodgul-trumpetsvamp", "rodgul-taggsvamp", "bjorksopp", "tegelsopp",
    "aspsopp", "smorsopp", "granblodriska", "tallblodriska",
    "farticka", "blomkalssvamp", "toppmurkla",
]

ALLOWED_LICENSES = {
    "cc0": ("CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/", 3),
    "cc-by": ("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/", 2),
    "cc-by-sa": ("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/", 1),
}

HEADERS = {"User-Agent": "Naturradar-CC-Fetcher/1.1 (https://naturradar.se; support@naturradar.se)"}


def get_json(url: str, timeout: int = 18):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def normalize_license(raw: str):
    if not raw:
        return None
    s = raw.strip().lower().replace("_", "-")
    if "nc" in s or "nd" in s or "all-rights" in s or "copyright" in s:
        return None
    if "cc0" in s or "zero" in s or "publicdomain" in s or s == "pd":
        return ALLOWED_LICENSES["cc0"]
    if "by-sa" in s:
        return ALLOWED_LICENSES["cc-by-sa"]
    if "cc-by" in s or "by/4" in s or "by/3" in s or "by/2" in s or s == "by":
        return ALLOWED_LICENSES["cc-by"]
    return None


def url_is_alive(url: str, timeout: int = 5) -> bool:
    for method, extra_headers in (("HEAD", {}), ("GET", {"Range": "bytes=0-64"})):
        try:
            hdrs = dict(HEADERS)
            hdrs.update(extra_headers)
            req = urllib.request.Request(url, headers=hdrs, method=method)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                ctype = (resp.headers.get("Content-Type") or "").lower()
                if resp.status in (200, 206) and ctype.startswith("image/"):
                    return True
                if method == "HEAD" and resp.status in (403, 405):
                    continue
                return False
        except Exception:
            if method == "HEAD":
                continue
            return False
    return False


def filter_alive(cands, max_keep: int = 12):
    if not cands:
        return []
    check_pool = cands[:24]
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        alive_flags = list(ex.map(lambda c: url_is_alive(c["thumbUrl"]), check_pool))
    kept = [c for c, ok in zip(check_pool, alive_flags) if ok]
    return kept[:max_keep]


def fetch_inat(scientific: str, place_ids: str, geo_label: str, geo_score: int, limit: int = 15):
    q = {
        "taxon_name": scientific,
        "quality_grade": "research",
        "photos": "true",
        "photo_license": "cc0,cc-by,cc-by-sa",
        "per_page": str(limit),
        "order_by": "votes",
    }
    if place_ids:
        q["place_id"] = place_ids
    url = f"https://api.inaturalist.org/v1/observations?{urllib.parse.urlencode(q)}"
    out = []
    try:
        data = get_json(url)
    except Exception as e:
        print(f"  [iNat {geo_label}] fel för {scientific}: {e}", file=sys.stderr)
        return out
    for obs in data.get("results", []):
        user = obs.get("user") or {}
        author = user.get("name") or user.get("login") or "Okänd fotograf"
        obs_url = obs.get("uri") or f"https://www.inaturalist.org/observations/{obs.get('id')}"
        place = obs.get("place_guess") or geo_label
        for idx, ph in enumerate(obs.get("photos", [])[:3]):
            lic = normalize_license(ph.get("license_code"))
            if not lic:
                continue
            dims = ph.get("original_dimensions") or {}
            w, h = int(dims.get("width") or 0), int(dims.get("height") or 0)
            if w and w < 800:
                continue
            thumb = (ph.get("url") or "").replace("square.", "medium.")
            large = (ph.get("url") or "").replace("square.", "large.")
            if not large:
                continue
            out.append({
                "id": f"inat-{obs.get('id')}-{ph.get('id')}",
                "source": f"iNaturalist ({geo_label})",
                "sourceUrl": obs_url,
                "thumbUrl": thumb,
                "downloadUrl": large,
                "author": author,
                "place": place,
                "licenseName": lic[0],
                "licenseUrl": lic[1],
                "width": w,
                "height": h,
                "rank": geo_score * 10 + lic[2] * 3 + 2 + (1 if w >= h else 0) + (1 if idx == 0 else 0),
            })
    return out


def fetch_gbif(scientific: str, country: str, geo_label: str, geo_score: int, limit: int = 10):
    out = []
    for lic_param in ("CC0_1_0", "CC_BY_4_0"):
        params = urllib.parse.urlencode({
            "scientificName": scientific,
            "country": country,
            "mediaType": "StillImage",
            "license": lic_param,
            "limit": str(limit),
        })
        url = f"https://api.gbif.org/v1/occurrence/search?{params}"
        try:
            data = get_json(url)
        except Exception as e:
            print(f"  [GBIF {country}] fel för {scientific}: {e}", file=sys.stderr)
            continue
        for rec in data.get("results", []):
            key = rec.get("key")
            rec_url = f"https://www.gbif.org/occurrence/{key}"
            place = ", ".join(filter(None, [rec.get("stateProvince"), rec.get("municipality"), geo_label]))
            rec_lic = normalize_license(rec.get("license"))
            for m_idx, med in enumerate(rec.get("media", [])[:2]):
                img_url = med.get("identifier") or ""
                if not img_url.startswith("http"):
                    continue
                lic = normalize_license(med.get("license")) or rec_lic
                if not lic:
                    continue
                author = med.get("creator") or rec.get("recordedBy") or med.get("rightsHolder") or "Okänd fotograf"
                out.append({
                    "id": f"gbif-{key}-{m_idx}",
                    "source": f"GBIF / Artportalen ({geo_label})",
                    "sourceUrl": rec_url,
                    "thumbUrl": img_url,
                    "downloadUrl": img_url,
                    "author": author,
                    "place": place,
                    "licenseName": lic[0],
                    "licenseUrl": lic[1],
                    "width": 0,
                    "height": 0,
                    "rank": geo_score * 10 + lic[2] * 3,
                })
    return out


def fetch_wikimedia(scientific: str, limit: int = 12):
    params = urllib.parse.urlencode({
        "action": "query",
        "generator": "search",
        "gsrsearch": f'"{scientific}" filetype:bitmap',
        "gsrnamespace": "6",
        "gsrlimit": str(limit),
        "prop": "imageinfo",
        "iiprop": "url|extmetadata|size|mime",
        "iiurlwidth": "640",
        "format": "json",
    })
    url = f"https://commons.wikimedia.org/w/api.php?{params}"
    out = []
    try:
        data = get_json(url)
    except Exception as e:
        print(f"  [Wikimedia] fel för {scientific}: {e}", file=sys.stderr)
        return out
    pages = (data.get("query") or {}).get("pages") or {}
    for pid, page in pages.items():
        infos = page.get("imageinfo") or []
        if not infos:
            continue
        info = infos[0]
        if info.get("mime") not in ("image/jpeg", "image/webp"):
            continue
        w, h = int(info.get("width") or 0), int(info.get("height") or 0)
        if w < 800:
            continue
        meta = info.get("extmetadata") or {}
        lic_short = (meta.get("LicenseShortName") or {}).get("value", "")
        lic_url = (meta.get("LicenseUrl") or {}).get("value", "")
        lic = normalize_license(lic_short) or normalize_license(lic_url)
        if not lic:
            continue
        artist_raw = (meta.get("Artist") or {}).get("value", "Okänd fotograf")
        author = re.sub(r"<[^>]+>", "", artist_raw).strip()
        author = re.sub(r"\s+", " ", author)[:80]
        out.append({
            "id": f"wm-{pid}",
            "source": "Wikimedia Commons",
            "sourceUrl": info.get("descriptionurl") or "",
            "thumbUrl": info.get("thumburl") or info.get("url"),
            "downloadUrl": info.get("url"),
            "author": author,
            "place": "Wikimedia Commons",
            "licenseName": lic[0],
            "licenseUrl": lic[1],
            "width": w,
            "height": h,
            "rank": 15 + lic[2] * 3 + (1 if w >= h else 0),
        })
    return out


def dedupe_sorted(cands, skip_urls=None):
    skip_urls = skip_urls or set()
    seen = set(skip_urls)
    uniq = []
    for c in sorted(cands, key=lambda x: (-x["rank"], x["id"])):
        if c["downloadUrl"] in seen:
            continue
        seen.add(c["downloadUrl"])
        uniq.append(c)
    return uniq


def collect_for_species(sp, existing_urls=None, max_keep: int = 12):
    sci = sp["scientific"]
    existing_urls = existing_urls or set()

    # 1. Sverige först (iNaturalist SE + GBIF SE)
    raw = []
    raw.extend(fetch_inat(sci, "7516", "Sverige", 4, limit=14))
    raw.extend(fetch_gbif(sci, "SE", "Sverige", 4, limit=10))
    alive = filter_alive(dedupe_sorted(raw, existing_urls), max_keep=max_keep)

    # 2. Fyll på med Norden (NO/FI) + Wikimedia om färre än max_keep fungerande bilder
    if len(alive) < max_keep:
        extra = []
        extra.extend(fetch_inat(sci, "7018,7020", "Norden", 3, limit=12))
        extra.extend(fetch_gbif(sci, "NO", "Norge", 3, limit=6))
        extra.extend(fetch_wikimedia(sci, limit=12))
        already = existing_urls | {c["downloadUrl"] for c in alive}
        alive.extend(filter_alive(dedupe_sorted(extra, already), max_keep=max_keep - len(alive)))

    # 3. Europa/internationell iNaturalist-fallback om fortfarande färre än 8 fungerande
    if len(alive) < 8:
        glob = fetch_inat(sci, "", "Internationell", 2, limit=15)
        already = existing_urls | {c["downloadUrl"] for c in alive}
        alive.extend(filter_alive(dedupe_sorted(glob, already), max_keep=max_keep - len(alive)))

    return alive[:max_keep]


def render_qa_html(results, existing_species=None):
    existing_species = existing_species or {}
    payload_json = json.dumps(results, ensure_ascii=False).replace("</", "<\\/")
    existing_json = json.dumps(existing_species, ensure_ascii=False).replace("</", "<\\/")
    existing_count = len(existing_species)
    doc = f"""<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<title>Svampradar – CC-foto QA ({len(results)} arter)</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, sans-serif; background:#121614; color:#edf2ee; margin:0; padding:24px; }}
  header {{ position:sticky; top:0; z-index:20; background:#18201b; border:1px solid #2b3a31; border-radius:12px; padding:14px 18px; display:flex; flex-wrap:wrap; gap:12px; align-items:center; justify-content:space-between; margin-bottom:24px; }}
  button {{ background:#e6b85c; color:#121614; border:0; border-radius:8px; padding:10px 16px; font-weight:700; cursor:pointer; }}
  .sp-sec {{ background:#18201b; border:1px solid #28352d; border-radius:14px; padding:18px; margin-bottom:24px; }}
  .sp-meta {{ color:#9eb0a4; font-size:0.9rem; margin:4px 0 14px; }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fill, minmax(250px, 1fr)); gap:14px; }}
  .card {{ background:#101512; border:2px solid #25312a; border-radius:10px; overflow:hidden; display:flex; flex-direction:column; }}
  .card.selected {{ border-color:#e6b85c; box-shadow:0 0 0 2px rgba(230,184,92,0.35); }}
  .card img {{ width:100%; height:180px; object-fit:cover; background:#090c0a; cursor:pointer; }}
  .cbody {{ padding:10px; font-size:0.82rem; display:grid; gap:6px; }}
  .badges {{ display:flex; flex-wrap:wrap; gap:6px; }}
  .badge {{ background:#223028; color:#cfe3d5; padding:2px 7px; border-radius:99px; font-size:0.74rem; }}
  .badge.cc0 {{ background:#1f4d35; color:#b6f5cf; }}
  .badge.sa {{ background:#4a3b18; color:#f7da96; }}
  .badge.saved {{ background:#3b5228; color:#e7f7c8; font-weight:700; }}
  select, input[type=text] {{ width:100%; box-sizing:border-box; background:#18201b; color:#edf2ee; border:1px solid #32443a; border-radius:6px; padding:6px; font-size:0.8rem; }}
  a {{ color:#8fd1a8; }}
</style>
</head>
<body>
<header>
  <div>
    <strong>Svampradar CC-foto QA</strong> · Länkverifierade CC0 / CC BY / CC BY-SA-foton (välj 2–4 per art)
    <div id="counter" style="font-size:0.85rem;color:#9eb0a4;margin-top:2px;">Laddar...</div>
  </div>
  <button id="exportBtn" type="button">Exportera photos_manifest.json</button>
</header>
<div id="app"></div>
<script>
const DATA = {payload_json};
const EXISTING = {existing_json};
const EXISTING_COUNT = {existing_count};
const state = {{}};
const app = document.getElementById('app');

function updateCounter() {{
  let imgs = 0, sps = 0;
  for (const [slug, arr] of Object.entries(state)) {{
    if (arr.length) {{ sps++; imgs += arr.length; }}
  }}
  const keepTxt = EXISTING_COUNT ? EXISTING_COUNT + ' arter i manifest sedan tidigare · ' : '';
  document.getElementById('counter').textContent = keepTxt + imgs + ' valda bilder på ' + sps + ' / ' + DATA.length + ' arter i denna batch';
}}

DATA.forEach(sp => {{
  const prev = Array.isArray(EXISTING[sp.id]) ? EXISTING[sp.id] : [];
  state[sp.id] = prev.map(x => Object.assign({{}}, x));
  const prevNote = prev.length ? ` <span style="color:#e6b85c;font-size:0.9rem;">(${{prev.length}} redan valda — klicka i fler för att fylla på)</span>` : '';
  const sec = document.createElement('section');
  sec.className = 'sp-sec';
  sec.innerHTML = `<h2 style="margin:0;">${{sp.title}} <span style="font-weight:400;font-style:italic;color:#9eb0a4;">(${{sp.scientific}})</span>${{prevNote}}</h2>
    <div class="sp-meta"><strong>Kännetecken att verifiera:</strong> ${{sp.safetyCheck}}</div>
    <div class="grid"></div>`;
  const grid = sec.querySelector('.grid');

  const allCards = [
    ...prev.map(x => Object.assign({{ _saved: true }}, x)),
    ...sp.candidates.map(x => Object.assign({{ _saved: false }}, x)),
  ];

  allCards.forEach(c => {{
    const card = document.createElement('div');
    card.className = 'card' + (c._saved ? ' selected' : '');
    const licCls = (c.licenseName || '').includes('CC0') ? 'cc0' : ((c.licenseName || '').includes('SA') ? 'sa' : '');
    const defAlt = c.alt || `${{sp.title}} (${{sp.scientific}}) i naturlig svensk biotop`;
    const roleVal = c.role || 'hero';
    card.innerHTML = `
      <img src="${{c.thumbUrl || c.downloadUrl}}" loading="lazy" alt="${{sp.title}}" onerror="this.closest('.card').style.opacity='0.3'">
      <div class="cbody">
        <div class="badges">
          ${{c._saved ? '<span class="badge saved">Redan sparad</span>' : ''}}
          <span class="badge ${{licCls}}">${{c.licenseName}}</span>
          <span class="badge">${{c.source}}</span>
        </div>
        <div><strong>Foto:</strong> ${{c.author}} · <a href="${{c.sourceUrl}}" target="_blank" rel="noopener">Källa</a></div>
        <div style="color:#9eb0a4;">${{c.place || ''}} ${{c.width ? '(' + c.width + '×' + c.height + ')' : ''}}</div>
        <select class="roleSel">
          <option value="hero" ${{roleVal === 'hero' ? 'selected' : ''}}>1. Helhet i biotop (Hero)</option>
          <option value="undersida" ${{roleVal === 'undersida' ? 'selected' : ''}}>2. Undersida &amp; fot (Kännetecken)</option>
          <option value="variation" ${{roleVal === 'variation' ? 'selected' : ''}}>3. Variation / snittyta</option>
          <option value="forvaxling" ${{roleVal === 'forvaxling' ? 'selected' : ''}}>4. Förväxlingskontrast</option>
        </select>
        <input type="text" class="altInp" value="${{defAlt.replace(/"/g, '&quot;')}}" placeholder="Beskriv kännetecknen i bilden (alt-text)">
      </div>`;

    const toggle = () => {{
      const idx = state[sp.id].findIndex(x => x.downloadUrl === c.downloadUrl);
      if (idx >= 0) {{
        state[sp.id].splice(idx, 1);
        card.classList.remove('selected');
      }} else {{
        const clean = Object.assign({{}}, c);
        delete clean._saved;
        clean.role = card.querySelector('.roleSel').value;
        clean.alt = card.querySelector('.altInp').value.trim();
        state[sp.id].push(clean);
        card.classList.add('selected');
      }}
      updateCounter();
    }};
    card.querySelector('img').addEventListener('click', toggle);
    card.querySelector('.roleSel').addEventListener('change', e => {{
      const item = state[sp.id].find(x => x.downloadUrl === c.downloadUrl);
      if (item) item.role = e.target.value;
    }});
    card.querySelector('.altInp').addEventListener('input', e => {{
      const item = state[sp.id].find(x => x.downloadUrl === c.downloadUrl);
      if (item) item.alt = e.target.value.trim();
    }});
    grid.appendChild(card);
  }});
  app.appendChild(sec);
}});
updateCounter();

document.getElementById('exportBtn').addEventListener('click', () => {{
  const merged = Object.assign({{}}, EXISTING);
  for (const [slug, arr] of Object.entries(state)) {{
    if (arr.length) merged[slug] = arr;
  }}
  const out = {{ generatedAt: new Date().toISOString().slice(0,10), species: merged }};
  const blob = new Blob([JSON.stringify(out, null, 2)], {{ type: 'application/json' }});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'photos_manifest.json';
  a.click();
}});
</script>
</body>
</html>"""
    open(OUT_QA_HTML, "w", encoding="utf-8").write(doc)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--top12", action="store_true", help="Hämta topp-12 arterna")
    ap.add_argument("--missing", action="store_true", help="Hämta arter som saknas eller har färre än --min-photos")
    ap.add_argument("--min-photos", type=int, default=1, help="Minsta antal foton per art för att räknas som klar (t.ex. 4)")
    ap.add_argument("--limit", type=int, default=0, help="Max antal arter i denna batch (0 = alla)")
    ap.add_argument("--all", action="store_true", help="Hämta alla 55 arter")
    ap.add_argument("--slugs", help="Kommaseparerade slugs")
    args = ap.parse_args()

    existing_species = {}
    if os.path.exists(MANIFEST_PATH):
        existing_species = json.load(open(MANIFEST_PATH, encoding="utf-8")).get("species") or {}

    species = json.load(open(SPECIES_JSON, encoding="utf-8"))
    if args.slugs:
        wanted = {s.strip() for s in args.slugs.split(",") if s.strip()}
        subset = [s for s in species if s["id"] in wanted]
    elif args.missing:
        prio = {slug: idx for idx, slug in enumerate(PRIORITY_NEXT_SLUGS)}
        subset = [s for s in species if len(existing_species.get(s["id"]) or []) < args.min_photos]
        # Sortera påbörjade (1-3 foton) först, sedan prioriterade, sedan alfabetiskt
        subset.sort(key=lambda s: (0 if existing_species.get(s["id"]) else 1, prio.get(s["id"], 999), s["title"]))
    elif args.all:
        subset = species
    else:
        wanted = set(TOP12_SLUGS)
        subset = sorted([s for s in species if s["id"] in wanted], key=lambda s: TOP12_SLUGS.index(s["id"]))

    if args.limit and args.limit > 0:
        subset = subset[:args.limit]

    print(f"I manifest sedan tidigare: {len(existing_species)} arter | Hämtar nu (länkverifierat): {len(subset)} arter")
    results = []
    for i, sp in enumerate(subset, 1):
        prev_urls = {x.get("downloadUrl") for x in (existing_species.get(sp["id"]) or []) if x.get("downloadUrl")}
        print(f"[{i}/{len(subset)}] Hämtar & länktestar för {sp['title']} ({sp['scientific']})...")
        cands = collect_for_species(sp, existing_urls=prev_urls)
        se_cnt = sum(1 for c in cands if "Sverige" in c["source"])
        print(f"   -> {len(cands)} fungerande CC-foton ({se_cnt} från Sverige)")
        results.append({
            "id": sp["id"],
            "title": sp["title"],
            "scientific": sp["scientific"],
            "safetyCheck": sp["safetyCheck"],
            "candidates": cands,
        })
        time.sleep(0.3)

    open(OUT_CANDIDATES, "w", encoding="utf-8").write(json.dumps(results, ensure_ascii=False, indent=2))
    render_qa_html(results, existing_species)
    print(f"\nKlart! Öppna kontaktkartan:\n  open {OUT_QA_HTML}")


if __name__ == "__main__":
    main()
