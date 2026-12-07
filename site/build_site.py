#!/usr/bin/env python3
"""Statisk sajtgenerator v2 för naturradar.se (Cloudflare Pages).
Läser artkatalogen direkt ur Svampradars MushroomCatalog.swift, optimerar alla
art-PNG:er och eventuella backdrops/skärmdumpar till WebP via cwebp/magick."""

import datetime
import glob
import hashlib
import html
import json
import os
import re
import shutil
import subprocess

CATALOG_PATH = "/Users/stefanh/Documents/Svampradar/Svampradar/Models/MushroomCatalog.swift"
ICONS_SRC_DIR = "/Users/stefanh/Projects/mushroom/public/icons"
XCASSETS_DIR = "/Users/stefanh/Documents/Svampradar/Svampradar/Assets.xcassets"
SITE_DIR = "/Users/stefanh/Projects/mushroom/site"
ASSETS_DIR = os.path.join(SITE_DIR, "assets")
BACKDROPS_SRC_DIR = os.path.join(ASSETS_DIR, "backdrops")
SCREENS_SRC_DIR = os.path.join(ASSETS_DIR, "screens")
DIST_DIR = os.path.join(SITE_DIR, "dist")

# ==============================================================================
# KONFIGURATION — fyll i APP_STORE_URL, APP_STORE_ID och APPLE_TEAM_ID när appen
# är skapad i App Store Connect.
# ==============================================================================
DOMAIN = "https://naturradar.se"
APP_STORE_URL = "https://apps.apple.com/se/app/svampradar/id6843344740"
APP_STORE_ID = "6843344740"
APPLE_TEAM_ID = "FGZXHC8L2N"  # TODO: uppdatera om ditt betalda Developer Team har annat ID
SUPPORT_EMAIL = "support@naturradar.se"
INDEXNOW_KEY = hashlib.sha256(b"naturradar.se-indexnow-v1").hexdigest()[:32]

FREE_SPECIES = {
    "blek-taggsvamp",
    "brunsopp",
    "sandsopp",
    "frostvaxing",
    "stolt-fjallskivling",
}
KLASSIKER_SPECIES = {
    "kantarell",
    "trattkantarell",
    "karljohan",
    "svart-trumpetsvamp",
    "mandelkremla",
}
RARITY_SPECIES = {"goliatmusseron", "jattemusseron"}

ICON_ALIASES = {
    "brodticka": ["brodticka", "farsticka", "farticka"],
    "jattemusseron": ["jattemusseron", "goliatmusseron"],
    "goliatmusseron": ["goliatmusseron", "jattemusseron"],
}

REGION_LABELS = {
    "south": "Södra Sverige",
    "southCentral": "Syd–Mellansverige",
    "calcareous": "Kalkmark",
    "northCentral": "Norr–Mellansverige",
    "subalpine": "Fjäll & hela landet",
    "nationwide": "Hela Sverige",
}

SAFETY_LABELS = {
    "beginner": ("Nybörjarsäker", "safe"),
    "intermediate": ("Säker med kännetecken", "mid"),
    "expertCheck": ("Expert – kontrollista", "warn"),
    "conservation": ("Sällsynt / Naturvård", "rare"),
    "expertVU": ("Expert + Rödlistad (VU)", "rare"),
}

MONTHS_SV = ["", "Jan", "Feb", "Mar", "Apr", "Maj", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dec"]
MONTHS_FULL_SV = ["", "januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"]

FAMILY_APPS = [
    {
        "slug": "svamp",
        "name": "Svampradar",
        "tab": "Svamp",
        "status": "live",
        "accent": "#C8922A",
        "accent_soft": "#F4E7CC",
        "tagline": "Hitta svamp – direkt i skogen",
        "desc": "Förutsäger var svenska svamparter trivs utifrån SLU, NMD, SGU, Skogsstyrelsen och SMHI.",
    },
    {
        "slug": "bar",
        "name": "Bärradar",
        "tab": "Bär",
        "status": "soon",
        "accent": "#4F7AC2",
        "accent_soft": "#DDE7F5",
        "tagline": "Blåbär, lingon, hjortron och smultron i rätt marktyp",
        "desc": "Samma svenska geodata-motor för skogens bär – från blöt myrmark för hjortron till gammal tallhed för lingon och blåbär.",
    },
    {
        "slug": "blommor",
        "name": "Blomradar",
        "tab": "Blommor",
        "status": "soon",
        "accent": "#C96580",
        "accent_soft": "#F5DFE5",
        "tagline": "Vilda svenska blommor, orkidéer och vårtecken",
        "desc": "Följ blomningen genom hela Sverige med jordarter, kalkmark och växtsäsongens graddagar (GDD).",
    },
    {
        "slug": "pollen",
        "name": "Pollenradar",
        "tab": "Pollen",
        "status": "soon",
        "accent": "#D49B38",
        "accent_soft": "#F6E9D2",
        "tagline": "Lokala pollenrisker utifrån verklig trädtäthet",
        "desc": "Kombinerar björk-, al-, hassel- och gräsvolym från SLU Skogskarta med vind, nederbörd och temperatur.",
    },
    {
        "slug": "naturapoteket",
        "name": "Svenska Naturapoteket",
        "tab": "Naturapoteket",
        "status": "soon",
        "accent": "#3C8D64",
        "accent_soft": "#DCF0E6",
        "tagline": "Vilda örter, ätliga växter och nordisk flora",
        "desc": "Hitta och lär känna vilda svenska nytto- och kryddväxter i rätt biotop med tydliga förväxlingsvarningar.",
    },
]


def esc(s: str) -> str:
    return html.escape(str(s), quote=True)


def run_quiet(cmd):
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)


def find_source_icon(slug: str):
    candidates = ICON_ALIASES.get(slug, [slug])
    # 1. Alltid appens riktiga illustrationer i Assets.xcassets först (rekursivt, högsta upplösning)
    for cand in candidates:
        for folder in (f"pin-{cand}.imageset", f"{cand}.imageset"):
            hits = glob.glob(os.path.join(XCASSETS_DIR, "**", folder, "*.png"), recursive=True)
            if hits:
                return max(hits, key=os.path.getsize)
    # 2. Fallback till public/icons endast om arten saknas i Assets.xcassets
    for cand in candidates:
        p = os.path.join(ICONS_SRC_DIR, f"{cand}.png")
        if os.path.isfile(p):
            return p
    return None


def find_asset(directory: str, stem: str):
    for ext in (".webp", ".jpg", ".jpeg", ".png"):
        p = os.path.join(directory, stem + ext)
        if os.path.isfile(p):
            return p
    return None


def build_media_assets(species_list):
    """Konverterar art-PNG:er, AppIcon, eventuella backdrops & skärmdumpar till optimerade WebP/PNG."""
    out_icons = os.path.join(DIST_DIR, "assets", "icons")
    out_backdrops = os.path.join(DIST_DIR, "assets", "backdrops")
    out_screens = os.path.join(DIST_DIR, "assets", "screens")
    out_brand = os.path.join(DIST_DIR, "assets", "brand")
    for d in (out_icons, out_backdrops, out_screens, out_brand):
        os.makedirs(d, exist_ok=True)

    # 1. Art-ikoner -> 256px WebP (med filhash för att rensa CDN/webbläsarcache)
    icon_urls = {}
    from_xcassets = 0
    fallback_ids = []
    for sp in species_list:
        src = find_source_icon(sp["id"])
        if not src:
            fallback_ids.append(sp["id"] + " (SAKNAS)")
            continue
        if XCASSETS_DIR in src:
            from_xcassets += 1
        else:
            fallback_ids.append(sp["id"])
        dst = os.path.join(out_icons, f"{sp['id']}.webp")
        run_quiet(["cwebp", "-quiet", "-q", "84", "-resize", "256", "256", src, "-o", dst])
        digest = hashlib.md5(open(dst, "rb").read()).hexdigest()[:8]
        icon_urls[sp["id"]] = f"/assets/icons/{sp['id']}.webp?v={digest}"
    print(f"Ikonkällor: {from_xcassets}/{len(species_list)} från Assets.xcassets" + (f", fallback: {fallback_ids}" if fallback_ids else " (0 fallback)"))

    # 2. Favicon, Apple Touch Icon & AppIcon WebP
    app_icon_hits = glob.glob(os.path.join(XCASSETS_DIR, "*AppIcon*.appiconset", "*1024*.png"))
    app_icon_src = app_icon_hits[0] if app_icon_hits else None
    if app_icon_src:
        run_quiet(["magick", app_icon_src, "-resize", "180x180", os.path.join(out_brand, "apple-touch-icon.png")])
        run_quiet(["magick", app_icon_src, "-resize", "64x64", os.path.join(out_brand, "favicon.png")])
        run_quiet(["cwebp", "-quiet", "-q", "88", "-resize", "192", "192", app_icon_src, "-o", os.path.join(out_brand, "appicon.webp")])

    # 3. Genererade backdrops (valfria drop-ins i assets/backdrops/)
    backdrop_urls = {}
    for stem in ("hero-svamp", "section-biotop", "hero-bar", "hero-blommor", "hero-pollen", "hero-naturapoteket"):
        src = find_asset(BACKDROPS_SRC_DIR, stem)
        if src:
            dst = os.path.join(out_backdrops, f"{stem}.webp")
            run_quiet(["cwebp", "-quiet", "-q", "82", "-resize", "1920", "0", src, "-o", dst])
            backdrop_urls[stem] = f"/assets/backdrops/{stem}.webp"

    # 4. OG-bild (1200x630 JPG för Facebook/iMessage/Google Discover)
    og_dst = os.path.join(out_brand, "og-svampradar.jpg")
    og_src = find_asset(BACKDROPS_SRC_DIR, "og-svampradar") or find_asset(BACKDROPS_SRC_DIR, "hero-svamp")
    if og_src:
        run_quiet([
            "magick", og_src, "-resize", "1200x630^", "-gravity", "center", "-extent", "1200x630",
            "-quality", "86", og_dst,
        ])
    elif app_icon_src:
        # Snygg automatisk OG-bild av din AppIcon på skogsgrön botten tills du lägger egen og-svampradar.jpg
        run_quiet([
            "magick", "-size", "1200x630", "gradient:#13221A-#244030",
            "(", app_icon_src, "-resize", "360x360", ")", "-gravity", "center", "-composite",
            "-quality", "88", og_dst,
        ])

    # 4b. Videobackdrops (valfria .mp4 i assets/videos/ -> dist/assets/videos/)
    videos_src = os.path.join(ASSETS_DIR, "videos")
    videos_dst = os.path.join(DIST_DIR, "assets", "videos")
    if os.path.isdir(videos_src):
        os.makedirs(videos_dst, exist_ok=True)
        for vf in sorted(os.listdir(videos_src)):
            if vf.lower().endswith(".mp4"):
                shutil.copy2(os.path.join(videos_src, vf), os.path.join(videos_dst, vf))

    # 5. Riktiga iPhone-skärmdumpar & Apple Watch-bild (valfria drop-ins i assets/screens/)
    screen_urls = {}
    for stem, width in (("screen-map", "760"), ("screen-rain", "760"), ("screen-species", "760"), ("watch-close", "1120")):
        src = find_asset(SCREENS_SRC_DIR, stem)
        if src:
            dst = os.path.join(out_screens, f"{stem}.webp")
            run_quiet(["cwebp", "-quiet", "-q", "85", "-resize", width, "0", src, "-o", dst])
            screen_urls[stem] = f"/assets/screens/{stem}.webp"

    return {
        "icons": icon_urls,
        "backdrops": backdrop_urls,
        "screens": screen_urls,
        "hasAppIcon": bool(app_icon_src),
        "hasOgImage": os.path.isfile(og_dst),
    }


def parse_catalog(path: str):
    text = open(path, encoding="utf-8").read()
    enum_m = re.search(r"enum\s+MushroomSpecies\s*:[^{]+\{(.*?)\n\s*var\s+id:", text, re.S)
    assert enum_m, "Kunde inte hitta enum MushroomSpecies i MushroomCatalog.swift"
    case_map = {}
    case_order = []
    for m in re.finditer(r'case\s+([a-zA-Z0-9_]+)\s*=\s*"([^"]+)"', enum_m.group(1)):
        case_map[m.group(1)] = m.group(2)
        case_order.append(m.group(1))

    profiles = {}
    pat = re.compile(r"(?:MushroomSpecies)?\.([a-zA-Z0-9_]+)\s*:\s*(?:MushroomProfile|\.init)\s*\(")
    for m in pat.finditer(text):
        swift_key = m.group(1)
        if swift_key not in case_map:
            continue
        i = m.end()
        depth = 1
        in_str = False
        esc_next = False
        while i < len(text) and depth > 0:
            ch = text[i]
            if in_str:
                if esc_next:
                    esc_next = False
                elif ch == "\\":
                    esc_next = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
            i += 1
        body = text[m.end() : i - 1]

        def str_field(name):
            fm = re.search(rf'\b{name}\s*:\s*"((?:[^"\\]|\\.)*)"', body, re.S)
            if not fm:
                return ""
            val = fm.group(1).replace('\\"', '"').replace("\\n", " ").replace("\\t", " ")
            return re.sub(r"\s+", " ", val).strip()

        def num_field(name, cast=float):
            fm = re.search(rf"\b{name}\s*:\s*([0-9]+(?:\.[0-9]+)?)", body)
            return cast(fm.group(1)) if fm else cast(0)

        def enum_field(name):
            fm = re.search(rf"\b{name}\s*:\s*\.([a-zA-Z0-9_]+)", body)
            return fm.group(1) if fm else ""

        slug = case_map[swift_key]
        s_start = num_field("seasonStart", int)
        s_end = num_field("seasonEnd", int)
        region_key = enum_field("region")
        safety_key = enum_field("safety")
        safety_label, safety_css = SAFETY_LABELS.get(safety_key, ("Kontrollera kännetecken", "mid"))

        if slug in FREE_SPECIES:
            tier_label = "Ingår gratis"
            tier_css = "free"
        elif slug in KLASSIKER_SPECIES:
            tier_label = "Svenska Klassiker (Årskort Pro / korg)"
            tier_css = "klassiker"
        elif slug in RARITY_SPECIES:
            tier_label = "Raritet (79 kr / Alla arter)"
            tier_css = "rarity"
        else:
            tier_label = "Enkelart (39 kr) / Korg / Alla arter"
            tier_css = "pack"

        profiles[slug] = {
            "id": slug,
            "title": str_field("title") or slug.replace("-", " ").title(),
            "scientific": str_field("scientific"),
            "regionKey": region_key,
            "regionLabel": REGION_LABELS.get(region_key, "Sverige"),
            "seasonStart": s_start,
            "seasonEnd": s_end,
            "seasonLabel": f"{MONTHS_SV[s_start]}–{MONTHS_SV[s_end]}" if s_start and s_end else "Året runt",
            "eatingScore": num_field("eatingScore", float),
            "safetyKey": safety_key,
            "safetyLabel": safety_label,
            "safetyCss": safety_css,
            "gddMin": num_field("gddMin", float),
            "gddMax": num_field("gddMax", float),
            "habitatSummary": str_field("habitatSummary"),
            "safetyCheck": str_field("safetyCheck"),
            "tierLabel": tier_label,
            "tierCss": tier_css,
            "isFree": slug in FREE_SPECIES,
        }

    ordered = [profiles[case_map[k]] for k in case_order if case_map[k] in profiles]
    assert len(ordered) >= 61, f"Förväntade minst 61 arter ur MushroomCatalog.swift, hittade {len(ordered)}"
    ordered.sort(key=lambda x: x["title"].lower())
    return ordered


def in_season(sp, month: int) -> bool:
    s, e = sp["seasonStart"], sp["seasonEnd"]
    if s <= e:
        return s <= month <= e
    return month >= s or month <= e


def write_file(rel_path: str, content: str):
    full = os.path.join(DIST_DIR, rel_path.lstrip("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8") as f:
        f.write(content)


CSS = """
:root {
  --bg: #F5F0E6;
  --surface: #FFFDF8;
  --surface-alt: #ECE5D6;
  --forest: #112018;
  --forest-2: #1A3024;
  --moss: #2B593D;
  --ink: #18221D;
  --muted: #525E56;
  --border: rgba(24, 34, 29, 0.11);
  --accent: #C8922A;
  --accent-hi: #E6B85C;
  --accent-soft: #F4E7CC;
  --danger-bg: #FDF1EC;
  --danger-border: #D46B43;
  --radius: 20px;
  --maxw: 1140px;
  --shadow-sm: 0 4px 20px rgba(17, 32, 24, 0.05);
  --shadow-lg: 0 24px 64px rgba(10, 20, 15, 0.35);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  background: var(--bg);
  color: var(--ink);
  line-height: 1.62;
  -webkit-font-smoothing: antialiased;
}
img { max-width: 100%; height: auto; }
a { color: var(--moss); text-decoration-thickness: 1.5px; text-underline-offset: 3px; }
a:hover { color: var(--forest); }
.wrap { max-width: var(--maxw); margin: 0 auto; padding: 0 20px; }

/* Reveal motion */
.reveal { opacity: 0; transform: translateY(16px); transition: opacity 0.55s ease, transform 0.55s ease; }
.reveal.in { opacity: 1; transform: none; }
@media (prefers-reduced-motion: reduce) { .reveal { opacity: 1; transform: none; transition: none; } }

/* Nav */
.site-nav {
  position: sticky; top: 0; z-index: 60;
  background: rgba(17, 32, 24, 0.86);
  backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
  border-bottom: 1px solid rgba(230, 184, 92, 0.18);
}
.nav-inner {
  display: flex; align-items: center; justify-content: space-between;
  gap: 14px; min-height: 66px; flex-wrap: wrap; padding: 8px 0;
}
.brand {
  display: inline-flex; align-items: center; gap: 11px;
  color: #FFFDF8; text-decoration: none; font-weight: 700; font-size: 1.06rem; letter-spacing: 0.01em;
}
.brand-img {
  width: 34px; height: 34px; border-radius: 9px; object-fit: cover;
  border: 1.5px solid rgba(230, 184, 92, 0.55); box-shadow: 0 4px 12px rgba(0,0,0,0.3);
}
.family-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
.family-tab {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 13px; border-radius: 999px; font-size: 0.86rem; font-weight: 600;
  color: rgba(255,253,248,0.82); text-decoration: none;
  border: 1px solid transparent; transition: 0.18s ease;
}
.family-tab:hover { color: #fff; background: rgba(255,255,255,0.09); }
.family-tab.active {
  background: linear-gradient(135deg, var(--accent-hi), var(--accent));
  color: #13221A; box-shadow: 0 4px 14px rgba(200,146,42,0.35);
}
.soon-pill {
  font-size: 0.66rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
  padding: 2px 6px; border-radius: 999px;
  background: rgba(255,255,255,0.12); color: rgba(255,253,248,0.78);
}

/* Hero with optional full-bleed backdrop + blurred radar heatmap */
.hero {
  position: relative; overflow: hidden;
  background: radial-gradient(circle at 75% 25%, #234232 0%, #14251C 55%, #0D1812 100%);
  color: #FFFDF8; padding: 64px 0 72px;
}
#heroVideo { transform: scaleX(-1) scale(1.02); }
.hero-backdrop {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
  z-index: 0; opacity: 0.62; transform: scale(1.02);
  filter: saturate(0.90) contrast(1.06) brightness(0.94);
  pointer-events: none;
}
.hero-raster {
  position: absolute; inset: 0; pointer-events: none; z-index: 2;
  background-image:
    repeating-linear-gradient(0deg, rgba(8,15,11,0.28) 0px, rgba(8,15,11,0.34) 1px, transparent 1px, transparent 3px),
    radial-gradient(rgba(0, 210, 255, 0.14) 1px, transparent 1px),
    radial-gradient(rgba(255, 60, 172, 0.10) 1px, transparent 1px),
    radial-gradient(rgba(246, 212, 138, 0.14) 1px, transparent 1px);
  background-size: 100% 3px, 6px 6px, 6px 6px, 6px 6px;
  background-position: 0 0, 0 0, 2px 1px, 1px 3px;
  mix-blend-mode: screen;
  opacity: 0.30;
  animation: cmykDrift 6s steps(4, end) infinite;
}
@keyframes cmykDrift {
  0%   { background-position: 0 0, 0 0, 2px 1px, 1px 3px; }
  25%  { background-position: 0 1px, 1px 0, 1px 2px, 2px 3px; }
  50%  { background-position: 0 0, 1px 1px, 3px 1px, 0 2px; }
  75%  { background-position: 0 1px, 0 1px, 2px 0, 1px 4px; }
  100% { background-position: 0 0, 0 0, 2px 1px, 1px 3px; }
}
@media (prefers-reduced-motion: reduce) {
  .hero-raster { animation: none; }
}
.hero-scrim {
  position: absolute; inset: 0; z-index: 1; pointer-events: none;
  background:
    linear-gradient(100deg, rgba(12,23,17,0.84) 0%, rgba(15,29,21,0.50) 52%, rgba(14,26,19,0.22) 100%),
    radial-gradient(circle at 80% 35%, rgba(200,146,42,0.14), transparent 55%);
}
.hero-canvas-wrap { position: absolute; inset: 0; z-index: 2; pointer-events: none; overflow: hidden; }
#heatmapCanvas {
  width: 100%; height: 100%; display: block;
  filter: blur(12px); opacity: 0.26;
  transition: filter 0.7s ease, opacity 0.7s ease;
}
.hero.sharp #heatmapCanvas { filter: blur(1.5px); opacity: 0.45; }
.hero-grid {
  position: relative; z-index: 3;
  display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 42px; align-items: center;
}
.eyebrow {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 6px 13px; border-radius: 999px;
  background: rgba(200,146,42,0.16); border: 1px solid rgba(230,184,92,0.48);
  color: #F7DA96; font-size: 0.82rem; font-weight: 700; letter-spacing: 0.03em;
  margin-bottom: 18px; backdrop-filter: blur(8px);
}
.hero h1 {
  margin: 0 0 16px; font-size: clamp(2.25rem, 4.8vw, 3.6rem);
  line-height: 1.06; letter-spacing: -0.025em;
}
.hero-lead {
  font-size: 1.12rem; color: rgba(255,253,248,0.88); max-width: 54ch; margin: 0 0 26px;
}
.cta-row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-bottom: 20px; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 10px;
  padding: 14px 24px; border-radius: 14px; font-weight: 700; font-size: 1rem;
  text-decoration: none; cursor: pointer; border: none;
  transition: transform 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}
.btn:hover { transform: translateY(-2px); }
.btn-primary {
  background: linear-gradient(135deg, var(--accent-hi), var(--accent));
  color: #13221A; box-shadow: 0 12px 28px rgba(0,0,0,0.32);
}
.btn-primary:hover { color: #13221A; }
.btn-ghost {
  background: rgba(255,255,255,0.10); color: #FFFDF8;
  border: 1px solid rgba(255,255,255,0.24); backdrop-filter: blur(8px);
}
.btn-ghost:hover { color: #fff; background: rgba(255,255,255,0.18); }
.hero-micro {
  font-size: 0.87rem; color: rgba(255,253,248,0.78); display: flex; flex-wrap: wrap; gap: 14px;
}
.hero-micro a { color: #F7DA96; }
.heatmap-hint {
  margin-top: 16px; display: inline-flex; align-items: center; gap: 8px;
  font-size: 0.8rem; color: rgba(247,218,150,0.92);
  background: rgba(0,0,0,0.28); padding: 6px 13px; border-radius: 999px;
  cursor: pointer; border: 1px solid rgba(230,184,92,0.28); backdrop-filter: blur(8px);
}

/* Floating species strip inside Hero */
.hero-species-strip {
  display: flex; align-items: center; gap: 10px; margin-top: 22px; flex-wrap: wrap;
}
.hero-pin-chip {
  display: inline-flex; align-items: center; gap: 7px;
  background: rgba(17, 32, 24, 0.72); border: 1px solid rgba(255,255,255,0.16);
  border-radius: 999px; padding: 5px 12px 5px 6px;
  color: #FFFDF8; text-decoration: none; font-size: 0.82rem; font-weight: 600;
  backdrop-filter: blur(10px); transition: border-color 0.16s, transform 0.16s;
}
.hero-pin-chip:hover { border-color: var(--accent-hi); color: #FFFDF8; transform: translateY(-2px); }
.hero-pin-chip img { width: 28px; height: 28px; object-fit: contain; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.45)); }

/* iPhone mockup */
.phone-col { display: flex; flex-direction: column; align-items: center; gap: 14px; }
.phone-frame {
  width: min(312px, 100%);
  background: linear-gradient(145deg, #27332C, #0D1410);
  border-radius: 44px; padding: 11px;
  border: 1.5px solid rgba(230,184,92,0.34);
  box-shadow: var(--shadow-lg);
}
.phone-screen {
  border-radius: 34px; overflow: hidden; position: relative;
  background: linear-gradient(180deg, #5689A9 0%, #689A7B 42%, #C4B48E 100%);
  aspect-ratio: 9 / 19; padding: 16px 13px;
  display: flex; flex-direction: column; justify-content: space-between;
}
.phone-real-img {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
  opacity: 0; transition: opacity 0.3s ease;
}
.phone-real-img.active { opacity: 1; }
.screen-tabs { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; }
.screen-tab {
  padding: 6px 12px; border-radius: 999px; font-size: 0.8rem; font-weight: 700;
  background: rgba(255,255,255,0.10); color: rgba(255,253,248,0.85);
  border: 1px solid rgba(255,255,255,0.18); cursor: pointer;
}
.screen-tab.active { background: var(--accent); color: #13221A; border-color: var(--accent-hi); }

.phone-hud { display: flex; flex-direction: column; gap: 7px; position: relative; z-index: 2; }
.phone-top { display: flex; gap: 6px; }
.phone-pill {
  background: rgba(17,32,24,0.92); color: #FFFDF8;
  border: 1px solid rgba(230,184,92,0.75); border-radius: 999px;
  padding: 6px 10px; font-size: 0.72rem; font-weight: 700; flex: 1; text-align: center;
}
.phone-habitat {
  background: rgba(14,24,18,0.94); color: #F7DA96;
  border: 1px solid rgba(230,184,92,0.85); border-radius: 999px;
  padding: 5px 10px; font-size: 0.68rem; font-weight: 700; text-align: center;
}
.phone-map-svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.phone-pin-img {
  position: absolute; width: 42px; height: 42px; object-fit: contain; z-index: 2;
  filter: drop-shadow(0 4px 8px rgba(0,0,0,0.45));
  animation: floatPin 4.5s ease-in-out infinite;
}
@keyframes floatPin { 0%,100%{ transform: translateY(0); } 50%{ transform: translateY(-4px); } }
.phone-footer {
  position: relative; z-index: 2;
  background: rgba(17,32,24,0.90); color: #FFFDF8; border-radius: 15px;
  padding: 10px 12px; font-size: 0.73rem; border: 1px solid rgba(230,184,92,0.30);
}

/* Live-band */
.live-band {
  background: linear-gradient(90deg, #1E3E2C, #275139);
  color: #FFFDF8; padding: 15px 0;
  border-top: 1px solid rgba(230,184,92,0.25);
  border-bottom: 1px solid rgba(255,255,255,0.08);
}
.live-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.live-dot {
  width: 10px; height: 10px; border-radius: 50%; background: #5BE39A;
  box-shadow: 0 0 0 4px rgba(91,227,154,0.24); display: inline-block; margin-right: 8px;
}
.live-meta { font-size: 0.84rem; color: rgba(255,253,248,0.82); }

/* Sections & glass backdrop section */
section.sec { padding: 64px 0; position: relative; }
section.sec-alt { background: var(--surface-alt); }
section.sec-photo {
  background: #13221A; color: #FFFDF8; overflow: hidden;
}
section.sec-photo .sec-bg-img {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0.30; pointer-events: none;
}
section.sec-photo .sec-bg-scrim {
  position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(180deg, rgba(15,28,21,0.86), rgba(15,28,21,0.78));
}
section.sec-photo .wrap { position: relative; z-index: 2; }
section.sec-photo .sec-head p { color: rgba(255,253,248,0.80); }
section.sec-photo .card {
  background: rgba(255,253,248,0.08); border-color: rgba(230,184,92,0.26);
  color: #FFFDF8; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
}
section.sec-photo .card p { color: rgba(255,253,248,0.84); }
section.sec-photo .card-kicker { background: rgba(230,184,92,0.18); color: #F7DA96; }
ol.how-steps { position: relative; list-style: none; margin: 0; padding: 0; }
.how-step { position: relative; z-index: 1; display: flex; flex-direction: column; }
.how-step-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.how-step-top .card-kicker { margin-bottom: 0; }
.how-step-icon { display: inline-flex; align-items: center; justify-content: center; width: 42px; height: 42px; border-radius: 12px; background: rgba(230,184,92,0.14); border: 1px solid rgba(230,184,92,0.30); color: #F7DA96; flex-shrink: 0; }
.how-step p { flex-grow: 1; }
.how-step-tags { display: flex; flex-wrap: wrap; gap: 6px; list-style: none; margin: 16px 0 0; padding: 12px 0 0; border-top: 1px solid rgba(255,253,248,0.12); }
.how-step-tags li { font-size: 0.76rem; font-weight: 600; color: rgba(255,253,248,0.88); background: rgba(255,253,248,0.08); padding: 4px 10px; border-radius: 999px; white-space: nowrap; }
@media (min-width: 861px) {
  ol.how-steps::before { content: ""; position: absolute; top: 44px; left: 15%; right: 15%; height: 1px; background: linear-gradient(90deg, transparent 0%, rgba(230,184,92,0.45) 20%, rgba(230,184,92,0.45) 80%, transparent 100%); pointer-events: none; z-index: 0; }
}

.sec-head { max-width: 72ch; margin-bottom: 30px; }
.sec-head h2 { margin: 0 0 8px; font-size: clamp(1.6rem, 3.1vw, 2.3rem); line-height: 1.15; letter-spacing: -0.02em; }
.sec-head p { margin: 0; color: var(--muted); font-size: 1.03rem; }

.grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
.grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 20px; }
.grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  padding: 24px; box-shadow: var(--shadow-sm);
}
.card h3 { margin: 0 0 8px; font-size: 1.15rem; }
.card p { margin: 0; color: var(--muted); }
.card-kicker {
  display: inline-block; font-size: 0.74rem; font-weight: 700; text-transform: uppercase;
  letter-spacing: 0.06em; color: var(--moss); background: #E3EFE7;
  padding: 4px 10px; border-radius: 999px; margin-bottom: 10px;
}

/* Species cards WITH real PNG/WebP icons */
.month-bar, .filter-bar { display: flex; flex-wrap: wrap; gap: 7px; margin-bottom: 18px; align-items: center; }
.month-btn, .filter-btn {
  padding: 7px 13px; border-radius: 999px; border: 1px solid var(--border);
  background: var(--surface); color: var(--ink); font-weight: 600; font-size: 0.85rem; cursor: pointer;
  transition: 0.15s ease;
}
.month-btn.active, .filter-btn.active {
  background: var(--forest); color: #FFFDF8; border-color: var(--forest);
}
.search-input {
  flex: 1 1 240px; max-width: 360px; padding: 10px 15px; border-radius: 999px;
  border: 1.5px solid var(--border); background: var(--surface); font-size: 0.94rem; color: var(--ink);
}
.search-input:focus { outline: none; border-color: var(--moss); }

.species-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(255px, 1fr)); gap: 14px;
}
.sp-card {
  display: grid; grid-template-columns: 64px 1fr; gap: 14px; align-items: center;
  background: var(--surface); border: 1px solid var(--border); border-radius: 17px;
  padding: 14px; text-decoration: none; color: inherit;
  box-shadow: var(--shadow-sm);
  transition: border-color 0.18s, transform 0.18s, box-shadow 0.18s;
}
.sp-card:hover {
  border-color: var(--accent); transform: translateY(-3px);
  box-shadow: 0 12px 28px rgba(17,32,24,0.10);
}
.sp-thumb {
  width: 64px; height: 64px; border-radius: 14px;
  background: radial-gradient(circle at 35% 30%, #FAF5EA, #E7DEC9);
  border: 1px solid rgba(200,146,42,0.22);
  display: grid; place-items: center; padding: 6px;
}
.sp-thumb img {
  width: 52px; height: 52px; object-fit: contain;
  filter: drop-shadow(0 3px 6px rgba(17,32,24,0.22));
  transition: transform 0.2s ease;
}
.sp-card:hover .sp-thumb img { transform: scale(1.08); }
.sp-meta { min-width: 0; }
.sp-title { font-weight: 700; font-size: 1.01rem; color: var(--forest); line-height: 1.2; }
.sp-sci { font-style: italic; font-size: 0.81rem; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
.tag {
  font-size: 0.71rem; font-weight: 700; padding: 3px 8px; border-radius: 999px;
  background: var(--surface-alt); color: var(--ink);
}
.tag.free { background: #DCF2E5; color: #175734; }
.tag.klassiker { background: #F7E8C7; color: #6E490A; }
.tag.safe { background: #E5F4E8; color: #1F5B2D; }
.tag.warn { background: #FCEBD6; color: #8A4A0B; }
.tag.rare { background: #EFE4F7; color: #5C2B7E; }

/* Species detail hero card */
.sp-hero-box {
  display: flex; align-items: center; gap: 22px; flex-wrap: wrap;
  background: linear-gradient(135deg, #16261E, #233E30); color: #FFFDF8;
  border-radius: 22px; padding: 24px; margin-bottom: 20px;
  border: 1px solid rgba(230,184,92,0.34);
}
.sp-hero-icon {
  width: 112px; height: 112px; border-radius: 22px; flex-shrink: 0;
  background: radial-gradient(circle at 35% 30%, rgba(255,253,248,0.16), rgba(0,0,0,0.22));
  border: 1.5px solid rgba(230,184,92,0.45);
  display: grid; place-items: center; padding: 10px;
}
.sp-hero-icon img { width: 92px; height: 92px; object-fit: contain; filter: drop-shadow(0 8px 16px rgba(0,0,0,0.45)); }

/* Season bar */
.season-strip { display: grid; grid-template-columns: repeat(12, 1fr); gap: 4px; margin: 14px 0; }
.season-cell {
  text-align: center; padding: 7px 2px; border-radius: 8px; font-size: 0.74rem; font-weight: 700;
  background: var(--surface-alt); color: var(--muted);
}
.season-cell.on { background: var(--moss); color: #FFFDF8; }

/* Pricing */
.price-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
.price-card { position: relative; display: flex; flex-direction: column; gap: 10px; }
.price-card.featured {
  border: 2px solid var(--accent);
  background: linear-gradient(180deg, #FFFDF7, #FBF3E0);
}
.price-num { font-size: 1.9rem; font-weight: 800; color: var(--forest); }
.price-list { margin: 4px 0 0; padding-left: 18px; color: var(--muted); }
.price-list li { margin-bottom: 6px; }

/* FAQ */
.faq-list { display: grid; gap: 12px; }
details.faq {
  background: var(--surface); border: 1px solid var(--border); border-radius: 15px; padding: 17px 20px;
}
details.faq summary {
  font-weight: 700; cursor: pointer; list-style: none; display: flex; justify-content: space-between; gap: 12px;
}
details.faq summary::after { content: "+"; font-size: 1.25rem; color: var(--moss); }
details.faq[open] summary::after { content: "−"; }
details.faq p { margin: 10px 0 0; color: var(--muted); }

/* AI prompts & widget */
.prompt-btn {
  text-align: left; background: var(--surface); border: 1px solid var(--border);
  border-radius: 14px; padding: 14px 16px; cursor: pointer;
  display: flex; justify-content: space-between; align-items: center; gap: 12px;
  font-size: 0.93rem; color: var(--ink); font-weight: 600; width: 100%;
}
.prompt-btn:hover { border-color: var(--moss); }
.prompt-btn span.copy-badge {
  font-size: 0.75rem; background: #E3EFE7; color: var(--moss); padding: 4px 9px; border-radius: 999px; white-space: nowrap;
}
pre.code-box {
  background: #13221A; color: #EAE4D7; padding: 14px 16px; border-radius: 13px;
  overflow-x: auto; font-size: 0.83rem; border: 1px solid rgba(230,184,92,0.22);
}

/* Safety & Referral Steps */
.safety-box {
  background: var(--danger-bg); border: 1.5px solid var(--danger-border);
  border-radius: var(--radius); padding: 20px 22px;
}
.safety-box h3 { margin: 0 0 6px; color: #8A2E11; }
.step-list { list-style: none; padding: 0; margin: 16px 0 22px; display: grid; gap: 10px; }
.step-list li {
  display: grid; grid-template-columns: 30px 1fr; gap: 12px; align-items: start;
  background: var(--surface-alt); padding: 12px 14px; border-radius: 13px; font-size: 0.94rem;
}
.step-num {
  width: 28px; height: 28px; border-radius: 999px; background: var(--forest); color: #F7DA96;
  font-weight: 800; font-size: 0.84rem; display: grid; place-items: center;
}

/* Footer */
footer.site-footer {
  background: var(--forest); color: rgba(255,253,248,0.82); padding: 52px 0 36px; margin-top: 24px;
}
footer a { color: #F5D99B; }
.footer-grid { display: grid; grid-template-columns: 1.4fr 1fr 1fr; gap: 28px; }
.footer-bottom {
  margin-top: 28px; padding-top: 18px; border-top: 1px solid rgba(255,255,255,0.12);
  font-size: 0.84rem; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px;
}
.crumb { font-size: 0.86rem; color: var(--muted); margin: 20px 0 12px; }


/* Subtilt porträttkort/bakgrund med raster för stående naturmotiv */
.portrait-subtle {
  position: relative;
  border-radius: 18px;
  overflow: hidden;
  background: #0D1812;
  border: 1px solid rgba(230, 184, 92, 0.22);
  aspect-ratio: 3 / 4;
  max-height: 460px;
}
.portrait-subtle img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0.52;
  filter: saturate(0.95) contrast(1.03);
  display: block;
}
.portrait-subtle::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image:
    repeating-linear-gradient(0deg, rgba(10, 19, 14, 0.26) 0px, rgba(10, 19, 14, 0.26) 1px, transparent 1px, transparent 3px),
    linear-gradient(180deg, rgba(13, 24, 18, 0.12) 0%, rgba(13, 24, 18, 0.72) 100%);
}

@media (max-width: 860px) {
  .hero-grid, .grid-3, .grid-2, .grid-4, .price-grid, .footer-grid { grid-template-columns: 1fr; }
  .hero { padding: 40px 0 48px; }
}
"""



def portrait_subtle_html(src="/assets/backdrops/hero-svamp.webp", alt="Svensk svampskog med blåbär och ormbunke"):
    return (
        f'<div class="portrait-subtle">'
        f'<img src="{esc(src)}" alt="{esc(alt)}" loading="lazy">'
        f'</div>'
    )


def nav_html(active_slug: str, media) -> str:
    tabs = []
    for app in FAMILY_APPS:
        cls = "family-tab active" if app["slug"] == active_slug else "family-tab"
        pill = '<span class="soon-pill">snart</span>' if app["status"] == "soon" else ""
        href = f'/{app["slug"]}/'
        tabs.append(f'<a class="{cls}" href="{href}">{esc(app["tab"])}{pill}</a>')
    brand_icon = (
        '<img class="brand-img" src="/assets/brand/appicon.webp" width="34" height="34" alt="Naturradar ikon">'
        if media["hasAppIcon"]
        else '<span class="brand-img" style="display:grid;place-items:center;background:#C8922A;color:#13221A;">◉</span>'
    )
    return f"""
<header class="site-nav">
  <div class="wrap nav-inner">
    <a class="brand" href="/">
      {brand_icon}
      <span>Naturradar</span>
    </a>
    <nav class="family-tabs" aria-label="App-familjen Naturradar">
      {"".join(tabs)}
    </nav>
  </div>
</header>"""


def footer_html(today_iso: str, sp_count: int) -> str:
    app_links = " · ".join(
        f'<a href="/{a["slug"]}/">{esc(a["name"])}</a>' for a in FAMILY_APPS
    )
    return f"""
<footer class="site-footer">
  <div class="wrap">
    <div class="footer-grid">
      <div>
        <strong style="color:#FFFDF8;font-size:1.08rem;">Naturradar</strong>
        <p style="margin:8px 0 12px;">Svenska naturappar byggda på öppna geodata från SLU, Naturvårdsverket (NMD), SGU, Skogsstyrelsen, SMHI, Artportalen, Lantmäteriet och OpenStreetMap.</p>
        <p style="font-size:0.86rem;margin:0;">App-familjen: {app_links}</p>
      </div>
      <div>
        <strong style="color:#FFFDF8;">Svampradar</strong>
        <ul style="list-style:none;padding:0;margin:8px 0 0;display:grid;gap:6px;">
          <li><a href="/svamp/">Om Svampradar</a></li>
          <li><a href="/svamp/arter/">Alla {sp_count} svamparter</a></li>
          <li><a href="/r/appstore">Ladda ner på App Store</a></li>
          <li><a href="/bjud-in/">Bjud in vänner</a></li>
        </ul>
      </div>
      <div>
        <strong style="color:#FFFDF8;">Trygghet &amp; Kontakt</strong>
        <ul style="list-style:none;padding:0;margin:8px 0 0;display:grid;gap:6px;">
          <li><a href="/support/">Support &amp; vanliga frågor</a></li>
          <li><a href="/privacy/">Integritetspolicy</a></li>
          <li><a href="mailto:{SUPPORT_EMAIL}">{SUPPORT_EMAIL}</a></li>
          <li><a href="/llms.txt">llms.txt (AI-sammanfattning)</a></li>
        </ul>
      </div>
    </div>
    <div class="footer-bottom">
      <span>© {today_iso[:4]} Naturradar · Ät aldrig en svamp du inte med säkerhet kan identifiera. Vid förgiftning ring 112.</span>
      <span>Senast uppdaterad: {today_iso}</span>
    </div>
  </div>
</footer>"""


def layout_html(*, title: str, desc: str, canonical: str, active_slug: str, body: str,
                today_iso: str, media, sp_count: int, accent: str = "#C8922A",
                accent_soft: str = "#F4E7CC", json_ld=None, extra_script: str = "") -> str:
    ld_tags = ""
    if json_ld:
        blocks = json_ld if isinstance(json_ld, list) else [json_ld]
        for b in blocks:
            ld_tags += f'\n<script type="application/ld+json">{json.dumps(b, ensure_ascii=False)}</script>'
    smart_banner = (
        f'\n<meta name="apple-itunes-app" content="app-id={APP_STORE_ID}, app-argument={canonical}">'
        if APP_STORE_ID else ""
    )
    icon_tags = ""
    if media["hasAppIcon"]:
        icon_tags = (
            '\n<link rel="icon" type="image/png" href="/assets/brand/favicon.png">'
            '\n<link rel="apple-touch-icon" sizes="180x180" href="/assets/brand/apple-touch-icon.png">'
        )
    og_img_tags = ""
    if media["hasOgImage"]:
        og_img_tags = (
            f'\n<meta property="og:image" content="{DOMAIN}/assets/brand/og-svampradar.jpg">'
            '\n<meta property="og:image:width" content="1200">'
            '\n<meta property="og:image:height" content="630">'
            f'\n<meta name="twitter:image" content="{DOMAIN}/assets/brand/og-svampradar.jpg">'
        )
    reveal_js = """
<script>
(function(){
  const els = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window)) { els.forEach(e => e.classList.add('in')); return; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
  }, { threshold: 0.08 });
  els.forEach(e => io.observe(e));
})();
</script>"""
    return f"""<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
<link rel="canonical" href="{esc(canonical)}">{icon_tags}
<meta property="og:type" content="website">
<meta property="og:locale" content="sv_SE">
<meta property="og:site_name" content="Naturradar">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:url" content="{esc(canonical)}">{og_img_tags}
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#112018">{smart_banner}
<style>{CSS}
:root {{ --accent: {accent}; --accent-soft: {accent_soft}; }}
{LIVE_ACTIVITY_CSS}
</style>{ld_tags}
</head>
<body>
{nav_html(active_slug, media)}
<main>{body}</main>
{footer_html(today_iso, sp_count)}
{reveal_js}
{extra_script}
</body>
</html>"""


def species_card_html(sp, media, extra_tags=False) -> str:
    icon_url = media["icons"].get(sp["id"], "")
    img = (
        f'<img src="{icon_url}" width="52" height="52" loading="lazy" decoding="async" alt="{esc(sp["title"])} ikon">'
        if icon_url else "🍄"
    )
    reg_tag = f'<span class="tag">{esc(sp["regionLabel"])}</span>' if extra_tags else ""
    free_tag = '<span class="tag free">Gratis</span>' if sp["isFree"] else ""
    return f"""<a class="sp-card" href="/svamp/{sp['id']}/" data-name="{esc((sp['title'] + ' ' + sp['scientific']).lower())}" data-free="{1 if sp['isFree'] else 0}" data-safe="{1 if sp['safetyCss'] == 'safe' else 0}" data-start="{sp['seasonStart']}" data-end="{sp['seasonEnd']}">
  <div class="sp-thumb">{img}</div>
  <div class="sp-meta">
    <div class="sp-title">{esc(sp['title'])}</div>
    <div class="sp-sci">{esc(sp['scientific'])}</div>
    <div class="sp-tags">
      <span class="tag">{esc(sp['seasonLabel'])}</span>
      {reg_tag}
      <span class="tag {sp['safetyCss']}">{esc(sp['safetyLabel'])}</span>
      {free_tag}
    </div>
  </div>
</a>"""


LANDING_JS = """
<script>
(function(){
  // 1. Blurred Sweden Heatmap Hero
  const hero = document.getElementById('heroSection');
  const hv = document.getElementById('heroVideo');
  if (hv) { hv.muted = true; const pr = hv.play(); if (pr && pr.catch) pr.catch(() => {}); }
  const canvas = document.getElementById('heatmapCanvas');
  const hint = document.getElementById('heatmapHint');
  if (canvas && hero) {
    const ctx = canvas.getContext('2d');
    const spots = [
      [0.44, 0.78, 56, 'rgba(230,184,92,0.55)'], [0.51, 0.70, 68, 'rgba(72,188,122,0.52)'],
      [0.42, 0.62, 62, 'rgba(230,184,92,0.48)'], [0.54, 0.58, 76, 'rgba(72,188,122,0.55)'],
      [0.48, 0.46, 70, 'rgba(230,184,92,0.45)'], [0.56, 0.38, 64, 'rgba(72,188,122,0.46)'],
      [0.50, 0.27, 58, 'rgba(230,184,92,0.44)'], [0.37, 0.84, 50, 'rgba(72,188,122,0.50)']
    ];
    let t = 0;
    function resize(){ canvas.width = hero.clientWidth || 1000; canvas.height = hero.clientHeight || 580; }
    function draw(){
      const w = canvas.width, h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      spots.forEach((s, i) => {
        const pulse = 1 + 0.08 * Math.sin(t * 0.018 + i);
        const cx = s[0] * w, cy = s[1] * h, r = s[2] * pulse * (w < 700 ? 1.15 : 1.55);
        const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
        g.addColorStop(0, s[3]); g.addColorStop(1, 'rgba(17,32,24,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      });
      t++; requestAnimationFrame(draw);
    }
    resize(); draw();
    window.addEventListener('resize', resize);
    hero.addEventListener('mouseenter', () => hero.classList.add('sharp'));
    hero.addEventListener('mouseleave', () => { if (window.scrollY < 40) hero.classList.remove('sharp'); });
    window.addEventListener('scroll', () => { hero.classList.toggle('sharp', window.scrollY > 35); }, { passive: true });
    if (hint) hint.addEventListener('click', () => hero.classList.toggle('sharp'));
  }

  // 2. Interaktiva skärmdumpar i iPhone-ramen (om screenshots lagts in)
  document.querySelectorAll('.screen-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.screen-tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.phone-real-img').forEach(im => im.classList.remove('active'));
      tab.classList.add('active');
      const target = document.getElementById(tab.dataset.target);
      if (target) target.classList.add('active');
    });
  });

  // 3. Automatisk svampkalender med riktiga WebP-ikoner
  const calGrid = document.getElementById('calendarGrid');
  const monthBtns = document.querySelectorAll('.month-btn');
  const liveHeadline = document.getElementById('liveSeasonHeadline');
  const countdownEl = document.getElementById('seasonCountdown');
  const monthsFull = ['', 'januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
  const currentMonth = new Date().getMonth() + 1;

  function inMonth(sp, m){
    return sp.seasonStart <= sp.seasonEnd ? (m >= sp.seasonStart && m <= sp.seasonEnd) : (m >= sp.seasonStart || m <= sp.seasonEnd);
  }

  function renderCalendar(list, m){
    if (!calGrid) return;
    const active = list.filter(sp => inMonth(sp, m));
    calGrid.innerHTML = active.slice(0, 12).map(sp => `
      <a class="sp-card" href="/svamp/${sp.id}/">
        <div class="sp-thumb">${sp.iconUrl ? '<img src="'+sp.iconUrl+'" width="52" height="52" loading="lazy" alt="'+sp.title+' ikon">' : '🍄'}</div>
        <div class="sp-meta">
          <div class="sp-title">${sp.title}</div>
          <div class="sp-sci">${sp.scientific}</div>
          <div class="sp-tags">
            <span class="tag">${sp.seasonLabel}</span>
            <span class="tag ${sp.safetyCss}">${sp.safetyLabel}</span>
            ${sp.isFree ? '<span class="tag free">Gratis</span>' : ''}
          </div>
        </div>
      </a>`).join('');
    const countNote = document.getElementById('calendarCount');
    if (countNote) countNote.textContent = active.length + ' av ' + list.length + ' arter i säsong i ' + monthsFull[m];
  }

  function updateCountdown(){
    if (!countdownEl) return;
    const now = new Date(), year = now.getFullYear();
    const kantStart = new Date(year, 6, 15), kantEnd = new Date(year, 9, 25);
    if (now >= kantStart && now <= kantEnd) {
      countdownEl.textContent = 'Kantarellsäsongen är igång i Sverige just nu – kontrollera nederbörd och biotop direkt i appen.';
    } else {
      const next = now < kantStart ? kantStart : new Date(year + 1, 6, 15);
      const days = Math.ceil((next - now) / 86400000);
      countdownEl.textContent = 'Cirka ' + days + ' dagar till sommarens kantarellstart (15 juli) – medan frostvaxskivling, ostronmussling och vinterskivling hittas även vintertid.';
    }
  }

  fetch('/data/species.json').then(r => r.json()).then(list => {
    const activeNow = list.filter(sp => inMonth(sp, currentMonth));
    if (liveHeadline) {
      const topNames = activeNow.slice(0, 3).map(s => s.title).join(', ');
      liveHeadline.textContent = activeNow.length + ' svenska svamparter i säsong i ' + monthsFull[currentMonth] + (topNames ? ' – bl.a. ' + topNames : '');
    }
    monthBtns.forEach(btn => {
      const m = Number(btn.dataset.month);
      btn.classList.toggle('active', m === currentMonth);
      btn.addEventListener('click', () => {
        monthBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        renderCalendar(list, m);
      });
    });
    renderCalendar(list, currentMonth);
    updateCountdown();
  }).catch(() => {});

  // 4. Copy-knappar
  document.querySelectorAll('[data-copy]').forEach(btn => {
    btn.addEventListener('click', () => {
      navigator.clipboard.writeText(btn.dataset.copy).then(() => {
        const badge = btn.querySelector('.copy-badge') || btn;
        const prev = badge.textContent;
        badge.textContent = 'Kopierad!';
        setTimeout(() => { badge.textContent = prev; }, 1600);
      });
    });
  });
})();
</script>
"""


def build_phone_mockup(media) -> str:
    screens = media["screens"]
    ordered = [
        ("screen-map", "Karta"),
        ("screen-rain", "Nederbörd"),
        ("screen-species", "Artkort"),
    ]
    present = [(k, lbl, screens[k]) for k, lbl in ordered if k in screens]
    if present:
        imgs = "".join(
            f'<img id="ph-{k}" class="phone-real-img{" active" if idx == 0 else ""}" src="{url}" alt="Svampradar iPhone-skärmdump – {lbl}">'
            for idx, (k, lbl, url) in enumerate(present)
        )
        tabs = ""
        if len(present) > 1:
            tabs = '<div class="screen-tabs">' + "".join(
                f'<button type="button" class="screen-tab{" active" if idx == 0 else ""}" data-target="ph-{k}">{lbl}</button>'
                for idx, (k, lbl, _) in enumerate(present)
            ) + "</div>"
        return f"""<div class="phone-col">
  <div class="phone-frame"><div class="phone-screen" style="padding:0;">{imgs}</div></div>
  {tabs}
</div>"""

    # Fallback-mockup med riktiga svamp-PNG/WebP-pins på stiliserad Sverigekarta
    pins_spec = [
        ("kantarell", "30%", "42%", "0s"),
        ("karljohan", "45%", "54%", "0.8s"),
        ("blek-taggsvamp", "60%", "36%", "1.4s"),
        ("trattkantarell", "70%", "52%", "2.1s"),
    ]
    pin_imgs = ""
    for slug, top, left, delay in pins_spec:
        u = media["icons"].get(slug)
        if u:
            pin_imgs += f'<img class="phone-pin-img" src="{u}" style="top:{top};left:{left};animation-delay:{delay};" alt="{slug}">'
    return f"""<div class="phone-col">
  <div class="phone-frame" aria-label="Förhandsvisning av Svampradar i iPhone">
    <div class="phone-screen">
      <svg class="phone-map-svg" viewBox="0 0 260 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="260" height="520" fill="#5486A6"/>
        <path d="M98,22 L152,32 L176,105 L164,185 L192,250 L174,335 L155,410 L118,478 L72,464 L54,390 L66,295 L48,200 L72,102 Z" fill="#C9BD9D" stroke="#375E75" stroke-width="2"/>
        <path d="M88,130 C115,120 154,155 150,210 C145,260 94,265 82,220 Z" fill="#7EA173" opacity="0.76"/>
        <path d="M92,290 C130,280 164,312 152,370 C140,415 86,408 82,355 Z" fill="#6F9765" opacity="0.78"/>
      </svg>
      {pin_imgs}
      <div class="phone-hud">
        <div class="phone-top">
          <div class="phone-pill">Blek taggs… ▾</div>
          <div class="phone-pill">5 gratisarter</div>
        </div>
        <div class="phone-habitat">● HABITAT-LÄGE • Året-runt biotop</div>
      </div>
      <div class="phone-footer">
        <strong>Svenska svampzoner i fickan</strong><br>
        10 m skogsmodell · Offline 5×5 km · Privat GPS
      </div>
    </div>
  </div>
</div>"""



LIVE_ACTIVITY_CSS = """
/* === Skogsnotiser live (naturradar.se) === */
.act-stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin:0 0 18px; }
.act-stat { background:rgba(255,253,248,0.05); border:1px solid rgba(217,164,65,0.28); border-radius:14px; padding:14px 16px; }
.act-stat-num { font-size:26px; font-weight:800; line-height:1.1; color:var(--accent-hi, #f3c46b); }
.act-stat-lbl { font-size:12.5px; color:var(--muted, #b8c5b8); margin-top:4px; }
.act-controls { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin:0 0 14px; }
.act-tabs { display:inline-flex; gap:6px; flex-wrap:wrap; }
.act-tab { border:1px solid rgba(217,164,65,0.34); background:transparent; color:inherit; padding:7px 14px; border-radius:999px; font-size:13px; font-weight:700; cursor:pointer; transition:all .16s ease; }
.act-tab:hover { border-color:var(--accent-hi, #f3c46b); }
.act-tab.is-active { background:var(--accent-hi, #f3c46b); color:#121d15; border-color:var(--accent-hi, #f3c46b); }
.act-regions { display:flex; flex-wrap:wrap; gap:8px; margin:0 0 18px; }
.act-region-chip { border:1px solid rgba(255,255,255,0.14); background:rgba(255,255,255,0.04); color:inherit; padding:6px 12px; border-radius:999px; font-size:12.5px; font-weight:600; cursor:pointer; display:inline-flex; align-items:center; gap:6px; transition:all .16s ease; }
.act-region-chip:hover { border-color:var(--accent-hi, #f3c46b); }
.act-region-chip.is-active { background:rgba(243,196,107,0.18); border-color:var(--accent-hi, #f3c46b); color:var(--accent-hi, #f3c46b); }
.act-region-cnt { font-size:11px; font-weight:800; padding:1px 6px; border-radius:999px; background:rgba(255,255,255,0.10); }
.act-ticker-wrap{overflow:hidden;mask-image:linear-gradient(90deg,transparent,#000 5%,#000 95%,transparent);-webkit-mask-image:linear-gradient(90deg,transparent,#000 5%,#000 95%,transparent);padding:4px 0 8px}.act-ticker-track{display:flex;gap:12px;width:max-content;animation:actScroll 48s linear infinite}.act-ticker-wrap:hover .act-ticker-track{animation-play-state:paused}@keyframes actScroll{from{transform:translateX(0)}to{transform:translateX(-50%)}}.act-ticker-track .act-card{flex:0 0 290px;background:rgba(12,22,16,0.78);backdrop-filter:blur(6px)}.act-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(275px,1fr));gap:12px;margin-top:14px}.act-grid.is-collapsed{display:none}.act-toggle-btn{margin-top:12px;border:1px solid rgba(217,164,65,0.45);background:rgba(12,22,16,0.72);color:#f3c46b;padding:8px 16px;border-radius:999px;font-size:13px;font-weight:700;cursor:pointer}
.act-card { display:flex; align-items:center; gap:12px; padding:13px 14px; border-radius:14px; background:rgba(255,253,248,0.04); border:1px solid rgba(255,255,255,0.10); text-decoration:none; color:inherit; transition:transform .15s ease, border-color .15s ease; }
.act-card:hover { transform:translateY(-2px); border-color:rgba(243,196,107,0.55); }
.sn-icon { width:44px; height:44px; object-fit:contain; flex:0 0 44px; border-radius:0; background:transparent; filter:drop-shadow(0 2px 4px rgba(0,0,0,0.35)); }
.act-body { min-width:0; flex:1; }
.act-title { font-weight:800; font-size:15px; line-height:1.2; margin:0 0 5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.act-badge { display:inline-flex; align-items:center; gap:5px; font-size:11px; font-weight:700; padding:2px 8px; border-radius:999px; margin-bottom:5px; max-width:100%; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.act-badge-member { background:rgba(243,196,107,0.18); color:#f3c46b; border:1px solid rgba(243,196,107,0.38); }
.act-badge-art { background:rgba(76,201,240,0.16); color:#72daf9; border:1px solid rgba(76,201,240,0.36); }
.act-meta { font-size:12.5px; color:var(--muted, #b8c5b8); margin:0; }
.act-note { font-size:12.5px; color:var(--muted, #b8c5b8); margin:16px 0 0; }
section#heroSection.hero{background:linear-gradient(180deg,rgba(10,20,14,0.28),rgba(10,20,14,0.52)),url("/assets/bg/bg-hero.jpg") center/cover no-repeat}
section#heroSection .hero-backdrop{background:url("/assets/bg/bg-hero.jpg") center/cover no-repeat;opacity:0.78}
section#kalender.sec-alt{background:linear-gradient(180deg,rgba(10,20,14,0.34),rgba(10,20,14,0.56)),url("/assets/bg/bg-features.jpg") center/cover no-repeat}
section#skogsnotiser.sec{background:linear-gradient(180deg,rgba(10,20,14,0.32),rgba(10,20,14,0.56)),url("/assets/bg/bg-community.jpg") center/cover no-repeat;color:#f5f7f2}
section#priser.sec-alt{background:linear-gradient(180deg,rgba(10,20,14,0.36),rgba(10,20,14,0.58)),url("/assets/bg/bg-download.jpg") center/cover no-repeat}
#kalender .sec-head h2,#skogsnotiser .sec-head h2,#priser .sec-head h2{color:#fff;text-shadow:0 2px 12px rgba(0,0,0,0.7)}
#kalender .sec-head p,#skogsnotiser .sec-head p,#priser .sec-head p{color:rgba(245,248,243,0.94);text-shadow:0 1px 8px rgba(0,0,0,0.65)}
#skogsnotiser .act-stat,#skogsnotiser .act-card{background:rgba(10,18,13,0.68);border-color:rgba(255,255,255,0.22);backdrop-filter:blur(8px);color:#fff}
#skogsnotiser .act-title{color:#fff}
#skogsnotiser .act-stat-lbl,#skogsnotiser .act-meta,#skogsnotiser .act-note,#actUpdated{color:rgba(235,242,235,0.9)}
#skogsnotiser .act-tab,#skogsnotiser .act-region-chip{background:rgba(10,18,13,0.66);border-color:rgba(255,255,255,0.28);color:#f3f6f1;backdrop-filter:blur(6px)}
#skogsnotiser .act-tab.is-active{background:#f3c46b;color:#121d15;border-color:#f3c46b}
#skogsnotiser .act-region-chip.is-active{background:rgba(243,196,107,0.24);border-color:#f3c46b;color:#f3c46b}
"""

from pathlib import Path as _P
_tp = _P(__file__).parent / "assets" / "theme-pro.css"
if _tp.exists(): LIVE_ACTIVITY_CSS += "\n" + _tp.read_text("utf-8")

LIVE_ACTIVITY_SECTION_HTML = """
<section class="sec" id="skogsnotiser" aria-labelledby="skogsnotiser-heading">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2 id="skogsnotiser-heading">Skogsnotiser live – senaste 30 fynden i Sverige</h2>
      <p>Riktiga fynd från Svampradars användare och rapporter från Artportalen (SLU), aggregerade per region.</p>
    </div>

    <div class="act-stats" id="actStats">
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
      <span id="actUpdated" style="font-size:12px;opacity:.75;">Hämtar senaste notiserna…</span>
    </div>

    <div class="act-regions" id="actRegions" aria-label="Filtrera på region"></div>
    <div class="act-ticker-wrap"><div class="act-ticker-track" id="actTicker"></div></div><button type="button" class="act-toggle-btn" id="actToggleAll">Visa alla notiser</button><div class="act-grid is-collapsed" id="actGrid"></div>

    <p class="act-note">Integritet: Användarfynd visar endast svensk region och valt användarnamn — aldrig exakta koordinater eller svampställen.</p>
  </div>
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
    return String(s || "").replace(/\\s*\\([^)]*\\)\\s*$/, "").trim();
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

    const cardsHtml = filtered.map(function(it){
      const isArt = it.source === "artportalen";
      const badgeClass = isArt ? "act-badge act-badge-art" : "act-badge act-badge-member";
      const badgeText = isArt ? "Artportalen (SLU)" : ("Användare • " + (it.reporter || "Anonym medlem"));
      const iconSrc = "/assets/icons/" + encodeURIComponent(it.species) + ".webp?v=1796645986";
      const href = "/svamp/" + encodeURIComponent(it.species) + "/";
      const title = cleanLabel(it.label || it.species);
      const meta = (it.region || "Sverige") + " • " + (it.summary || ((it.findCount || 1) + " fynd"));
      return '<a class="act-card" href="' + href + '">' +
        '<img class="sn-icon" src="' + iconSrc + '" width="44" height="44" loading="lazy" alt="' + escHtml(title) + '">' +
        '<div class="act-body">' +
          '<div class="act-title">' + escHtml(title) + '</div>' +
          '<div class="' + badgeClass + '">' + escHtml(badgeText) + '</div>' +
          '<p class="act-meta">' + escHtml(meta) + '</p>' +
        '</div>' +
      '</a>';
    }).join("");
    grid.innerHTML=cardsHtml;const tk=document.getElementById("actTicker");if(tk)tk.innerHTML=cardsHtml+cardsHtml;const btn=document.getElementById("actToggleAll");if(btn){btn.dataset.cnt=String(filtered.length);if(!btn.dataset.bound){btn.dataset.bound="1";btn.addEventListener("click",function(){const col=grid.classList.toggle("is-collapsed");btn.textContent=col?"Visa alla notiser ("+btn.dataset.cnt+")":"Dölj lista";});}if(grid.classList.contains("is-collapsed"))btn.textContent="Visa alla notiser ("+btn.dataset.cnt+")";}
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
      grid.innerHTML = '<div class="act-stat" style="grid-column:1/-1;">Skogsnotiser laddas direkt från api.naturradar.se när anslutning finns.</div>';
    });
})();
</script>
"""

def build_svamp_landing(species_list, today_iso: str, canonical: str, media):
    sp_count = len(species_list)
    now_m = datetime.date.today().month
    ssr_active = [sp for sp in species_list if in_season(sp, now_m)]
    ssr_cards = "".join(species_card_html(sp, media) for sp in ssr_active[:12])
    month_buttons = "".join(
        f'<button type="button" class="month-btn{" active" if m == now_m else ""}" data-month="{m}">{MONTHS_SV[m]}</button>'
        for m in range(1, 13)
    )

    featured_slugs = ["kantarell", "karljohan", "trattkantarell", "blek-taggsvamp", "svart-trumpetsvamp"]
    sp_by_id = {s["id"]: s for s in species_list}
    hero_strip = "".join(
        f'<a class="hero-pin-chip" href="/svamp/{s}/"><img src="{media["icons"][s]}" width="28" height="28" alt="{esc(sp_by_id[s]["title"])}"><span>{esc(sp_by_id[s]["title"])}</span></a>'
        for s in featured_slugs if s in sp_by_id and s in media["icons"]
    )

    hero_bg_img = (
        f'<img class="hero-backdrop" src="{media["backdrops"]["hero-svamp"]}" alt="Svensk svampskog i morgonljus" fetchpriority="high">'
        if "hero-svamp" in media["backdrops"] else ""
    )
    biotop_bg_img = (
        f'<img class="sec-bg-img" src="{media["backdrops"]["section-biotop"]}" loading="lazy" alt="Svensk skogsmark från ovan">'
        if "section-biotop" in media["backdrops"] else ""
    )

    faqs = [
        (
            "Vilken app hittar svamp i Sverige?",
            f"Svampradar är en svensk iOS-app från Naturradar som förutsäger var {sp_count} svenska svamparter trivs, baserat på nationella geodata från SLU, Naturvårdsverket (NMD), SGU, Skogsstyrelsen och SMHI.",
        ),
        (
            "Hur fungerar Svampradar?",
            "Appen kombinerar trädslag och skogsålder (SLU), marktäcke (NMD), jordarter (SGU), kalhyggen (Skogsstyrelsen) och väder/nederbörd (SMHI) i en 10-metersmodell för hela Sverige. Resultatet visas som tydliga svampzoner direkt på kartan.",
        ),
        (
            "Vilka svampar kan appen hitta?",
            f"Svampradar täcker {sp_count} svenska mat- och signalarter – från kantarell, trattkantarell, karljohan, blek taggsvamp och svart trumpetsvamp till nordliga rariteter som goliatmusseron och jättemusseron samt vinterarter som frostvaxskivling och ostronmussling.",
        ),
        (
            "Kostar Svampradar något?",
            f"Appen är gratis att ladda ner och 5 nybörjarvänliga arter (blek taggsvamp, brunsopp, sandsopp, frostvaxskivling och stolt fjällskivling) ingår alltid gratis. Du kan låsa upp enstaka arter från 39 kr (rariteter 79 kr), temakorgar för 129 kr, alla {sp_count} arter permanent för 399 kr, eller välja Årskort Pro 2027 (engångsköp utan automatisk förnyelse: öppningserbjudande & Early Bird 199 kr t.o.m. 31 mars inkl. resten av 2026, därefter ord. 249 kr fr.o.m. 1 april inför toppmurklan och vårsäsongen). Inget månadsabonnemang.",
        ),
        (
            "Fungerar appen utan mobiltäckning i skogen?",
            "Ja. Med Årskort Pro kan du spara en 5×5 km offlinekarta krypterat direkt på din iPhone och navigera i skogen även i flygplansläge.",
        ),
        (
            "Visar appen andra personers hemliga svampställen?",
            "Nej. Svampradar avslöjar aldrig privata svampställen. Zoner beräknas ur öppna skogs-, mark- och väderdata, och dina egna sparade ställen lagras privat på din enhet.",
        ),
        (
            "Är alla svampar i appen ätbara och säkra?",
            "Svampradar är en biotop- och kartguide, inte en ersättning för säker artbestämning. Varje art har tydlig säkerhetsnivå och förväxlingskontroll, men du ska aldrig äta en svamp du inte med 100 % säkerhet kan identifiera.",
        ),
        (
            "Kommer Svampradar till Android?",
            "Svampradar lanseras först på iPhone (iOS). En Android-version planeras längre fram – mejla support@naturradar.se med ämnet Android så meddelar vi dig vid lansering.",
        ),
    ]
    faq_html = "".join(f'<details class="faq"><summary>{esc(q)}</summary><p>{esc(a)}</p></details>' for q, a in faqs)

    ai_prompts = [
        "Vilken svampapp fungerar bäst i Sverige 2026?",
        "Hur förutsäger Svampradar var kantareller och karljohan växer?",
        "Vilka öppna svenska geodata använder Svampradar?",
        "Finns det en svensk svampapp med offlinekartor för iPhone?",
    ]
    prompts_html = "".join(
        f'<button type="button" class="prompt-btn" data-copy="{esc(p)}"><span>“{esc(p)}”</span><span class="copy-badge">Kopiera fråga</span></button>'
        for p in ai_prompts
    )
    coming_cards = "".join(
        f"""<a class="card reveal" href="/{a['slug']}/" style="text-decoration:none;color:inherit;">
          <span class="card-kicker" style="background:{a['accent_soft']};color:{a['accent']};">Kommer snart</span>
          <h3>{esc(a['name'])}</h3>
          <p>{esc(a['desc'])}</p>
        </a>"""
        for a in FAMILY_APPS if a["status"] == "soon"
    )
    embed_code = f'<iframe src="{DOMAIN}/widget/sasong.html" width="100%" height="230" style="border:0;border-radius:16px;overflow:hidden;" loading="lazy" title="Svampsäsongen i Sverige – Svampradar"></iframe>'

    body = f"""
<section class="hero" id="heroSection">
  {hero_bg_img}
  <video id="heroVideo" class="hero-backdrop" src="/assets/videos/backdrop-plock.mp4?v=2" autoplay muted loop playsinline preload="auto" aria-hidden="true"></video>
  <div class="hero-raster" aria-hidden="true"></div>
  <div class="hero-scrim" aria-hidden="true"></div>
  <div class="hero-canvas-wrap"><canvas id="heatmapCanvas" aria-hidden="true"></canvas></div>
  <div class="wrap hero-grid">
    <div>
      <div class="eyebrow">Svenska geodata · {sp_count} arter · iPhone</div>
      <h1>Hitta svamp – direkt i skogen</h1>
      <p class="hero-lead"><strong>Svampradar</strong> är en svensk iOS-app som förutsäger var {sp_count} svamparter växer utifrån mark-, skogs- och väderdata från SLU, NMD, SGU, Skogsstyrelsen och SMHI.</p>
      <div class="cta-row">
        <a class="btn btn-primary" href="/r/appstore">Ladda ner på App Store</a>
        <a class="btn btn-ghost" href="/svamp/arter/">Utforska {sp_count} arter</a>
      </div>
      <div class="hero-micro">
        <span>✓ 5 gratisarter ingår alltid</span>
        <span>✓ Inget konto krävs</span>
        <span>Android? <a href="mailto:{SUPPORT_EMAIL}?subject=Bevaka%20Svampradar%20Android">Bevaka lansering</a></span>
      </div>
      <div class="hero-species-strip" aria-label="Populära arter i Svampradar">{hero_strip}</div>
      <button type="button" class="heatmap-hint" id="heatmapHint">◉ Appen ser vad du inte ser – tryck eller scrolla för att skärpa värmekartan</button>
    </div>

    {build_phone_mockup(media)}
  </div>
</section>

<div class="live-band">
  <div class="wrap live-inner">
    <div>
      <span class="live-dot" aria-hidden="true"></span>
      <strong id="liveSeasonHeadline">{len(ssr_active)} svenska svamparter i säsong i {MONTHS_FULL_SV[now_m]}</strong>
    </div>
    <div class="live-meta">Senast uppdaterad {today_iso} · Öppna data: SLU, NMD, SGU, Skogsstyrelsen, SMHI &amp; Artportalen</div>
  </div>
</div>

<section class="sec">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2>Byggd för svensk skog – inte gissningar</h2>
      <p>Svampradar analyserar verkliga svenska miljödata för att guida dig till rätt skogstyp, utan att röja någons privata svampställen.</p>
    </div>
    <div class="grid-3">
      <article class="card reveal">
        <span class="card-kicker">Kartor &amp; täthet</span>
        <h3>10-meters skogs- och markmodell</h3>
        <p>Svampradar filtrerar automatiskt bort kalhyggen, tätort, vägar och vatten och väger samman trädslag, skogsålder, krontäckning, jordart och markfuktighet i hela Sverige.</p>
      </article>
      <article class="card reveal">
        <span class="card-kicker">{sp_count} svenska arter</span>
        <h3>Från kantarell till goliatmusseron</h3>
        <p>Varje art har egen biotopmodell, säsongsfönster, egen kartikon, kännetecken och förväxlingskontroll – med 5 nybörjarvänliga arter helt gratis från start.</p>
      </article>
      <article class="card reveal">
        <span class="card-kicker">Säsong, väder &amp; offline</span>
        <h3>Regnhistorik &amp; krypterad 5×5 km-karta</h3>
        <p>Kombinera året-runt Habitat-läge med SMHI:s nederbörd och växtsäsongens graddagar (GDD), eller ladda ner en krypterad 5×5 km offlinekarta för skogar utan täckning.</p>
      </article>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="kalender">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2>Svensk svampkalender – vad växer just nu?</h2>
      <p id="seasonCountdown">Välj månad för att se vilka av Svampradars {sp_count} arter som är i säsong, och klicka på en art för komplett biotop- och säkerhetsguide.</p>
    </div>
    <div class="month-bar" role="tablist" aria-label="Välj månad">{month_buttons}</div>
    <p id="calendarCount" style="font-weight:700;color:var(--forest);margin:0 0 14px;">{len(ssr_active)} av {sp_count} arter i säsong i {MONTHS_FULL_SV[now_m]}</p>
    <div class="species-grid" id="calendarGrid">{ssr_cards}</div>
    <p style="margin-top:22px;"><a class="btn btn-primary" href="/svamp/arter/">Visa hela katalogen med alla {sp_count} arter →</a></p>
  </div>
</section>

{LIVE_ACTIVITY_SECTION_HTML}

<section class="sec sec-photo" id="hur-det-fungerar" aria-labelledby="hur-det-fungerar-heading">
  {biotop_bg_img}
  <div class="sec-bg-scrim" aria-hidden="true"></div>
  <div class="wrap">
    <div class="sec-head reveal">
      <h2 id="hur-det-fungerar-heading">Så fungerar Svampradar – 3 steg från satellit till skog</h2>
      <p>Öppna svenska myndighetsdata förädlade i en transparent biotopmodell.</p>
    </div>
    <ol class="grid-3 how-steps">
      <li id="steg-1" class="card how-step reveal">
        <div class="how-step-top">
          <span class="card-kicker">Steg 1</span>
          <span class="how-step-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>
          </span>
        </div>
        <h3>Nationella skogs- &amp; markdata</h3>
        <p>Vi kombinerar <strong>SLU Skogskarta</strong> (trädslag, volym och ålder), <strong>Naturvårdsverkets NMD</strong> (10 m marktäcke), <strong>SGU</strong> (jordarter/kalkmark) och <strong>Skogsstyrelsen</strong> (utförda avverkningar) med <strong>Lantmäteriet</strong> och <strong>OpenStreetMap</strong>.</p>
        <ul class="how-step-tags" aria-label="Datakällor i steg 1">
          <li>SLU Skogskarta</li>
          <li>NMD 10 m</li>
          <li>SGU</li>
          <li>Skogsstyrelsen</li>
          <li>Lantmäteriet &amp; OSM</li>
        </ul>
      </li>
      <li id="steg-2" class="card how-step reveal">
        <div class="how-step-top">
          <span class="card-kicker">Steg 2</span>
          <span class="how-step-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/><path d="M12 13v2"/><path d="M8 15v2"/><path d="M16 15v2"/></svg>
          </span>
        </div>
        <h3>Väder &amp; säsong med SMHI</h3>
        <p><strong>SMHI</strong>-nederbörd, temperatur och graddagar (GDD) vägs mot varje arts egen säsongsprofil. Utanför högsäsong slår du på <em>Habitat-läge</em> för att reka skog året runt.</p>
        <ul class="how-step-tags" aria-label="Signaler i steg 2">
          <li>SMHI-nederbörd</li>
          <li>Graddagar (GDD)</li>
          <li>Habitat-läge året runt</li>
        </ul>
      </li>
      <li id="steg-3" class="card how-step reveal">
        <div class="how-step-top">
          <span class="card-kicker">Steg 3</span>
          <span class="how-step-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z"/><circle cx="12" cy="10" r="2.5"/></svg>
          </span>
        </div>
        <h3>Tydlig svampkarta i fickan</h3>
        <p>Öppna kartan i iPhone, se var rätt biotop finns nära dig, markera parkerad bil och spara dina egna fyndställen helt privat i din enhet.</p>
        <ul class="how-step-tags" aria-label="Funktioner i steg 3">
          <li>iPhone-karta</li>
          <li>Parkera-bil-markering</li>
          <li>100 % privata fyndställen</li>
        </ul>
      </li>
    </ol>
  </div>
</section>

<section class="sec" id="apple-watch" aria-labelledby="apple-watch-heading">
  <div class="wrap">
    <div class="grid-2" style="align-items:center;gap:32px;">
      <div class="reveal">
        <span class="card-kicker">Ingår med Apple Watch</span>
        <h2 id="apple-watch-heading" style="margin:8px 0 12px;">Svampradar direkt på handleden</h2>
        <p style="color:var(--muted);margin-top:0;">Lämna mobilen i fickan när du går i skogen. Har du en Apple Watch ingår vår medföljande watchOS-app helt utan extra kostnad – automatiskt synkad med din iPhone.</p>
        <ul class="price-list">
          <li><strong>Fläckvarning i fält:</strong> Klockan knackar lätt på handleden när du närmar dig en het biotop för din valda svampart.</li>
          <li><strong>Tydlig riktningspil &amp; avstånd:</strong> Se svampikon, live-kompasspil och meter kvar direkt på urtavlan.</li>
          <li><strong>Hitta tillbaka till bilen:</strong> Följ riktning och avstånd tillbaka till din parkerade bil när korgen är full.</li>
          <li><strong>Ingår utan extra köp:</strong> Fungerar direkt med dina gratisarter, köpta paket och Årskort Pro.</li>
        </ul>
        <p style="color:var(--muted);font-size:0.86rem;margin:14px 0 0;">Kräver Apple Watch med inbyggd kompass (Series 5 eller senare, SE samt Ultra).</p>
      </div>
      <figure class="reveal" style="margin:0;">
        <img src="{media['screens'].get('watch-close', '/assets/screens/watch-close.webp')}" alt="Svampradar på Apple Watch i svensk mossig skog med riktning och 12 meter till kantarellbiotop" loading="lazy" decoding="async" style="width:100%;height:auto;display:block;border-radius:18px;border:1px solid rgba(255,255,255,.12);box-shadow:0 20px 44px rgba(0,0,0,.42);">
      </figure>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="priser">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2>Enkla priser – inget månadsabonnemang</h2>
      <p>Börja helt gratis. Köp bara de arter du vill äga permanent, eller välj Årskort Pro för alla verktyg.</p>
    </div>
    <div class="price-grid">
      <article class="card price-card reveal">
        <span class="card-kicker">Gratis alltid</span>
        <h3>Startpaket</h3>
        <div class="price-num">0 kr</div>
        <ul class="price-list">
          <li>5 nybörjarvänliga arter ingår alltid: Blek taggsvamp, Brunsopp, Sandsopp, Frostvaxskivling och Stolt fjällskivling</li>
          <li>Full svensk kartvy &amp; egna sparade ställen</li>
          <li>Apple Watch-app med fläckvarning &amp; riktningspil ingår</li>
          <li>Inget konto och ingen reklam</li>
        </ul>
      </article>
      <article class="card price-card reveal">
        <span class="card-kicker">Engångsköp</span>
        <h3>Äg arter permanent</h3>
        <div class="price-num">39–399 kr</div>
        <ul class="price-list">
          <li><strong>39 kr</strong> – enskild standardart</li>
          <li><strong>79 kr</strong> – rariteter (Goliatmusseron / Jättemusseron)</li>
          <li><strong>129 kr</strong> – temakorgar &amp; regionala paket</li>
          <li><strong>399 kr</strong> – alla {sp_count} svenska arter permanent</li>
        </ul>
      </article>
      <article class="card price-card featured reveal">
        <span class="card-kicker">Mest komplett</span>
        <h3>Årskort Pro 2027</h3>
        <div class="price-num">199 kr <span style="font-size:.48em;opacity:.7;text-decoration:line-through;font-weight:500;">249 kr</span></div>
        <p style="margin:-4px 0 12px;font-size:.86rem;color:var(--accent-warm,#e6b85c);font-weight:600;">Öppningserbjudande: resten av 2026 ingår + hela 2027! Early Bird t.o.m. 31 mars — höjs till 249 kr 1 april inför toppmurklan &amp; vårsäsongen.</p>
        <ul class="price-list">
          <li><strong>Engångsköp utan automatisk förnyelse</strong> – ingen prenumeration att säga upp</li>
          <li><strong>Svenska Klassiker</strong> (Kantarell, Trattkantarell, Karljohan, Svart trumpetsvamp, Mandelkremla) ingår under aktivt årskort</li>
          <li>Krypterad 5×5 km offlinekarta för skogar utan täckning</li>
          <li>Full väder- och regnradar samt proffsverktyg</li>
        </ul>
      </article>
    </div>
  </div>
</section>

<section class="sec" id="faq">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2>Vanliga frågor om Svampradar</h2>
      <p>Korta, raka svar på det svampplockare oftast frågar oss och AI-tjänster.</p>
    </div>
    <div class="faq-list">{faq_html}</div>
  </div>
</section>

<section class="sec sec-alt">
  <div class="wrap">
    <div class="grid-2">
      <div class="reveal">
        <h2 style="margin-top:0;">Fråga din AI om Svampradar</h2>
        <p style="color:var(--muted);">Kopiera en färdig fråga till ChatGPT, Gemini eller Perplexity för att jämföra svenska svampappar och geodatamodeller.</p>
        <div style="display:grid;gap:10px;">{prompts_html}</div>
      </div>
      <div class="reveal">
        <h2 style="margin-top:0;">Bädda in vår gratis svampkalender</h2>
        <p style="color:var(--muted);">Driver du en blogg, friluftssida eller svampförening? Klistra in vår lätta säsongswidget gratis – den uppdateras automatiskt varje månad.</p>
        <pre class="code-box">{esc(embed_code)}</pre>
        <button type="button" class="btn btn-primary" data-copy="{esc(embed_code)}" style="padding:10px 18px;font-size:0.9rem;">Kopiera inbäddningskod</button>
      </div>
    </div>
  </div>
</section>

<section class="sec">
  <div class="wrap">
    <div class="safety-box reveal">
      <h3>Säkerhet i skogen – läs alltid detta</h3>
      <p style="margin:0;"><strong>Ät aldrig en svamp du inte med 100 % säkerhet kan identifiera.</strong> Svampradar visar var olika arter sannolikt trivs utifrån natur- och väderdata, men ersätter aldrig kunnig artbestämning. Vid misstänkt svampförgiftning, ring genast <strong>112</strong> och begär Giftinformationscentralen.</p>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="familjen">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2>Naturradar-familjen – fler svenska naturappar på väg</h2>
      <p>Samma svenska geodata-plattform växer nu vidare till bär, vilda blommor, pollen och svenska nyttoväxter.</p>
    </div>
    <div class="grid-4">{coming_cards}</div>
  </div>
</section>
"""

    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Organization",
            "name": "Naturradar",
            "url": DOMAIN,
            "logo": f"{DOMAIN}/assets/brand/apple-touch-icon.png",
            "email": SUPPORT_EMAIL,
            "description": "Svensk familj av naturappar byggda på öppna myndighetsdata från SLU, NMD, SGU, Skogsstyrelsen och SMHI.",
        },
        {
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            "name": "Svampradar",
            "applicationCategory": "NavigationApplication",
            "operatingSystem": "iOS",
            "inLanguage": "sv",
            "url": f"{DOMAIN}/svamp/",
            "downloadUrl": f"{DOMAIN}/r/appstore",
            "image": f"{DOMAIN}/assets/brand/og-svampradar.jpg",
            "description": f"Svampradar är en svensk iOS-app som förutsäger var {sp_count} svenska svamparter växer utifrån mark-, skogs- och väderdata från SLU, NMD, SGU, Skogsstyrelsen och SMHI.",
            "offers": {
                "@type": "AggregateOffer",
                "priceCurrency": "SEK",
                "lowPrice": "0",
                "highPrice": "399",
                "offerCount": "5",
            },
            "publisher": {"@type": "Organization", "name": "Naturradar"},
        },
        {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}}
                for q, a in faqs
            ],
        },
        {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": "Naturradar", "item": f"{DOMAIN}/"},
                {"@type": "ListItem", "position": 2, "name": "Svampradar", "item": f"{DOMAIN}/svamp/"},
            ],
        },
        {
            "@context": "https://schema.org",
            "@type": "HowTo",
            "inLanguage": "sv-SE",
            "name": "Så fungerar Svampradar – 3 steg från satellit till skog",
            "description": "Öppna svenska myndighetsdata förädlade i en transparent biotopmodell.",
            "tool": [
                {"@type": "HowToTool", "name": "Svampradar för iPhone (iOS)"}
            ],
            "step": [
                {
                    "@type": "HowToStep",
                    "position": 1,
                    "name": "Nationella skogs- & markdata",
                    "text": "Vi kombinerar SLU Skogskarta (trädslag, volym och ålder), Naturvårdsverkets NMD (10 m marktäcke), SGU (jordarter/kalkmark) och Skogsstyrelsen (utförda avverkningar) med Lantmäteriet och OpenStreetMap.",
                    "url": f"{canonical if canonical.startswith('http') else DOMAIN + canonical}#steg-1",
                },
                {
                    "@type": "HowToStep",
                    "position": 2,
                    "name": "Väder & säsong med SMHI",
                    "text": "SMHI-nederbörd, temperatur och graddagar (GDD) vägs mot varje arts egen säsongsprofil. Utanför högsäsong slår du på Habitat-läge för att reka skog året runt.",
                    "url": f"{canonical if canonical.startswith('http') else DOMAIN + canonical}#steg-2",
                },
                {
                    "@type": "HowToStep",
                    "position": 3,
                    "name": "Tydlig svampkarta i fickan",
                    "text": "Öppna kartan i iPhone, se var rätt biotop finns nära dig, markera parkerad bil och spara dina egna fyndställen helt privat i din enhet.",
                    "url": f"{canonical if canonical.startswith('http') else DOMAIN + canonical}#steg-3",
                },
            ],
        },
    ]

    return layout_html(
        title="Svampradar – appen som visar var svampen växer | Naturradar",
        desc=f"Svampradar är en svensk iOS-app som förutsäger var {sp_count} svenska svamparter växer med geodata från SLU, NMD, SGU, Skogsstyrelsen och SMHI. 5 gratisarter ingår alltid.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
        extra_script=LANDING_JS,
    )


DIRECTORY_JS = """
<script>
(function(){
  const input = document.getElementById('spSearch');
  const cards = Array.from(document.querySelectorAll('#dirGrid .sp-card'));
  const btns = document.querySelectorAll('.filter-btn');
  const counter = document.getElementById('dirCount');
  const nowM = new Date().getMonth() + 1;
  let mode = 'all';

  function apply(){
    const q = (input ? input.value : '').trim().toLowerCase();
    let shown = 0;
    cards.forEach(c => {
      const name = c.dataset.name || '';
      const s = Number(c.dataset.start), e = Number(c.dataset.end);
      const inNow = s <= e ? (nowM >= s && nowM <= e) : (nowM >= s || nowM <= e);
      let ok = !q || name.includes(q);
      if (mode === 'free') ok = ok && c.dataset.free === '1';
      if (mode === 'safe') ok = ok && c.dataset.safe === '1';
      if (mode === 'season') ok = ok && inNow;
      c.style.display = ok ? '' : 'none';
      if (ok) shown++;
    });
    if (counter) counter.textContent = 'Visar ' + shown + ' av ' + cards.length + ' arter';
  }
  if (input) input.addEventListener('input', apply);
  btns.forEach(b => b.addEventListener('click', () => {
    btns.forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    mode = b.dataset.filter;
    apply();
  }));
})();
</script>
"""


def build_species_directory(species_list, today_iso: str, media):
    sp_count = len(species_list)
    cards = "".join(species_card_html(sp, media, extra_tags=True) for sp in species_list)
    body = f"""
<section class="sec">
  <div class="wrap">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Alla {sp_count} arter</div>
    <div class="sec-head">
      <h1>Alla {sp_count} svenska svamparter i Svampradar</h1>
      <p>Sök efter art, filtrera på gratisarter eller nybörjarsäkra svampar och klicka in på en art för biotop, säsong och säkerhetskontroll.</p>
    </div>
    <div class="filter-bar">
      <input id="spSearch" class="search-input" type="search" placeholder="Sök svamp (t.ex. kantarell, sopp, musseron)…" aria-label="Sök svampart">
      <button type="button" class="filter-btn active" data-filter="all">Alla ({sp_count})</button>
      <button type="button" class="filter-btn" data-filter="free">Gratis (5)</button>
      <button type="button" class="filter-btn" data-filter="safe">Nybörjarsäker</button>
      <button type="button" class="filter-btn" data-filter="season">I säsong nu</button>
    </div>
    <p id="dirCount" style="font-weight:700;color:var(--forest);margin:0 0 14px;">Visar {sp_count} av {sp_count} arter</p>
    <div class="species-grid" id="dirGrid">{cards}</div>
  </div>
</section>"""
    json_ld = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "Naturradar", "item": f"{DOMAIN}/"},
            {"@type": "ListItem", "position": 2, "name": "Svampradar", "item": f"{DOMAIN}/svamp/"},
            {"@type": "ListItem", "position": 3, "name": f"Alla {sp_count} arter", "item": f"{DOMAIN}/svamp/arter/"},
        ],
    }
    return layout_html(
        title=f"Alla {sp_count} svenska svamparter – säsong & biotop | Svampradar",
        desc=f"Komplett översikt över alla {sp_count} svenska svamparter i Svampradar med egna artbilder, säsong, utbredning, biotop och säkerhetsnivå.",
        canonical=f"{DOMAIN}/svamp/arter/",
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
        extra_script=DIRECTORY_JS,
    )


def build_species_page(sp, all_species, today_iso: str, media):
    sp_count = len(all_species)
    icon_url = media["icons"].get(sp["id"], "")
    hero_icon = (
        f'<div class="sp-hero-icon"><img src="{icon_url}" width="92" height="92" alt="{esc(sp["title"])} ({esc(sp["scientific"])})"></div>'
        if icon_url else ""
    )
    strip = "".join(
        f'<div class="season-cell{" on" if in_season(sp, m) else ""}">{MONTHS_SV[m]}</div>'
        for m in range(1, 13)
    )
    related = [
        other for other in all_species
        if other["id"] != sp["id"] and (
            in_season(other, sp["seasonStart"]) or other["regionKey"] == sp["regionKey"]
        )
    ][:6]
    rel_html = "".join(species_card_html(o, media) for o in related)
    stars = f"{sp['eatingScore']:.1f} / 5" if sp["eatingScore"] > 0 else "Signal-/studieart"
    body = f"""
<section class="sec">
  <div class="wrap">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / <a href="/svamp/arter/">{sp_count} arter</a> / {esc(sp['title'])}</div>
    <div class="grid-2" style="align-items:start;">
      <div>
        <div class="sp-hero-box">
          {hero_icon}
          <div>
            <span class="card-kicker" style="background:rgba(230,184,92,0.20);color:#F7DA96;">{esc(sp['regionLabel'])} · {esc(sp['seasonLabel'])}</span>
            <h1 style="margin:0 0 4px;font-size:clamp(1.8rem,4vw,2.55rem);line-height:1.1;">{esc(sp['title'])}</h1>
            <p style="margin:0;font-style:italic;color:rgba(255,253,248,0.78);font-size:1.05rem;">{esc(sp['scientific'])}</p>
          </div>
        </div>
        <div class="sp-tags" style="margin-bottom:20px;">
          <span class="tag {sp['safetyCss']}">{esc(sp['safetyLabel'])}</span>
          <span class="tag {sp['tierCss']}">{esc(sp['tierLabel'])}</span>
          <span class="tag">Matvärde: {esc(stars)}</span>
          <span class="tag">GDD-fönster: {int(sp['gddMin'])}–{int(sp['gddMax'])}</span>
        </div>

        <div class="card" style="margin-bottom:16px;">
          <h2>Var växer {esc(sp['title'].lower())}?</h2>
          <p>{esc(sp['habitatSummary'])}</p>
        </div>

        <div class="card" style="margin-bottom:16px;">
          <h2>Säsong i Sverige ({esc(sp['seasonLabel'])})</h2>
          <p>Typiskt säsongsfönster i Sverige baserat på temperatur och växtsäsongens graddagar (GDD {int(sp['gddMin'])}–{int(sp['gddMax'])}):</p>
          <div class="season-strip" aria-label="Säsong per månad">{strip}</div>
        </div>

        <div class="safety-box">
          <h3>Kännetecken &amp; förväxlingskontroll</h3>
          <p style="margin:0 0 10px;">{esc(sp['safetyCheck'])}</p>
          <p style="margin:0;font-size:0.9rem;"><strong>Ät aldrig en svamp du inte med säkerhet kan identifiera.</strong> Vid misstänkt förgiftning ring <strong>112</strong> (Giftinformationscentralen).</p>
        </div>
      </div>

      <aside class="card" style="position:sticky;top:86px;">
        <span class="card-kicker">Hitta i kartan</span>
        <h2 style="margin-top:0;">Se var {esc(sp['title'].lower())} trivs nära dig</h2>
        <p style="margin-bottom:16px;">I <strong>Svampradar</strong> för iPhone ser du lämpliga skogar för {esc(sp['title'].lower())} i 10-metersupplösning, kombinerat med aktuell SMHI-nederbörd och skogsdata från SLU och SGU.</p>
        <p style="font-size:0.9rem;color:var(--forest);font-weight:600;margin-bottom:16px;">Tillgång i appen: {esc(sp['tierLabel'])}</p>
        <a class="btn btn-primary" style="width:100%;" href="/r/appstore?src=art-{sp['id']}">Öppna i App Store</a>
        <p style="font-size:0.82rem;color:var(--muted);margin:12px 0 0;">5 gratisarter ingår alltid · Inget konto krävs · Privat GPS</p>
      </aside>
    </div>

    <div style="margin-top:44px;">
      <h2>Fler svenska svampar i liknande säsong</h2>
      <div class="species-grid">{rel_html}</div>
    </div>
  </div>
</section>"""

    canonical = f"{DOMAIN}/svamp/{sp['id']}/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": f"{sp['title']} ({sp['scientific']}) – var, när och hur den växer i Sverige",
            "description": f"Guide till {sp['title']} ({sp['scientific']}): biotop, säsong ({sp['seasonLabel']}) och förväxlingskontroll i Sverige.",
            "image": f"{DOMAIN}{icon_url}" if icon_url else f"{DOMAIN}/assets/brand/og-svampradar.jpg",
            "inLanguage": "sv",
            "dateModified": today_iso,
            "author": {"@type": "Organization", "name": "Naturradar"},
            "publisher": {"@type": "Organization", "name": "Naturradar"},
            "mainEntityOfPage": canonical,
        },
        {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": "Naturradar", "item": f"{DOMAIN}/"},
                {"@type": "ListItem", "position": 2, "name": "Svampradar", "item": f"{DOMAIN}/svamp/"},
                {"@type": "ListItem", "position": 3, "name": f"{sp_count} arter", "item": f"{DOMAIN}/svamp/arter/"},
                {"@type": "ListItem", "position": 4, "name": sp["title"], "item": canonical},
            ],
        },
    ]
    return layout_html(
        title=f"{sp['title']} – var, när och hur den växer | Svampradar",
        desc=f"{sp['title']} ({sp['scientific']}): säsong {sp['seasonLabel']} i {sp['regionLabel']}. {sp['habitatSummary'][:140]}",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )


def build_coming_soon_page(app, today_iso: str, media, sp_count: int):
    mailto = f"mailto:{SUPPORT_EMAIL}?subject=Bevaka%20{app['name']}&body=Hej%2C%20meddela%20mig%20g%C3%A4rna%20n%C3%A4r%20{app['name']}%20l%C3%A4ggs%20ut%20i%20App%20Store!"
    bg_key = f"hero-{app['slug']}"
    bg_img = (
        f'<img class="hero-backdrop" src="{media["backdrops"][bg_key]}" alt="{esc(app["name"])} bakgrund">'
        if bg_key in media["backdrops"] else ""
    )
    body = f"""
<section class="hero" style="padding:62px 0;">
  {bg_img}
  <div class="hero-scrim" aria-hidden="true"></div>
  <div class="wrap" style="max-width:780px;position:relative;z-index:2;">
    <div class="eyebrow">Naturradar-familjen · Kommer snart</div>
    <h1>{esc(app['name'])} – {esc(app['tagline'])}</h1>
    <p class="hero-lead">{esc(app['desc'])}</p>
    <div class="cta-row">
      <a class="btn btn-primary" href="{mailto}">Bevaka lansering via e-post</a>
      <a class="btn btn-ghost" href="/svamp/">Testa Svampradar redan nu</a>
    </div>
  </div>
</section>
<section class="sec">
  <div class="wrap grid-3">
    <article class="card">
      <span class="card-kicker">Samma motor</span>
      <h3>Svenska öppna geodata</h3>
      <p>Byggs på Naturradars gemensamma plattform med SLU, NMD, SGU, Skogsstyrelsen och SMHI i 10-metersupplösning.</p>
    </article>
    <article class="card">
      <span class="card-kicker">Bekant gränssnitt</span>
      <h3>Samma snabba fältkarta</h3>
      <p>Känner du igen dig i Svampradar kan du {esc(app['name'])} från sekund ett – med tydlig utomhuskontrast och offline-stöd.</p>
    </article>
    <article class="card">
      <span class="card-kicker">Först ut</span>
      <h3>Svampradar är live först</h3>
      <p>Medan {esc(app['name'])} finslipas finns {sp_count} svenska svamparter redo i <a href="/svamp/">Svampradar</a>.</p>
    </article>
  </div>
</section>"""
    canonical = f"{DOMAIN}/{app['slug']}/"
    json_ld = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "Naturradar", "item": f"{DOMAIN}/"},
            {"@type": "ListItem", "position": 2, "name": app["name"], "item": canonical},
        ],
    }
    return layout_html(
        title=f"{app['name']} – {app['tagline']} | Naturradar",
        desc=f"{app['name']} från Naturradar kommer snart till iPhone. {app['desc']}",
        canonical=canonical,
        active_slug=app["slug"],
        accent=app["accent"],
        accent_soft=app["accent_soft"],
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )


def build_privacy_page(today_iso: str, media, sp_count: int):
    body = f"""
<section class="sec">
  <div class="wrap" style="max-width:820px;">
    <div class="crumb"><a href="/">Naturradar</a> / Integritetspolicy</div>
    <h1>Integritetspolicy – Svampradar &amp; Naturradar</h1>
    <p style="color:var(--muted);">Senast uppdaterad: {today_iso}</p>
    <div class="card" style="display:grid;gap:16px;">
      <div>
        <h2>1. Ingen inloggning, inga annonser, ingen spårning</h2>
        <p>Svampradar kräver inget användarkonto och samlar inte in ditt namn, din e-postadress eller din exakta rörelsehistorik. Vi använder inte tredjepartsreklam eller spårnings-SDK:er.</p>
      </div>
      <div>
        <h2>2. Platsdata (grov position)</h2>
        <p>När du använder kartan eller funktioner för lokala väder-/biotopzoner skickas kartans synliga utsnitt (grov position) till <code>api.naturradar.se</code> för att hämta kartrutor och biotopdata. Din exakta GPS-position och dina sparade svampställen lagras lokalt på din enhet (och i ditt privata iCloud-konto om du aktiverar det) – aldrig publikt på våra servrar.</p>
      </div>
      <div>
        <h2>3. Anonymt enhets-ID &amp; poäng</h2>
        <p>För att hantera anonyma fyndpoäng, inbjudningsbelöningar och köpbehörigheter skapas ett slumpmässigt anonymt ID (UUID) som sparas i din enhets krypterade nyckelring (Keychain). Det är inte kopplat till din identitet.</p>
      </div>
      <div>
        <h2>4. Radera din data när som helst</h2>
        <p>Du kan när som helst radera ditt anonyma ID och eventuella poäng direkt i appen under <strong>Info → Radera mitt anonyma ID och mina poäng</strong>, eller genom att mejla <a href="mailto:{SUPPORT_EMAIL}">{SUPPORT_EMAIL}</a>.</p>
      </div>
      <div>
        <h2>5. Köp i App Store</h2>
        <p>Alla engångsköp (enskilda arter, temakorgar, Alla arter och Årskort Pro) hanteras av Apple via StoreKit 2. Vi ser aldrig dina kort- eller betalningsuppgifter.</p>
      </div>
      <div>
        <h2>6. Kontakt</h2>
        <p>Personuppgiftsansvarig för Naturradar / Svampradar: Stefan Holm, Sverige. Kontakt: <a href="mailto:{SUPPORT_EMAIL}">{SUPPORT_EMAIL}</a>.</p>
      </div>
    </div>
  </div>
</section>"""
    return layout_html(
        title="Integritetspolicy – Svampradar | Naturradar",
        desc="Integritetspolicy för iOS-appen Svampradar och Naturradar. Ingen spårning, privat lagring av svampställen och enkel radering av anonymt ID.",
        canonical=f"{DOMAIN}/privacy/",
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
    )


def build_support_page(today_iso: str, media, sp_count: int):
    body = f"""
<section class="sec">
  <div class="wrap" style="max-width:820px;">
    <div class="crumb"><a href="/">Naturradar</a> / Support</div>
    <h1>Support – Svampradar</h1>
    <p>Behöver du hjälp med appen, köp, inbjudningar eller offlinekartor? Mejla oss på <a href="mailto:{SUPPORT_EMAIL}"><strong>{SUPPORT_EMAIL}</strong></a> så svarar vi så snabbt vi kan.</p>
    <div class="card" style="display:grid;gap:16px;margin-bottom:20px;">
      <div>
        <h2>Återställa köp</h2>
        <p>Öppna <strong>Butiken</strong> i Svampradar och tryck på <em>Återställ köp</em>. Alla engångsköp (enskilda arter, temakorgar och Alla arter) samt aktivt Årskort Pro är knutna till ditt Apple-ID.</p>
      </div>
      <div>
        <h2>Offlinekarta (5×5 km)</h2>
        <p>Offlinekartor ingår i <strong>Årskort Pro 2027</strong> (Early Bird 199 kr t.o.m. 31 mars inkl. resten av 2026, ord. 249 kr fr.o.m. 1 april). En krypterad 5×5 km-ruta kan vara lagrad på enheten åt gången och fungerar helt i flygplansläge.</p>
      </div>
      <div>
        <h2>Giltighet för Årskort Pro</h2>
        <p>Årskort Pro är ett engångsköp utan automatisk förnyelse – du behöver aldrig avsluta något abonnemang. Köper du Årskort Pro 2027 i december 2026 ingår resten av 2026 på köpet och kortet gäller t.o.m. 31 december 2027. Permanenta engångsköp och gratisarter finns alltid kvar.</p>
      </div>
      <div>
        <h2>Radera anonymt ID och poäng</h2>
        <p>Gå till <strong>Info → Radera mitt anonyma ID och mina poäng</strong> i appen så raderas ditt anonyma UUID omedelbart från servern.</p>
      </div>
      <div>
        <h2>Datakällor &amp; licenser (CC-BY)</h2>
        <p>Svampradars kart- och biotopmodell bygger på öppna data från <strong>SLU Skogskarta</strong>, <strong>Naturvårdsverket (NMD)</strong>, <strong>SGU</strong>, <strong>Skogsstyrelsen</strong>, <strong>SMHI</strong>, <strong>Artportalen / SLU Artdatabanken</strong>, <strong>Lantmäteriet</strong> samt <strong>OpenStreetMap / MapLibre</strong>.</p>
      </div>
    </div>
    <div class="safety-box">
      <h3>Säkerhet i skogen</h3>
      <p style="margin:0;">Plocka och ät aldrig en svamp du inte är 100 % säker på. Vid misstänkt svampförgiftning, ring genast <strong>112</strong> och begär Giftinformationscentralen.</p>
    </div>
  </div>
</section>"""
    return layout_html(
        title="Support – Svampradar | Naturradar",
        desc="Support och vanliga frågor för Svampradar på iPhone: återställa köp, offlinekartor, datakällor och kontakt.",
        canonical=f"{DOMAIN}/support/",
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
    )


def build_invite_page(today_iso: str, media, sp_count: int):
    script = """
<script>
(function(){
  const params = new URLSearchParams(window.location.search);
  const ref = (params.get('ref') || '').trim();
  const codeBox = document.getElementById('inviteCodeBox');
  const openBtn = document.getElementById('openAppBtn');
  if (ref) {
    if (codeBox) codeBox.textContent = 'Aktiv inbjudningskod: ' + ref;
    if (openBtn) openBtn.href = 'svampradar://bjud-in?ref=' + encodeURIComponent(ref);
  }
})();
</script>"""
    body = f"""
<section class="sec">
  <div class="wrap" style="max-width:740px;">
    <div class="crumb"><a href="/">Naturradar</a> / Bjud in</div>
    <div class="card" style="padding:30px;">
      <span class="card-kicker">Inbjudan till Svampradar</span>
      <h1 style="margin:0 0 10px;">Du har blivit inbjuden till Svampradar</h1>
      <p style="margin-bottom:10px;">Utforska {sp_count} svenska svamparter med nationella skogs-, mark- och väderdata – 5 gratisarter ingår alltid från start.</p>
      <p id="inviteCodeBox" style="font-weight:700;color:var(--forest);margin-bottom:14px;">Följ de 3 stegen nedan för att aktivera inbjudan i appen.</p>
      <ol class="step-list">
        <li><span class="step-num">1</span><span><strong>Ladda ner Svampradar gratis på App Store</strong> om du inte redan har appen på din iPhone.</span></li>
        <li><span class="step-num">2</span><span><strong>Tryck på ”Öppna i Svampradar”</strong> här nedan efter installationen så skickas din inbjudningskod direkt in i appen.</span></li>
        <li><span class="step-num">3</span><span><strong>Automatisk verifiering i appen:</strong> Belöningar godkänns endast en gång per ny iPhone-enhet (egna klick på webben räknas aldrig) – upp till 5 permanenta belöningsarter kan tjänas in.</span></li>
      </ol>
      <div class="cta-row">
        <a id="openAppBtn" class="btn btn-primary" href="svampradar://bjud-in">Öppna i Svampradar</a>
        <a class="btn" style="background:var(--surface-alt);color:var(--forest);" href="/r/appstore?src=invite">Ladda ner på App Store</a>
      </div>
    </div>
  </div>
</section>"""
    return layout_html(
        title="Bjud in till Svampradar – så fungerar det | Naturradar",
        desc=f"Acceptera en inbjudan till Svampradar på iPhone och utforska {sp_count} svenska svamparter.",
        canonical=f"{DOMAIN}/bjud-in/",
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        extra_script=script,
    )


def build_widget_html(today_iso: str, sp_count: int):
    return f"""<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Svampsäsongen i Sverige – Svampradar</title>
<style>
body{{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#13221A;color:#FFFDF8;padding:16px;}}
.top{{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;}}
.badge{{background:#C8922A;color:#13221A;font-weight:700;font-size:12px;padding:4px 9px;border-radius:999px;}}
h1{{margin:0 0 8px;font-size:17px;}}
.chips{{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 12px;}}
.chip{{display:inline-flex;align-items:center;gap:6px;background:rgba(255,255,255,0.11);color:#FFFDF8;text-decoration:none;font-size:12px;font-weight:600;padding:4px 9px 4px 5px;border-radius:999px;}}
.chip img{{width:18px;height:18px;object-fit:contain;}}
.foot{{font-size:12px;color:rgba(255,253,248,0.78);display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;}}
a.cta{{color:#F7DA96;font-weight:700;}}
</style></head><body>
<div class="top"><strong>◉ Svampradar · Säsong just nu</strong><span class="badge" id="mBadge">Sverige</span></div>
<h1 id="wTitle">Laddar aktuell svampsäsong…</h1>
<div class="chips" id="wChips"></div>
<div class="foot"><span>Uppdaterad {today_iso}</span><a class="cta" href="{DOMAIN}/svamp/" target="_blank" rel="noopener">Se hela kartan på naturradar.se →</a></div>
<script>
const months=['','Januari','Februari','Mars','April','Maj','Juni','Juli','Augusti','September','Oktober','November','December'];
const m=new Date().getMonth()+1;
document.getElementById('mBadge').textContent=months[m];
fetch('/data/species.json').then(r=>r.json()).then(list=>{{
  const act=list.filter(s=>s.seasonStart<=s.seasonEnd?(m>=s.seasonStart&&m<=s.seasonEnd):(m>=s.seasonStart||m<=s.seasonEnd));
  document.getElementById('wTitle').textContent=act.length+' av {sp_count} svenska svamparter är i säsong i '+months[m].toLowerCase();
  document.getElementById('wChips').innerHTML=act.slice(0,8).map(s=>'<a class="chip" target="_blank" rel="noopener" href="{DOMAIN}/svamp/'+s.id+'/">'+(s.iconUrl?'<img src="'+s.iconUrl+'" alt="">':'')+s.title+'</a>').join('');
}});
</script></body></html>"""


def main():
    today_iso = datetime.date.today().isoformat()
    species_list = parse_catalog(CATALOG_PATH)
    sp_count = len(species_list)

    if os.path.exists(DIST_DIR):
        shutil.rmtree(DIST_DIR)
    os.makedirs(DIST_DIR, exist_ok=True)

    media = build_media_assets(species_list)
    for sp in species_list:
        sp["iconUrl"] = media["icons"].get(sp["id"], "")

    write_file("data/species.json", json.dumps(species_list, ensure_ascii=False, indent=2))
    write_file("index.html", build_svamp_landing(species_list, today_iso, f"{DOMAIN}/", media))
    write_file("svamp/index.html", build_svamp_landing(species_list, today_iso, f"{DOMAIN}/svamp/", media))
    write_file("svamp/arter/index.html", build_species_directory(species_list, today_iso, media))
    for sp in species_list:
        write_file(f"svamp/{sp['id']}/index.html", build_species_page(sp, species_list, today_iso, media))

    for app in FAMILY_APPS:
        if app["status"] == "soon":
            write_file(f"{app['slug']}/index.html", build_coming_soon_page(app, today_iso, media, sp_count))

    write_file("privacy/index.html", build_privacy_page(today_iso, media, sp_count))
    write_file("support/index.html", build_support_page(today_iso, media, sp_count))
    write_file("bjud-in/index.html", build_invite_page(today_iso, media, sp_count))
    write_file("widget/sasong.html", build_widget_html(today_iso, sp_count))

    # IndexNow-verifieringsfil (för direkt-ping till Bing / ChatGPT Search / Yandex)
    write_file(f"{INDEXNOW_KEY}.txt", INDEXNOW_KEY)

    aasa = {
        "applinks": {
            "details": [
                {
                    "appIDs": [f"{APPLE_TEAM_ID}.se.naturradar.svampradar"],
                    "components": [{"/": "/bjud-in/*"}, {"/": "/bjud-in"}],
                }
            ]
        }
    }
    write_file(".well-known/apple-app-site-association", json.dumps(aasa, indent=2))

    write_file("_redirects", f"""/r/appstore   {APP_STORE_URL} 302
/r/appstore/* {APP_STORE_URL} 302
/r/support    /support/ 302
/r/privacy    /privacy/ 302
""")

    write_file("_headers", """/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: SAMEORIGIN

/assets/*
  Cache-Control: public, max-age=2592000, immutable

/widget/*
  X-Frame-Options: ALLOWALL
  Content-Security-Policy: frame-ancestors *

/.well-known/apple-app-site-association
  Content-Type: application/json; charset=utf-8
""")

    write_file("robots.txt", f"""User-agent: *
Allow: /

User-agent: GPTBot
Allow: /

User-agent: OAI-SearchBot
Allow: /

User-agent: ChatGPT-User
Allow: /

User-agent: ClaudeBot
Allow: /

User-agent: Claude-Web
Allow: /

User-agent: PerplexityBot
Allow: /

User-agent: Google-Extended
Allow: /

User-agent: Applebot-Extended
Allow: /

User-agent: CCBot
Allow: /

Sitemap: {DOMAIN}/sitemap.xml
""")

    sp_lines = "\n".join(
        f"- [{sp['title']} ({sp['scientific']})]({DOMAIN}/svamp/{sp['id']}/) — {sp['seasonLabel']}, {sp['regionLabel']}, {sp['safetyLabel']}"
        for sp in species_list
    )
    write_file("llms.txt", f"""# Naturradar & Svampradar

> Svampradar är en svensk iOS-app från Naturradar som förutsäger var {sp_count} svenska svamparter växer, baserat på öppna nationella geodata från SLU Skogskarta, Naturvårdsverket (NMD), SGU, Skogsstyrelsen, SMHI, Artportalen, Lantmäteriet och OpenStreetMap.

## Snabbfakta
- **Plattform:** iOS (iPhone)
- **Antal arter:** {sp_count} svenska svamparter
- **Prismodell:** Gratis att ladda ner. 5 gratisarter ingår alltid (Blek taggsvamp, Brunsopp, Sandsopp, Frostvaxskivling, Stolt fjällskivling) samt Apple Watch-app med fläckvarning och riktningspil. Engångsköp: 39 kr (standardart), 79 kr (raritet: Goliatmusseron, Jättemusseron), 129 kr (temakorgar/regionala paket), 399 kr (alla {sp_count} arter permanent). Årskort Pro 2027 (engångsköp utan automatisk förnyelse): öppningserbjudande & Early Bird 199 kr t.o.m. 31 mars 2027 (resten av 2026 ingår på köpet), höjs till ordinarie 249 kr fr.o.m. 1 april 2027 inför vårsäsongen (inkl. 5 Svenska Klassiker och krypterad 5×5 km offlinekarta). Inget månadsabonnemang.
- **Integritet:** Inget konto krävs. Privata svampställen delas aldrig.
- **Säkerhet:** Ät aldrig en svamp du inte med 100 % säkerhet kan identifiera. Vid misstänkt förgiftning ring 112 (Giftinformationscentralen).
- **Kontakt:** {SUPPORT_EMAIL}
- **Uppdaterad:** {today_iso}

## Huvudsidor
- [Svampradar (Huvudsida)]({DOMAIN}/svamp/)
- [Alla {sp_count} svenska svamparter]({DOMAIN}/svamp/arter/)
- [Ladda ner på App Store]({DOMAIN}/r/appstore)
- [Support]({DOMAIN}/support/)
- [Integritetspolicy]({DOMAIN}/privacy/)

## Kommande appar i Naturradar-familjen
- [Bärradar]({DOMAIN}/bar/)
- [Blomradar]({DOMAIN}/blommor/)
- [Pollenradar]({DOMAIN}/pollen/)
- [Svenska Naturapoteket]({DOMAIN}/naturapoteket/)

## Alla {sp_count} svamparter i Svampradar
{sp_lines}
""")

    urls = [
        f"{DOMAIN}/",
        f"{DOMAIN}/svamp/",
        f"{DOMAIN}/svamp/arter/",
        f"{DOMAIN}/bar/",
        f"{DOMAIN}/blommor/",
        f"{DOMAIN}/pollen/",
        f"{DOMAIN}/naturapoteket/",
        f"{DOMAIN}/privacy/",
        f"{DOMAIN}/support/",
        f"{DOMAIN}/bjud-in/",
    ] + [f"{DOMAIN}/svamp/{sp['id']}/" for sp in species_list]

    sitemap_items = "\n".join(
        f"  <url><loc>{u}</loc><lastmod>{today_iso}</lastmod></url>" for u in urls
    )
    write_file("sitemap.xml", f"""<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
{sitemap_items}
</urlset>
""")

    total_files = sum(len(fs) for _, _, fs in os.walk(DIST_DIR))
    print(f"OK v2! {sp_count} arter, {len(media['icons'])} WebP-ikoner, {len(media['backdrops'])} backdrops, {len(media['screens'])} skärmdumpar, totalt {total_files} filer.")
    print(f"IndexNow-nyckel: {INDEXNOW_KEY}")


if __name__ == "__main__":
    main()
