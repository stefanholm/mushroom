#!/usr/bin/env python3
"""
Hämtar licensverifierade CC0 / CC BY / CC BY-SA-foton för Svampradars arter
från iNaturalist (Sverige/Norden), GBIF (Artportalen SE/NO/FI) och Wikimedia Commons,
och bygger en interaktiv lokal QA-kontaktkarta (site/qa_photos.html) som exporterar
site/data/photos_manifest.json.
"""
import argparse, html, json, os, re, sys, time, urllib.parse, urllib.request

SPECIES_JSON = "/Users/stefanh/Projects/mushroom/site/dist/data/species.json"
OUT_CANDIDATES = "/Users/stefanh/Projects/mushroom/site/data/cc_candidates.json"
OUT_QA_HTML = "/Users/stefanh/Projects/mushroom/site/qa_photos.html"

TOP12_SLUGS = [
    "kantarell", "trattkantarell", "karljohan", "blek-taggsvamp",
    "svart-trumpetsvamp", "brunsopp", "sandsopp", "frostvaxing",
    "stolt-fjallskivling", "finluden-stensopp", "rodbrun-stensopp", "goliatmusseron",
]

ALLOWED_LICENSES = {
    "cc0": ("CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/", 3),
    "cc-by": ("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/", 2),
    "cc-by-sa": ("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/", 1),
}

HEADERS = {"User-Agent": "Naturradar-CC-Fetcher/1.0 (https://naturradar.se; support@naturradar.se)"}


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


def fetch_inat(scientific: str, place_ids: str, geo_label: str, geo_score: int, limit: int = 12):
    params = urllib.parse.urlencode({
        "taxon_name": scientific,
        "place_id": place_ids,
        "quality_grade": "research",
        "photos": "true",
        "photo_license": "cc0,cc-by,cc-by-sa",
        "per_page": str(limit),
        "order_by": "votes",
    })
    url = f"https://api.inaturalist.org/v1/observations?{params}"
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
                "rank": geo_score * 10 + lic[2] * 3 + (1 if w >= h else 0) + (1 if idx == 0 else 0),
            })
    return out


def fetch_gbif(scientific: str, country: str, geo_label: str, geo_score: int, limit: int = 12):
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


def fetch_wikimedia(scientific: str, limit: int = 8):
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
            "rank": 10 + lic[2] * 3 + (1 if w >= h else 0),
        })
    return out


def collect_for_species(sp, max_keep: int = 10):
    sci = sp["scientific"]
    cands = []
    # 1. Sverige först (iNaturalist SE + GBIF SE)
    cands.extend(fetch_inat(sci, "7516", "Sverige", 4, limit=12))
    cands.extend(fetch_gbif(sci, "SE", "Sverige", 4, limit=10))
    # 2. Fyll på med Norden (NO/FI) om färre än 8 svenska kandidater
    if len(cands) < 8:
        cands.extend(fetch_inat(sci, "7018,7020", "Norden", 3, limit=10))
        cands.extend(fetch_gbif(sci, "NO", "Norge", 3, limit=6))
    # 3. Komplettera med Wikimedia Commons (bra för rariteter & detaljbilder)
    if len(cands) < max_keep:
        cands.extend(fetch_wikimedia(sci, limit=8))

    seen = set()
    uniq = []
    for c in sorted(cands, key=lambda x: (-x["rank"], x["id"])):
        if c["downloadUrl"] in seen:
            continue
        seen.add(c["downloadUrl"])
        uniq.append(c)
    return uniq[:max_keep]


def render_qa_html(results):
    payload_json = json.dumps(results, ensure_ascii=False)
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
  select, input[type=text] {{ width:100%; box-sizing:border-box; background:#18201b; color:#edf2ee; border:1px solid #32443a; border-radius:6px; padding:6px; font-size:0.8rem; }}
  a {{ color:#8fd1a8; }}
</style>
</head>
<body>
<header>
  <div>
    <strong>Svampradar CC-foto QA</strong> · Klicka på 2–4 godkända bilder per art (endast CC0 / CC BY / CC BY-SA)
    <div id="counter" style="font-size:0.85rem;color:#9eb0a4;margin-top:2px;">0 valda bilder</div>
  </div>
  <button id="exportBtn" type="button">Exportera photos_manifest.json</button>
</header>
<div id="app"></div>
<script>
const DATA = {payload_json};
const state = {{}};
const app = document.getElementById('app');

function updateCounter() {{
  let imgs = 0, sps = 0;
  for (const [slug, arr] of Object.entries(state)) {{
    if (arr.length) {{ sps++; imgs += arr.length; }}
  }}
  document.getElementById('counter').textContent = imgs + ' valda bilder fördelade på ' + sps + ' / ' + DATA.length + ' arter';
}}

DATA.forEach(sp => {{
  state[sp.id] = [];
  const sec = document.createElement('section');
  sec.className = 'sp-sec';
  sec.innerHTML = `<h2 style="margin:0;">${{sp.title}} <span style="font-weight:400;font-style:italic;color:#9eb0a4;">(${{sp.scientific}})</span></h2>
    <div class="sp-meta"><strong>Kännetecken att verifiera:</strong> ${{sp.safetyCheck}}</div>
    <div class="grid"></div>`;
  const grid = sec.querySelector('.grid');

  sp.candidates.forEach(c => {{
    const card = document.createElement('div');
    card.className = 'card';
    const licCls = c.licenseName.includes('CC0') ? 'cc0' : (c.licenseName.includes('SA') ? 'sa' : '');
    const defAlt = `${{sp.title}} (${{sp.scientific}}) i naturlig svensk biotop`;
    card.innerHTML = `
      <img src="${{c.thumbUrl}}" loading="lazy" alt="${{sp.title}}">
      <div class="cbody">
        <div class="badges">
          <span class="badge ${{licCls}}">${{c.licenseName}}</span>
          <span class="badge">${{c.source}}</span>
        </div>
        <div><strong>Foto:</strong> ${{c.author}} · <a href="${{c.sourceUrl}}" target="_blank" rel="noopener">Källa</a></div>
        <div style="color:#9eb0a4;">${{c.place}} ${{c.width ? '(' + c.width + '×' + c.height + ')' : ''}}</div>
        <select class="roleSel">
          <option value="hero">1. Helhet i biotop (Hero)</option>
          <option value="undersida">2. Undersida &amp; fot (Kännetecken)</option>
          <option value="variation">3. Variation / snittyta</option>
          <option value="forvaxling">4. Förväxlingskontrast</option>
        </select>
        <input type="text" class="altInp" value="${{defAlt.replace(/"/g, '&quot;')}}" placeholder="Beskriv kännetecknen i bilden (alt-text)">
      </div>`;

    const toggle = () => {{
      const idx = state[sp.id].findIndex(x => x.id === c.id);
      if (idx >= 0) {{
        state[sp.id].splice(idx, 1);
        card.classList.remove('selected');
      }} else {{
        state[sp.id].push({{
          ...c,
          role: card.querySelector('.roleSel').value,
          alt: card.querySelector('.altInp').value.trim(),
        }});
        card.classList.add('selected');
      }}
      updateCounter();
    }};
    card.querySelector('img').addEventListener('click', toggle);
    card.querySelector('.roleSel').addEventListener('change', e => {{
      const item = state[sp.id].find(x => x.id === c.id);
      if (item) item.role = e.target.value;
    }});
    card.querySelector('.altInp').addEventListener('input', e => {{
      const item = state[sp.id].find(x => x.id === c.id);
      if (item) item.alt = e.target.value.trim();
    }});
    grid.appendChild(card);
  }});
  app.appendChild(sec);
}});

document.getElementById('exportBtn').addEventListener('click', () => {{
  const out = {{ generatedAt: new Date().toISOString().slice(0,10), species: {{}} }};
  for (const [slug, arr] of Object.entries(state)) {{
    if (arr.length) out.species[slug] = arr;
  }}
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
    ap.add_argument("--all", action="store_true", help="Hämta alla 55 arter")
    ap.add_argument("--slugs", help="Kommaseparerade slugs")
    args = ap.parse_args()

    species = json.load(open(SPECIES_JSON, encoding="utf-8"))
    if args.slugs:
        wanted = {s.strip() for s in args.slugs.split(",") if s.strip()}
        subset = [s for s in species if s["id"] in wanted]
    elif args.all:
        subset = species
    else:
        wanted = set(TOP12_SLUGS)
        subset = sorted([s for s in species if s["id"] in wanted], key=lambda s: TOP12_SLUGS.index(s["id"]))

    results = []
    for i, sp in enumerate(subset, 1):
        print(f"[{i}/{len(subset)}] Hämtar CC-kandidater för {sp['title']} ({sp['scientific']})...")
        cands = collect_for_species(sp)
        print(f"   -> {len(cands)} godkända CC-kandidater ({sum(1 for c in cands if 'Sverige' in c['source'])} från Sverige)")
        results.append({
            "id": sp["id"],
            "title": sp["title"],
            "scientific": sp["scientific"],
            "safetyCheck": sp["safetyCheck"],
            "candidates": cands,
        })
        time.sleep(0.4)

    open(OUT_CANDIDATES, "w", encoding="utf-8").write(json.dumps(results, ensure_ascii=False, indent=2))
    render_qa_html(results)
    print(f"\nKlart! Öppna kontaktkartan i webbläsaren:\n  open {OUT_QA_HTML}")
    print("Spara sedan exporterad fil som: /Users/stefanh/Projects/mushroom/site/data/photos_manifest.json")


if __name__ == "__main__":
    main()
