#!/usr/bin/env python3
"""Statisk sajtgenerator v2 för naturradar.se (Cloudflare Pages).
Läser artkatalogen direkt ur Svampradars MushroomCatalog.swift, optimerar alla
art-PNG:er och eventuella backdrops/skärmdumpar till WebP via cwebp/magick."""

import datetime
import glob
import hashlib
import html
import json
import urllib.parse
import os
import re
import shutil
import subprocess

CATALOG_PATH = "/Users/stefanh/Documents/Svampradar/Svampradar/Models/MushroomCatalog.swift"
STOREKIT_PATH = "/Users/stefanh/Documents/Svampradar/Svampradar/Svampradar.storekit"
EARLY_BIRD_END = datetime.date(2027, 3, 31)
ANNUAL_PASS_REGULAR_PRICE = 249
SPECIES_ALIASES = {
    "karljohan": ["Stensopp", "Karljohanssvamp"],
    "kantarell": ["Gul kantarell"],
    "trattkantarell": ["Höstkantarell"],
    "rodgul-trumpetsvamp": ["Rödgul trattkantarell"],
    "mandelkremla": ["Mandelkremla"],
    "gulsopp": ["Gulsopp"],
    "rimskivling": ["Rynkad tofsskivling"],
    "blamusseron": ["Blå riddarmusseron"],
}
WEB_SLUG_OVERRIDES = {
    "mandelkremla": "kantkremla",
    "gulsopp": "sammetssopp",
}
PHOTO_ROLE_LABELS = {
    "hero": "Helhet i biotop",
    "undersida": "Undersida & fot",
    "variation": "Variation / snittyta",
    "forvaxling": "Förväxlingskontrast",
}
OLDER_NAMES_SV = {
    "aspsopp": ["Röd aspsopp", "Aspsträvsopp"],
    "bjorksopp": ["Björksträvsopp", "Strävsopp"],
    "blek-kantarell": ["Blek gul kantarell"],
    "blek-ostronmussling": ["Sommarostronmussling", "Ljus ostronmussling"],
    "blek-taggsvamp": ["Gulvit taggsvamp", "Taggsvamp"],
    "blodsopp": ["Rödfotad sopp (äldre)"],
    "blomkalssvamp": ["Tallblomkålssvamp"],
    "blamusseron": ["Blå riddarmusseron", "Ametistmusseron (äldre)"],
    "blasopp": ["Blånande sopp", "Blånande rörsopp"],
    "brunsopp": ["Kastanjesopp", "Brunsammetssopp"],
    "brodticka": ["Semleticka", "Köttticka (äldre)"],
    "citronslemskivling": ["Slemsvamp", "Stor slemskivling"],
    "finluden-stensopp": ["Sommarkarljohan", "Sommarstensopp", "Ekkarljohan"],
    "fjallig-blacksvamp": ["Ätlig bläcksvamp", "Fjällbläcksvamp"],
    "frostvaxing": ["Frostvaxing", "Senvaxing"],
    "farticka": ["Fårsvamp", "Vit brödticka"],
    "goliatmusseron": ["Matsutake", "Jättemusseron (äldre svenskt namn)"],
    "granblodriska": ["Blodriska", "Läcker riska (äldre samlingsnamn)"],
    "grynsopp": ["Ringlös smörsopp", "Mjölksopp (äldre)"],
    "gronkremla": ["Björkgrönkremla", "Grågrön kremla"],
    "judasora": ["Fläderöra", "Svart skogsöra (Mu Err)"],
    "jatteroksvamp": ["Jätteäggsvamp", "Jättebovist"],
    "kantarell": ["Gul kantarell", "Skogskantarell"],
    "mandelkremla": ["Mandelkremla (äldre svenskt namn)", "Köttkremla"],
    "karljohan": ["Stensopp", "Karljohanssvamp", "Herresopp"],
    "korallticka": ["Maitake"],
    "kruskantarell": ["Grå kantarell", "Krusig trumpetsvamp"],
    "larksopp": ["Gyllensopp (äldre)", "Lärkträdssopp"],
    "mandelriska": ["Sillriska", "Sötriska (äldre)"],
    "ostronmussling": ["Ostronskivling"],
    "rimskivling": ["Rynkad tofsskivling (äldre svenskt namn)", "Rimspindling"],
    "rund-toppmurkla": ["Äkta toppmurkla", "Rundmurkla", "Ljus toppmurkla"],
    "rodbrun-stensopp": ["Tallkarljohan", "Tallstensopp"],
    "rodgul-taggsvamp": ["Brandgul taggsvamp"],
    "rodgul-trumpetsvamp": ["Rödgul trumpetsvamp", "Rödgul trattkantarell (äldre svenskt namn)"],
    "rokslojskivling": ["Granslöjskivling"],
    "gulsopp": ["Gulsopp (äldre svenskt namn)"],
    "sandsopp": ["Sandrörsopp (äldre)"],
    "sillkremla": ["Tallsillkremla", "Kräftkremla (äldre)"],
    "smorsopp": ["Ringad smörsopp", "Tallsmörsopp"],
    "snobolischampinjon": ["Åkerchampinjon (äldre)", "Anischampinjon"],
    "sommartryffel": ["Gotlandstryffel", "Bourgognetryffel"],
    "sotvaxing": ["Sotvaxskivling", "Gråbrun vaxskivling"],
    "stolt-fjallskivling": ["Parasollsvamp", "Stor fjällskivling"],
    "streckmusseron": ["Grå streckmusseron"],
    "svart-trumpetsvamp": ["Svart trumpetsvamp", "Dödens trumpet"],
    "svavelticka": ["Skogens kyckling", "Gul ekticka"],
    "tallblodriska": ["Läcker riska (äldre svenskt namn)", "Blodriska"],
    "tallskrubb": ["Rävsträvsopp", "Tallsträvsopp"],
    "tegelsopp": ["Tegelfärgad strävsopp"],
    "toppmurkla": ["Spetsig toppmurkla", "Hög toppmurkla"],
    "trattkantarell": ["Höstkantarell"],
    "vinterskivling": ["Enoki (odlad form)", "Vinternagelskivling (äldre)"],
    "varmusseron": ["Sankt Görans svamp", "Majmusseron (äldre)"],
    "zonerad-granblodriska": ["Nordlig granblodriska", "Fennoskandisk blodriska"],
}
SCIENTIFIC_SYNONYMS = {
    "aspsopp": ["Leccinum rufum", "Leccinum leucopodium", "Leccinum aurantiacum"],
    "bjorksopp": ["Boletus scaber", "Krombholziella scabra"],
    "blek-kantarell": ["Cantharellus subpruinosus", "Cantharellus cibarius var. pallens"],
    "blek-ostronmussling": ["Agaricus pulmonarius"],
    "blek-taggsvamp": ["Dentinum repandum"],
    "blodsopp": ["Neoboletus luridiformis", "Boletus erythropus", "Boletus luridiformis"],
    "blomkalssvamp": ["Clavaria crispa"],
    "blamusseron": ["Clitocybe nuda", "Collybia nuda", "Tricholoma nudum"],
    "blasopp": ["Boletus cyanescens"],
    "brunsopp": ["Boletus badius", "Xerocomus badius"],
    "brodticka": ["Polyporus confluens", "Scutiger confluens"],
    "citronslemskivling": ["Agaricus glutinosus"],
    "finluden-stensopp": ["Boletus aestivalis"],
    "fjallig-blacksvamp": ["Agaricus comatus"],
    "frostvaxing": ["Limacium hypothejum", "Agaricus hypothejus"],
    "farticka": ["Polyporus ovinus", "Scutiger ovinus"],
    "goliatmusseron": ["Tricholoma nauseosum", "Armillaria matsutake"],
    "granblodriska": ["Lactarius deliciosus var. piceae"],
    "grynsopp": ["Boletus granulatus", "Ixocomus granulatus"],
    "gronkremla": ["Russula graminicolor"],
    "judasora": ["Hirneola auricula-judae"],
    "jatteroksvamp": ["Langermannia gigantea", "Lycoperdon giganteum"],
    "kantarell": ["Merulius cantharellus", "Agaricus cantharellus"],
    "mandelkremla": ["Russula mitis"],
    "karljohan": ["Boletus bulbosus", "Dictyopus edulis"],
    "korallticka": ["Polyporus frondosus", "Polypilus frondosus"],
    "kruskantarell": ["Pseudocraterellus undulatus", "Craterellus sinuosus"],
    "larksopp": ["Boletus grevillei", "Boletus elegans", "Suillus elegans"],
    "mandelriska": ["Lactarius volemus"],
    "ostronmussling": ["Agaricus ostreatus"],
    "rimskivling": ["Rozites caperatus", "Pholiota caperata"],
    "rund-toppmurkla": ["Morchella vulgaris", "Phallus esculentus"],
    "rodbrun-stensopp": ["Boletus pinicola", "Boletus edulis var. pinicola"],
    "rodgul-taggsvamp": ["Hydnum repandum var. rufescens", "Dentinum rufescens"],
    "rodgul-trumpetsvamp": ["Cantharellus lutescens", "Cantharellus aurora", "Craterellus aurora"],
    "rokslojskivling": ["Naematoloma capnoides"],
    "gulsopp": ["Boletus subtomentosus"],
    "sandsopp": ["Boletus variegatus", "Ixocomus variegatus"],
    "sillkremla": ["Russula erythropus"],
    "smorsopp": ["Boletus luteus", "Ixocomus luteus"],
    "snobolischampinjon": ["Psalliota arvensis"],
    "sommartryffel": ["Tuber uncinatum"],
    "sotvaxing": ["Limacium camarophyllum", "Hygrophorus caprinus"],
    "stolt-fjallskivling": ["Lepiota procera"],
    "streckmusseron": ["Agaricus portentosus"],
    "svart-trumpetsvamp": ["Cantharellus cornucopioides"],
    "svavelticka": ["Polyporus sulphureus"],
    "tallblodriska": ["Agaricus deliciosus"],
    "tallskrubb": ["Boletus vulpinus", "Krombholziella vulpina"],
    "tegelsopp": ["Leccinum testaceoscabrum", "Boletus versipellis"],
    "toppmurkla": ["Morchella conica"],
    "trattkantarell": ["Cantharellus tubaeformis", "Cantharellus infundibuliformis"],
    "vinterskivling": ["Collybia velutipes"],
    "varmusseron": ["Tricholoma gambosum", "Lyophyllum gambosum"],
    "zonerad-granblodriska": ["Lactarius deterrimus (tidigare inkluderad)"],
}
ICONS_SRC_DIR = "/Users/stefanh/Projects/mushroom/public/icons"
XCASSETS_DIR = "/Users/stefanh/Documents/Svampradar/Svampradar/Assets.xcassets"
SITE_DIR = "/Users/stefanh/Projects/mushroom/site"
ASSETS_DIR = os.path.join(SITE_DIR, "assets")
PHOTOS_MANIFEST_PATH = os.path.join(SITE_DIR, "data", "photos_manifest.json")
PHOTOS_CACHE_DIR = os.path.join(ASSETS_DIR, "photos")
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
APP_LIVE = False  # Ändra till True när Svampradar v1.0 är publicerad på App Store
APP_LAUNCH_ETA = "Beräknas klar december 2026"
APPLE_SVG_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.96 6.32c.69-.84 1.16-2 1.03-3.17-.99.04-2.19.66-2.9 1.5-.63.73-1.19 1.92-1.04 3.06 1.11.09 2.22-.56 2.91-1.39z"/></svg>'


def render_hero_app_cta(src: str) -> str:
    if APP_LIVE:
        return (
            f'<a class="btn btn-primary" href="/r/appstore?src={src}">'
            f'{APPLE_SVG_ICON} Ladda ner på App Store</a>'
        )
    return (
        f'<span id="app-status" class="btn btn-primary" role="status" '
        f'style="cursor:default;opacity:0.95;">'
        f'{APPLE_SVG_ICON} Snart på App Store · {APP_LAUNCH_ETA}</span>'
    )


def render_hero_launch_notice() -> str:
    if APP_LIVE:
        return ""
    return (
        f'<p style="margin:10px 0 0;font-size:0.9rem;color:var(--muted);">'
        f'<strong>Status:</strong> Svampradar v1.0 granskas just nu av Apple ({APP_LAUNCH_ETA}). '
        f'Under tiden kan du utforska webbkartan och alla svamparter direkt här på sidan.</p>'
    )


def render_footer_app_links() -> str:
    if APP_LIVE:
        return (
            '<li><a href="/r/appstore?src=footer">Ladda ner på App Store</a></li>\n'
            f'          <li><a href="{APP_STORE_URL}?action=write-review" target="_blank" rel="noopener">Betygsätt på App Store</a></li>'
        )
    return f'<li><span style="opacity:0.85;">Snart på App Store ({APP_LAUNCH_ETA})</span></li>'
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
RARITY_SPECIES = {"goliatmusseron"}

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
        "tab": "Svampradar",
        "status": "live",
        "icon": "/assets/brand/icon-svampradar.png?v=3",
        "logo": "/assets/brand/logo-svampradar.png?v=3",
        "forest": "#112018",
        "moss": "#2B593D",
        "accent": "#C8922A",
        "accent_hi": "#E6B85C",
        "accent_soft": "#F4E7CC",
        "tagline": "Hitta svamp – direkt i skogen",
        "desc": "Förutsäger var svenska svamparter trivs utifrån SLU, NMD, SGU, Skogsstyrelsen och SMHI.",
    },
    {
        "slug": "bar",
        "name": "Bärradar",
        "tab": "Bärradar",
        "status": "soon",
        "icon": "/assets/brand/icon-barradar.png?v=3",
        "logo": "/assets/brand/logo-barradar.png?v=3",
        "forest": "#171B2E",
        "moss": "#344275",
        "accent": "#C43E52",
        "accent_hi": "#DF9438",
        "accent_soft": "#F6E1E4",
        "tagline": "Blåbär, lingon, hjortron och smultron i rätt marktyp",
        "desc": "Samma svenska geodata-motor för skogens bär – från blöt myrmark för hjortron till gammal tallhed för lingon och blåbär.",
    },
    {
        "slug": "blommor",
        "name": "Blomradar",
        "tab": "Blomradar",
        "status": "soon",
        "icon": "/assets/brand/icon-blomradar.png?v=3",
        "logo": "/assets/brand/logo-blomradar.png?v=3",
        "forest": "#192B24",
        "moss": "#4A745C",
        "accent": "#C75B7A",
        "accent_hi": "#E5B84B",
        "accent_soft": "#F6E2E8",
        "tagline": "Vilda svenska blommor, orkidéer och vårtecken",
        "desc": "Följ blomningen genom hela Sverige med jordarter, kalkmark och växtsäsongens graddagar (GDD).",
    },
    {
        "slug": "pollen",
        "name": "Pollenradar",
        "tab": "Pollenradar",
        "status": "soon",
        "icon": "/assets/brand/icon-pollenradar.png?v=3",
        "logo": "/assets/brand/logo-pollenradar.png?v=3",
        "forest": "#12263A",
        "moss": "#2D6786",
        "accent": "#D9822B",
        "accent_hi": "#73B3C4",
        "accent_soft": "#F6E7D6",
        "tagline": "Lokala pollenrisker utifrån verklig trädtäthet",
        "desc": "Kombinerar björk-, al-, hassel- och gräsvolym från SLU Skogskarta med vind, nederbörd och temperatur.",
    },
    {
        "slug": "naturapoteket",
        "name": "Svenska Naturapoteket",
        "tab": "Örtradar",
        "status": "soon",
        "icon": "/assets/brand/icon-ortradar.png?v=3",
        "logo": "/assets/brand/logo-ortradar.png?v=3",
        "forest": "#1B271F",
        "moss": "#4C6B49",
        "accent": "#B86B43",
        "accent_hi": "#D9B468",
        "accent_soft": "#F2E4DC",
        "tagline": "Vilda örter, ätliga växter och nordisk flora",
        "desc": "Hitta och lär känna vilda svenska nytto- och kryddväxter i rätt biotop med tydliga förväxlingsvarningar.",
    },
]


def esc(s: str) -> str:
    return html.escape(str(s), quote=True)


def run_quiet(cmd):
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)


WATCH_XCASSETS_DIR = "/Users/stefanh/Documents/Svampradar/SvampradarWatch Watch App/Assets.xcassets"
STICKERS_SRC_DIR = os.path.expanduser("~/Downloads/svampradar_30_stickers_png")
CIRCLE_ICONS_DIR = "/Users/stefanh/Projects/mushroom/public/icons.bak_circle_icons"

def find_source_icon(slug: str):
    candidates = ICON_ALIASES.get(slug, [slug])
    xc_roots = [d for d in (XCASSETS_DIR, WATCH_XCASSETS_DIR) if os.path.isdir(d)]
    # 1. Sök i iOS- och Watch-Assets.xcassets (pin-, wpin- och rena .imageset)
    for root in xc_roots:
        for cand in candidates:
            for folder in (f"pin-{cand}.imageset", f"wpin-{cand}.imageset", f"{cand}.imageset"):
                hits = glob.glob(os.path.join(root, "**", folder, "*.png"), recursive=True)
                if hits:
                    return max(hits, key=os.path.getsize)
    # 2. Fallback till kända lokala ikon-/sticker-mappar
    flat_dirs = [d for d in (ICONS_SRC_DIR, STICKERS_SRC_DIR, CIRCLE_ICONS_DIR) if os.path.isdir(d)]
    for d in flat_dirs:
        for cand in candidates:
            for ext in (".png", ".webp"):
                hits = glob.glob(os.path.join(d, "**", f"{cand}{ext}"), recursive=True)
                if hits:
                    return max(hits, key=os.path.getsize)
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
    app_icon_hits = sorted(glob.glob(os.path.join(XCASSETS_DIR, "*AppIcon*.appiconset", "*1024*.png")))
    app_icon_src = next((h for h in app_icon_hits if os.path.basename(h) == "AppIcon-1024.png"), app_icon_hits[0] if app_icon_hits else None)
    if app_icon_src:
        run_quiet(["magick", app_icon_src, "-resize", "180x180", os.path.join(out_brand, "apple-touch-icon.png")])
        run_quiet(["magick", app_icon_src, "-resize", "64x64", os.path.join(out_brand, "favicon.png")])
        run_quiet(["cwebp", "-quiet", "-q", "88", "-resize", "192", "192", app_icon_src, "-o", os.path.join(out_brand, "appicon.webp")])

    # 2b. Uniform family brand PNGs (site/assets/brand/icon-*.png & logo-*.png -> dist/assets/brand/)
    brand_src_dir = os.path.join(ASSETS_DIR, "brand")
    if os.path.isdir(brand_src_dir):
        for bf in sorted(os.listdir(brand_src_dir)):
            if (bf.lower().endswith(".png") and bf.startswith(("icon-", "logo-"))) or (bf.lower().endswith(".svg") and bf.startswith("topo-")):
                shutil.copy2(os.path.join(brand_src_dir, bf), os.path.join(out_brand, bf))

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
            run_quiet(["cwebp", "-quiet", "-q", "82", "-resize", width, "0", src, "-o", dst])
            digest = hashlib.md5(open(dst, "rb").read()).hexdigest()[:8]
            screen_urls[stem] = f"/assets/screens/{stem}.webp?v={digest}"

    # 5. Kopiera statiska bakgrunder, biotopbilder och badges till dist/assets/
    for _sub in ("bg", "habitats", "badges", "baskets", "counties"):
        _src_dir = os.path.join(ASSETS_DIR, _sub)
        _dst_dir = os.path.join(DIST_DIR, "assets", _sub)
        if os.path.isdir(_src_dir):
            os.makedirs(_dst_dir, exist_ok=True)
            for _fn in sorted(os.listdir(_src_dir)):
                _sf = os.path.join(_src_dir, _fn)
                if os.path.isfile(_sf):
                    shutil.copy2(_sf, os.path.join(_dst_dir, _fn))

    return {
        "icons": icon_urls,
        "backdrops": backdrop_urls,
        "screens": screen_urls,
        "hasAppIcon": bool(app_icon_src),
        "hasOgImage": os.path.isfile(og_dst),
    }


def build_cc_photos(species_list):
    """Laddar ner och konverterar enbart manuellt QA-godkända CC-foton ur site/data/photos_manifest.json till lokal WebP."""
    if not os.path.exists(PHOTOS_MANIFEST_PATH):
        return {}
    import urllib.request
    manifest = json.load(open(PHOTOS_MANIFEST_PATH, encoding="utf-8"))
    sp_map = manifest.get("species") or {}
    os.makedirs(PHOTOS_CACHE_DIR, exist_ok=True)
    dist_photos_dir = os.path.join(DIST_DIR, "assets", "photos")
    os.makedirs(dist_photos_dir, exist_ok=True)

    valid_ids = {sp["id"] for sp in species_list}
    headers = {"User-Agent": "Naturradar-CC-Builder/1.0 (https://naturradar.se; support@naturradar.se)"}
    result = {}

    for slug, items in sp_map.items():
        if slug not in valid_ids or not isinstance(items, list):
            continue
        approved = []
        for idx, it in enumerate(items[:4], 1):
            lic_name = (it.get("licenseName") or "").strip()
            if not any(k in lic_name for k in ("CC0", "CC BY")):
                continue
            if "NC" in lic_name.upper() or "ND" in lic_name.upper():
                continue
            dl_url = (it.get("downloadUrl") or "").strip()
            if not dl_url.startswith("http"):
                continue
            h8 = hashlib.sha256(dl_url.encode("utf-8")).hexdigest()[:8]
            fname = f"{slug}-{idx}-{h8}.webp"
            cache_webp = os.path.join(PHOTOS_CACHE_DIR, fname)
            if not os.path.exists(cache_webp) or os.path.getsize(cache_webp) < 1024:
                tmp_raw = os.path.join(PHOTOS_CACHE_DIR, f".tmp_{slug}_{idx}_{h8}")
                tmp_jpg = tmp_raw + ".jpg"
                try:
                    req = urllib.request.Request(dl_url, headers=headers)
                    with urllib.request.urlopen(req, timeout=25) as resp:
                        open(tmp_raw, "wb").write(resp.read())
                    subprocess.run(["sips", "-s", "format", "jpeg", "-Z", "1200", tmp_raw, "--out", tmp_jpg], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    subprocess.run(["cwebp", "-quiet", "-q", "82", "-metadata", "none", tmp_jpg, "-o", cache_webp], check=True)
                except Exception as e:
                    print(f"Varning CC-bild {slug} #{idx} hoppades över: {e}")
                    continue
                finally:
                    for tmp in (tmp_raw, tmp_jpg):
                        if os.path.exists(tmp):
                            os.remove(tmp)
            shutil.copy2(cache_webp, os.path.join(dist_photos_dir, fname))
            approved.append({
                "url": f"/assets/photos/{fname}",
                "role": it.get("role") or "hero",
                "roleLabel": PHOTO_ROLE_LABELS.get(it.get("role") or "hero", "Fältfoto"),
                "alt": (it.get("alt") or "").strip(),
                "author": (it.get("author") or "Okänd fotograf").strip(),
                "source": (it.get("source") or "Creative Commons").strip(),
                "sourceUrl": (it.get("sourceUrl") or "").strip(),
                "licenseName": lic_name,
                "licenseUrl": (it.get("licenseUrl") or "https://creativecommons.org/licenses/by/4.0/").strip(),
                "place": (it.get("place") or "").strip(),
            })
        if approved:
            result[slug] = approved
    return result


def get_storekit_pricing(path: str = STOREKIT_PATH, today: datetime.date = None):
    today = today or datetime.date.today()
    data = json.load(open(path, encoding="utf-8"))
    by_id = {p.get("productID"): int(float(p.get("displayPrice", 0))) for p in data.get("products", [])}
    for req in ("single.species", "goliatmusseron_solo", "all", "topspots.2027", "blandad_korg_1"):
        assert req in by_id, f"Saknar StoreKit-produkt '{req}' i {path}"
    basket_price = by_id["blandad_korg_1"]
    basket_count = sum(
        1 for pid, price in by_id.items()
        if price == basket_price and pid not in ("single.species", "goliatmusseron_solo", "all", "topspots.2027")
    )
    pass_eb = by_id["topspots.2027"]
    pass_reg = ANNUAL_PASS_REGULAR_PRICE
    eb_active = today <= EARLY_BIRD_END
    return {
        "single": by_id["single.species"],
        "rarity": by_id["goliatmusseron_solo"],
        "basket": basket_price,
        "basketCount": basket_count,
        "all": by_id["all"],
        "passEb": pass_eb,
        "passReg": pass_reg,
        "passCurrent": pass_eb if eb_active else pass_reg,
        "earlyBirdActive": eb_active,
    }


def species_display_title(sp) -> str:
    title_lc = (sp.get("title") or "").strip().lower()
    aliases = [a for a in (sp.get("aliases") or []) if a.strip().lower() != title_lc]
    if aliases:
        return f"{sp['title']} ({', '.join(a.lower() for a in aliases)})"
    return sp["title"]


def species_season_full(sp) -> str:
    s, e = sp["seasonStart"], sp["seasonEnd"]
    if s and e:
        return f"{MONTHS_FULL_SV[s]}–{MONTHS_FULL_SV[e]}"
    return "året runt"


def split_safety_check(sp):
    raw = (sp.get("safetyCheck") or "").strip()
    habitat_detail = sp.get("habitatSummary") or ""
    m_hab = re.search(r"(?:^|\.\s*)Habitat:\s*(.+)$", raw, re.I)
    if m_hab:
        habitat_detail = m_hab.group(1).strip().rstrip(".")
        core = raw[:m_hab.start()].strip().rstrip(".")
    else:
        core = raw.rstrip(".")

    sents = [s.strip().rstrip(".") for s in re.split(r"(?<=[.!?])\s+", core) if s.strip()]
    look_kw = ("skilj", "förväxl", "gift", "oätlig", "bitter", "undvik", "varning", "se upp", "rödlist", "kontroll")
    traits, lookalikes = [], []
    for s in sents:
        if any(k in s.lower() for k in look_kw):
            lookalikes.append(s)
        else:
            traits.append(s)

    traits_txt = (". ".join(traits) + ".") if traits else (core + "." if core else sp["habitatSummary"])
    look_txt = (". ".join(lookalikes) + ".") if lookalikes else (
        f"Kontrollera alltid {sp['title'].lower()}s kännetecken mot närstående arter före eventuell användning."
    )
    return traits_txt, look_txt, habitat_detail


def build_species_answer_text(sp) -> str:
    disp = species_display_title(sp)
    region_lc = sp["regionLabel"].lower()
    region_phrase = "hela Sverige" if region_lc == "hela sverige" else f"främst {region_lc}"
    hab = (sp.get("habitatSummary") or "").strip().rstrip(".")
    hab_lc = hab[0].lower() + hab[1:] if hab else "lämplig skogsmark"
    season_full = species_season_full(sp)
    safety_lc = sp["safetyLabel"].lower()
    _, look_txt, _ = split_safety_check(sp)
    return (
        f"{disp} ({sp['scientific']}) växer i {region_phrase} med fokus på {hab_lc}. "
        f"Säsongen pågår normalt {season_full} (GDD {int(sp['gddMin'])}–{int(sp['gddMax'])}). "
        f"Arten klassas som {safety_lc} i Svampradar. {look_txt}"
    )


def pick_related_species(sp, all_species, limit: int = 6):
    my_genus = (sp.get("scientific") or "").split(" ")[0].lower()
    my_hab = species_habitat_key(sp)
    my_check = (sp.get("safetyCheck") or "").lower()
    scored = []
    for other in all_species:
        if other["id"] == sp["id"]:
            continue
        score = 0
        other_genus = (other.get("scientific") or "").split(" ")[0].lower()
        if my_genus and other_genus == my_genus:
            score += 50
        if other["title"].lower() in my_check or sp["title"].lower() in (other.get("safetyCheck") or "").lower():
            score += 45
        if species_habitat_key(other) == my_hab:
            score += 15
        if other["regionKey"] == sp["regionKey"]:
            score += 10
        if in_season(other, sp["seasonStart"]) or in_season(other, sp["seasonEnd"]):
            score += 8
        scored.append((-score, other["title"].lower(), other))
    scored.sort(key=lambda t: (t[0], t[1]))
    return [t[2] for t in scored[:limit]]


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

        pr = get_storekit_pricing()
        if slug in FREE_SPECIES:
            tier_label = "Ingår gratis"
            tier_css = "free"
        elif slug in KLASSIKER_SPECIES:
            tier_label = "Svenska Klassiker (Årskort Pro / korg)"
            tier_css = "klassiker"
        elif slug in RARITY_SPECIES:
            tier_label = f"Raritet ({pr['rarity']} kr / Alla arter)"
            tier_css = "rarity"
        else:
            tier_label = f"Enkelart ({pr['single']} kr) / Korg / Alla arter"
            tier_css = "pack"

        profiles[slug] = {
            "id": slug,
            "urlSlug": WEB_SLUG_OVERRIDES.get(slug, slug),
            "title": str_field("title") or slug.replace("-", " ").title(),
            "aliases": SPECIES_ALIASES.get(slug, []),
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
    assert len(ordered) == 55, f"Förväntade exakt 55 arter ur MushroomCatalog.swift, hittade {len(ordered)}"
    ordered.sort(key=lambda x: x["title"].lower())
    return ordered


def in_season(sp, month: int) -> bool:
    s, e = sp["seasonStart"], sp["seasonEnd"]
    if s <= e:
        return s <= month <= e
    return month >= s or month <= e



SWEDISH_COUNTIES = [
    {"slug": "stockholm", "name": "Stockholms län", "zone": "southCentral", "calcareous": True},
    {"slug": "uppsala", "name": "Uppsala län", "zone": "southCentral", "calcareous": True},
    {"slug": "sodermanland", "name": "Södermanlands län", "zone": "southCentral", "calcareous": False},
    {"slug": "ostergotland", "name": "Östergötlands län", "zone": "southCentral", "calcareous": True},
    {"slug": "jonkoping", "name": "Jönköpings län", "zone": "south", "calcareous": False},
    {"slug": "kronoberg", "name": "Kronobergs län", "zone": "south", "calcareous": False},
    {"slug": "kalmar", "name": "Kalmar län", "zone": "south", "calcareous": True},
    {"slug": "gotland", "name": "Gotlands län", "zone": "south", "calcareous": True},
    {"slug": "blekinge", "name": "Blekinge län", "zone": "south", "calcareous": False},
    {"slug": "skane", "name": "Skåne län", "zone": "south", "calcareous": True},
    {"slug": "halland", "name": "Hallands län", "zone": "south", "calcareous": False},
    {"slug": "vastra-gotaland", "name": "Västra Götalands län", "zone": "southCentral", "calcareous": True},
    {"slug": "varmland", "name": "Värmlands län", "zone": "southCentral", "calcareous": False},
    {"slug": "orebro", "name": "Örebro län", "zone": "southCentral", "calcareous": False},
    {"slug": "vastmanland", "name": "Västmanlands län", "zone": "southCentral", "calcareous": False},
    {"slug": "dalarna", "name": "Dalarnas län", "zone": "northCentral", "calcareous": True},
    {"slug": "gavleborg", "name": "Gävleborgs län", "zone": "northCentral", "calcareous": False},
    {"slug": "vasternorrland", "name": "Västernorrlands län", "zone": "northCentral", "calcareous": False},
    {"slug": "jamtland", "name": "Jämtlands län", "zone": "subalpine", "calcareous": True},
    {"slug": "vasterbotten", "name": "Västerbottens län", "zone": "northCentral", "calcareous": False},
    {"slug": "norrbotten", "name": "Norrbottens län", "zone": "subalpine", "calcareous": False},
]


def parse_packs_from_habitat(species_list):
    """Läser korgdefinitionerna (PACK_DEFS) direkt ur src/habitat.ts och berikar species_list."""
    import difflib
    hab_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src", "habitat.ts")
    raw = open(hab_path, encoding="utf-8").read()
    m = re.search(r"const\s+PACK_DEFS[^=]*=\s*\[(.*?)\n\];", raw, re.S)
    assert m, f"Kunde inte hitta PACK_DEFS i {hab_path}"

    pr = get_storekit_pricing()
    sp_by_id = {sp["id"]: sp for sp in species_list}
    all_ids = list(sp_by_id.keys())
    alias_map = {
        "jattemusseron": "goliatmusseron",
        "snobolischampinjon": "snobollschampinjon",
    }

    def resolve_sp_id(raw_id: str) -> str:
        if raw_id in sp_by_id:
            return raw_id
        mapped = alias_map.get(raw_id, raw_id)
        if mapped in sp_by_id:
            return mapped
        cand = difflib.get_close_matches(raw_id, all_ids, n=1, cutoff=0.78)
        if cand:
            return cand[0]
        return ""

    packs = []
    entry_re = re.compile(
        r'\[\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*\[([^\]]*)\]\s*\]',
        re.S,
    )
    for em in entry_re.finditer(m.group(1)):
        pid, label, price_s, kind, sp_block = em.groups()
        if kind not in ("mixed", "regional"):
            continue
        raw_sids = re.findall(r'"([^"]+)"', sp_block)
        resolved = []
        for rsid in raw_sids:
            rid = resolve_sp_id(rsid)
            if rid and rid not in resolved:
                resolved.append(rid)
        if not resolved:
            continue
        price_sek = int(price_s)
        loose_price = len(resolved) * pr["single"]
        savings = max(0, loose_price - price_sek)
        short_title = label.split("—", 1)[1].strip() if "—" in label else label
        short_num = label.split("—", 1)[0].strip() if "—" in label else "Svampkorg"
        pack_obj = {
            "id": pid,
            "label": label,
            "shortNum": short_num,
            "shortTitle": short_title,
            "priceSek": price_sek,
            "loosePriceSek": loose_price,
            "savingsSek": savings,
            "speciesIds": resolved,
        }
        packs.append(pack_obj)
        for sid in resolved:
            sp = sp_by_id[sid]
            sp["packId"] = pid
            sp["packLabel"] = label
            sp["packShortTitle"] = short_title
            sp["packPrice"] = price_sek
            sp["packLoosePrice"] = loose_price
            sp["packSavings"] = savings
            sp["packSpeciesIds"] = resolved

    assert len(packs) >= 10, f"Förväntade minst 10 blandade korgar från PACK_DEFS, hittade {len(packs)}"
    return packs


def _months_until(sp, month: int) -> int:
    if in_season(sp, month):
        return 0
    s = sp.get("seasonStart") or 1
    return (s - month) % 12


def rank_baskets_for_month(packs, species_list, month: int, limit: int = 3):
    sp_by_id = {sp["id"]: sp for sp in species_list}
    scored = []
    for idx, pk in enumerate(packs):
        sps = [sp_by_id[sid] for sid in pk["speciesIds"] if sid in sp_by_id]
        in_now = [sp for sp in sps if in_season(sp, month)]
        soon = [sp for sp in sps if _months_until(sp, month) in (1, 2)]
        has_klassiker = sum(1 for sp in in_now if sp["id"] in KLASSIKER_SPECIES)
        score = len(in_now) * 10 + has_klassiker * 3 + len(soon) * 2 + (pk["savingsSek"] / 100.0)
        scored.append((score, len(in_now), -idx, pk, in_now))
    scored.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)
    return [(item[3], len(item[4])) for item in scored[:limit]]


def _basket_card_html(pk, sp_by_id, media, month: int, src_prefix: str = "korg-home") -> str:
    sps = [sp_by_id[sid] for sid in pk["speciesIds"] if sid in sp_by_id]
    active_cnt = sum(1 for sp in sps if in_season(sp, month))
    month_name = MONTHS_FULL_SV[month]
    if active_cnt > 0:
        season_kicker = f"{active_cnt} av {len(sps)} arter i säsong i {month_name}"
    else:
        season_kicker = f"Redo inför kommande säsong · {len(sps)} arter"
    chips = " ".join(
        f'<a class="bk-sp-chip{" is-now" if in_season(sp, month) else ""}" href="/svamp/{sp["urlSlug"]}/">'
        f'<img src="{media["icons"].get(sp["id"], "")}" width="20" height="20" loading="lazy" alt="">'
        f'<span>{esc(species_display_title(sp))}</span></a>'
        for sp in sps
    )
    return f"""<article class="card bk-card reveal">
  <div class="bk-top">
    <span class="card-kicker">{esc(season_kicker)}</span>
    <div class="bk-hero-row">
      <div class="bk-art"><img src="/assets/baskets/{pk['id']}.png" width="130" height="130" loading="lazy" alt="{esc(pk['shortTitle'])}"></div>
      <span class="bk-save-pill"><span class="bk-save-lbl">Spara</span><span class="bk-save-amt">{pk['savingsSek']} kr</span></span>
    </div>
  </div>
  <h3 class="bk-title">{esc(pk['shortTitle'])}</h3>
  <p class="bk-sub">{esc(pk['shortNum'])} · Engångsköp med {len(sps)} permanenta arter</p>
  <div class="bk-price-row">
    <span class="bk-price-now">{pk['priceSek']} kr</span>
    <span class="bk-price-was">{pk['loosePriceSek']} kr löst</span>
  </div>
  <div class="bk-chips" aria-label="Arter i korgen">{chips}</div>
  <div class="bk-actions">
    <a class="btn btn-primary" href="/r/appstore?src={src_prefix}-{pk['id']}">Lås upp korgen i appen</a>
  </div>
</article>"""


def build_baskets_page(species_list, packs, today_iso: str, media):
    sp_count = len(species_list)
    sp_by_id = {sp["id"]: sp for sp in species_list}
    pr = get_storekit_pricing()
    now_m = datetime.date.today().month
    default_county = SWEDISH_COUNTIES[1]  # Uppsala län

    def score_sp_county(sp, county, month):
        in_now = in_season(sp, month)
        rk = sp.get("regionKey", "nationwide")
        zone = county["zone"]
        if rk == "nationwide":
            r_pts = 4
        elif rk == "calcareous":
            r_pts = 5 if county["calcareous"] else 1
        elif rk == zone:
            r_pts = 5
        elif (zone == "south" and rk == "southCentral") or (zone == "southCentral" and rk in ("south", "northCentral")) or (zone == "northCentral" and rk in ("southCentral", "subalpine")) or (zone == "subalpine" and rk == "northCentral"):
            r_pts = 3
        else:
            r_pts = 0
        dist = _months_until(sp, month)
        s_pts = 20 if in_now else max(0, 8 - dist * 2)
        bonus = 2 if sp["id"] in KLASSIKER_SPECIES else (1 if sp.get("packId") else 0)
        return (s_pts + r_pts + bonus + float(sp.get("eatingScore") or 0) * 0.4, in_now)

    ranked_init = sorted(
        species_list,
        key=lambda sp: (score_sp_county(sp, default_county, now_m)[0], sp["title"]),
        reverse=True,
    )[:5]

    init_top5_html = "".join(
        f'<a class="sp-card" href="/svamp/{sp["urlSlug"]}/">'
        f'<div class="sp-thumb"><img src="{media["icons"].get(sp["id"], "")}" width="52" height="52" loading="lazy" alt=""></div>'
        f'<div class="sp-meta">'
        f'<div class="sp-title">{esc(species_display_title(sp))}</div>'
        f'<div class="sp-sci">{esc(sp["habitatSummary"])}</div>'
        f'<div class="sp-tags">'
        f'<span class="tag{" free" if in_season(sp, now_m) else ""}">{"I säsong i " + MONTHS_FULL_SV[now_m] if in_season(sp, now_m) else "Säsong: " + sp["seasonLabel"]}</span>'
        f'<span class="tag">{esc(sp.get("packShortTitle") or ("Ingår gratis" if sp["isFree"] else "Enskild art"))}</span>'
        f'</div></div></a>'
        for sp in ranked_init
    )

    best_pack = rank_baskets_for_month(packs, species_list, now_m, limit=1)[0][0]
    all_baskets_html = "".join(_basket_card_html(pk, sp_by_id, media, now_m, src_prefix="korg-sida") for pk in packs)

    county_options = "".join(
        f'<option value="{c["slug"]}"{" selected" if c["slug"] == default_county["slug"] else ""}>{esc(c["name"])}</option>'
        for c in SWEDISH_COUNTIES
    )
    month_options = "".join(
        f'<option value="{m}"{" selected" if m == now_m else ""}>{MONTHS_FULL_SV[m].capitalize()}</option>'
        for m in range(1, 13)
    )

    counties_json = json.dumps(SWEDISH_COUNTIES, ensure_ascii=False)
    baskets_js = f"""
<script>
(function(){{
  const COUNTIES = {counties_json};
  const MONTHS_FULL = ['', 'januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
  const countySel = document.getElementById('korgCountySelect');
  const monthSel = document.getElementById('korgMonthSelect');
  const heading = document.getElementById('korgTop5Heading');
  const sub = document.getElementById('korgTop5Sub');
  const top5Box = document.getElementById('korgTop5Grid');
  const recBox = document.getElementById('korgRecommendedBox');
  const allGrid = document.getElementById('korgAllGrid');
  if (!countySel || !monthSel || !top5Box) return;

  function esc(s){{ return String(s||'').replace(/[&<>"']/g, c => ({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}}[c])); }}
  function inMonth(sp, m){{ return sp.seasonStart <= sp.seasonEnd ? (m >= sp.seasonStart && m <= sp.seasonEnd) : (m >= sp.seasonStart || m <= sp.seasonEnd); }}
  function monthsUntil(sp, m){{ if (inMonth(sp, m)) return 0; return ((sp.seasonStart || 1) - m + 12) % 12; }}
  function scoreSp(sp, county, m){{
    const now = inMonth(sp, m);
    const rk = sp.regionKey || 'nationwide';
    const z = county.zone;
    let r = 0;
    if (rk === 'nationwide') r = 4;
    else if (rk === 'calcareous') r = county.calcareous ? 5 : 1;
    else if (rk === z) r = 5;
    else if ((z==='south'&&rk==='southCentral')||(z==='southCentral'&&(rk==='south'||rk==='northCentral'))||(z==='northCentral'&&(rk==='southCentral'||rk==='subalpine'))||(z==='subalpine'&&rk==='northCentral')) r = 3;
    const s = now ? 20 : Math.max(0, 8 - monthsUntil(sp, m) * 2);
    const b = sp.packId ? 1.5 : 0;
    return s + r + b + (Number(sp.eatingScore) || 0) * 0.4;
  }}

  const params = new URLSearchParams(window.location.search);
  const qLan = params.get('lan');
  const qManad = Number(params.get('manad'));
  if (qLan && COUNTIES.some(c => c.slug === qLan)) countySel.value = qLan;
  if (qManad >= 1 && qManad <= 12) monthSel.value = String(qManad);
  else monthSel.value = String(new Date().getMonth() + 1);

  Promise.all([
    fetch('/data/species.json').then(r => r.json()),
    fetch('/data/baskets.json').then(r => r.json())
  ]).then(([species, packs]) => {{
    const byId = Object.fromEntries(species.map(s => [s.id, s]));

    function render(){{
      const county = COUNTIES.find(c => c.slug === countySel.value) || COUNTIES[0];
      const m = Number(monthSel.value) || (new Date().getMonth() + 1);
      const mName = MONTHS_FULL[m];

      const u = new URL(window.location.href);
      u.searchParams.set('lan', county.slug);
      u.searchParams.set('manad', String(m));
      window.history.replaceState(null, '', u.pathname + u.search);

      const ranked = species.slice().sort((a, b) => scoreSp(b, county, m) - scoreSp(a, county, m));
      const top5 = ranked.slice(0, 5);
      const activeTopCount = top5.filter(sp => inMonth(sp, m)).length;

      if (heading) heading.textContent = 'De fem arter med bäst chans i ' + county.name + ' i ' + mName;
      if (sub) sub.textContent = activeTopCount > 0
        ? (activeTopCount + ' av 5 topparter är aktivt i säsong i ' + mName + ' för ' + county.name + ' (övriga står närmast på tur).')
        : ('Lågsäsong i ' + mName + ' – här är de tåligaste arterna och nästa arter ut i ' + county.name + '.');

      top5Box.innerHTML = top5.map(sp => {{
        const isNow = inMonth(sp, m);
        const packBadge = sp.packShortTitle ? ('Korg: ' + sp.packShortTitle) : (sp.isFree ? 'Ingår gratis' : 'Enskild art');
        return `<a class="sp-card" href="/svamp/${{sp.urlSlug || sp.id}}/">
          <div class="sp-thumb">${{sp.iconUrl ? '<img src="'+sp.iconUrl+'" width="52" height="52" loading="lazy" alt="">' : '🍄'}}</div>
          <div class="sp-meta">
            <div class="sp-title">${{esc(sp.title)}}</div>
            <div class="sp-sci">${{esc(sp.habitatSummary)}}</div>
            <div class="sp-tags">
              <span class="tag ${{isNow ? 'free' : ''}}">${{isNow ? ('I säsong i ' + mName) : ('Säsong: ' + sp.seasonLabel)}}</span>
              <span class="tag">${{esc(packBadge)}}</span>
            </div>
          </div>
        </a>`;
      }}).join('');

      const topIds = new Set(top5.map(s => s.id));
      const bestPack = packs.slice().sort((a, b) => {{
        const scoreP = pk => {{
          const sps = pk.speciesIds.map(id => byId[id]).filter(Boolean);
          const hitTop = sps.filter(s => topIds.has(s.id)).length;
          const hitSeason = sps.filter(s => inMonth(s, m)).length;
          const regAvg = sps.reduce((acc, s) => acc + scoreSp(s, county, m), 0) / Math.max(1, sps.length);
          return hitTop * 15 + hitSeason * 6 + regAvg;
        }};
        return scoreP(b) - scoreP(a);
      }})[0];

      if (recBox && bestPack) {{
        const sps = bestPack.speciesIds.map(id => byId[id]).filter(Boolean);
        const inNowCnt = sps.filter(s => inMonth(s, m)).length;
        const chips = sps.map(sp => `<a class="bk-sp-chip ${{inMonth(sp, m) ? 'is-now' : ''}}" href="/svamp/${{sp.urlSlug || sp.id}}/"><img src="${{sp.iconUrl || ('/assets/icons/' + sp.id + '.webp')}}" width="20" height="20" loading="lazy" alt="" onerror="this.style.display='none'"><span>${{esc(sp.title)}}</span></a>`).join(' ');
        recBox.innerHTML = `
          <div class="bk-top">
            <span class="card-kicker">Bäst korg för ${{esc(county.name)}} i ${{esc(mName)}}</span>
            <span class="bk-save-pill"><span class="bk-save-lbl">Spara</span><span class="bk-save-amt">${{bestPack.savingsSek}} kr</span></span>
          </div>
          <div class="bk-rec-layout">
            <div class="bk-rec-art"><img src="/assets/baskets/${{bestPack.id}}.png?v=19" width="136" height="136" loading="lazy" alt="${{esc(bestPack.shortTitle)}}"></div>
            <div class="bk-rec-body">
              <h3 style="margin:0 0 4px;">${{esc(bestPack.shortTitle)}}</h3>
              <p style="margin:0 0 12px;color:var(--muted);">${{esc(bestPack.shortNum)}} · ${{inNowCnt}} av ${{sps.length}} arter i säsong nu · <strong>${{bestPack.priceSek}} kr</strong> engångsköp (i stället för ${{bestPack.loosePriceSek}} kr löst).</p>
              <div class="bk-chips" style="margin-bottom:14px;">${{chips}}</div>
              <a class="btn btn-primary" href="/r/appstore?src=korg-${{bestPack.id}}-${{county.slug}}">Lås upp korgen (${{bestPack.priceSek}} kr)</a>
            </div>
          </div>
        `;
      }}

      if (allGrid) {{
        const orderedPacks = packs.slice().sort((a, b) => {{
          const cnt = pk => pk.speciesIds.filter(id => byId[id] && inMonth(byId[id], m)).length;
          return cnt(b) - cnt(a);
        }});
        allGrid.innerHTML = orderedPacks.map(pk => {{
          const sps = pk.speciesIds.map(id => byId[id]).filter(Boolean);
          const cnt = sps.filter(s => inMonth(s, m)).length;
          const chips = sps.map(sp => `<a class="bk-sp-chip ${{inMonth(sp, m) ? 'is-now' : ''}}" href="/svamp/${{sp.urlSlug || sp.id}}/"><img src="${{sp.iconUrl || ('/assets/icons/' + sp.id + '.webp')}}" width="20" height="20" loading="lazy" alt="" onerror="this.style.display='none'"><span>${{esc(sp.title)}}</span></a>`).join(' ');
          return `<article class="card bk-card">
            <div class="bk-top">
              <span class="card-kicker">${{cnt > 0 ? (cnt + ' av ' + sps.length + ' arter i säsong i ' + mName) : ('Redo för säsong · ' + sps.length + ' arter')}}</span>
              <div class="bk-hero-row">
                <div class="bk-art"><img src="/assets/baskets/${{pk.id}}.png?v=19" width="130" height="130" loading="lazy" alt="${{esc(pk.shortTitle)}}"></div>
                <span class="bk-save-pill"><span class="bk-save-lbl">Spara</span><span class="bk-save-amt">${{pk.savingsSek}} kr</span></span>
              </div>
            </div>
            <h3 class="bk-title">${{esc(pk.shortTitle)}}</h3>
            <p class="bk-sub">${{esc(pk.shortNum)}} · Engångsköp med ${{sps.length}} permanenta arter</p>
            <div class="bk-price-row">
              <span class="bk-price-now">${{pk.priceSek}} kr</span>
              <span class="bk-price-was">${{pk.loosePriceSek}} kr löst</span>
            </div>
            <div class="bk-chips">${{chips}}</div>
            <div class="bk-actions">
              <a class="btn btn-primary" href="/r/appstore?src=korg-${{pk.id}}-${{county.slug}}">Lås upp korgen</a>
            </div>
          </article>`;
        }}).join('');
      }}
    }}

    countySel.addEventListener('change', render);
    monthSel.addEventListener('change', render);
    render();
  }}).catch(() => {{}});
}})();
</script>
"""

    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-community.jpg')">
  <div class="wrap">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Svampkorgar per län &amp; månad</div>
    <div class="sec-head">
      <h1>Svampkorgar i säsong – bästa arterna för ditt län just nu</h1>
      <p>Välj ditt län och månad så ser du de fem svamparter med bäst chans just nu – plus vilken svampkorg som sparar mest jämfört med lösa arter ({pr['single']} kr/st).</p>
    </div>

    <div class="card korg-filter-bar" style="margin-bottom:24px;">
      <label class="korg-field">
        <span>Välj län</span>
        <select id="korgCountySelect" aria-label="Välj län">{county_options}</select>
      </label>
      <label class="korg-field">
        <span>Välj månad</span>
        <select id="korgMonthSelect" aria-label="Välj månad">{month_options}</select>
      </label>
    </div>

    <div class="sec-head" style="margin-bottom:14px;">
      <h2 id="korgTop5Heading">De fem arter med bäst chans i {esc(default_county['name'])} i {MONTHS_FULL_SV[now_m]}</h2>
      <p id="korgTop5Sub">Rangordnade efter säsongsfönster och utbredning i valt län.</p>
    </div>
    <div class="species-grid" id="korgTop5Grid" style="margin-bottom:24px;">{init_top5_html}</div>

    <div class="card bk-rec-card" id="korgRecommendedBox" style="margin-bottom:40px;border:1px solid rgba(243,196,107,0.45);">
      <div class="bk-top">
        <span class="card-kicker">Rekommenderad korg just nu</span>
        <span class="bk-save-pill"><span class="bk-save-lbl">Spara</span><span class="bk-save-amt">{best_pack['savingsSek']} kr</span></span>
      </div>
      <div class="bk-rec-layout">
        <div class="bk-rec-art"><img src="/assets/baskets/{best_pack['id']}.png" width="136" height="136" loading="lazy" alt="{esc(best_pack['shortTitle'])}"></div>
        <div class="bk-rec-body">
          <h3 style="margin:0 0 4px;">{esc(best_pack['shortTitle'])}</h3>
          <p style="margin:0 0 12px;color:var(--muted);">{esc(best_pack['shortNum'])} · {best_pack['priceSek']} kr engångsköp (i stället för {best_pack['loosePriceSek']} kr löst).</p>
          <a class="btn btn-primary" href="/r/appstore?src=korg-{best_pack['id']}">Lås upp korgen ({best_pack['priceSek']} kr)</a>
        </div>
      </div>
    </div>

    <div class="sec-head">
      <h2>Alla {len(packs)} svampkorgar – engångsköp utan abonnemang</h2>
      <p>Varje korg ger 4–5 arter permanent i iPhone-appen för {pr['basket']} kr (mot {4 * pr['single']}–{5 * pr['single']} kr om du köper dem en och en). Vill du ha alla {sp_count} arter permanent kostar det {pr['all']} kr.</p>
    </div>
    <div class="grid-3 bk-grid" id="korgAllGrid">{all_baskets_html}</div>
  </div>
</section>
"""
    canonical = f"{DOMAIN}/svamp/korgar/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            "name": "Svampkorgar per län och månad – Svampradar",
            "description": f"Temakorgar med 4–5 svenska svamparter per korg ({pr['basket']} kr engångsköp) anpassade efter län och säsong.",
            "url": canonical,
            "inLanguage": "sv-SE",
            "publisher": {"@type": "Organization", "name": "Naturradar", "url": DOMAIN},
        },
        {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": "Naturradar", "item": f"{DOMAIN}/"},
                {"@type": "ListItem", "position": 2, "name": "Svampradar", "item": f"{DOMAIN}/svamp/"},
                {"@type": "ListItem", "position": 3, "name": "Svampkorgar per län", "item": canonical},
            ],
        },
    ]
    return layout_html(
        title="Svampkorgar per län och månad – Svampradar | Naturradar",
        desc=f"Se de fem svamparter med bäst chans i ditt län just nu och välj rätt svampkorg ({pr['basket']} kr mot {5 * pr['single']} kr löst) i Svampradar.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
        extra_script=baskets_js,
    )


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
  --muted: #C6D4CA;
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
  display: inline-flex; align-items: center; gap: 14px;
  color: #FFFDF8; text-decoration: none; font-weight: 700; font-size: 1.06rem; letter-spacing: 0.01em;
  padding: 3px 2px; border-radius: 14px;
  transition: color 0.18s ease, transform 0.18s ease;
}
.brand-text {
  display: flex; flex-direction: column; line-height: 1.15;
  padding: 5px 12px; border-radius: 12px;
  transition: color 0.18s ease, background 0.18s ease, transform 0.18s ease;
}
.brand:hover .brand-text, .brand:focus-visible .brand-text {
  color: #ebd084; background: rgba(216, 180, 98, 0.11);
  transform: translateX(3px);
}
.brand-name {
  color: inherit; font-weight: 700;
}
.brand-sub {
  color: #C6D4CA; font-size: 0.74rem; font-weight: 600; letter-spacing: 0.02em;
  transition: color 0.18s ease;
}
.brand:hover .brand-sub, .brand:focus-visible .brand-sub {
  color: #ebd084;
}
.brand-img {
  width: 34px; height: 34px; border-radius: 9px; object-fit: cover;
  border: 1.5px solid rgba(230, 184, 92, 0.55); box-shadow: 0 4px 12px rgba(0,0,0,0.3);
  transition: border-color 0.18s ease, transform 0.18s ease;
}
.brand:hover .brand-img, .brand:focus-visible .brand-img {
  border-color: #ebd084; transform: scale(1.03);
}
.family-tabs { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.family-tab {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 6px 13px; border-radius: 999px; font-size: 0.86rem; font-weight: 600;
  color: rgba(255,253,248,0.82); text-decoration: none;
  border: 1px solid transparent; transition: 0.18s ease;
}
.tab-brand-icon {
  width: 24px; height: 24px; flex: 0 0 24px; display: block;
  border-radius: 50%; object-fit: contain;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
}
.family-tab.active .tab-brand-icon {
  box-shadow: 0 0 0 1.5px rgba(17, 32, 24, 0.45), 0 1px 4px rgba(0, 0, 0, 0.25);
}
.family-card-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px;
}
.family-card-logo {
  width: 76px; height: 76px; flex: 0 0 76px; display: block;
  border-radius: 50%; object-fit: contain;
  filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.34));
}
.family-hero-logo {
  width: 128px; height: 128px; display: block; margin: 0 0 18px;
  border-radius: 50%; object-fit: contain;
  filter: drop-shadow(0 12px 26px rgba(0, 0, 0, 0.44));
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
.cta-row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-bottom: 14px; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 9px;
  padding: 13px 22px; border-radius: 13px; font-weight: 700; font-size: 0.98rem;
  text-decoration: none; cursor: pointer; border: none;
  transition: transform 0.16s ease, box-shadow 0.16s ease, background 0.16s ease, border-color 0.16s ease;
}
.btn:hover { transform: translateY(-1.5px); }
.btn-primary {
  background: linear-gradient(180deg, #F5CB74 0%, #DCA33E 100%);
  color: #13221A;
  box-shadow: 0 10px 26px rgba(0,0,0,0.34), inset 0 1px 0 rgba(255,255,255,0.42);
}
.btn-primary:hover { color: #13221A; box-shadow: 0 14px 30px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.5); }
.btn-primary svg { width: 17px; height: 17px; fill: currentColor; margin-top: -2px; }
.btn-ghost {
  background: rgba(11, 22, 16, 0.56); color: #FFFDF8;
  border: 1px solid rgba(255,255,255,0.22); backdrop-filter: blur(12px);
  box-shadow: 0 8px 20px rgba(0,0,0,0.22);
}
.btn-ghost:hover { color: #fff; background: rgba(18, 34, 25, 0.78); border-color: rgba(243,196,107,0.52); }
.hero-micro {
  font-size: 0.85rem; color: rgba(255,253,248,0.82);
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px;
  margin: 0 0 22px;
}
.hero-micro .chk { color: #7ED99A; font-weight: 700; margin-right: 4px; }
.hero-micro a { color: #F7DA96; text-underline-offset: 3px; }
.hero-micro a:hover { color: #fff; }

/* Floating species strip inside Hero */
.hero-species-strip {
  display: flex; align-items: center; gap: 7px; margin-top: 0; flex-wrap: wrap;
}
.hero-pin-chip {
  display: inline-flex; align-items: center; gap: 6px;
  background: rgba(11, 22, 16, 0.68); border: 1px solid rgba(255,255,255,0.16);
  border-radius: 999px; padding: 4px 11px 4px 5px;
  color: #FFFDF8; text-decoration: none; font-size: 0.79rem; font-weight: 600;
  backdrop-filter: blur(12px); box-shadow: 0 4px 14px rgba(0,0,0,0.24);
  transition: border-color 0.16s, background 0.16s, transform 0.16s;
}
.hero-pin-chip:hover { border-color: rgba(243,196,107,0.72); background: rgba(18, 34, 25, 0.86); color: #FFFDF8; transform: translateY(-1.5px); }
.hero-pin-chip img { width: 22px; height: 22px; object-fit: contain; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.45)); }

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
  display: grid; grid-template-columns: 76px 1fr; gap: 14px; align-items: center;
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
  width: 76px; height: 76px; box-sizing: border-box; flex-shrink: 0; border-radius: 14px;
  background: radial-gradient(circle at 35% 30%, #FAF5EA, #E7DEC9);
  border: 1px solid rgba(200,146,42,0.22);
  display: grid; place-items: center; padding: 6px;
}
.sp-thumb img {
  width: 58px; height: 58px; object-fit: contain;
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
details.faq summary:focus { outline: none; }
details.faq summary:focus-visible { outline: 2px solid var(--accent-hi); outline-offset: 4px; border-radius: 6px; }
details.faq p { margin: 10px 0 0; color: rgba(244, 247, 242, 0.90); line-height: 1.62; }

/* Snygga pill-länkar i nederkant och kategorinav */
.link-pills-label {
  display: block; font-size: 0.82rem; font-weight: 700; text-transform: uppercase;
  letter-spacing: 0.05em; color: #F7DA96; margin: 0 0 10px;
}
.link-pills {
  display: flex; flex-wrap: wrap; gap: 8px;
}
.link-pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 12px; border-radius: 999px;
  background: rgba(255, 253, 248, 0.07);
  border: 1px solid rgba(230, 184, 92, 0.28);
  color: #FFFDF8; text-decoration: none; font-size: 0.85rem; font-weight: 600;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
}
.link-pill:hover {
  background: rgba(230, 184, 92, 0.18);
  border-color: rgba(243, 196, 107, 0.72);
  color: #FFFDF8;
  transform: translateY(-1px);
}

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
    for idx, app in enumerate(FAMILY_APPS):
        is_active = app["slug"] == active_slug
        is_soon = app["status"] == "soon"
        cls = "family-tab active" if is_active else ("family-tab is-soon" if is_soon else "family-tab")
        icon_html = f'<img class="tab-brand-icon" src="{app["icon"]}" width="32" height="32" alt="" aria-hidden="true">'
        title_attr = ' title="Kommer snart i Naturradar-familjen"' if is_soon else ''
        href = f'/{app["slug"]}/'
        if idx == 1:
            tabs.append('<span class="tabs-sep" aria-hidden="true"></span>')
        tabs.append(f'<a class="{cls}" href="{href}"{title_attr}>{icon_html}<span>{esc(app["tab"])}</span></a>')
    brand_icon = (
        '<img class="brand-medallion" src="/assets/brand/icon-naturradar.png" '
        'width="38" height="38" alt="" aria-hidden="true">'
    )
    return f"""
<header class="site-nav">
  <div class="wrap nav-inner">
    <a class="brand" href="/">
      {brand_icon}
      <span class="brand-text">
        <span class="brand-name">Naturradar</span>
        <span class="brand-sub">Naturplattform</span>
      </span>
    </a>
    <nav class="family-tabs" aria-label="App-familjen Naturradar">
      {"".join(tabs)}
    </nav>
  </div>
</header>"""


def footer_html(today_iso: str, sp_count: int, active_slug: str = "svamp") -> str:
    app_links = " · ".join(
        f'<a href="/{a["slug"]}/">{esc(a["name"])}</a>' for a in FAMILY_APPS
    )
    active_app = next((a for a in FAMILY_APPS if a["slug"] == active_slug), FAMILY_APPS[0])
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
          <li><a href="/svamp/korgar/">Svampkorgar per län</a></li>
          {render_footer_app_links()}
          <li><a href="/bjud-in/">Bjud in vänner</a></li>
        </ul>
      </div>
      <div>
        <strong style="color:#FFFDF8;">Kunskap &amp; Guider</strong>
        <ul style="list-style:none;padding:0;margin:8px 0 0;display:grid;gap:6px;">
          <li><a href="/guider/">Guider om svamp &amp; ekologi</a></li>
          <li><a href="/ordlista/">Svampordlista</a></li>
          <li><a href="/lan/">Svamp per län (21 län)</a></li>
          <li><a href="/forvaxling/">Förväxlingspar</a></li>
          <li><a href="/sasongskalender/">Säsongskalender (utskrift/PDF)</a></li>
          <li><a href="/faq/">Vanliga frågor (FAQ)</a></li>
        </ul>
      </div>
      <div>
        <strong style="color:#FFFDF8;">Trygghet &amp; Kontakt</strong>
        <ul style="list-style:none;padding:0;margin:8px 0 0;display:grid;gap:6px;">
          <li><a href="/support/">Support &amp; hjälp</a></li>
          <li><a href="/jamforelse/">Jämför svampappar</a></li>
          <li><a href="/metod/">Metod &amp; källor</a></li>
          <li><a href="/privacy/">Integritetspolicy</a></li>
          <li><a href="mailto:{SUPPORT_EMAIL}">{SUPPORT_EMAIL}</a></li>
          <li><a href="/llms.txt">llms.txt (AI-sammanfattning)</a></li>
        </ul>
      </div>
    </div>
    <div class="footer-bottom">
      <div class="footer-bottom-brand">
        <span class="footer-medallions">
          <a href="/" title="Naturradar"><img class="footer-medallion" src="/assets/brand/icon-naturradar.png" width="30" height="30" loading="lazy" alt="Naturradar"></a>
          <a href="/{active_app['slug']}/" title="{esc(active_app['tab'])}"><img class="footer-medallion" src="{active_app['icon']}" width="30" height="30" loading="lazy" alt="{esc(active_app['tab'])}"></a>
        </span>
        <span>© {today_iso[:4]} Naturradar · Ät aldrig en svamp du inte med säkerhet kan identifiera. Vid förgiftning ring 112.</span>
      </div>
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
            '\n<link rel="icon" type="image/png" href="/assets/brand/favicon.png?v=3">'
            '\n<link rel="apple-touch-icon" sizes="180x180" href="/assets/brand/apple-touch-icon.png?v=3">'
        )
    og_img_tags = ""
    if media["hasOgImage"]:
        og_img_tags = (
            f'\n<meta property="og:image" content="{DOMAIN}/assets/brand/og-svampradar.jpg?v=4">'
            '\n<meta property="og:image:width" content="1200">'
            '\n<meta property="og:image:height" content="630">'
            f'\n<meta name="twitter:image" content="{DOMAIN}/assets/brand/og-svampradar.jpg?v=4">'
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
{footer_html(today_iso, sp_count, active_slug)}
{reveal_js}
{extra_script}
<script defer src="/assets/mosquitoes.js?v=32"></script>
<script>
(function(){{
  try {{
    if (navigator.doNotTrack === "1") return;
    var day = new Date().toISOString().slice(0, 10);
    var key = "nr_pv_day";
    var isNew = false;
    try {{
      if (localStorage.getItem(key) !== day) {{
        localStorage.setItem(key, day);
        isNew = true;
      }}
    }} catch (e) {{}}
    var payload = JSON.stringify({{ path: location.pathname, ref: document.referrer || "", isNew: isNew }});
    var url = "https://api.naturradar.se/api/v1/pageview";
    if (navigator.sendBeacon) {{
      navigator.sendBeacon(url, new Blob([payload], {{ type: "application/json" }}));
    }} else {{
      fetch(url, {{ method: "POST", headers: {{ "content-type": "application/json" }}, body: payload, keepalive: true }}).catch(function(){{}});
    }}
  }} catch (e) {{}}
}})();
</script>
</body>
</html>"""


HABITAT_BGS = {
    "gran":       ("hab-gran.jpg",        "/assets/bg/bg-hero.jpg"),
    "tallhed":    ("hab-tallhed.jpg",     "/assets/bg/bg-geodata.jpg"),
    "adellov":    ("hab-adellov.jpg",     "/assets/bg/bg-familjen.jpg"),
    "bjork":      ("hab-bjork-bland.jpg", "/assets/bg/bg-features.jpg"),
    "ang":        ("hab-ang-bryn.jpg",    "/assets/bg/bg-community.jpg"),
    "ved":        ("hab-ved-stubbe.jpg",  "/assets/bg/bg-watch.jpg"),
}

def species_habitat_key(sp) -> str:
    if isinstance(sp, str):
        text = sp.lower()
    else:
        text = f"{sp.get('id','')} {sp.get('title','')} {sp.get('habitatSummary','')}".lower()
    if any(k in text for k in ("stubb", "låg", "död ved", "murken", "vedlev", "trädstam", "ticka", "ostronmussling", "vinterskivling", "tofsskivling", "koralltagg")):
        return "ved"
    if any(k in text for k in ("äng", "betesmark", "gräsmark", "gräsmatta", "park", "trädgård", "hagmark", "hage", "vägkant", "skogsbryn", "champinjon", "nejlikbrosk", "fjällskivling", "vårmusseron", "röksvamp", "bläcksvamp")):
        return "ang"
    if any(k in text for k in ("tallhed", "sandtall", "sandig tall", "renlav", "ljung", "tallskog", "under tall", "goliat", "sandsopp", "smörsopp", "tallblodriska", "grynsopp", "streckmusseron")):
        return "tallhed"
    if any(k in text for k in ("bokskog", "ekskog", "ädellöv", "hassel", "bok ", " ek ", "lind", "avenbok", "kalkrik löv", "svart trumpet", "kruskantarell", "lövskog")):
        return "adellov"
    if any(k in text for k in ("björk", "asp", "blandskog", "sälg", "strävsopp", "björksopp", "tegelsopp", "aspsopp")):
        return "bjork"
    return "gran"

def species_card_bg(sp) -> str:
    key = species_habitat_key(sp)
    fname, fallback = HABITAT_BGS[key]
    if (_P(__file__).parent / "assets" / "habitats" / fname).exists():
        return f"/assets/habitats/{fname}"
    return fallback


def species_card_html(sp, media, extra_tags=False) -> str:
    icon_url = media["icons"].get(sp["id"], "")
    card_bg = species_card_bg(sp)
    img = (
        f'<img src="{icon_url}" width="52" height="52" loading="lazy" decoding="async" alt="{esc(sp["title"])} ikon">'
        if icon_url else "🍄"
    )
    reg_tag = f'<span class="tag">{esc(sp["regionLabel"])}</span>' if extra_tags else ""
    free_tag = '<span class="tag free">Gratis</span>' if sp["isFree"] else ""
    return f"""<a class="sp-card" style="--card-bg:url('{card_bg}')" href="/svamp/{sp['urlSlug']}/" data-name="{esc((sp['title'] + ' ' + sp['scientific']).lower())}" data-free="{1 if sp['isFree'] else 0}" data-safe="{1 if sp['safetyCss'] == 'safe' else 0}" data-start="{sp['seasonStart']}" data-end="{sp['seasonEnd']}">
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
  }

  // 2. Interaktiva flikar i iPhone-ramen (Live-demo + skärmdumpar)
  document.querySelectorAll('.screen-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.screen-tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.phone-pane, .phone-real-img').forEach(el => el.classList.remove('active'));
      tab.classList.add('active');
      const target = document.getElementById(tab.dataset.target);
      if (target) target.classList.add('active');
      if (tab.dataset.target === 'ph-live-demo' && window.__nrLiveDemoResize) {
        setTimeout(window.__nrLiveDemoResize, 60);
      }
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
    const cardBgs = ['/assets/bg/bg-hero.jpg','/assets/bg/bg-features.jpg','/assets/bg/bg-geodata.jpg','/assets/bg/bg-community.jpg','/assets/bg/bg-familjen.jpg','/assets/bg/bg-watch.jpg','/assets/bg/bg-download.jpg'];
    const pickBg = id => (window.__NR_HABITAT_MAP && window.__NR_HABITAT_MAP[id]) || cardBgs[Array.from(id).reduce((s,c)=>s+c.charCodeAt(0),0) % cardBgs.length];
    calGrid.innerHTML = active.slice(0, 12).map(sp => `
      <a class="sp-card" style="--card-bg:url('${pickBg(sp.id)}')" href="/svamp/${sp.urlSlug || sp.id}/">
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

  const basketsGrid = document.getElementById('homeBasketsGrid');
  const basketsMonthEl = document.getElementById('homeBasketsMonth');
  function escBk(s){ return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function renderHomeBaskets(list, packs, m){
    if (!basketsGrid || !Array.isArray(packs) || !packs.length) return;
    const byId = Object.fromEntries(list.map(s => [s.id, s]));
    const mName = monthsFull[m] || '';
    if (basketsMonthEl) basketsMonthEl.textContent = mName;
    const monthsUntil = sp => inMonth(sp, m) ? 0 : (((sp.seasonStart || 1) - m + 12) % 12);
    const ranked = packs.map((pk, idx) => {
      const sps = pk.speciesIds.map(id => byId[id]).filter(Boolean);
      const inNow = sps.filter(sp => inMonth(sp, m));
      const soon = sps.filter(sp => monthsUntil(sp) === 1 || monthsUntil(sp) === 2);
      const score = inNow.length * 10 + soon.length * 2 + (pk.savingsSek / 100);
      return { pk, sps, inNowCount: inNow.length, score, idx };
    }).sort((a, b) => (b.score - a.score) || (b.inNowCount - a.inNowCount) || (a.idx - b.idx)).slice(0, 3);
    basketsGrid.innerHTML = ranked.map(({ pk, sps, inNowCount }) => {
      const kicker = inNowCount > 0
        ? (inNowCount + ' av ' + sps.length + ' arter i säsong i ' + mName)
        : ('Redo inför kommande säsong · ' + sps.length + ' arter');
      const chips = sps.map(sp => `<a class="bk-sp-chip ${inMonth(sp, m) ? 'is-now' : ''}" href="/svamp/${sp.urlSlug || sp.id}/"><img src="${sp.iconUrl || ('/assets/icons/' + sp.id + '.webp')}" width="20" height="20" loading="lazy" alt="" onerror="this.style.display='none'"><span>${escBk(sp.title)}</span></a>`).join(' ');
      return `<article class="card bk-card">
        <div class="bk-top">
          <span class="card-kicker">${escBk(kicker)}</span>
          <div class="bk-hero-row">
            <div class="bk-art"><img src="/assets/baskets/${pk.id}.png?v=19" width="130" height="130" loading="lazy" alt="${escBk(pk.shortTitle)}"></div>
            <span class="bk-save-pill"><span class="bk-save-lbl">Spara</span><span class="bk-save-amt">${pk.savingsSek} kr</span></span>
          </div>
        </div>
        <h3 class="bk-title">${escBk(pk.shortTitle)}</h3>
        <p class="bk-sub">${escBk(pk.shortNum)} · Engångsköp med ${sps.length} permanenta arter</p>
        <div class="bk-price-row">
          <span class="bk-price-now">${pk.priceSek} kr</span>
          <span class="bk-price-was">${pk.loosePriceSek} kr löst</span>
        </div>
        <div class="bk-chips">${chips}</div>
        <div class="bk-actions">
          <a class="btn btn-primary" href="/r/appstore?src=korg-home-${pk.id}">Lås upp korgen i appen</a>
        </div>
      </article>`;
    }).join('');
  }

  Promise.all([
    fetch('/data/species.json').then(r => r.json()),
    fetch('/data/baskets.json').then(r => r.ok ? r.json() : []).catch(() => [])
  ]).then(([list, packs]) => {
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
        renderHomeBaskets(list, packs, m);
      });
    });
    renderCalendar(list, currentMonth);
    renderHomeBaskets(list, packs, currentMonth);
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

  // 5. Steg 3: Synkad länsväljare, Svampväder-kort, Följ ditt län & Var först
  const COUNTIES_S3 = __COUNTIES_JSON__;
  const liveCountySel = document.getElementById('liveCountySelect');
  const followCountySel = document.getElementById('followCounty');
  const followSpeciesList = document.getElementById('followSpeciesList');
  const followSpeciesSummary = document.getElementById('followSpeciesSummary');
  const followSpeciesSearch = document.getElementById('followSpeciesSearch');
  const followForm = document.getElementById('followCountyForm');
  const followStatus = document.getElementById('followStatus');
  const wxTitle = document.getElementById('wxTitle');
  const wxScoreNum = document.getElementById('wxScoreNum');
  const wxScoreDesc = document.getElementById('wxScoreDesc');
  const wxTip = document.getElementById('wxTip');
  const wxSourceTag = document.getElementById('wxSourceTag');
  const wxShareBtn = document.getElementById('wxShareBtn');
  const wxKorgLink = document.getElementById('wxKorgLink');
  const lbFirstEl = document.getElementById('lbFirstInCounty');

  let savedCounty = 'uppsala';
  try {
    const sc = localStorage.getItem('nr_county');
    if (sc && COUNTIES_S3.some(c => c.slug === sc)) savedCounty = sc;
  } catch (e) {}

  function getCountyObj(slug){
    return COUNTIES_S3.find(c => c.slug === slug) || COUNTIES_S3[1];
  }

  function baselineWeekendScore(county, month){
    const byMonth = {1:1, 2:1, 3:1, 4:3, 5:4, 6:5, 7:7, 8:8, 9:9, 10:7, 11:3, 12:1};
    let sc = byMonth[month] ?? 1;
    if (county.zone === 'south' && (month === 12 || month === 3 || month === 4 || month === 11)) sc = Math.min(9, sc + 1);
    if (county.zone === 'subalpine' && (month === 11 || month === 12 || month === 1 || month === 2)) sc = 1;
    return sc;
  }

  function updateFirstInCounty(county){
    if (!lbFirstEl) return;
    const items = Array.isArray(window.__NR_ACTIVITY_ITEMS) ? window.__NR_ACTIVITY_ITEMS : [];
    const shortName = county.name.replace(/\\s+län$/i, '').toLowerCase();
    const hits = items.filter(it => String(it.region || '').toLowerCase().includes(shortName));
    if (!hits.length) {
      lbFirstEl.textContent = 'Ingen har rapporterat fynd i ' + county.name + ' senaste 30 dagarna – välj ditt svampnamn i appen och bli först!';
    } else {
      lbFirstEl.textContent = hits.length + ' rapporterade fynd i ' + county.name + ' senaste 30 dagarna – välj ditt svampnamn i appen för att synas på topplistan.';
    }
  }

  function updateWeekendCard(county){
    const m = new Date().getMonth() + 1;
    const baseScore = baselineWeekendScore(county, m);
    if (wxKorgLink) wxKorgLink.href = '/svamp/korgar/?lan=' + encodeURIComponent(county.slug);

    const applyWx = (score, desc, sourceLbl) => {
      const isWinter = score <= 2;
      const txt = isWinter
        ? 'Vinterläge i ' + county.name
        : 'Svampprognos denna helg: ' + score + '/10 i ' + county.name;
      if (wxTitle) wxTitle.textContent = txt;
      if (wxScoreNum) {
        wxScoreNum.textContent = isWinter ? 'Vinterläge' : (score + '/10');
        wxScoreNum.style.color = isWinter ? '#F3C46B' : (score <= 5 ? '#F3C46B' : '#7CE3A5');
        wxScoreNum.style.fontSize = isWinter ? '1.75rem' : '';
      }
      if (wxScoreDesc) wxScoreDesc.textContent = desc;
      if (wxSourceTag) wxSourceTag.textContent = isWinter ? 'Vintersäsong' : sourceLbl;
      if (wxTip) wxTip.textContent = isWinter
        ? 'Utforska nya skogar med Habitat-läge i appen inför våren, eller se vilka arter som går vid milt väder i ' + county.name + '.'
        : 'Dela prognosen med svampkompisarna eller se vilka fem arter som har bäst chans i ' + county.name + '.';
      if (wxShareBtn) {
        wxShareBtn.dataset.shareText = txt + ' – se arterna i säsong på https://naturradar.se/svamp/korgar/?lan=' + county.slug;
      }
    };

    applyWx(
      baseScore,
      baseScore >= 7
        ? 'Bra förutsättningar i fuktiga skogspartier – kolla 14-dagarsregnet i appen innan du går ut.'
        : (baseScore <= 2
            ? 'Ostronmussling, vinterskivling och frostvaxskivling är det som går vid milt väder och barmark.'
            : 'Säsongsmodell för ' + monthsFull[m] + ' – slå på Habitat-läge i appen för att hitta rätt skog året runt.'),
      'Säsongsmodell'
    );

    fetch('https://api.naturradar.se/api/v1/county-forecast?county=' + encodeURIComponent(county.slug))
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (d && typeof d.score === 'number') {
          applyWx(
            Math.round(d.score),
            d.summary || ('SMHI-nederbörd 14 d: ' + (d.rain14Mm ?? '–') + ' mm · temperatur och säsong vägs samman.'),
            'SMHI live'
          );
        }
      }).catch(() => {});
  }

  function setCounty(slug){
    const isAll = slug === 'all';
    const c = getCountyObj(isAll ? savedCounty : slug);
    try { localStorage.setItem('nr_county', c.slug); } catch (e) {}
    if (liveCountySel && liveCountySel.value !== c.slug) liveCountySel.value = c.slug;
    if (followCountySel) {
      const targetFollow = isAll ? 'all' : c.slug;
      if (followCountySel.value !== targetFollow) followCountySel.value = targetFollow;
    }
    updateWeekendCard(c);
    updateFirstInCounty(c);
  }

  if (liveCountySel) liveCountySel.addEventListener('change', () => setCounty(liveCountySel.value));
  if (followCountySel) followCountySel.addEventListener('change', () => {
    if (followCountySel.value !== 'all') setCounty(followCountySel.value);
  });
  window.addEventListener('nr:activity-loaded', () => updateFirstInCounty(getCountyObj(liveCountySel ? liveCountySel.value : savedCounty)));

  if (wxShareBtn) {
    wxShareBtn.addEventListener('click', () => {
      const shareText = wxShareBtn.dataset.shareText || (wxTitle ? wxTitle.textContent : 'Svampprognos från Naturradar');
      if (navigator.share) {
        navigator.share({ title: 'Svampväder – Naturradar', text: shareText, url: window.location.href }).catch(() => {});
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(shareText).then(() => {
          const prev = wxShareBtn.textContent;
          wxShareBtn.textContent = 'Prognos kopierad!';
          setTimeout(() => { wxShareBtn.textContent = prev; }, 1800);
        });
      }
    });
  }

  function syncFollowSpeciesUI(changedVal) {
    if (!followSpeciesList) return;
    const boxes = Array.from(followSpeciesList.querySelectorAll('input[name="followSp"]'));
    const allBox = boxes.find(b => b.value === 'all');
    const spBoxes = boxes.filter(b => b.value !== 'all');
    if (changedVal === 'all' && allBox && allBox.checked) {
      spBoxes.forEach(b => { b.checked = false; });
    } else if (changedVal && changedVal !== 'all' && allBox) {
      allBox.checked = false;
    }
    const picked = spBoxes.filter(b => b.checked);
    if (picked.length === 0 && allBox) {
      allBox.checked = true;
    }
    const isAll = allBox ? allBox.checked : picked.length === 0;
    if (followSpeciesSummary) {
      if (isAll) {
        followSpeciesSummary.textContent = 'Alla arter i säsong';
      } else {
        const names = picked.map(b => b.parentElement?.querySelector('span')?.textContent || b.value);
        followSpeciesSummary.textContent = names.length <= 2
          ? names.join(', ')
          : names.length + ' valda (' + names.slice(0, 2).join(', ') + '…)';
      }
    }
    document.querySelectorAll('[data-sp-preset]').forEach(btn => {
      const p = btn.dataset.spPreset;
      btn.classList.toggle('is-active', (p === 'all' && isAll));
    });
  }

  if (followSpeciesList) {
    followSpeciesList.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t && t.name === 'followSp') syncFollowSpeciesUI(t.value);
    });
  }

  document.querySelectorAll('[data-sp-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!followSpeciesList) return;
      const preset = btn.dataset.spPreset;
      const boxes = Array.from(followSpeciesList.querySelectorAll('input[name="followSp"]'));
      const klassikerSet = new Set(['kantarell', 'trattkantarell', 'karljohan', 'blek-taggsvamp', 'stolt-fjallskivling']);
      if (preset === 'klassiker') {
        boxes.forEach(b => { b.checked = klassikerSet.has(b.value); });
        syncFollowSpeciesUI('klassiker');
        btn.classList.add('is-active');
      } else {
        boxes.forEach(b => { b.checked = (b.value === 'all'); });
        syncFollowSpeciesUI('all');
      }
    });
  });

  if (followSpeciesSearch && followSpeciesList) {
    followSpeciesSearch.addEventListener('input', () => {
      const q = followSpeciesSearch.value.trim().toLowerCase();
      followSpeciesList.querySelectorAll('.follow-chk').forEach(lbl => {
        if (lbl.classList.contains('follow-chk-all')) return;
        const name = lbl.dataset.name || '';
        lbl.style.display = (!q || name.includes(q)) ? '' : 'none';
      });
    });
  }

  if (followForm) {
    followForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const email = (document.getElementById('followEmail')?.value || '').trim();
      const rawCounty = followCountySel ? followCountySel.value : savedCounty;
      const isAllCounties = rawCounty === 'all';
      const county = isAllCounties ? { slug: 'all', name: 'Alla län (Hela Sverige)' } : getCountyObj(rawCounty);
      const checkedSp = followSpeciesList
        ? Array.from(followSpeciesList.querySelectorAll('input[name="followSp"]:checked')).map(b => b.value)
        : ['all'];
      const spList = (checkedSp.length === 0 || checkedSp.includes('all')) ? ['all'] : checkedSp;
      const spLabel = followSpeciesSummary ? followSpeciesSummary.textContent : 'Alla arter';
      const checkedAlerts = Array.from(followForm.querySelectorAll('input[name="followAlert"]:checked')).map(b => b.value);
      const alertTypes = checkedAlerts.length ? checkedAlerts : ['weather', 'finds', 'peak'];
      const freqSel = document.getElementById('followFreq');
      const freqVal = freqSel ? freqSel.value : 'peaks';
      const freqLabel = freqSel ? freqSel.options[freqSel.selectedIndex].text : 'Bara toppar';
      if (!email) return;
      if (followStatus) followStatus.textContent = 'Sparar bevakning…';
      fetch('https://api.naturradar.se/api/v1/season-subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email,
          county: county.slug,
          countyName: county.name,
          species: spList,
          alertTypes,
          frequency: freqVal
        })
      }).then(r => {
        if (!r.ok) throw new Error('status ' + r.status);
        if (followStatus) followStatus.textContent = 'Nästan klart! Vi har skickat ett bekräftelsemejl till ' + email + ' – klicka på knappen i mejlet för att aktivera bevakningen.';
        const emailInp = document.getElementById('followEmail');
        if (emailInp) emailInp.value = '';
        setCounty(county.slug);
      }).catch(() => {
        const subj = encodeURIComponent('Följ mitt län: ' + county.name + ' (' + spLabel + ')');
        const body = encodeURIComponent('Hej! Jag vill ha säsongspåminnelse (' + freqLabel + ') för ' + spLabel + ' i ' + county.name + '. Min e-post: ' + email);
        if (followStatus) {
          followStatus.innerHTML = 'Aktivera din bevakning direkt via mejl: <a href="mailto:support@naturradar.se?subject=' + subj + '&body=' + body + '" style="color:#F7DA96;text-decoration:underline;">Skicka bevakningsmejl →</a>';
        }
      });
    });
  }

  setCounty(savedCounty);

})();
</script>
"""


def build_phone_mockup(media) -> str:
    free_chips_spec = [
        ("brunsopp", "Brunsopp", "Äldre tall- och granskog nära mossa och blåbärsris."),
        ("blek-taggsvamp", "Blek taggsvamp", "Mossig barr- och blandskog på frisk, gärna kalkrik mark."),
        ("sandsopp", "Sandsopp", "Sandig tallhed och gles tallskog med lavar."),
        ("frostvaxing", "Frostvaxing", "Sen höst i mossig tallskog efter de första frostnätterna."),
        ("stolt-fjallskivling", "Stolt fjällskivling", "Skogsbryn, gläntor och ljusa bryn intill löv- och blandskog."),
    ]
    free_ids = [s for s, _, _ in free_chips_spec]
    icon_map = {slug: media["icons"].get(slug, "") for slug in free_ids}
    bio_map = {slug: bio for slug, _, bio in free_chips_spec}
    label_map = {slug: lbl for slug, lbl, _ in free_chips_spec}
    total_sp = len(media.get("icons", {})) or 55

    dock_html = (
        '<button type="button" class="nr-dock-btn is-active" data-sp="all5" '
        'data-label="Alla 5 gratisarter" title="Alla 5 gratisarter">'
        '<span class="nr-dock-all">5</span></button>'
    )
    for slug, lbl, _ in free_chips_spec:
        ic = icon_map.get(slug, "")
        ic_tag = f'<img src="{ic}" alt="{esc(lbl)}" width="26" height="26">' if ic else ""
        dock_html += (
            f'<button type="button" class="nr-dock-btn" data-sp="{slug}" '
            f'data-label="{esc(lbl)}" title="{esc(lbl)}">{ic_tag}</button>'
        )
    dock_html += (
        f'<button type="button" class="nr-dock-btn is-more" id="nrMoreSpecies" '
        f'title="Fler arter i iPhone-appen" aria-label="Lås upp alla {total_sp} arter">'
        f'<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">'
        f'<path d="M11 7V5a3 3 0 0 0-6 0v2H4v6h8V7h-1zm-4.5-2a1.5 1.5 0 0 1 3 0v2h-3V5z"/></svg></button>'
    )

    icons_json = json.dumps(icon_map, ensure_ascii=False)
    bio_json = json.dumps(bio_map, ensure_ascii=False)
    labels_json = json.dumps(label_map, ensure_ascii=False)
    free_ids_json = json.dumps(free_ids, ensure_ascii=False)

    demo_css = """
<style>
.nr-demo-wrap { position:absolute; inset:0; width:100%; height:100%; background:#5E92B2; font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',sans-serif; user-select:none; }
#nrDemoMap { position:absolute; inset:0; width:100%; height:100%; }
#nrDemoMap .maplibregl-ctrl-attrib { font-size:8px; background:rgba(14,24,18,0.48); color:rgba(255,253,248,0.68); padding:1px 5px; border-radius:6px 0 0 0; }
#nrDemoMap .maplibregl-ctrl-attrib a { color:rgba(247,218,150,0.85); }
.nr-demo-notch { position:absolute; top:8px; left:50%; transform:translateX(-50%); width:72px; height:18px; background:#090e0b; border-radius:999px; z-index:9; pointer-events:none; }
.nr-top-edge { position:absolute; top:0; left:0; right:0; height:2.5px; background:linear-gradient(90deg, #C8922A, #F7DA96, #C8922A); z-index:8; opacity:0.95; transition:opacity .25s ease; pointer-events:none; }
.nr-demo-wrap.is-live .nr-top-edge { opacity:0; }
.nr-demo-top { position:absolute; top:32px; left:9px; right:9px; z-index:6; display:flex; align-items:center; gap:6px; pointer-events:none; }
.nr-mode-pill { pointer-events:auto; flex:1; min-width:0; display:flex; align-items:center; justify-content:space-between; gap:5px; background:rgba(15,28,20,0.88); color:#F7DA96; border:1px solid rgba(230,184,92,0.72); border-radius:999px; padding:5px 10px; font-size:10px; font-weight:800; letter-spacing:0.02em; cursor:pointer; box-shadow:0 4px 12px rgba(0,0,0,0.28); backdrop-filter:blur(8px); }
.nr-mode-left { display:inline-flex; align-items:center; gap:5px; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.nr-mode-pill .nr-dot { width:6px; height:6px; border-radius:50%; background:#7ED99A; flex:0 0 6px; transition:all .2s ease; }
.nr-mode-pill.is-loading .nr-dot { animation:nrPulse .8s ease-in-out infinite; }
.nr-mode-pill.is-live .nr-dot { background:#F3C46B; box-shadow:0 0 7px #F3C46B; }
@keyframes nrPulse { 0%,100%{ opacity:1; transform:scale(1); } 50%{ opacity:0.35; transform:scale(0.75); } }
.nr-mode-sub { font-size:9px; font-weight:700; color:rgba(255,253,248,0.74); }
.nr-cap-pill { pointer-events:auto; flex:0 0 auto; display:inline-flex; align-items:center; gap:4px; background:rgba(28,22,10,0.88); color:#F7DA96; border:1px solid rgba(243,196,107,0.62); border-radius:999px; padding:5px 8px; font-size:9.5px; font-weight:800; cursor:pointer; box-shadow:0 4px 12px rgba(0,0,0,0.26); backdrop-filter:blur(8px); }
.nr-cap-pill:hover { background:rgba(243,196,107,0.22); color:#FFFDF8; }
.nr-rail { position:absolute; right:9px; top:74px; z-index:6; display:flex; flex-direction:column; gap:6px; }
.nr-rail-btn { width:32px; height:32px; border-radius:10px; border:1px solid rgba(230,184,92,0.44); background:rgba(15,28,20,0.84); color:#F3C46B; display:grid; place-items:center; cursor:pointer; box-shadow:0 3px 10px rgba(0,0,0,0.28); backdrop-filter:blur(8px); position:relative; transition:all .15s ease; }
.nr-rail-btn:hover { background:rgba(26,46,34,0.95); border-color:#F7DA96; transform:translateY(-1px); }
.nr-rail-btn.is-active { background:rgba(243,196,107,0.24); border-color:#F7DA96; color:#FFFDF8; }
.nr-rail-btn.is-pro::after { content:""; position:absolute; right:4px; top:4px; width:5px; height:5px; border-radius:50%; background:#F3C46B; box-shadow:0 0 4px rgba(243,196,107,0.9); }
.nr-bottom { position:absolute; left:8px; right:8px; bottom:18px; z-index:6; display:flex; flex-direction:column; align-items:center; gap:5px; }
.nr-active-sp { background:rgba(13,24,18,0.88); color:#F7DA96; border:1px solid rgba(230,184,92,0.48); border-radius:999px; padding:3px 11px; font-size:10px; font-weight:800; letter-spacing:0.01em; backdrop-filter:blur(8px); box-shadow:0 3px 10px rgba(0,0,0,0.28); white-space:nowrap; }
.nr-dock { width:100%; display:grid; grid-template-columns:repeat(7, 1fr); gap:4px; padding:5px; background:rgba(13,24,18,0.90); border:1px solid rgba(230,184,92,0.46); border-radius:15px; backdrop-filter:blur(10px); box-shadow:0 6px 18px rgba(0,0,0,0.36); }
.nr-dock-btn { height:36px; border-radius:10px; border:1px solid transparent; background:rgba(255,255,255,0.04); color:rgba(255,253,248,0.88); display:grid; place-items:center; cursor:pointer; transition:all .15s ease; padding:0; }
.nr-dock-btn:hover { background:rgba(255,255,255,0.11); }
.nr-dock-btn img { width:26px; height:26px; object-fit:contain; filter:drop-shadow(0 2px 3px rgba(0,0,0,0.5)); pointer-events:none; }
.nr-dock-all { width:24px; height:24px; border-radius:50%; display:grid; place-items:center; background:rgba(243,196,107,0.22); border:1px solid rgba(243,196,107,0.70); color:#F7DA96; font-size:11px; font-weight:900; }
.nr-dock-btn.is-active { background:rgba(243,196,107,0.24); border-color:#F3C46B; }
.nr-dock-btn.is-active .nr-dock-all { background:#F3C46B; color:#122018; }
.nr-dock-btn.is-more { color:#F3C46B; border:1px dashed rgba(243,196,107,0.42); background:rgba(243,196,107,0.06); }
.nr-dock-btn.is-more:hover { background:rgba(243,196,107,0.16); border-color:#F7DA96; }
.nr-sheet { position:absolute; inset:0; z-index:12; background:rgba(8,15,11,0.68); backdrop-filter:blur(5px); display:none; align-items:flex-end; justify-content:center; padding:12px 10px 18px; }
.nr-sheet.is-open { display:flex; }
.nr-sheet-card { width:100%; background:rgba(18,33,24,0.97); border:1px solid rgba(243,196,107,0.68); border-radius:18px; padding:14px 13px 11px; color:#FFFDF8; text-align:center; box-shadow:0 12px 30px rgba(0,0,0,0.55); }
.nr-sheet-icon { width:44px; height:44px; object-fit:contain; margin:0 auto 6px; display:none; filter:drop-shadow(0 3px 6px rgba(0,0,0,0.45)); }
.nr-sheet-card h4 { margin:0 0 5px; font-size:13px; color:#F7DA96; }
.nr-sheet-card p { margin:0 0 11px; font-size:10.8px; line-height:1.45; color:#D5DFD4; }
.nr-sheet-cta { display:inline-block; width:100%; padding:8px 10px; border-radius:10px; background:linear-gradient(180deg, #F7D483, #DFAA45); color:#112018; font-weight:800; font-size:11.5px; text-decoration:none; margin-bottom:6px; }
.nr-sheet-close { background:transparent; border:none; color:rgba(255,253,248,0.72); font-size:10.5px; font-weight:700; cursor:pointer; padding:4px 8px; }
.nr-lock-gate { position:absolute; inset:0; z-index:15; background:rgba(10,18,13,0.92); backdrop-filter:blur(7px); display:none; align-items:center; justify-content:center; padding:16px 13px; }
.nr-lock-gate.is-open { display:flex; }
.nr-lock-card { width:100%; background:#14241B; border:1.5px solid rgba(243,196,107,0.78); border-radius:18px; padding:16px 14px; color:#FFFDF8; text-align:center; box-shadow:0 14px 36px rgba(0,0,0,0.65); }
.nr-lock-card h4 { margin:0 0 6px; font-size:13.5px; color:#F7DA96; }
.nr-lock-card p { margin:0 0 12px; font-size:10.8px; line-height:1.45; color:#D5DFD4; }
.nr-lock-refresh { display:inline-block; width:100%; padding:8px 10px; border-radius:10px; background:rgba(255,255,255,0.10); border:1px solid rgba(255,255,255,0.24); color:#FFFDF8; font-weight:700; font-size:11px; cursor:pointer; margin-bottom:7px; }
.nr-lock-refresh:hover { background:rgba(255,255,255,0.18); }
.nr-loc-tabs { display:flex; gap:6px; flex-wrap:wrap; justify-content:center; max-width:330px; }
.nr-loc-btn { padding:5px 10px; border-radius:999px; font-size:0.74rem; font-weight:700; background:rgba(255,255,255,0.10); color:rgba(255,253,248,0.88); border:1px solid rgba(255,255,255,0.20); cursor:pointer; transition:all .15s ease; }
.nr-loc-btn:hover { border-color:rgba(243,196,107,0.75); color:#fff; }
.nr-loc-btn.active { background:var(--accent); color:#13221A; border-color:var(--accent-hi); }
.nr-demo-caption { font-size:0.78rem; color:rgba(245,248,243,0.84); text-align:center; max-width:308px; line-height:1.35; }
</style>
"""

    demo_js = """
<script>
(function(){
  const API = 'https://api.naturradar.se';
  const ICONS = __ICONS_JSON__;
  const BIOS = __BIO_JSON__;
  const LABELS = __LABELS_JSON__;
  const FREE_IDS = __FREE_IDS_JSON__;
  const TOTAL_SP = __TOTAL_SP__;
  const LOCKED_ZOOM = 11.5;
  const MIN_PX_GAP = 38;
  const MAX_DEMO_PINS = 42;
  const SESSION_LIMIT_MS = 5 * 60 * 1000;
  const WORLD_PX = 512 * Math.pow(2, LOCKED_ZOOM);

  const FOREST_REGIONS = [
    { id: 'sodertorn',  name: 'Södertörn',   lon: 17.87,  lat: 59.175, rain30: '48 mm', rain14: '19 mm' },
    { id: 'vastkust',   name: 'Västskogen',  lon: 12.24,  lat: 57.66,  rain30: '64 mm', rain14: '27 mm' },
    { id: 'hoglandet',  name: 'Höglandet',   lon: 14.82,  lat: 56.92,  rain30: '56 mm', rain14: '22 mm' },
    { id: 'dalarna',    name: 'Dalaskogen',  lon: 15.56,  lat: 60.62,  rain30: '41 mm', rain14: '15 mm' },
    { id: 'norrskog',   name: 'Norrskogen',  lon: 19.72,  lat: 63.88,  rain30: '36 mm', rain14: '14 mm' },
  ];

  const EXTRA_FOREST_HUBS = [
    { regionId: 'sodertorn', name: 'Södertörn',   lon: 17.87, lat: 59.175 },
    { regionId: 'sodertorn', name: 'Roslagen',    lon: 18.62, lat: 59.78  },
    { regionId: 'vastkust',  name: 'Västskogen',  lon: 12.16, lat: 57.68  },
    { regionId: 'vastkust',  name: 'Tiveden',     lon: 14.59, lat: 58.72  },
    { regionId: 'hoglandet', name: 'Höglandet',   lon: 14.82, lat: 56.92  },
    { regionId: 'hoglandet', name: 'Söderåsen',   lon: 13.25, lat: 56.03  },
    { regionId: 'dalarna',   name: 'Dalaskogen',  lon: 15.56, lat: 60.62  },
    { regionId: 'dalarna',   name: 'Värmland',    lon: 13.52, lat: 59.48  },
    { regionId: 'norrskog',  name: 'Norrskogen',  lon: 19.72, lat: 63.88  },
    { regionId: 'norrskog',  name: 'Höga Kusten', lon: 18.32, lat: 62.95  },
  ];

  const wrap = document.getElementById('ph-live-demo');
  if (!wrap) return;

  const mapEl = document.getElementById('nrDemoMap');
  const modeBtn = document.getElementById('nrModeBtn');
  const modeLbl = document.getElementById('nrModeLabel');
  const modeSub = document.getElementById('nrModeSub');
  const activeSpEl = document.getElementById('nrActiveSp');
  const locTabsEl = document.getElementById('nrLocTabs');
  const sheet = document.getElementById('nrDemoSheet');
  const sheetIcon = document.getElementById('nrSheetIcon');
  const sheetTitle = document.getElementById('nrSheetTitle');
  const sheetBody = document.getElementById('nrSheetBody');
  const sheetClose = document.getElementById('nrSheetClose');
  const lockGate = document.getElementById('nrLockGate');
  const lockRefresh = document.getElementById('nrLockRefresh');

  let map = null;
  let initialized = false;
  let sessionExpired = false;
  let staticOnly = true;
  let activeSpecies = 'all5';
  let currentRegion = FOREST_REGIONS[0];
  let fetchTimer = null;
  let reqSeq = 0;
  let acceptedPins = [];
  let fetchedRects = [];

  const sessionStart = Date.now();
  const lockTimer = setTimeout(() => {
    sessionExpired = true;
    clearTimeout(fetchTimer);
    if (lockGate) lockGate.classList.add('is-open');
  }, SESSION_LIMIT_MS);

  if (lockRefresh) {
    lockRefresh.addEventListener('click', () => { window.location.reload(); });
  }

  function openSheet(title, body, iconUrl) {
    if (sessionExpired) return;
    sheetTitle.textContent = title;
    sheetBody.textContent = body;
    if (iconUrl) {
      sheetIcon.src = iconUrl;
      sheetIcon.style.display = 'block';
    } else {
      sheetIcon.style.display = 'none';
    }
    sheet.classList.add('is-open');
  }
  sheetClose.addEventListener('click', () => sheet.classList.remove('is-open'));
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.classList.remove('is-open'); });

  function renderLocationButtons(list) {
    if (!locTabsEl) return;
    locTabsEl.innerHTML = '';
    list.forEach((loc, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nr-loc-btn' + (idx === 0 ? ' active' : '');
      btn.textContent = loc.name;
      btn.addEventListener('click', () => {
        if (sessionExpired) { if (lockGate) lockGate.classList.add('is-open'); return; }
        locTabsEl.querySelectorAll('.nr-loc-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (!map) return;
        map.easeTo({ center: [loc.lon, loc.lat], zoom: LOCKED_ZOOM, duration: 600 });
      });
      locTabsEl.appendChild(btn);
    });
  }

  function buildRegionsForVisitor(geo) {
    if (geo && geo.country === 'SE' && typeof geo.lat === 'number' && typeof geo.lon === 'number'
        && geo.lat >= 55.2 && geo.lat <= 69.0 && geo.lon >= 10.8 && geo.lon <= 24.2) {
      let bestHub = EXTRA_FOREST_HUBS[0], bestD = 1e9;
      EXTRA_FOREST_HUBS.forEach((h) => {
        const d = Math.hypot(h.lat - geo.lat, (h.lon - geo.lon) * 0.55);
        if (d < bestD) { bestD = d; bestHub = h; }
      });
      const baseReg = FOREST_REGIONS.find(r => r.id === bestHub.regionId) || FOREST_REGIONS[0];
      const homeRegion = {
        id: bestHub.regionId,
        name: bestHub.name,
        lon: bestHub.lon,
        lat: bestHub.lat,
        rain30: baseReg.rain30,
        rain14: baseReg.rain14,
      };
      const others = FOREST_REGIONS.filter(r => r.id !== bestHub.regionId).slice(0, 4);
      return [homeRegion, ...others];
    }
    return FOREST_REGIONS.slice();
  }

  async function detectVisitorRegions() {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 900);
      const res = await fetch(API + '/api/v1/web-preview/geo', { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) return FOREST_REGIONS.slice();
      const geo = await res.json();
      return buildRegionsForVisitor(geo);
    } catch (e) {
      return FOREST_REGIONS.slice();
    }
  }

  function toWorldPx(lon, lat) {
    const x = ((lon + 180) / 360) * WORLD_PX;
    const sin = Math.sin(lat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD_PX;
    return [x, y];
  }

  function viewportCovered(b) {
    const w = b.getWest(), s = b.getSouth(), e = b.getEast(), n = b.getNorth();
    return fetchedRects.some(r => w >= r.w && s >= r.s && e <= r.e && n <= r.n);
  }

  function registerIcon(slug, url) {
    return new Promise((resolve) => {
      if (!url || !map || map.hasImage(slug)) return resolve();
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const size = 96;
          const c = document.createElement('canvas');
          c.width = size; c.height = size;
          const ctx = c.getContext('2d');
          ctx.shadowColor = 'rgba(10, 18, 13, 0.68)';
          ctx.shadowBlur = 7;
          ctx.shadowOffsetY = 3;
          const pad = 8;
          ctx.drawImage(img, pad, pad, size - pad * 2, size - pad * 2);
          const data = ctx.getImageData(0, 0, size, size);
          if (!map.hasImage(slug)) {
            map.addImage(slug, { width: size, height: size, data: data.data }, { pixelRatio: 2 });
          }
        } catch (e) {}
        resolve();
      };
      img.onerror = () => resolve();
      img.src = url;
    });
  }

  function syncGeoJson() {
    if (!map) return;
    const src = map.getSource('nr-pins');
    if (!src) return;
    src.setData({
      type: 'FeatureCollection',
      features: acceptedPins.map(h => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [h.lon, h.lat] },
        properties: {
          species: h.species,
          label: h.label || LABELS[h.species] || h.species,
          score: h.score || 0
        }
      }))
    });
    updateVisibleCount();
  }

  function updateVisibleCount() {
    if (!map) return;
    const b = map.getBounds();
    const w = b.getWest(), s = b.getSouth(), e = b.getEast(), n = b.getNorth();
    let vis = 0;
    for (let i = 0; i < acceptedPins.length; i++) {
      const p = acceptedPins[i];
      if (p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n) vis++;
    }
    modeSub.textContent = vis > 0 ? (vis + ' i bild') : (staticOnly ? 'Skogsregion' : 'Vilande');
  }

  function mergePinsDeterministically(incoming) {
    const gap2 = MIN_PX_GAP * MIN_PX_GAP;
    const bySp = {};
    for (let i = 0; i < incoming.length; i++) {
      const k = incoming[i].species || 'x';
      (bySp[k] || (bySp[k] = [])).push(incoming[i]);
    }
    const queues = Object.values(bySp).map(arr =>
      arr.sort((a, b) => (b.score - a.score) || (a.lat - b.lat) || (a.lon - b.lon))
    );
    const sorted = [];
    for (let idx = 0, alive = true; alive; idx++) {
      alive = false;
      for (let q = 0; q < queues.length; q++) {
        if (idx < queues[q].length) { sorted.push(queues[q][idx]); alive = true; }
      }
    }
    let added = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (acceptedPins.length >= MAX_DEMO_PINS) break;
      const cand = sorted[i];
      const [cx, cy] = toWorldPx(cand.lon, cand.lat);
      let collides = false;
      for (let j = 0; j < acceptedPins.length; j++) {
        const dx = cx - acceptedPins[j]._x;
        const dy = cy - acceptedPins[j]._y;
        if (dx * dx + dy * dy < gap2) { collides = true; break; }
      }
      if (!collides) {
        acceptedPins.push({
          lon: cand.lon,
          lat: cand.lat,
          species: cand.species,
          label: cand.label,
          score: cand.score,
          _x: cx,
          _y: cy
        });
        added++;
      }
    }
    return added;
  }

  function pruneOffscreenCache(b, tight) {
    const pad = tight ? 0.05 : 0.85;
    const dLon = (b.getEast() - b.getWest()) * pad;
    const dLat = (b.getNorth() - b.getSouth()) * pad;
    const kw = b.getWest() - dLon, ke = b.getEast() + dLon;
    const ks = b.getSouth() - dLat, kn = b.getNorth() + dLat;
    const before = acceptedPins.length;
    acceptedPins = acceptedPins.filter(p => p.lon >= kw && p.lon <= ke && p.lat >= ks && p.lat <= kn);
    fetchedRects = fetchedRects.filter(r => r.w >= kw && r.e <= ke && r.s >= ks && r.n <= kn);
    return acceptedPins.length !== before;
  }

  async function loadPins(forceReset) {
    if (!map || sessionExpired || !map.getSource('nr-pins')) return;
    if (forceReset) {
      acceptedPins = [];
      fetchedRects = [];
    }
    const b = map.getBounds();
    if (!forceReset && viewportCovered(b)) {
      updateVisibleCount();
      return;
    }
    const mySeq = ++reqSeq;
    const dLon = (b.getEast() - b.getWest()) * 0.15;
    const dLat = (b.getNorth() - b.getSouth()) * 0.15;
    const rect = {
      w: Math.max(10.5, b.getWest() - dLon),
      s: Math.max(55.0, b.getSouth() - dLat),
      e: Math.min(24.5, b.getEast() + dLon),
      n: Math.min(69.5, b.getNorth() + dLat),
    };
    const bbox = [rect.w.toFixed(4), rect.s.toFixed(4), rect.e.toFixed(4), rect.n.toFixed(4)].join(',');
    const spParam = activeSpecies === 'all5' ? FREE_IDS.join(',') : activeSpecies;
    modeBtn.classList.add('is-loading');
    try {
      const url = API + '/api/v1/web-preview/hotspots?species=' + encodeURIComponent(spParam)
        + '&bbox=' + encodeURIComponent(bbox) + '&static=' + (staticOnly ? '1' : '0') + '&maxP=40';
      const res = await fetch(url);
      if (mySeq !== reqSeq || sessionExpired) return;
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const list = Array.isArray(data.hotspots) ? data.hotspots : [];
      let pruned = false;
      if (!forceReset) {
        const curB = map.getBounds();
        pruned = pruneOffscreenCache(curB, false);
        if (acceptedPins.length >= Math.floor(MAX_DEMO_PINS * 0.70)) {
          pruned = pruneOffscreenCache(curB, true) || pruned;
        }
      }
      const added = mergePinsDeterministically(list);
      if (acceptedPins.length < MAX_DEMO_PINS) {
        fetchedRects.push(rect);
        if (fetchedRects.length > 24) fetchedRects.shift();
      }
      if (forceReset || pruned || added > 0) {
        syncGeoJson();
      } else {
        updateVisibleCount();
      }
    } catch (e) {
      if (mySeq !== reqSeq || sessionExpired) return;
      modeSub.textContent = 'Panorera';
    } finally {
      if (mySeq === reqSeq) modeBtn.classList.remove('is-loading');
    }
  }

  function scheduleLoad(ms, forceReset) {
    if (sessionExpired) return;
    clearTimeout(fetchTimer);
    fetchTimer = setTimeout(() => loadPins(!!forceReset), ms);
  }

  function updateModeUI() {
    wrap.classList.toggle('is-live', !staticOnly);
    modeBtn.classList.toggle('is-live', !staticOnly);
    modeLbl.textContent = staticOnly ? 'HABITAT-LÄGE' : 'LIVE IDAG';
  }

  modeBtn.addEventListener('click', () => {
    if (sessionExpired) { if (lockGate) lockGate.classList.add('is-open'); return; }
    staticOnly = !staticOnly;
    updateModeUI();
    scheduleLoad(20, true);
  });

  document.getElementById('nrCapPill').addEventListener('click', () => {
    openSheet(
      'Toppzoner låsta i webbdemon',
      'I webbdemon visas ett urval av 5 gratisarter medan de hetaste toppzonerna är reserverade för iPhone-appen. Ladda ner appen med 7 dagars gratisversion för full karta, skogs-GPS och alla 55 arter.',
      ICONS[activeSpecies] || ICONS['brunsopp'] || ''
    );
  });

  document.getElementById('nrProZoom').addEventListener('click', () => openSheet('10 m skogszoom i appen', 'Webb-demon visar en begränsad regionvy. I iPhone-appen (7 dagars gratisversion) kan du zooma in till 10 m skogsbestånd med skogs-GPS.'));
  document.getElementById('nrProRain').addEventListener('click', () => openSheet('SMHI Regnhistorik (i appen)', 'Följ ackumulerat regn (14–42 dagar) och väderläge direkt i Svampradar på iPhone.'));
  document.getElementById('nrProOffline').addEventListener('click', () => openSheet('Offlinekarta i flygplansläge', 'Spara din hemmaskog (5×5 km) direkt på iPhone så kartan och svampställena fungerar även i flygplansläge.'));
  document.getElementById('nrProGold').addEventListener('click', () => openSheet('Alla zoner & Guldglitter', 'Hälften av zonerna döljs i webbversionen. Testa 7 dagars gratisversion i iPhone-appen för full träffbild.'));
  document.getElementById('nrMoreSpecies').addEventListener('click', () => openSheet(
    'Alla ' + TOTAL_SP + ' svamparter i appen',
    'Webb-demon visar de 5 gratisarterna. Ladda ner Svampradar (7 dagars gratisversion) för Kantarell, Karljohan, Trattkantarell, Svart trumpetsvamp och hela katalogen.'
  ));

  wrap.querySelectorAll('.nr-dock-btn[data-sp]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (sessionExpired) { if (lockGate) lockGate.classList.add('is-open'); return; }
      wrap.querySelectorAll('.nr-dock-btn[data-sp]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      activeSpecies = btn.dataset.sp;
      if (activeSpEl) activeSpEl.textContent = btn.dataset.label || 'Alla 5 gratisarter';
      scheduleLoad(20, true);
    });
  });

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (window.maplibregl) return resolve();
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
      document.head.appendChild(link);
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function initMap() {
    if (initialized) return;
    initialized = true;
    const [regions] = await Promise.all([
      detectVisitorRegions(),
      loadScript('https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js').catch(() => null),
    ]);
    renderLocationButtons(regions);
    if (!window.maplibregl) {
      modeSub.textContent = 'Offline';
      return;
    }
    map = new window.maplibregl.Map({
      container: mapEl,
      style: API + '/api/v1/basemap/style.json?v=12',
      center: [currentRegion.lon, currentRegion.lat],
      zoom: LOCKED_ZOOM,
      minZoom: LOCKED_ZOOM,
      maxZoom: LOCKED_ZOOM,
      maxBounds: [[10.2, 55.0], [24.8, 69.3]],
      scrollZoom: false,
      doubleClickZoom: false,
      touchZoomRotate: false,
      boxZoom: false,
      dragRotate: false,
      pitchWithRotate: false,
      fadeDuration: 0,
      attributionControl: { compact: true },
    });
    window.addEventListener('resize', () => { if (map) map.resize(); });
    map.on('load', async () => {
      await Promise.all(FREE_IDS.map(id => registerIcon(id, ICONS[id])));
      map.addSource('nr-pins', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'nr-pins-layer',
        type: 'symbol',
        source: 'nr-pins',
        layout: {
          'icon-image': ['get', 'species'],
          'icon-size': 0.84,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        }
      });
      map.on('click', 'nr-pins-layer', (e) => {
        if (sessionExpired) { if (lockGate) lockGate.classList.add('is-open'); return; }
        const f = e.features && e.features[0];
        if (!f) return;
        const pr = f.properties || {};
        const bio = BIOS[pr.species] || '';
        openSheet(
          (pr.label || pr.species) + ' · Biotop ' + pr.score + '/100',
          (bio ? bio + ' ' : '') + 'Hälften av zonerna döljs i webbversionen. Testa 7 dagars gratisversion i iPhone-appen för full karta och skogs-GPS.',
          ICONS[pr.species] || ''
        );
      });
      map.on('mouseenter', 'nr-pins-layer', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'nr-pins-layer', () => { map.getCanvas().style.cursor = ''; });
      loadPins(true);
    });
    map.on('moveend', () => scheduleLoad(180, false));
  }

  renderLocationButtons(FOREST_REGIONS);
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) { io.disconnect(); initMap(); }
    }, { rootMargin: '160px' });
    io.observe(wrap);
  } else {
    initMap();
  }
})();
</script>
""".replace("__ICONS_JSON__", icons_json).replace("__BIO_JSON__", bio_json).replace("__LABELS_JSON__", labels_json).replace("__FREE_IDS_JSON__", free_ids_json).replace("__TOTAL_SP__", str(total_sp))

    return f"""<div class="phone-col">
  {demo_css}
  <div class="phone-frame" aria-label="Interaktiv demo av Svampradar i iPhone">
    <div class="phone-screen" style="padding:0;">
      <div id="ph-live-demo" class="nr-demo-wrap">
        <div class="nr-top-edge" aria-hidden="true"></div>
        <div class="nr-demo-notch" aria-hidden="true"></div>
        <div id="nrDemoMap"></div>
        <div class="nr-demo-top">
          <button type="button" id="nrModeBtn" class="nr-mode-pill" title="Växla mellan Habitat och Live idag">
            <span class="nr-mode-left"><span class="nr-dot"></span><span id="nrModeLabel">HABITAT-LÄGE</span></span>
            <span id="nrModeSub" class="nr-mode-sub">Laddar…</span>
          </button>
          <button type="button" id="nrCapPill" class="nr-cap-pill" title="Toppzoner låsta i webbdemon">
            <svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor" aria-hidden="true"><path d="M11 7V5a3 3 0 0 0-6 0v2H4v6h8V7h-1zm-4.5-2a1.5 1.5 0 0 1 3 0v2h-3V5z"/></svg>
            <span>Demo</span>
          </button>
        </div>
        <div class="nr-rail" aria-label="Kartlager och appfunktioner">
          <button type="button" id="nrProRain" class="nr-rail-btn is-pro" title="SMHI Regnhistorik (i appen)" aria-label="SMHI Regnhistorik">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 14a4 4 0 0 0-.6-7.95A5.5 5.5 0 0 0 6.7 7.6 3.5 3.5 0 0 0 7.5 14H18z"/><path d="M9 17.5l-1 2.5M13 17.5l-1 2.5M17 17.5l-1 2.5"/></svg>
          </button>
          <button type="button" id="nrProZoom" class="nr-rail-btn is-pro" title="10 m skogszoom (i appen)" aria-label="Detaljzoom i appen">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M11 8.5v5M8.5 11h5"/></svg>
          </button>
          <button type="button" id="nrProOffline" class="nr-rail-btn is-pro" title="Offline 5×5 km (i appen)" aria-label="Offline-karta">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10m0 0l-4-4m4 4l4-4"/><path d="M5 17v1a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-1"/></svg>
          </button>
          <button type="button" id="nrProGold" class="nr-rail-btn is-pro" title="Alla zoner &amp; Guldglitter (i appen)" aria-label="Alla zoner i appen">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l2-9 4.5 4L12 6l2.5 6L19 8l2 9H3z"/></svg>
          </button>
        </div>
        <div class="nr-bottom">
          <div id="nrActiveSp" class="nr-active-sp">Alla 5 gratisarter</div>
          <div class="nr-dock" aria-label="Välj svampart">{dock_html}</div>
        </div>
        <div id="nrDemoSheet" class="nr-sheet" role="dialog" aria-modal="true">
          <div class="nr-sheet-card">
            <img id="nrSheetIcon" class="nr-sheet-icon" src="" alt="">
            <h4 id="nrSheetTitle">Lås upp i Svampradar</h4>
            <p id="nrSheetBody"></p>
            <a class="nr-sheet-cta" href="/r/appstore?src=demo-sheet">Testa 7 dagar gratis i appen</a>
            <button type="button" id="nrSheetClose" class="nr-sheet-close">Fortsätt testa</button>
          </div>
        </div>
        <div id="nrLockGate" class="nr-lock-gate" role="dialog" aria-modal="true">
          <div class="nr-lock-card">
            <h4>Redo för hela skogen i fickan?</h4>
            <p>Webbkartan visar ett smakprov. I <strong>Svampradar för iPhone &amp; Apple Watch</strong> får du alla dolda 10-meterszoner, offlinekarta och skogs-GPS – <strong>testa 7 dagar gratis</strong>.</p>
            <a class="nr-sheet-cta" href="/r/appstore?src=demo-lock">Öppna 7 dagar gratis i appen</a>
            <button type="button" id="nrLockRefresh" class="nr-lock-refresh">Fortsätt i webbkartan</button>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div id="nrLocTabs" class="nr-loc-tabs" aria-label="Hoppa till skogsregion i Sverige"></div>
  <div class="nr-demo-caption">Begränsad webbkarta i skogsregion (hälften av zonerna dolda i webbversionen). <strong>Gratisversionen av appen</strong> ger tydligare bild med 10 m skogszoom &amp; skogs-GPS — testa 7 dagar gratis.</div>
  {demo_js}
</div>"""



LIVE_ACTIVITY_CSS = """
/* === Skogsnotiser live (naturradar.se) === */
.rating-bar:not(:has(a:not([hidden]))){display:none;}
@keyframes nrLivePulse {
  0% { box-shadow: 0 0 0 0 rgba(74, 173, 112, 0.55); }
  70% { box-shadow: 0 0 0 9px rgba(74, 173, 112, 0); }
  100% { box-shadow: 0 0 0 0 rgba(74, 173, 112, 0); }
}
.live-dot {
  animation: nrLivePulse 2.4s ease-out infinite;
}
.nr-lock-gate, .nr-sheet {
  backdrop-filter: blur(7px);
  -webkit-backdrop-filter: blur(7px);
}

/* === Steg 2: Korgar (engångsköp), uppgraderingsstig & korglandning === */
.bk-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:18px;}
.bk-card{display:flex;flex-direction:column;gap:8px;position:relative;}
.bk-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
.bk-save-pill{display:inline-flex;flex-direction:column;align-items:center;justify-content:center;padding:6px 12px;min-width:86px;min-height:42px;border-radius:999px;font-size:.84rem;font-weight:700;line-height:1.15;background:rgba(72,188,122,0.18);color:#7CE3A5;border:1px solid rgba(72,188,122,0.38);}
.bk-title{margin:2px 0 0;font-size:1.18rem;line-height:1.25;}
.bk-sub{margin:0;font-size:.86rem;color:var(--muted);}
.bk-price-row{display:flex;align-items:baseline;gap:10px;margin:4px 0 6px;}
.bk-price-now{font-size:1.55rem;font-weight:800;color:var(--accent-hi,#F3C46B);letter-spacing:-.02em;}
.bk-price-was{font-size:.9rem;color:var(--muted);text-decoration:line-through;}
.bk-chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 10px;}
.bk-sp-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 9px 4px 5px;border-radius:999px;font-size:.8rem;text-decoration:none;color:inherit;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.14);transition:border-color .15s,background .15s;}
.bk-sp-chip:hover{border-color:rgba(243,196,107,0.7);background:rgba(243,196,107,0.14);}
.bk-sp-chip.is-now{border-color:rgba(124,227,165,0.55);background:rgba(72,188,122,0.12);}
.bk-sp-chip img{width:20px;height:20px;object-fit:contain;border-radius:999px;}
.bk-actions{margin-top:auto;padding-top:6px;}
.bk-actions .btn{width:100%;justify-content:center;}
.sp-upgrade-stack{display:grid;gap:10px;margin:14px 0;}
.sp-opt{padding:11px 12px;border-radius:12px;border:1px solid rgba(255,255,255,0.14);background:rgba(0,0,0,0.22);}
.sp-opt.is-best{border-color:rgba(243,196,107,0.55);background:rgba(243,196,107,0.09);}
.sp-opt-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;font-weight:700;font-size:.92rem;}
.sp-opt-note{margin:0;font-size:.82rem;color:var(--muted);line-height:1.45;}
.korg-filter-bar{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-end;}
.korg-field{display:grid;gap:6px;flex:1 1 220px;font-size:.86rem;font-weight:600;}
.korg-field select{width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.22);background:rgba(12,22,16,0.92);color:#FFFDF8;font-size:.96rem;}

/* === Steg 3: Regionväljare, Svampväder, Följ ditt län & Var först === */
.live-band-right{display:flex;flex-wrap:wrap;align-items:center;gap:10px;}
.live-proof-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:.82rem;font-weight:600;background:rgba(243,196,107,0.16);color:#F7DA96;border:1px solid rgba(243,196,107,0.34);}
.live-county-sel{padding:5px 10px;border-radius:999px;border:1px solid rgba(255,255,255,0.24);background:rgba(12,22,16,0.92);color:#FFFDF8;font-size:.84rem;font-weight:600;cursor:pointer;}
.pulse-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:20px;align-items:stretch;}
.wx-card{display:flex;flex-direction:column;gap:10px;border:1px solid rgba(124,227,165,0.32);}
.wx-score-row{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;}
.wx-score-num{font-size:2.1rem;font-weight:800;color:#7CE3A5;letter-spacing:-.03em;line-height:1;}
.wx-score-ctx{font-size:.94rem;color:var(--muted);}
.wx-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:auto;padding-top:6px;}
.follow-form{display:grid;gap:10px;margin-top:6px;}
.follow-row{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
@media (max-width:600px){.follow-row{grid-template-columns:1fr;}}
.follow-form select,.follow-form input{width:100%;padding:9px 11px;border-radius:10px;border:1px solid rgba(255,255,255,0.2);background:rgba(12,22,16,0.92);color:#FFFDF8;font-size:.9rem;}
.follow-box{border:1px solid rgba(255,255,255,0.2);border-radius:10px;background:rgba(12,22,16,0.92);overflow:hidden;}
.follow-box-sum{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;font-size:.88rem;font-weight:600;color:#FFFDF8;}
.follow-box-sum::-webkit-details-marker{display:none;}
.follow-badge{font-size:.76rem;font-weight:600;padding:2px 8px;border-radius:999px;background:rgba(243,196,107,0.16);color:#F7DA96;border:1px solid rgba(243,196,107,0.34);max-width:62%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.follow-box-body{padding:0 10px 10px;display:grid;gap:8px;border-top:1px solid rgba(255,255,255,0.1);}
.follow-tools{display:grid;gap:6px;padding-top:8px;}
.follow-tools input[type="search"]{padding:7px 9px;font-size:.84rem;}
.follow-presets{display:flex;flex-wrap:wrap;gap:6px;}
.follow-pill{padding:3px 9px;border-radius:999px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#D6E2D9;font-size:.76rem;font-weight:600;cursor:pointer;}
.follow-pill.is-active,.follow-pill:hover{background:rgba(243,196,107,0.2);color:#F7DA96;border-color:rgba(243,196,107,0.45);}
.follow-chk-grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;max-height:150px;overflow-y:auto;padding-right:4px;}
@media (max-width:520px){.follow-chk-grid,.follow-opts-grid{grid-template-columns:1fr;}}
.follow-opts-block{display:grid;gap:6px;padding:8px 10px;border-radius:10px;border:1px solid rgba(255,255,255,0.16);background:rgba(12,22,16,0.72);}
.follow-sub-lbl{font-size:.8rem;font-weight:600;color:#F7DA96;}
.follow-opts-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px 8px;}
.follow-chk{display:flex;align-items:center;gap:6px;font-size:.82rem;color:#E7EFE9;cursor:pointer;padding:2px 0;line-height:1.25;}
.follow-chk input[type="checkbox"]{width:15px;height:15px;min-width:15px;padding:0;margin:0;accent-color:#D9A441;cursor:pointer;}
.follow-chk-all{grid-column:1 / -1;font-weight:600;color:#F7DA96;border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:5px;margin-bottom:2px;}
.follow-status{margin:4px 0 0;font-size:.84rem;color:#7CE3A5;min-height:1.2em;}
.sp-pulse-card{margin-bottom:16px;border-left:3px solid #7CE3A5;}
.sp-pulse-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;}
.sp-pulse-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;}
.sp-pulse-box{padding:11px 12px;border-radius:12px;background:rgba(0,0,0,0.22);border:1px solid rgba(255,255,255,0.1);}
.sp-pulse-box h3{margin:0 0 4px;font-size:.92rem;}
.sp-pulse-box p{margin:0;font-size:.86rem;color:var(--muted);line-height:1.45;}

/* === Organiska PNG-badges & skogs-backdrops === */
section.sec.sec-organic-bg,.sec-organic-bg{position:relative;overflow:hidden;background-color:#0D1812 !important;background-size:cover !important;background-position:center top !important;background-repeat:no-repeat !important;background-attachment:fixed;background-image:linear-gradient(180deg,rgba(10,18,13,0.48) 0%,rgba(10,18,13,0.38) 45%,rgba(10,18,13,0.72) 100%),var(--sec-bg) !important;}@media (max-width:768px){section.sec.sec-organic-bg,.sec-organic-bg{background-attachment:scroll;}}section.sec.sec-organic-bg .card,section.sec.sec-organic-bg details.faq{background:rgba(12,22,16,0.82) !important;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-color:rgba(230,184,92,0.24) !important;color:#F4F7F2;}section.sec.sec-organic-bg .crumb,section.sec.sec-organic-bg .crumb a{color:#D6E2D9;}
.sec-organic-bg > .wrap{position:relative;z-index:1;}
.bk-card{padding-top:22px;background:linear-gradient(180deg,rgba(14,25,18,0.88),rgba(10,18,13,0.94));border:1px solid rgba(243,196,107,0.22);overflow:visible;}
.bk-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:46px;}
.bk-top{display:flex;flex-direction:column;align-items:center;gap:6px;}.bk-art{display:flex;justify-content:center;align-items:center;margin:6px 0 4px;}.bk-art img{width:146px;height:146px;object-fit:contain;filter:drop-shadow(0 10px 18px rgba(0,0,0,0.48));transition:transform 0.22s ease;}.bk-card:hover .bk-art img{transform:translateY(-3px) scale(1.03);}.bk-hero-row{display:flex;align-items:center;justify-content:center;gap:14px;width:100%;margin:4px 0 2px;}.bk-hero-row .bk-art{margin:0;}.bk-hero-row .bk-art img{width:130px;height:130px;}.bk-rec-layout{display:flex;align-items:center;gap:20px;flex-wrap:wrap;margin-top:8px;}.bk-rec-art{flex:0 0 136px;display:flex;justify-content:center;}.bk-rec-art img{width:136px;height:136px;object-fit:contain;filter:drop-shadow(0 10px 18px rgba(0,0,0,0.5));}.bk-rec-body{flex:1 1 260px;min-width:0;}
html body .bk-card .card-kicker,html body .bk-rec-card .card-kicker{width:100% !important;min-height:62px !important;border:none !important;border-radius:0 !important;box-shadow:none !important;padding:14px 44px !important;color:#F7DA96 !important;font-size:.68rem !important;font-weight:700 !important;letter-spacing:.05em;text-shadow:0 1px 3px rgba(0,0,0,0.95);display:flex !important;align-items:center !important;justify-content:center !important;text-align:center;line-height:1.2;}
html body .bk-save-pill{border:none !important;border-radius:0 !important;width:144px;height:96px;padding:10px 14px;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;text-align:center;line-height:1.05;flex:0 0 auto;overflow:visible;filter:drop-shadow(0 6px 14px rgba(0,0,0,0.5));}
.bk-save-lbl{font-size:.62rem;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:rgba(255,253,248,0.88);text-shadow:0 1px 2px rgba(0,0,0,0.9);}
.bk-save-amt{font-size:1.08rem;font-weight:800;color:#F3C46B;text-shadow:0 1px 3px rgba(0,0,0,0.95);letter-spacing:-.02em;}
.bk-price-row{display:flex;align-items:center;gap:12px;margin:6px 0 8px;}
.bk-price-now{background-color:transparent !important;background-position:center !important;background-size:100% 100% !important;background-repeat:no-repeat !important;padding:12px 30px;font-size:1.28rem;font-weight:800;color:#141C16 !important;text-shadow:0 1px 0 rgba(255,244,205,0.5);display:inline-flex;align-items:center;justify-content:center;filter:drop-shadow(0 4px 10px rgba(0,0,0,0.4));}
.sp-opt .bk-save-pill{width:112px;height:75px;padding:6px 10px;font-size:.78rem;}

/* === Globala organiska PNG-knappar, rubrikplaketter & status-pills === */
html body .btn.btn-primary{border:none !important;border-radius:0 !important;box-shadow:none !important;color:#141C16 !important;font-weight:800 !important;text-shadow:0 1px 0 rgba(255,244,205,0.45);padding:14px 30px !important;min-height:52px;filter:drop-shadow(0 6px 14px rgba(0,0,0,0.42));transition:transform .16s ease,filter .16s ease !important;}
html body .btn.btn-primary:hover{transform:translateY(-1.5px);filter:brightness(1.06) drop-shadow(0 9px 18px rgba(0,0,0,0.52));}
html body .btn.btn-ghost{border:none !important;border-radius:0 !important;box-shadow:none !important;color:#F7DA96 !important;font-weight:700 !important;text-shadow:0 1px 2px rgba(0,0,0,0.9);padding:14px 32px !important;min-height:52px;filter:drop-shadow(0 5px 12px rgba(0,0,0,0.38));transition:transform .16s ease,filter .16s ease !important;}
html body .btn.btn-ghost:hover{transform:translateY(-1.5px);color:#FFFDF8 !important;filter:brightness(1.1) drop-shadow(0 8px 16px rgba(0,0,0,0.5));}
html body .card-kicker{border:none !important;border-radius:0 !important;box-shadow:none !important;padding:9px 26px !important;color:#F7DA96 !important;text-shadow:0 1px 2px rgba(0,0,0,0.9);display:inline-flex !important;align-items:center;justify-content:center;letter-spacing:.06em;}
html body .wx-status-pill,html body .live-proof-pill{border:none !important;border-radius:0 !important;padding:8px 22px !important;color:#FFFDF8 !important;font-size:.78rem;font-weight:700;text-shadow:0 1px 2px rgba(0,0,0,0.9);display:inline-flex;align-items:center;justify-content:center;filter:drop-shadow(0 4px 8px rgba(0,0,0,0.38));}
html body .sp-tags .tag.free{border:none !important;border-radius:0 !important;padding:6px 16px !important;color:#FFFDF8 !important;text-shadow:0 1px 2px rgba(0,0,0,0.9);}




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
.lb-panel{margin-top:26px;padding:20px 22px;border-radius:18px;background:rgba(10,18,13,0.74);border:1px solid rgba(243,196,107,0.30);backdrop-filter:blur(8px);color:#fff}
.lb-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.lb-head h3{margin:0;font-size:1.12rem;color:#fff}
.lb-sub{font-size:0.84rem;color:rgba(235,242,235,0.82)}
.lb-list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px}
.lb-row{display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:14px;background:linear-gradient(135deg,rgba(255,255,255,0.08),rgba(255,255,255,0.03));border:1px solid rgba(255,255,255,0.14);transition:transform .16s ease,border-color .16s ease}
.lb-row:hover{transform:translateY(-1px);border-color:rgba(243,196,107,0.45)}
.lb-rank{width:30px;height:30px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:0.86rem;background:rgba(255,255,255,0.12);color:#f3c46b;flex:0 0 auto;box-shadow:0 2px 8px rgba(0,0,0,0.28)}
.lb-row.is-top1 .lb-rank{background:linear-gradient(135deg,#f8d682,#d9a441);color:#121d15}
.lb-row.is-top2 .lb-rank{background:linear-gradient(135deg,#eef2f4,#b8c2c7);color:#121d15}
.lb-row.is-top3 .lb-rank{background:linear-gradient(135deg,#e4a972,#b8743d);color:#121d15}
.lb-name{font-weight:700;font-size:0.96rem;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lb-meta{font-size:0.79rem;color:rgba(235,242,235,0.82);margin-top:2px}
.lb-species{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}
.lb-sp-chip{display:inline-flex;align-items:center;gap:5px;padding:3px 8px 3px 4px;border-radius:999px;background:rgba(243,196,107,0.12);border:1px solid rgba(243,196,107,0.32);color:#f7e5b7;font-size:0.74rem;font-weight:600;text-decoration:none}
.lb-sp-chip:hover{background:rgba(243,196,107,0.24);color:#fff}
.lb-sp-chip img{width:18px;height:18px;border-radius:999px;object-fit:cover}
.lb-pts{margin-left:auto;padding:5px 10px;border-radius:999px;background:rgba(243,196,107,0.16);border:1px solid rgba(243,196,107,0.36);font-weight:800;font-size:0.86rem;color:#f7da96;white-space:nowrap}
.rating-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 18px}
.rating-pill{display:inline-flex;align-items:center;gap:7px;padding:8px 13px;border-radius:10px;background:rgba(243,196,107,0.14);border:1px solid rgba(243,196,107,0.46);color:#f7da96;font-size:0.84rem;font-weight:700;text-decoration:none;backdrop-filter:blur(8px)}
.rating-pill:hover{background:rgba(243,196,107,0.24);color:#fff}
.rating-pill[hidden]{display:none!important}
"""

from pathlib import Path as _P
_tp = _P(__file__).parent / "assets" / "theme-pro.css"
if _tp.exists(): LIVE_ACTIVITY_CSS += "\n" + _tp.read_text("utf-8")
LIVE_ACTIVITY_CSS += """
/* === Final UI Polish v6 (efter theme-pro.css) === */
html body .sec .btn-ghost,
html body .sec .btn-secondary,
html body a.btn-ghost,
html body button.btn-ghost,
html body .btn-ghost {

  border: none !important;
  outline: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  color: #F7DA96 !important;
  font-weight: 700 !important;
  text-decoration: none !important;
  text-shadow: 0 1px 2px rgba(0,0,0,0.9);
  padding: 14px 34px !important;
  min-height: 52px;
  filter: drop-shadow(0 5px 12px rgba(0,0,0,0.4));
  transition: transform .2s ease, filter .2s ease, color .2s ease !important;
}
html body .sec .btn-secondary {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 6px !important;
  white-space: nowrap !important;
  padding: 12px 18px !important;
  min-height: 46px !important;
  font-size: 0.9rem !important;
  text-align: center !important;
}
html body .sec .btn-ghost:hover,
html body .sec .btn-secondary:hover,
html body a.btn-ghost:hover,
html body button.btn-ghost:hover,
html body .btn-ghost:hover {

  border: none !important;
  transform: translateY(-1.5px);
  color: #FFFDF8 !important;
  filter: brightness(1.12) drop-shadow(0 8px 16px rgba(0,0,0,0.52));
}

html body #familjen .card-kicker,
html body .sec .card-kicker,
html body .card .card-kicker,
html body .card-kicker {

  border: none !important;
  outline: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  padding: 10px 28px !important;
  min-height: 36px;
  color: #F7DA96 !important;
  font-size: .72rem !important;
  font-weight: 700 !important;
  letter-spacing: .07em !important;
  text-shadow: 0 1px 2px rgba(0,0,0,0.92);
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  filter: drop-shadow(0 3px 8px rgba(0,0,0,0.35));
}

html body .sec .card .lan-card-badge {
  background: rgba(16, 31, 22, 0.90) !important;
  border: 1px solid rgba(230, 184, 92, 0.48) !important;
  border-radius: 14px !important;
  padding: 12px 22px !important;
  min-width: 192px !important;
  min-height: 54px !important;
  gap: 5px !important;
  line-height: 1.3 !important;
  font-size: 0.78rem !important;
}

html body .family-tabs a.active {

  border: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  color: #141C16 !important;
  padding: 8px 22px !important;
  filter: drop-shadow(0 4px 10px rgba(0,0,0,0.45));
}
html body .price-card.featured .card-kicker {

  color: #141C16 !important;
  text-shadow: 0 1px 0 rgba(255,244,205,0.45);
}

/* Badge & button breathing room polish v2 (generous air inside PNG frames & pills) */
html body .btn-secondary,
html body .sec .btn-secondary {
  padding: 18px 40px !important;
  min-height: 58px !important;
  height: auto !important;
  font-size: 0.85rem !important;
  line-height: 1.25 !important;
  max-width: 100% !important;
  box-sizing: border-box !important;
}
html body .card-kicker {
  padding: 15px 38px !important;
  min-height: 48px !important;
  height: auto !important;
  line-height: 1.32 !important;
  box-sizing: border-box !important;
}
html body .bk-card .card-kicker,
html body .bk-rec-card .card-kicker {
  padding: 18px 50px !important;
  min-height: 68px !important;
  height: auto !important;
  line-height: 1.32 !important;
  box-sizing: border-box !important;
}
html body .sec .card .lan-card-badge {
  padding: 16px 28px !important;
  min-height: 60px !important;
  height: auto !important;
  gap: 6px !important;
  line-height: 1.4 !important;
  box-sizing: border-box !important;
}
html body .wx-status-pill,
html body .live-proof-pill {
  padding: 13px 32px !important;
  min-height: 44px !important;
  height: auto !important;
  line-height: 1.28 !important;
  box-sizing: border-box !important;
}
html body .sp-tags .tag.free {
  display: inline-flex !important;
  align-items: center !important;
  padding: 10px 26px !important;
  min-height: 36px !important;
  height: auto !important;
  line-height: 1.25 !important;
  box-sizing: border-box !important;
}
html body .tag {
  display: inline-flex;
  align-items: center;
  padding: 6px 13px !important;
  line-height: 1.3 !important;
}
html body .soon-pill {
  display: inline-flex;
  align-items: center;
  padding: 5px 11px !important;
  line-height: 1.25 !important;
}
html body .act-badge {
  padding: 6px 12px !important;
  line-height: 1.25 !important;
}
html body .prompt-btn span.copy-badge {
  display: inline-flex;
  align-items: center;
  padding: 7px 14px !important;
  line-height: 1.25 !important;
}
html body .link-pill {
  padding: 8px 16px !important;
  line-height: 1.3 !important;
}
html body .how-step-tags li {
  padding: 7px 14px !important;
  line-height: 1.25 !important;
}
html body .phone-pill {
  padding: 8px 14px !important;
  line-height: 1.25 !important;
}

/* PNG buttons & remaining badges polish v3 (clear side leaves, Å/Ä/Ö & descenders) */
html body .btn.btn-primary,
html body .btn-primary {
  padding: 16px 40px !important;
  min-height: 58px !important;
  height: auto !important;
  line-height: 1.28 !important;
  box-sizing: border-box !important;
}
html body .btn.btn-ghost,
html body .btn-ghost {
  padding: 18px 68px !important;
  min-height: 60px !important;
  height: auto !important;
  line-height: 1.3 !important;
  box-sizing: border-box !important;
}
html body .bk-price-now {
  padding: 15px 40px !important;
  min-height: 48px !important;
  height: auto !important;
  line-height: 1.25 !important;
  box-sizing: border-box !important;
}
html body .family-tabs a.active {
  padding: 11px 30px !important;
  min-height: 42px !important;
  height: auto !important;
  line-height: 1.25 !important;
  box-sizing: border-box !important;
}
/* === Enhetliga medaljonger & subtil aktiv flik (utan guldplatta) === */
html body .site-nav .brand {
  display: inline-flex !important;
  align-items: center !important;
  gap: 8px !important;
}
html body .site-nav .brand-text {
  margin-left: 0 !important;
  padding-left: 0 !important;
}
html body .brand-medallion {
  margin: 0 !important;
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  display: block;
  border-radius: 50%;
  object-fit: contain;
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.35));
  transition: transform 0.18s ease;
}
html body .brand:hover .brand-medallion {
  transform: scale(1.04);
}
html body .family-tabs {
  gap: 4px !important;
  align-items: center !important;
}
html body .family-tab {
  display: inline-flex !important;
  align-items: center !important;
  gap: 7px !important;
  padding: 3px 11px 3px 4px !important;
  min-height: 38px !important;
  border-radius: 999px !important;
  font-size: 0.85rem !important;
  font-weight: 600 !important;
  color: rgba(255, 253, 248, 0.80) !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease !important;
}
html body .family-tab:hover {
  color: #FFFDF8 !important;
  background: rgba(255, 253, 248, 0.07) !important;
}
html body .tab-brand-icon {
  width: 32px !important;
  height: 32px !important;
  flex: 0 0 32px !important;
  border-radius: 50% !important;
  object-fit: contain !important;
  display: block !important;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35) !important;
}
html body .family-tabs a.active {
  background: rgba(255, 253, 248, 0.11) !important;
  background-image: none !important;
  border: 1px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 52%, rgba(255, 253, 248, 0.22)) !important;
  border-radius: 999px !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.12) !important;
  filter: none !important;
  color: #FFFDF8 !important;
  padding: 3px 12px 3px 4px !important;
  min-height: 38px !important;
  height: auto !important;
  line-height: 1.2 !important;
}
html body .family-tabs a.active .tab-brand-icon {
  box-shadow: 0 0 0 1.5px var(--accent-hi, #E6B85C), 0 2px 8px rgba(0, 0, 0, 0.35) !important;
}
@media (max-width: 640px) {
  html body .btn.btn-ghost,
  html body .btn-ghost {
    padding: 16px 44px !important;
    white-space: normal !important;
    text-align: center !important;
  }
  html body .btn.btn-primary,
  html body .btn-primary {
    padding: 15px 30px !important;
  }
}

/* === Modern sidfot (bort med 90-talsunderstrykning & hårt färgbyte) === */
html body .site-footer {
  background: linear-gradient(180deg, rgba(10,18,13,0.96) 0%, #070E0A 100%) !important;
  border-top: 1px solid rgba(243,196,107,0.22) !important;
  padding-top: 48px !important;
  color: rgba(236,240,234,0.72) !important;
}
html body .site-footer strong {
  color: #F7DA96 !important;
  font-size: .78rem !important;
  text-transform: uppercase;
  letter-spacing: .12em;
  display: inline-block;
  margin-bottom: 6px;
}
html body .site-footer ul {
  gap: 8px !important;
}
html body .site-footer a {
  color: rgba(238,242,236,0.78) !important;
  text-decoration: none !important;
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 2px 0;
  transition: color .22s ease, transform .22s ease !important;
}
html body .site-footer a::after {
  content: "";
  position: absolute;
  left: 0;
  bottom: 0;
  width: 100%;
  height: 1px;
  background: linear-gradient(90deg, #F3C46B, rgba(243,196,107,0.15));
  transform: scaleX(0);
  transform-origin: left center;
  transition: transform .24s cubic-bezier(.22,.61,.36,1);
}
html body .site-footer a:hover {
  color: #F7DA96 !important;
  transform: translateX(3px);
}
html body .site-footer a:hover::after {
  transform: scaleX(1);
}
html body .site-footer .footer-bottom {
  margin-top: 32px !important;
  padding-top: 18px !important;
  border-top: 1px solid rgba(255,255,255,0.08) !important;
  font-size: .82rem !important;
  color: rgba(236,240,234,0.52) !important;
}

/* === NATURRADAR UI SYSTEM: SET 1 (TOPOGRAFI) + SET 3 (SKOGSGLAS) === */
:root {
  --btn-primary-ink: #131F18;
  --topo-dark: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='260' height='140' viewBox='0 0 260 140'%3E%3Cg fill='none' stroke='%23E6B85C' stroke-opacity='0.14' stroke-width='1'%3E%3Cpath d='M-20 30 Q 45 5, 110 34 T 280 28'/%3E%3Cpath d='M-20 58 Q 55 32, 125 64 T 280 54'/%3E%3Cpath d='M-20 92 Q 70 68, 140 98 T 280 88'/%3E%3Cpath d='M-20 124 Q 65 104, 150 128 T 280 118'/%3E%3C/g%3E%3C/svg%3E");
  --topo-brass: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='100' viewBox='0 0 220 100'%3E%3Cg fill='none' stroke='%23112018' stroke-opacity='0.10' stroke-width='1'%3E%3Cpath d='M-10 22 Q 45 4, 105 26 T 230 20'/%3E%3Cpath d='M-10 54 Q 60 34, 120 58 T 230 50'/%3E%3Cpath d='M-10 84 Q 55 68, 130 88 T 230 80'/%3E%3C/g%3E%3C/svg%3E");
}

/* --- SET 1: Hero-eyebrow & topografiska banners --- */
html body .hero .eyebrow,
html body .eyebrow {
  display: inline-flex !important;
  align-items: center !important;
  gap: 8px !important;
  padding: 6px 15px !important;
  border-radius: 999px !important;
  background-color: color-mix(in srgb, var(--forest, #112018) 84%, transparent) !important;
  background-image: var(--topo-dark), linear-gradient(135deg, color-mix(in srgb, var(--moss, #2B593D) 44%, transparent), color-mix(in srgb, var(--forest, #112018) 90%, transparent)) !important;
  background-size: 240px 120px, 100% 100% !important;
  background-repeat: repeat, no-repeat !important;
  border: 1px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 52%, transparent) !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.12), 0 4px 14px rgba(0, 0, 0, 0.24) !important;
  color: color-mix(in srgb, var(--accent-hi, #E6B85C) 82%, #FFFDF8) !important;
  font-weight: 600 !important;
  letter-spacing: 0.015em !important;
  backdrop-filter: blur(8px) !important;
  -webkit-backdrop-filter: blur(8px) !important;
}
html body .hero .eyebrow::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 7px;
  background: var(--accent-hi, #E6B85C);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-hi, #E6B85C) 24%, transparent);
}

html body .hero-launch-notice,
html body .launch-notice,
html body .status-banner,
html body .sec .card .lan-card-badge {
  background-color: color-mix(in srgb, var(--forest, #112018) 92%, transparent) !important;
  background-image: var(--topo-dark), linear-gradient(120deg, color-mix(in srgb, var(--forest, #112018) 94%, transparent) 0%, color-mix(in srgb, var(--moss, #2B593D) 62%, var(--forest, #112018)) 100%) !important;
  background-size: 260px 140px, 100% 100% !important;
  background-repeat: repeat, no-repeat !important;
  border: 1px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 38%, rgba(255, 253, 248, 0.14)) !important;
  border-left: 3.5px solid var(--accent-hi, #E6B85C) !important;
  border-radius: 14px !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.10), 0 8px 22px rgba(0, 0, 0, 0.24) !important;
  color: #FFFDF8 !important;
  filter: none !important;
}

/* --- SET 1: Primär- & sekundärknappar (skalbara i alla bredder, noll stretching) --- */
html body .btn,
html body a.btn,
html body button.btn {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 8px !important;
  border-radius: 999px !important;
  min-height: 46px !important;
  height: auto !important;
  padding: 12px 24px !important;
  line-height: 1.25 !important;
  font-weight: 700 !important;
  letter-spacing: 0.005em !important;
  text-decoration: none !important;
  box-sizing: border-box !important;
  filter: none !important;
  transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease, background-color 0.16s ease !important;
}

html body .btn.btn-primary,
html body a.btn-primary,
html body button.btn-primary {
  background-color: var(--accent, #C8922A) !important;
  background-image: var(--topo-brass), linear-gradient(180deg, color-mix(in srgb, var(--accent-hi, #E6B85C) 92%, #FFFDF8 8%) 0%, var(--accent, #C8922A) 100%) !important;
  background-size: 220px 100px, 100% 100% !important;
  background-repeat: repeat, no-repeat !important;
  color: var(--btn-primary-ink, #131F18) !important;
  border: 1px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 82%, #FFFDF8 18%) !important;
  box-shadow: inset 0 0 0 2px rgba(17, 32, 24, 0.14), inset 0 1px 0 rgba(255, 253, 248, 0.42), 0 8px 22px rgba(0, 0, 0, 0.28) !important;
}
html body .btn.btn-primary:hover,
html body a.btn-primary:hover,
html body button.btn-primary:hover {
  transform: translateY(-1px) !important;
  box-shadow: inset 0 0 0 2px rgba(17, 32, 24, 0.12), inset 0 1px 0 rgba(255, 253, 248, 0.55), 0 12px 26px rgba(0, 0, 0, 0.34) !important;
}

html body .btn.btn-ghost,
html body a.btn-ghost,
html body .btn.btn-secondary,
html body a.btn-secondary {
  background-color: color-mix(in srgb, var(--moss, #2B593D) 80%, var(--forest, #112018)) !important;
  background-image: var(--topo-dark), linear-gradient(180deg, color-mix(in srgb, var(--moss, #2B593D) 86%, transparent) 0%, color-mix(in srgb, var(--forest, #112018) 92%, transparent) 100%) !important;
  background-size: 240px 120px, 100% 100% !important;
  background-repeat: repeat, no-repeat !important;
  color: #FFFDF8 !important;
  border: 1.5px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 62%, transparent) !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.14), 0 6px 18px rgba(0, 0, 0, 0.22) !important;
  backdrop-filter: blur(8px) !important;
  -webkit-backdrop-filter: blur(8px) !important;
}
html body .btn.btn-ghost:hover,
html body a.btn-ghost:hover,
html body .btn.btn-secondary:hover,
html body a.btn-secondary:hover {
  transform: translateY(-1px) !important;
  border-color: var(--accent-hi, #E6B85C) !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.22), 0 10px 22px rgba(0, 0, 0, 0.30) !important;
}

/* --- SET 1/3 brygga: Kort-kickers & utvald priskorts-badge --- */
html body .card-kicker {
  display: inline-flex !important;
  align-items: center !important;
  gap: 6px !important;
  padding: 4px 12px !important;
  border-radius: 999px !important;
  background-image: none !important;
  background-color: var(--accent-soft, #F4E7CC) !important;
  color: var(--forest, #112018) !important;
  border: 1px solid color-mix(in srgb, var(--accent, #C8922A) 38%, transparent) !important;
  box-shadow: none !important;
  filter: none !important;
  font-size: 0.76rem !important;
  font-weight: 700 !important;
  letter-spacing: 0.03em !important;
}
html body .price-card.featured .card-kicker {
  background-color: var(--accent, #C8922A) !important;
  background-image: var(--topo-brass), linear-gradient(180deg, var(--accent-hi, #E6B85C), var(--accent, #C8922A)) !important;
  background-size: 180px 80px, 100% 100% !important;
  color: var(--btn-primary-ink, #131F18) !important;
  border: 1px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 85%, #FFFDF8 15%) !important;
  box-shadow: inset 0 0 0 1.5px rgba(17, 32, 24, 0.14), 0 4px 12px rgba(0, 0, 0, 0.18) !important;
  padding: 5px 14px !important;
}

/* --- SET 3 (Skogsglas & Precision): Rena, luftiga kapsel-badges i täta artkort & listor --- */
html body .sp-tags {
  display: flex !important;
  flex-wrap: wrap !important;
  gap: 5px !important;
}
html body .tag {
  display: inline-flex !important;
  align-items: center !important;
  padding: 3px 10px !important;
  border-radius: 999px !important;
  font-size: 0.74rem !important;
  font-weight: 600 !important;
  line-height: 1.3 !important;
  letter-spacing: 0.01em !important;
  background: rgba(43, 89, 61, 0.10) !important;
  border: 1px solid rgba(43, 89, 61, 0.26) !important;
  color: #15261D !important;
  box-shadow: none !important;
  filter: none !important;
}
html body .tag.safe {
  background: rgba(43, 89, 61, 0.14) !important;
  border-color: rgba(43, 89, 61, 0.36) !important;
  color: #19422A !important;
}
html body .tag.free {
  background: rgba(230, 184, 92, 0.24) !important;
  border-color: rgba(200, 146, 42, 0.54) !important;
  color: #6B4709 !important;
}
html body .tag.warn {
  background: rgba(212, 107, 67, 0.15) !important;
  border-color: rgba(212, 107, 67, 0.44) !important;
  color: #843418 !important;
}
html body .tag.rare {
  background: #172A20 !important;
  border-color: rgba(230, 184, 92, 0.45) !important;
  color: #F5F0E6 !important;
}

/* Frostade skogsglas-kapslar ovanpå mörka biotopfoton i artkort (.sp-card) */
html body .sp-card .tag {
  background: rgba(17, 32, 24, 0.68) !important;
  border: 1px solid rgba(255, 253, 248, 0.22) !important;
  color: #F5F0E6 !important;
  backdrop-filter: blur(8px) !important;
  -webkit-backdrop-filter: blur(8px) !important;
}
html body .sp-card .tag.safe {
  background: rgba(31, 68, 46, 0.78) !important;
  border-color: rgba(132, 206, 160, 0.46) !important;
  color: #E3F6EA !important;
}
html body .sp-card .tag.free {
  background: rgba(164, 114, 24, 0.76) !important;
  border-color: rgba(230, 184, 92, 0.72) !important;
  color: #FFFDF8 !important;
}
html body .sp-card .tag.warn {
  background: rgba(138, 56, 28, 0.78) !important;
  border-color: rgba(236, 142, 104, 0.56) !important;
  color: #FFE9DF !important;
}
html body .sp-card .tag.rare {
  background: rgba(17, 32, 24, 0.88) !important;
  border-color: rgba(230, 184, 92, 0.62) !important;
  color: #F4DFA8 !important;
}

/* Rena Set 3-kapslar för länkpiller, betygspiller & hero-mikrochecklista */
html body .link-pill,
html body .rating-pill {
  display: inline-flex !important;
  align-items: center !important;
  gap: 6px !important;
  padding: 6px 14px !important;
  border-radius: 999px !important;
  background-image: none !important;
  background-color: rgba(17, 32, 24, 0.62) !important;
  border: 1px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 34%, rgba(255, 253, 248, 0.18)) !important;
  color: #FFFDF8 !important;
  backdrop-filter: blur(8px) !important;
  -webkit-backdrop-filter: blur(8px) !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.10) !important;
  filter: none !important;
  transition: border-color 0.16s ease, background-color 0.16s ease, transform 0.16s ease !important;
}
html body .link-pill:hover,
html body .rating-pill:hover {
  background-color: rgba(43, 89, 61, 0.74) !important;
  border-color: var(--accent-hi, #E6B85C) !important;
  transform: translateY(-1px) !important;
}
html body .hero-micro {
  display: flex !important;
  flex-wrap: wrap !important;
  gap: 8px !important;
}
html body .hero-micro > span {
  display: inline-flex !important;
  align-items: center !important;
  gap: 6px !important;
  padding: 5px 12px !important;
  border-radius: 999px !important;
  background: rgba(17, 32, 24, 0.52) !important;
  border: 1px solid rgba(255, 253, 248, 0.15) !important;
  backdrop-filter: blur(8px) !important;
  -webkit-backdrop-filter: blur(8px) !important;
  font-size: 0.82rem !important;
}
html body .hero-micro .chk {
  color: var(--accent-hi, #E6B85C) !important;
  font-weight: 800 !important;
}

@media (max-width: 640px) {
  html body .btn,
  html body a.btn,
  html body button.btn,
  html body .btn.btn-primary,
  html body a.btn-primary,
  html body .btn.btn-ghost,
  html body a.btn-ghost {
    padding: 12px 20px !important;
    min-height: 44px !important;
    font-size: 0.92rem !important;
  }
}

/* --- Sidfot: Naturradar + aktiv underapps medaljong vid copyright --- */
html body .footer-bottom {
  display: flex !important;
  flex-wrap: wrap !important;
  align-items: center !important;
  justify-content: space-between !important;
  gap: 12px 18px !important;
}
html body .footer-bottom-brand {
  display: inline-flex !important;
  align-items: center !important;
  gap: 12px !important;
  flex-wrap: wrap !important;
}
html body .footer-medallions {
  display: inline-flex !important;
  align-items: center !important;
  gap: 6px !important;
  flex: 0 0 auto !important;
}
html body .footer-medallions a {
  display: inline-flex !important;
  border-radius: 50% !important;
  line-height: 0 !important;
}
html body .footer-medallion {
  width: 30px !important;
  height: 30px !important;
  display: block !important;
  border-radius: 50% !important;
  object-fit: contain !important;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35) !important;
  transition: transform 0.16s ease !important;
}
html body .footer-medallions a:hover .footer-medallion {
  transform: scale(1.06) !important;
}

/* --- Set 1/Set 3 för korgkort, pris-/sparpiller, statuspiller & gratis-taggar --- */
html body .bk-card,
html body .bk-rec-card {
  border: 1px solid rgba(230, 184, 92, 0.22) !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.08), 0 12px 28px rgba(0, 0, 0, 0.28) !important;
}
html body .bk-card:hover,
html body .bk-rec-card:hover {
  border-color: rgba(230, 184, 92, 0.46) !important;
}
html body .bk-card p,
html body .bk-rec-card p {
  color: rgba(245, 240, 230, 0.86) !important;
}

/* Diskret säsongskicker i skogsglas istället för ljus klisterlapp */
html body .bk-card .card-kicker,
html body .bk-rec-card .card-kicker {
  display: inline-flex !important;
  align-items: center !important;
  gap: 7px !important;
  align-self: flex-start !important;
  width: fit-content !important;
  max-width: 100% !important;
  min-width: 0 !important;
  min-height: 0 !important;
  height: auto !important;
  margin: 0 0 16px 0 !important;
  padding: 5px 12px !important;
  border-radius: 999px !important;
  background-color: rgba(43, 89, 61, 0.34) !important;
  background-image: linear-gradient(135deg, rgba(43, 89, 61, 0.42), rgba(17, 32, 24, 0.72)) !important;
  border: 1px solid rgba(230, 184, 92, 0.34) !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.10) !important;
  color: #EFE4C8 !important;
  font-size: 0.71rem !important;
  font-weight: 700 !important;
  letter-spacing: 0.055em !important;
  line-height: 1.25 !important;
  text-transform: uppercase !important;
  text-shadow: none !important;
  filter: none !important;
}
html body .bk-card .card-kicker::before,
html body .bk-rec-card .card-kicker::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: 0 0 6px;
  background: var(--accent-hi, #E6B85C);
  box-shadow: 0 0 0 3px rgba(230, 184, 92, 0.18);
}

/* Kompakt, skarp SPARA-kapsel – rensar alla gamla PNG-mått och suddig vit text-shadow */
html body .bk-save-pill {
  display: inline-flex !important;
  flex-direction: row !important;
  align-items: baseline !important;
  justify-content: center !important;
  gap: 5px !important;
  align-self: center !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: fit-content !important;
  height: auto !important;
  min-height: 0 !important;
  padding: 7px 14px !important;
  border-radius: 999px !important;
  background: linear-gradient(135deg, rgba(230, 184, 92, 0.22), rgba(200, 146, 42, 0.10)) !important;
  background-image: linear-gradient(135deg, rgba(230, 184, 92, 0.22), rgba(200, 146, 42, 0.10)) !important;
  border: 1px solid rgba(230, 184, 92, 0.62) !important;
  box-shadow: inset 0 1px 0 rgba(255, 253, 248, 0.16), 0 4px 14px rgba(0, 0, 0, 0.24) !important;
  color: #F6DA92 !important;
  font-size: 0.78rem !important;
  font-weight: 700 !important;
  letter-spacing: 0.04em !important;
  line-height: 1.2 !important;
  white-space: nowrap !important;
  text-shadow: none !important;
  filter: none !important;
  transform: none !important;
}
html body .bk-save-pill *,
html body .bk-save-pill span,
html body .bk-save-pill small,
html body .bk-save-pill strong,
html body .bk-save-pill b {
  display: inline !important;
  position: static !important;
  margin: 0 !important;
  padding: 0 !important;
  background: transparent !important;
  border: none !important;
  color: #F6DA92 !important;
  text-shadow: none !important;
  filter: none !important;
  opacity: 1 !important;
  font-size: 0.76rem !important;
  line-height: 1.2 !important;
  letter-spacing: 0.04em !important;
}
html body .bk-save-pill strong,
html body .bk-save-pill b,
html body .bk-save-pill span:last-child {
  color: #FFFDF8 !important;
  font-size: 0.88rem !important;
  font-weight: 800 !important;
  letter-spacing: 0.01em !important;
}

/* Skarp prisbadge utan ärvda fasta mått */
html body .bk-price-now {
  display: inline-flex !important;
  align-items: baseline !important;
  justify-content: center !important;
  width: auto !important;
  min-width: 0 !important;
  height: auto !important;
  min-height: 0 !important;
  padding: 5px 13px !important;
  border-radius: 999px !important;
  background: rgba(255, 253, 248, 0.08) !important;
  background-image: none !important;
  border: 1px solid rgba(230, 184, 92, 0.44) !important;
  color: #FFFDF8 !important;
  font-weight: 700 !important;
  text-shadow: none !important;
  filter: none !important;
}
html body .bk-price-now * {
  color: inherit !important;
  text-shadow: none !important;
}

html body .wx-status-pill,
html body .live-proof-pill {
  display: inline-flex !important;
  align-items: center !important;
  gap: 6px !important;
  padding: 5px 13px !important;
  border-radius: 999px !important;
  background: rgba(17, 32, 24, 0.74) !important;
  border: 1px solid color-mix(in srgb, var(--accent-hi, #E6B85C) 44%, rgba(255, 253, 248, 0.18)) !important;
  color: #FFFDF8 !important;
  backdrop-filter: blur(8px) !important;
  -webkit-backdrop-filter: blur(8px) !important;
  text-shadow: none !important;
}
html body .sp-tags .tag.free {
  background: rgba(230, 184, 92, 0.24) !important;
  border: 1px solid rgba(200, 146, 42, 0.56) !important;
  color: #6B4709 !important;
  border-radius: 999px !important;
  text-shadow: none !important;
}
html body .sp-card .sp-tags .tag.free {
  background: rgba(164, 114, 24, 0.78) !important;
  border: 1px solid rgba(230, 184, 92, 0.74) !important;
  color: #FFFDF8 !important;
  text-shadow: none !important;
}

/* --- Helsides topografiskt overlay (diskret) --- */
:root {
  --topo-overlay-opacity: 0.18;
  --topo-overlay-size: 960px 960px;
  --topo-page-bg-svamp: url("/assets/brand/topo-svamp.svg?v=4");
  --topo-page-bg-bar: url("/assets/brand/topo-bar.svg?v=4");
  --topo-page-bg-blommor: url("/assets/brand/topo-blommor.svg?v=4");
  --topo-page-bg-pollen: url("/assets/brand/topo-pollen.svg?v=4");
  --topo-page-bg-naturapoteket: url("/assets/brand/topo-naturapoteket.svg?v=4");
  --topo-page-bg: var(--topo-page-bg-svamp);
}

html {
  position: relative;
  min-height: 100%;
}

html::after {
  content: "";
  display: block;
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  pointer-events: none;
  z-index: 40;
  background-image: var(--topo-page-bg);
  background-size: var(--topo-overlay-size);
  background-repeat: repeat;
  opacity: var(--topo-overlay-opacity);
}

@media print {
  html::after {
    display: none !important;
  }
}
/* --- Slut helsides topografiskt overlay --- */
/* === END NATURRADAR UI SYSTEM === */

"""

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

    <div class="lb-panel" id="actLeaderboardBox" aria-labelledby="lbHeading" style="margin-bottom:20px;">
      <div class="lb-head">
        <h3 id="lbHeading">Var först i ditt län – topplista (30 dagar)</h3>
        <span class="lb-sub" id="lbStatus">Hämtar topplista…</span>
      </div>
      <p id="lbFirstInCounty" style="margin:0 0 12px;font-size:.9rem;color:#F7DA96;"></p>
      <ol class="lb-list" id="actLeaderboardList"></ol>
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

    const tk = document.getElementById("actTicker");
    const btn = document.getElementById("actToggleAll");
    if (!filtered.length) {
      grid._cardsHtml = '<div class="act-stat" style="grid-column:1/-1;">Inga notiser matchar valt filter just nu.</div>';
      if (!grid.classList.contains("is-collapsed")) grid.innerHTML = grid._cardsHtml;
      if (tk) tk.innerHTML = "";
      if (btn) btn.textContent = "Visa alla notiser (0)";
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
    grid._cardsHtml = cardsHtml;
    grid.innerHTML = grid.classList.contains("is-collapsed") ? "" : cardsHtml;
    if (tk) {
      tk.innerHTML = cardsHtml;
    }
    if (btn) {
      btn.dataset.cnt = String(filtered.length);
      if (!btn.dataset.bound) {
        btn.dataset.bound = "1";
        btn.addEventListener("click", function(){
          const col = grid.classList.toggle("is-collapsed");
          grid.innerHTML = col ? "" : (grid._cardsHtml || "");
          btn.textContent = col ? ("Visa alla notiser (" + btn.dataset.cnt + ")") : "Dölj lista";
        });
      }
      if (grid.classList.contains("is-collapsed")) btn.textContent = "Visa alla notiser (" + btn.dataset.cnt + ")";
    }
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
      const totalRep = data.totalReports ?? allItems.length;
      const regCnt = Array.isArray(data.regions) ? data.regions.length : 0;
      setTxt("actTotal", totalRep);
      setTxt("actMembers", data.memberCount ?? 0);
      setTxt("actArt", data.artportalenCount ?? 0);
      setTxt("actRegionCount", regCnt);
      const proofEl = document.getElementById("liveSocialProof");
      if (proofEl) {
        proofEl.textContent = totalRep + " rapporterade fynd denna månad i " + regCnt + " län";
      }
      window.__NR_ACTIVITY_ITEMS = allItems;
      window.dispatchEvent(new CustomEvent("nr:activity-loaded", { detail: { items: allItems, total: totalRep, regions: regCnt } }));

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

  // Topplista på bidragsgivare (endast valda unika svampnamn, aldrig svamp-xxxxxx)
  const lbList = document.getElementById("actLeaderboardList");
  const lbStatus = document.getElementById("lbStatus");
  if (lbList) {
    fetch("https://api.naturradar.se/api/leaderboard?days=30")
      .then(function(r){ return r.ok ? r.json() : Promise.reject(r.status); })
      .then(function(data){
        const raw = Array.isArray(data.entries) ? data.entries
          : (Array.isArray(data.leaderboard) ? data.leaderboard.map(function(x){
              return { username: x.alias, points: Math.round(Number(x.s) || 0), finds: Number(x.n) || 0 };
            }) : []);
        const entries = raw.filter(function(e){
          const u = String(e.username || "").trim();
          return u && !/^svamp-[a-z0-9]+$/i.test(u) && u.toLowerCase() !== "anonym" && u.toLowerCase() !== "anonym medlem";
        }).slice(0, 10);
        if (!entries.length) {
          if (lbStatus) lbStatus.textContent = "Öppen för säsongens första bidrag";
          lbList.innerHTML = '<li class="lb-row" style="grid-column:1/-1;"><span class="lb-meta">Inga namngivna fynd senaste 30 dagarna ännu — välj ditt unika svampnamn i Svampradar och bli först på listan!</span></li>';
          return;
        }
        if (lbStatus) lbStatus.textContent = "Topp " + entries.length + " · senaste 30 dagarna";
        const prettySp = function(slug){
          const s = String(slug || "").replace(/-/g, " ").trim();
          return s ? (s.charAt(0).toUpperCase() + s.slice(1)) : "";
        };
        lbList.innerHTML = entries.map(function(e, i){
          const rank = i + 1;
          const topCls = rank <= 3 ? (" is-top" + rank) : "";
          const medal = rank === 1 ? "🥇" : (rank === 2 ? "🥈" : (rank === 3 ? "🥉" : String(rank)));
          const finds = Number(e.finds || 0);
          const findTxt = finds > 0 ? (finds === 1 ? "1 fynd" : finds + " fynd") : "Bidragsgivare";
          const regionTxt = e.region ? (" · " + e.region) : "";
          const spList = Array.isArray(e.species) ? e.species.slice(0, 4) : [];
          const spHtml = spList.length
            ? '<div class="lb-species">' + spList.map(function(sp){
                const iconSlug = sp === "jattemusseron" ? "goliatmusseron" : sp;
                return '<a class="lb-sp-chip" href="/svamp/' + encodeURIComponent(iconSlug) + '/">' +
                  '<img src="/assets/icons/' + encodeURIComponent(iconSlug) + '.webp?v=1796645986" width="18" height="18" loading="lazy" alt="">' +
                  '<span>' + escHtml(prettySp(sp)) + '</span>' +
                '</a>';
              }).join(" ") + '</div>'
            : '';
          return '<li class="lb-row' + topCls + '">' +
            '<span class="lb-rank">' + medal + '</span>' +
            '<div style="min-width:0;flex:1;">' +
              '<div class="lb-name">' + escHtml(e.username) + '</div>' +
              '<div class="lb-meta">' + escHtml(findTxt + regionTxt) + '</div>' +
              spHtml +
            '</div>' +
            '<span class="lb-pts">' + escHtml(e.points) + ' p</span>' +
          '</li>';
        }).join("");
      })
      .catch(function(){
        if (lbStatus) lbStatus.textContent = "Laddas vid anslutning";
      });
  }

  // App Store-betyg med autogöm (visas bara om rating >= 4.2 och minst 3 betyg)
  const pill = document.getElementById("appStoreRatingPill");
  if (pill) {
    fetch("https://api.naturradar.se/api/v1/appstore-rating")
      .then(function(r){ return r.ok ? r.json() : Promise.reject(r.status); })
      .then(function(d){
        if (d && d.show === true && Number(d.rating) >= 4.2 && Number(d.count) >= 3) {
          const scoreStr = Number(d.rating).toFixed(1).replace(".", ",");
          const cnt = Number(d.count);
          pill.textContent = "★★★★★ " + scoreStr + " på App Store (" + cnt + " betyg)";
          if (d.appStoreUrl) pill.href = d.appStoreUrl;
          pill.hidden = false;
        } else {
          pill.hidden = true;
        }
      })
      .catch(function(){ pill.hidden = true; });
  }
})();
</script>
"""

def build_svamp_landing(species_list, today_iso: str, canonical: str, media, packs=None):
    sp_count = len(species_list)
    now_m = datetime.date.today().month
    ssr_active = [sp for sp in species_list if in_season(sp, now_m)]
    _sp_map_home = {s["id"]: s for s in species_list}
    _top_baskets = rank_baskets_for_month(packs or [], species_list, now_m, limit=3)
    ssr_baskets_html = "".join(_basket_card_html(pk, _sp_map_home, media, now_m, src_prefix="korg-home") for pk, _ in _top_baskets)
    county_opts_home = "".join(
        f'<option value="{c["slug"]}"{" selected" if c["slug"] == "uppsala" else ""}>{esc(c["name"])}</option>'
        for c in SWEDISH_COUNTIES
    )
    _sorted_sp_home = sorted(species_list, key=lambda s: species_display_title(s).lower())
    sp_checkboxes_home = (
        '<label class="follow-chk follow-chk-all" data-name="alla arter i sasong">'
        '<input type="checkbox" name="followSp" value="all" checked>'
        '<span>Alla arter i säsong</span></label>'
        + "".join(
            f'<label class="follow-chk" data-name="{esc(species_display_title(sp).lower())}">'
            f'<input type="checkbox" name="followSp" value="{esc(sp["id"])}">'
            f'<span>{esc(species_display_title(sp))}</span></label>'
            for sp in _sorted_sp_home
        )
    )
    ssr_cards = "".join(species_card_html(sp, media) for sp in ssr_active[:12])
    month_buttons = "".join(
        f'<button type="button" class="month-btn{" active" if m == now_m else ""}" data-month="{m}">{MONTHS_SV[m]}</button>'
        for m in range(1, 13)
    )

    featured_slugs = ["blek-taggsvamp", "brunsopp", "sandsopp", "frostvaxing", "stolt-fjallskivling"]
    assert set(featured_slugs) == FREE_SPECIES, "Hero-chips måste matcha FREE_SPECIES exakt"
    sp_by_id = {s["id"]: s for s in species_list}
    _chip_sep = '<span style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;">, </span>'
    hero_strip = f"\n{_chip_sep}\n".join(
        f'<a class="hero-pin-chip" href="/svamp/{sp_by_id[s]["urlSlug"]}/"><img src="{media["icons"][s]}" width="28" height="28" alt=""><span>{esc(sp_by_id[s]["title"])}</span></a>'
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

    pr = get_storekit_pricing()
    pass_price_faq = (
        f"öppningserbjudande & Early Bird {pr['passEb']} kr t.o.m. 31 mars inkl. resten av 2026, därefter ord. {pr['passReg']} kr fr.o.m. 1 april inför toppmurklan och vårsäsongen"
        if pr["earlyBirdActive"]
        else f"ordinarie pris {pr['passReg']} kr för hela säsongen 2027"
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
            f"Svampradar täcker {sp_count} svenska svamparter – från kantarell, trattkantarell, karljohan (stensopp), blek taggsvamp och svart trumpetsvamp till rariteter som goliatmusseron och sommartryffel samt vinterarter som frostvaxskivling och ostronmussling.",
        ),
        (
            "Kostar Svampradar något?",
            f"Appen är gratis att ladda ner och 5 utvalda gratisarter (blek taggsvamp, brunsopp, sandsopp, frostvaxskivling och stolt fjällskivling) ingår alltid gratis. Du kan låsa upp enstaka arter från {pr['single']} kr (rariteter {pr['rarity']} kr), temakorgar för {pr['basket']} kr, alla {sp_count} arter permanent för {pr['all']} kr, eller välja Årskort Pro 2027 (engångsköp utan automatisk förnyelse: {pass_price_faq}). Inget månadsabonnemang.",
        ),
        (
            "Fungerar appen utan mobiltäckning i skogen?",
            "Ja. Med Årskort Pro kan du spara en offlinekarta som fungerar i flygplansläge (5×5 km) direkt på din iPhone.",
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
          <div class="family-card-head">
            <img class="family-card-logo" src="{a['logo']}" width="76" height="76" loading="lazy" alt="{esc(a['tab'])} logotyp">
            <span class="card-kicker" style="margin:0;background:{a['accent_soft']};color:{a['accent']};">Kommer snart</span>
          </div>
          <h3>{esc(a['name'])}</h3>
          <p>{esc(a['desc'])}</p>
        </a>"""
        for a in FAMILY_APPS if a["status"] == "soon"
    )
    embed_code = f'<iframe src="{DOMAIN}/widget/sasong.html" width="100%" height="230" style="border:0;border-radius:16px;overflow:hidden;" loading="lazy" title="Svampsäsongen i Sverige – Svampradar"></iframe>'

    body = f"""
<section class="hero" id="heroSection">
  {hero_bg_img}
  <video id="heroVideo" class="hero-backdrop" src="/assets/videos/backdrop-plock.mp4?v=3" autoplay muted loop playsinline preload="auto" aria-hidden="true"></video>
  <div class="hero-raster" aria-hidden="true"></div>
  <div class="hero-scrim" aria-hidden="true"></div>
  <div class="hero-canvas-wrap"><canvas id="heatmapCanvas" aria-hidden="true"></canvas></div>
  <div class="wrap hero-grid">
    <div>
      <img class="family-hero-logo" src="/assets/brand/logo-svampradar.png?v=3" width="128" height="128" alt="Svampradar logotyp">
      <div class="eyebrow">Svenska geodata · {sp_count} arter · iPhone</div>
      <h1>Hitta svamp – direkt i skogen</h1>
      <p class="hero-lead"><strong>Svampradar</strong> är en svensk iOS-app som förutsäger var {sp_count} svamparter växer utifrån mark-, skogs- och väderdata från SLU, NMD, SGU, Skogsstyrelsen och SMHI.</p>
      <div class="cta-row">
        {render_hero_app_cta('home' if canonical.rstrip('/') == DOMAIN.rstrip('/') else 'svamp')}
        <a class="btn btn-ghost" href="/svamp/arter/">Utforska {sp_count} arter</a>
      </div>
      {render_hero_launch_notice()}
      <div class="rating-bar">
        <a id="appStoreRatingPill" class="rating-pill" href="https://apps.apple.com/se/app/svampradar/id6843344740" target="_blank" rel="noopener" hidden></a>
      </div>
      <div class="hero-micro">
        <span><span class="chk">✓</span>5 gratisarter ingår alltid</span>
        <span><span class="chk">✓</span>Fungerar offline</span>
        <span><span class="chk">✓</span>På handleden (Apple Watch)</span>
        <span><span class="chk">✓</span>Inget konto krävs</span>
        <span>Android? <a href="mailto:{SUPPORT_EMAIL}?subject=Bevaka%20Svampradar%20Android">Bevaka lansering</a></span>
      </div>
      <div class="hero-species-strip" aria-label="5 gratisarter som alltid ingår i Svampradar">{hero_strip}</div>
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
    <div class="live-band-right">
      <span id="liveSocialProof" class="live-proof-pill">Laddar månadens fynd…</span>
      <label style="display:inline-flex;align-items:center;gap:6px;font-size:.82rem;">
        <span style="opacity:.8;">Ditt län:</span>
        <select id="liveCountySelect" class="live-county-sel" aria-label="Välj ditt län">{county_opts_home}</select>
      </label>
    </div>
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
        <p>Varje art har egen biotopmodell, säsongsfönster, egen kartikon, kännetecken och förväxlingskontroll – med 5 utvalda gratisarter helt gratis från start.</p>
      </article>
      <article class="card reveal">
        <span class="card-kicker">Säsong, väder &amp; offline</span>
        <h3>Regnhistorik &amp; offlinekarta i flygplansläge</h3>
        <p>Kombinera året-runt Habitat-läge med SMHI:s nederbörd och växtsäsongens graddagar (GDD), eller ladda ner en offlinekarta som fungerar i flygplansläge (5×5 km) för skogar utan täckning.</p>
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
    <p id="calendarCount" >{len(ssr_active)} av {sp_count} arter i säsong i {MONTHS_FULL_SV[now_m]}</p>
    <div class="species-grid" id="calendarGrid">{ssr_cards}</div>
    <p style="margin-top:22px;"><a class="btn btn-primary" href="/svamp/arter/">Visa hela katalogen med alla {sp_count} arter →</a></p>
  </div>
</section>

<section class="sec sec-organic-bg" id="korgar-i-sasong" aria-labelledby="korgar-sasong-heading" style="--sec-bg:url('/assets/bg/bg-features.jpg')">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2 id="korgar-sasong-heading">Korgar i säsong nu (<span id="homeBasketsMonth">{MONTHS_FULL_SV[now_m]}</span>)</h2>
      <p>Engångsköp med 4–5 utvalda arter permanent i appen – <strong>{pr['basket']} kr</strong> i stället för upp till {5 * pr['single']} kr löst. Inget abonnemang.</p>
    </div>
    <div class="bk-grid" id="homeBasketsGrid">{ssr_baskets_html}</div>
    <p style="margin-top:20px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
      <a class="btn btn-ghost" href="/svamp/korgar/">Se bästa korgen &amp; topp 5 arter för ditt län →</a>
    </p>
  </div>
</section>


<section class="sec sec-organic-bg" id="svampvader" aria-labelledby="svampvader-heading" style="--sec-bg:url('/assets/bg/bg-geodata.jpg')">
  <div class="wrap">
    <div class="sec-head reveal">
      <h2 id="svampvader-heading">Svampväder &amp; säsongspåminnelse för ditt län</h2>
      <p>Helgprognos byggd på SMHI-nederbörd och säsongsfönster – plus mejlpåminnelse när dina favoritarter vaknar.</p>
    </div>
    <div class="pulse-grid">
      <article class="card wx-card reveal" id="wxShareCard">
        <div class="bk-top">
          <span class="card-kicker">Svampväder denna helg</span>
          <span class="wx-status-pill" id="wxSourceTag">SMHI + säsong</span>
        </div>
        <h3 id="wxTitle" style="margin:2px 0 0;">Svampprognos denna helg: –/10 i Uppsala län</h3>
        <div class="wx-score-row">
          <span class="wx-score-num" id="wxScoreNum">–/10</span>
          <span class="wx-score-ctx" id="wxScoreDesc">Beräknar helgens förutsättningar utifrån säsong och SMHI-läge…</span>
        </div>
        <p id="wxTip" style="margin:0;font-size:.86rem;color:var(--muted);">Välj ditt län i menyraden högst upp eller nedan för lokal helgprognos.</p>
        <div class="wx-actions">
          <button type="button" class="btn btn-primary" id="wxShareBtn">Dela helgprognos</button>
          <a class="btn btn-ghost" id="wxKorgLink" href="/svamp/korgar/?lan=uppsala">Bästa korgen för länet →</a>
        </div>
      </article>

      <article class="card reveal" id="folj-ditt-lan">
        <span class="card-kicker">Följ ditt län</span>
        <h3 style="margin:6px 0 4px;">Få mejl när säsongen drar igång</h3>
        <p style="margin:0 0 8px;font-size:.9rem;color:var(--muted);">Välj län och art så skickar vi en kort säsongspåminnelse när rätt graddagar och regn slår in. Ingen spam.</p>
        <form id="followCountyForm" class="follow-form">
          <select id="followCounty" aria-label="Välj län att följa"><option value="all">Alla län (Hela Sverige)</option>{county_opts_home}</select>
          <details class="follow-box" id="followSpeciesBox" open>
            <summary class="follow-box-sum">
              <span>Arter att bevaka</span>
              <span id="followSpeciesSummary" class="follow-badge">Alla arter i säsong</span>
            </summary>
            <div class="follow-box-body">
              <div class="follow-tools">
                <input type="search" id="followSpeciesSearch" placeholder="Filtrera bland 55 svamparter…" aria-label="Filtrera svamparter">
                <div class="follow-presets">
                  <button type="button" class="follow-pill is-active" data-sp-preset="all">Alla</button>
                  <button type="button" class="follow-pill" data-sp-preset="klassiker">Klassiker (5)</button>
                  <button type="button" class="follow-pill" data-sp-preset="clear">Rensa</button>
                </div>
              </div>
              <div class="follow-chk-grid" id="followSpeciesList">{sp_checkboxes_home}</div>
            </div>
          </details>
          <div class="follow-opts-block">
            <span class="follow-sub-lbl">Vad vill du bli påmind om?</span>
            <div class="follow-opts-grid">
              <label class="follow-chk"><input type="checkbox" name="followAlert" value="weather" checked><span>Regn &amp; graddagar (SMHI)</span></label>
              <label class="follow-chk"><input type="checkbox" name="followAlert" value="finds" checked><span>Nya fynd i länet</span></label>
              <label class="follow-chk"><input type="checkbox" name="followAlert" value="peak" checked><span>Säsongsstart &amp; helgtopp</span></label>
              <label class="follow-chk"><input type="checkbox" name="followAlert" value="basket"><span>Veckans 5-artskorg</span></label>
            </div>
          </div>
          <select id="followFreq" aria-label="Välj hur ofta du vill få mejl">
            <option value="peaks" selected>Bara toppar (max 1 mejl var 14:e dag)</option>
            <option value="weekly">Veckokoll i säsong (max 1 mejl/vecka)</option>
            <option value="instant">Direkt vid nya fynd (max 2 mejl/vecka)</option>
          </select>
          <input type="email" id="followEmail" required placeholder="din@epost.se" aria-label="Din e-postadress">
          <button type="submit" class="btn btn-primary" style="justify-content:center;">Bevaka via mejl</button>
          <p id="followStatus" class="follow-status" role="status" aria-live="polite"></p>
        </form>
      </article>
    </div>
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

{LIVE_ACTIVITY_SECTION_HTML}

<section class="sec sec-photo" id="hur-det-fungerar" aria-labelledby="hur-det-fungerar-heading">
  {biotop_bg_img}
  <div class="sec-bg-scrim" aria-hidden="true"></div>
  <div class="wrap">
    <div class="sec-head reveal">
      <h2 id="hur-det-fungerar-heading">Så fungerar Svampradar – 3 steg från satellit till skog</h2>
      <p>Öppna svenska myndighetsdata i 10-metersupplösning, rakt ner i fickan. <a href="/metod/">Läs hela metoden →</a></p>
    </div>
    <ol class="grid-3 how-steps">
      <li id="steg-1" class="card how-step reveal">
        <div class="how-step-top">
          <span class="card-kicker">Steg 1</span>
          <span class="how-step-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>
          </span>
        </div>
        <h3>Skog, mark &amp; kalk (10 m)</h3>
        <p style="margin-bottom:0;"><strong>SLU Skogskarta</strong>, <strong>NMD</strong>, <strong>SGU</strong> och <strong>Skogsstyrelsen</strong> filtrerar fram rätt trädslag, ålder, kalkmark och borttagna hyggen.</p>
      </li>
      <li id="steg-2" class="card how-step reveal">
        <div class="how-step-top">
          <span class="card-kicker">Steg 2</span>
          <span class="how-step-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/><path d="M12 13v2"/><path d="M8 15v2"/><path d="M16 15v2"/></svg>
          </span>
        </div>
        <h3>SMHI-regn &amp; graddagar</h3>
        <p style="margin-bottom:0;">Aktuell <strong>SMHI</strong>-nederbörd och graddagar (GDD) viktas mot varje art – eller slå på <em>Habitat-läge</em> året runt.</p>
      </li>
      <li id="steg-3" class="card how-step reveal">
        <div class="how-step-top">
          <span class="card-kicker">Steg 3</span>
          <span class="how-step-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z"/><circle cx="12" cy="10" r="2.5"/></svg>
          </span>
        </div>
        <h3>Privat karta &amp; handled</h3>
        <p style="margin-bottom:0;">Gå direkt på zonen i iPhone eller Apple Watch, markera bilen och spara dina egna fyndställen 100 % privat.</p>
      </li>
    </ol>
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
          <li>5 utvalda gratisarter ingår alltid: Blek taggsvamp, Brunsopp, Sandsopp, Frostvaxskivling och Stolt fjällskivling</li>
          <li>Full svensk kartvy &amp; egna sparade ställen</li>
          <li>Apple Watch-app med fläckvarning &amp; riktningspil ingår</li>
          <li>Inget konto och ingen reklam</li>
        </ul>
      </article>
      <article class="card price-card reveal">
        <span class="card-kicker">Engångsköp</span>
        <h3>Äg arter permanent</h3>
        <div class="price-num">{pr['single']}–{pr['all']} kr</div>
        <ul class="price-list">
          <li><strong>{pr['single']} kr</strong> – enskild standardart</li>
          <li><strong>{pr['rarity']} kr</strong> – sällsynt raritet (Goliatmusseron)</li>
          <li><strong>{pr['basket']} kr</strong> – {pr['basketCount']} blandade svampkorgar (4–5 arter/korg)</li>
          <li><strong>{pr['all']} kr</strong> – alla {sp_count} svenska arter permanent</li>
        </ul>
      </article>
      <article class="card price-card featured reveal">
        <span class="card-kicker">Mest komplett</span>
        <h3>Årskort Pro 2027</h3>
        <div class="price-num">{f"{pr['passEb']} kr <span style=\"font-size:.48em;opacity:.7;text-decoration:line-through;font-weight:500;\">{pr['passReg']} kr</span>" if pr["earlyBirdActive"] else f"{pr['passReg']} kr"}</div>
        <p style="margin:-4px 0 12px;font-size:.86rem;color:var(--accent-warm,#e6b85c);font-weight:600;">{f"Öppningserbjudande: resten av 2026 ingår + hela 2027! Early Bird t.o.m. 31 mars — höjs till {pr['passReg']} kr 1 april inför toppmurklan &amp; vårsäsongen." if pr["earlyBirdActive"] else "Engångsköp för hela säsongen 2027 — inget abonnemang och ingen automatisk förnyelse."}</p>
        <ul class="price-list">
          <li><strong>Engångsköp utan automatisk förnyelse</strong> – ingen prenumeration att säga upp</li>
          <li><strong>Svenska Klassiker</strong> (Kantarell, Trattkantarell, Karljohan, Svart trumpetsvamp, Kantkremla) ingår under aktivt årskort</li>
          <li>Offlinekarta som fungerar i flygplansläge (5×5 km)</li>
          <li>Full väder- och regnradar samt proffsverktyg</li>
        </ul>
      </article>
    </div>
  </div>
</section>

<section class="sec">
  <div class="wrap">
    <div class="safety-box reveal">
      <h3>Säkerhet i skogen – läs alltid detta</h3>
      <p style="margin:0;"><strong>Ät aldrig en svamp du inte med 100 % säkerhet kan identifiera.</strong> Svampradar visar var olika arter sannolikt trivs utifrån natur- och väderdata, men ersätter aldrig kunnig artbestämning. Vid misstänkt svampförgiftning, ring genast <strong>112</strong> och begär Giftinformationscentralen.</p>
    </div>
    <div class="card reveal" style="margin-top:18px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">
      <div>
        <strong style="display:block;margin-bottom:4px;">Fler resurser &amp; kommande appar i Naturradar</strong>
        <span style="color:var(--muted);font-size:0.9rem;">Läs vanliga frågor, färdiga AI-prompter, guider, utskriftsvänlig kalender-widget eller utforska våra kommande naturappar.</span>
      </div>
      <div class="link-pills" style="margin:0;">
        <a class="link-pill" href="/faq/">Vanliga frågor &amp; AI-prompter</a>
        <a class="link-pill" href="/guider/">Guider &amp; ekologi</a>
        <a class="link-pill" href="/sasongskalender/#embed">Kalender &amp; widget</a>
        <a class="link-pill" href="/ordlista/">Ordlista</a>
        <a class="link-pill" href="/lan/">Alla 21 län</a>
        <a class="link-pill" href="/bar/">Bärradar</a>
        <a class="link-pill" href="/blommor/">Blomradar</a>
        <a class="link-pill" href="/pollen/">Pollenradar</a>
        <a class="link-pill" href="/naturapoteket/">Örtradar</a>
      </div>
    </div>
  </div>
</section>
"""

    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Organization",
            "name": "Naturradar",
            "url": DOMAIN,
            "logo": f"{DOMAIN}/assets/brand/apple-touch-icon.png?v=3",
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
            "image": f"{DOMAIN}/assets/brand/og-svampradar.jpg?v=4",
            "description": f"Svampradar är en svensk iOS-app som förutsäger var {sp_count} svenska svamparter växer utifrån mark-, skogs- och väderdata från SLU, NMD, SGU, Skogsstyrelsen och SMHI.",
            "offers": {
                "@type": "AggregateOffer",
                "priceCurrency": "SEK",
                "lowPrice": "0",
                "highPrice": str(pr["all"]),
                "offerCount": "5",
            },
            "publisher": {"@type": "Organization", "name": "Naturradar"},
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
            "description": "Allt byggs på öppna svenska myndighetsdata. Så här räknar vi.",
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
                    "text": "SMHI-nederbörd, temperatur och graddagar (GDD) vägs mot varje arts egen säsongsprofil. Utanför högsäsong slår du på Habitat-läge för att hitta rätt skog året runt.",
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
        title=(
            "Svampradar & Naturradar – svensk svampkarta för skog, mark och säsong"
            if canonical.rstrip("/") == DOMAIN.rstrip("/")
            else "Svampradar – prognoskartor för svenska svamparter | Naturradar"
        ),
        desc=f"Svampradar är en svensk iOS-app som förutsäger var {sp_count} svenska svamparter växer med geodata från SLU, NMD, SGU, Skogsstyrelsen och SMHI. 5 gratisarter ingår alltid.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
        extra_script=LANDING_JS.replace("__COUNTIES_JSON__", json.dumps(SWEDISH_COUNTIES, ensure_ascii=False)),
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
<section class="sec sp-dir-sec">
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
    <p id="dirCount" class="dir-count">Visar {sp_count} av {sp_count} arter</p>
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



HOST_LABELS_SV = {
    "gran": "Gran",
    "tall": "Tall",
    "bjork": "Björk",
    "ek": "Ek",
    "bok": "Bok",
    "asp": "Asp",
    "hassel": "Hassel",
}

SOIL_LABELS_SV = {
    "acidic": "Sur/mager skogsmark",
    "neutral": "Neutral skogsmark",
    "calcareous": "Kalkrik mark",
}

MOISTURE_LABELS_SV = {
    1: "Torr mark",
    2: "Frisk mark",
    3: "Frisk–fuktig mark",
    4: "Fuktig mark",
    5: "Blöt mark",
}


def parse_ecology_from_habitat(species_list):
    """Läser värdträd, marktyp, fuktighet, skogsålder m.m. direkt ur src/habitat.ts."""
    hab_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src", "habitat.ts")
    raw = open(hab_path, encoding="utf-8").read()
    m = re.search(r"export const SPECIES:.*?=\s*\{(.*?)\n\};", raw, re.S)
    if not m:
        return
    body = m.group(1)

    # Parsa varje artblock i SPECIES
    entries = {}
    pat = re.compile(r'^\s{2}(?:"([^"]+)"|([a-zA-Z0-9_-]+))\s*:\s*\{', re.M)
    matches = list(pat.finditer(body))
    for idx, em in enumerate(matches):
        key = em.group(1) or em.group(2)
        start = em.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(body)
        chunk = body[start:end]

        hosts = {}
        hm = re.search(r"hosts\s*:\s*\{([^}]*)\}", chunk)
        if hm:
            for k, v in re.findall(r"([a-zA-Z0-9_]+)\s*:\s*([0-9.]+)", hm.group(1)):
                hosts[k] = float(v)

        soil = {}
        sm = re.search(r"soil\s*:\s*\{([^}]*)\}", chunk)
        if sm:
            for k, v in re.findall(r"([a-zA-Z0-9_]+)\s*:\s*([0-9.]+)", sm.group(1)):
                soil[k] = float(v)

        def pair_field(name):
            pm = re.search(rf"{name}\s*:\s*\[\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\]", chunk)
            return (float(pm.group(1)), float(pm.group(2))) if pm else None

        def num_f(name):
            nm = re.search(rf"\b{name}\s*:\s*([0-9.]+)", chunk)
            return float(nm.group(1)) if nm else None

        entries[key] = {
            "hosts": hosts,
            "soil": soil,
            "moistureIdeal": pair_field("moistureIdeal"),
            "ageIdeal": pair_field("ageIdeal"),
            "sun": num_f("sun"),
            "edge": num_f("edge"),
            "depression": num_f("depression"),
            "woodHost": bool(re.search(r"\bwoodHost\s*:\s*true", chunk)),
            "maxLat": num_f("maxLat"),
        }

    alias_to_hab = {
        "goliatmusseron": "jattemusseron",
        "snobollschampinjon": "snobolischampinjon",
    }
    for sp in species_list:
        hkey = sp["id"] if sp["id"] in entries else alias_to_hab.get(sp["id"], "")
        sp["ecology"] = entries.get(hkey, {})


def get_species_synonyms(sp):
    """Returnerar (svenska_synonymer, vetenskapliga_synonymer) avdubblade mot huvudnamnet."""
    title_lc = (sp.get("title") or "").strip().lower()
    sci_lc = (sp.get("scientific") or "").strip().lower()
    sv_out, seen = [], {title_lc}
    for name in list(sp.get("aliases") or []) + list(OLDER_NAMES_SV.get(sp["id"], [])):
        key = name.strip().lower()
        if key and key not in seen:
            sv_out.append(name.strip())
            seen.add(key)
    sci_out, seen_sci = [], {sci_lc}
    for name in SCIENTIFIC_SYNONYMS.get(sp["id"], []):
        key = name.strip().lower()
        if key and key not in seen_sci:
            sci_out.append(name.strip())
            seen_sci.add(key)
    return sv_out, sci_out


def build_species_synonyms_html(sp) -> str:
    """Bygger en kort och tydlig kort-sektion med äldre svenska namn och vetenskapliga synonymer."""
    sv_syns, sci_syns = get_species_synonyms(sp)
    if not sv_syns and not sci_syns:
        return ""
    parts = []
    if sv_syns:
        parts.append(f'<strong>Äldre &amp; alternativa namn:</strong> {esc(", ".join(sv_syns))}')
    if sci_syns:
        sci_html = ", ".join(f"<em>{esc(s)}</em>" for s in sci_syns)
        parts.append(f'<strong>Vetenskapliga synonymer:</strong> {sci_html}')
    inner = ' <span style="opacity:0.45;margin:0 6px;">·</span> '.join(parts)
    return (
        '<section class="card" aria-label="Äldre namn och synonymer" '
        'style="margin-bottom:16px;border-left:3px solid rgba(216,180,98,0.65);">'
        f'<p style="margin:0;font-size:0.93rem;line-height:1.55;">{inner}</p>'
        '</section>'
    )


def build_species_county_html(sp) -> str:
    """Genererar läns-paragraf med interna länkar till relevanta /lan/<slug>/-sidor."""
    rk = sp.get("regionKey", "")
    eco = sp.get("ecology") or {}
    calc_only = rk == "calcareous" or (
        eco.get("soil", {}).get("calcareous", 0) >= 0.85
        and eco.get("soil", {}).get("acidic", 1) <= 0.25
    )

    matched = [c for c in SWEDISH_COUNTIES if species_matches_county(sp, c)]
    if calc_only:
        calc_matched = [c for c in matched if c.get("calcareous")]
        if calc_matched:
            matched = calc_matched

    if rk == "nationwide" and not calc_only:
        intro = (
            "Förekommer i större delen av Sverige – från Götaland genom Svealand upp till Norrland, "
            "med starkast förekomst i skogsrika län."
        )
        priority_slugs = ["skane", "kronoberg", "vastra-gotaland", "ostergotland", "stockholm", "uppsala", "dalarna", "jamtland", "vasterbotten"]
        featured = [c for s in priority_slugs for c in matched if c["slug"] == s]
    elif calc_only:
        intro = (
            "Gynnas starkt av kalkrik berggrund och morän och hittas främst i Sveriges kalkområden "
            "(bl.a. Gotland, Öland, delar av Skåne, Östergötland, Uppland, Västergötland och Jämtland)."
        )
        priority_slugs = ["gotland", "kalmar", "skane", "ostergotland", "uppsala", "stockholm", "vastra-gotaland", "dalarna", "jamtland"]
        featured = [c for s in priority_slugs for c in matched if c["slug"] == s] or matched[:9]
    elif rk == "south":
        intro = "Har sin huvudsakliga tyngdpunkt i södra Sverige och Götaland, samt lokalt i milda kust- och lövskogsområden."
        featured = matched[:8]
    elif rk == "southCentral":
        intro = "Vanligast i Götaland och Svealand och blir gradvis glesare norr om Dalälven."
        priority_slugs = ["stockholm", "uppsala", "sodermanland", "ostergotland", "vastra-gotaland", "skane", "varmland", "orebro", "vastmanland"]
        featured = [c for s in priority_slugs for c in matched if c["slug"] == s] or matched[:9]
    elif rk == "northCentral":
        intro = "Har sin tyngdpunkt i norra Svealand och Norrland, men förekommer även söderut i äldre barrskog."
        featured = matched[:8]
    elif rk == "subalpine":
        intro = "Förekommer brett i Sverige med särskilt goda förutsättningar i norra Sverige och fjällnära skogar."
        featured = matched[:8]
    else:
        intro = f"Förekommer i {sp.get('regionLabel', 'Sverige').lower()} där rätt värdträd och marktyp möts."
        featured = matched[:8]

    pills = "".join(
        f'<a class="link-pill" href="/lan/{c["slug"]}/">{esc(county_short_name(c))}</a>'
        for c in featured
    )
    extra_count = max(0, len(matched) - len(featured))
    all_label = f"Alla 21 län (+{extra_count} till) →" if extra_count > 0 else "Alla 21 länsguider →"
    pills += f'<a class="link-pill" href="/lan/" style="border-color:rgba(216,180,98,0.55);color:#ebd084;">{esc(all_label)}</a>'

    return (
        f'<p style="margin:0 0 8px;font-size:0.94rem;"><strong>Länsförekomst i Sverige:</strong> {esc(intro)}</p>'
        f'<div class="link-pills" aria-label="Relevanta länsguider" style="margin:0 0 12px;">{pills}</div>'
    )


def build_species_county_text(sp) -> str:
    """Bakåtkompatibel ren text-variant av länsförekomsten."""
    return re.sub(r"<[^>]+>", " ", build_species_county_html(sp)).strip()


def build_species_ecology_table(sp) -> str:
    """Bygger en strukturerad värdträd- och marktabell direkt ur src/habitat.ts."""
    eco = sp.get("ecology") or {}
    if not eco:
        return ""

    hosts = eco.get("hosts") or {}
    primary_hosts = [HOST_LABELS_SV.get(k, k.title()) for k, v in sorted(hosts.items(), key=lambda x: -x[1]) if v >= 0.7]
    secondary_hosts = [HOST_LABELS_SV.get(k, k.title()) for k, v in sorted(hosts.items(), key=lambda x: -x[1]) if 0.2 <= v < 0.7]
    host_str = ", ".join(primary_hosts) if primary_hosts else "Blandskog / flera trädslag"
    if secondary_hosts:
        host_str += f" (sekundärt: {', '.join(secondary_hosts).lower()})"
    if eco.get("woodHost"):
        host_str += " · Vedlevande (stubbar, lågor och gamla stammar)"
    else:
        host_str += " · Marklevande (mykorrhiza / skogsmark)"

    soil = eco.get("soil") or {}
    calc_v = soil.get("calcareous", 0)
    neut_v = soil.get("neutral", 0)
    acid_v = soil.get("acidic", 0)
    if calc_v >= 0.85 and acid_v <= 0.3:
        soil_str = "Kalkkrävande (kalkrik mark; gynnas av basisk berggrund/morän)"
    else:
        soil_parts = [SOIL_LABELS_SV.get(k, k) for k, v in sorted(soil.items(), key=lambda x: -x[1]) if v >= 0.6]
        soil_str = ", ".join(soil_parts) if soil_parts else "Varierande skogsmark"
        if calc_v >= 0.85 and neut_v >= 0.6:
            soil_str += " (trivs extra bra på kalkpåverkad mark)"

    moist = eco.get("moistureIdeal")
    if moist:
        lo, hi = int(round(moist[0])), int(round(moist[1]))
        moist_str = MOISTURE_LABELS_SV.get(lo, str(lo)) if lo == hi else f"{MOISTURE_LABELS_SV.get(lo, str(lo))} till {MOISTURE_LABELS_SV.get(hi, str(hi)).lower()}"
    else:
        moist_str = "Frisk skogsmark"

    age = eco.get("ageIdeal")
    age_str = f"Ca {int(age[0])}–{int(age[1])} år" if age else "Medelålders till äldre skog"

    micro_bits = []
    if (eco.get("edge") or 0) >= 0.65:
        micro_bits.append("Skogsbryn, stigar och gläntor")
    if (eco.get("depression") or 0) >= 0.55:
        micro_bits.append("Fuktiga svackor och mossiga sänkor")
    sun_v = eco.get("sun")
    if sun_v is not None:
        if sun_v >= 0.7:
            micro_bits.append("Ljusöppna, solbelysta partier")
        elif sun_v <= 0.35:
            micro_bits.append("Skuggig, sluten skog")
        else:
            micro_bits.append("Halvskuggig till växlande kronslutenhet")
    micro_str = " · ".join(micro_bits) if micro_bits else "Halvskuggig skogsmark"

    zone_str = f"{sp.get('regionLabel', 'Sverige')} (GDD {int(sp['gddMin'])}–{int(sp['gddMax'])})"
    if eco.get("maxLat"):
        zone_str += f" · Upp till ca {int(round(eco['maxLat']))}°N"

    rows = [
        ("Värdträd &amp; substrat", host_str),
        ("Marktyp &amp; kalkhalt", soil_str),
        ("Markfuktighet", moist_str),
        ("Skogsålder", age_str),
        ("Mikromiljö &amp; ljus", micro_str),
        ("Zon &amp; graddagar", zone_str),
    ]
    tr_html = "".join(
        f'<tr style="border-bottom:1px solid rgba(216,180,98,0.16);">'
        f'<th scope="row" style="padding:8px 12px 8px 0;font-weight:600;text-align:left;color:#ebd084;width:34%;vertical-align:top;">{k}</th>'
        f'<td style="padding:8px 0;vertical-align:top;">{esc(v)}</td></tr>'
        for k, v in rows
    )
    return (
        '<div style="overflow-x:auto;margin:12px 0 14px;background:rgba(13,25,18,0.55);'
        'border:1px solid rgba(216,180,98,0.22);border-radius:12px;padding:4px 14px;">'
        '<table aria-label="Värdträd och marktabell" style="width:100%;border-collapse:collapse;font-size:0.92rem;">'
        f'<tbody>{tr_html}</tbody></table></div>'
    )


def build_species_foraging_tip(sp) -> str:
    """Genererar en praktisk 'Så hittar du den'-paragraf ur biotopparametrarna."""
    eco = sp.get("ecology") or {}
    disp_lower = species_display_title(sp).lower()
    hosts = eco.get("hosts") or {}
    top_hosts = [HOST_LABELS_SV.get(k, k).lower() for k, v in sorted(hosts.items(), key=lambda x: -x[1]) if v >= 0.7][:3]

    parts = []
    if eco.get("woodHost"):
        parts.append(f"Leta direkt på gamla stubbar, lågor och försvagade stammar i skog med {', '.join(top_hosts) if top_hosts else 'löv- eller barrträd'}.")
    elif top_hosts:
        parts.append(f"Börja i skogspartier där {', '.join(top_hosts)} dominerar.")

    micro = []
    if (eco.get("edge") or 0) >= 0.7:
        micro.append("längs skogsbryn, stigar och gläntor")
    if (eco.get("depression") or 0) >= 0.6:
        micro.append("i fuktiga svackor och mossiga sänkor")
    if (eco.get("sun") or 0) >= 0.7:
        micro.append("i ljusöppna, solbelysta partier")
    if micro:
        parts.append(f"Titta särskilt {' samt '.join(micro)}.")

    parts.append(
        f"Planera skogsturen 1–2 veckor efter ordentligt regn under {species_season_full(sp)} – "
        f"då är chansen störst att hitta färska fruktkroppar av {disp_lower}."
    )
    return " ".join(parts)

def build_species_page(sp, all_species, today_iso: str, media):
    sp_count = len(all_species)
    pr = get_storekit_pricing()
    disp_title = species_display_title(sp)
    disp_lower = disp_title.lower()
    season_full = species_season_full(sp)
    traits_txt, look_txt, habitat_detail = split_safety_check(sp)
    answer_txt = build_species_answer_text(sp)

    icon_url = media["icons"].get(sp["id"], "")
    card_bg = species_card_bg(sp)
    hero_icon = (
        f'<div class="sp-hero-icon"><img src="{icon_url}" width="92" height="92" alt="{esc(disp_title)} ({esc(sp["scientific"])}) – kännetecken och artikon"></div>'
        if icon_url else ""
    )
    strip = "".join(
        f'<div class="season-cell{" on" if in_season(sp, m) else ""}">{MONTHS_SV[m]}</div>'
        for m in range(1, 13)
    )
    related = pick_related_species(sp, all_species, limit=6)
    rel_html = "".join(species_card_html(o, media) for o in related)

    # Interna jämförelselänkar till närbesläktade arter i samma släkte eller nämnda i säkerhetskontrollen
    my_genus = (sp.get("scientific") or "").split(" ")[0].lower()
    my_check_lc = (sp.get("safetyCheck") or "").lower()
    priority_links = [
        o for o in related
        if ((o.get("scientific") or "").split(" ")[0].lower() == my_genus)
        or (o["title"].lower() in my_check_lc)
    ]
    seen_ids = {o["id"] for o in priority_links}
    close_links = priority_links[:4]
    for o in related:
        if len(close_links) >= 4:
            break
        if o["id"] not in seen_ids:
            close_links.append(o)
            seen_ids.add(o["id"])
    close_links_html = ""
    if close_links:
        link_items = " · ".join(
            f'<a href="/svamp/{o["urlSlug"]}/">{esc(species_display_title(o))}</a>'
            for o in close_links
        )
        close_links_html = f'<p style="margin:12px 0 0;font-size:0.92rem;"><strong>Jämför med närstående arter:</strong> {link_items}</p>'

    if sp["isFree"]:
        access_answer = (
            f"{disp_title} ingår gratis i Svampradar (en av 5 gratisarter som alltid är upplåsta). "
            f"Appen visar artens biotopzoner i 10-metersupplösning baserat på SLU Skogskarta, NMD, SGU och SMHI."
        )
    elif sp["id"] in KLASSIKER_SPECIES:
        pass_txt = (
            f"Årskort Pro 2027 (Early Bird {pr['passEb']} kr t.o.m. 31 mars, ord. {pr['passReg']} kr fr.o.m. 1 april)"
            if pr["earlyBirdActive"]
            else f"Årskort Pro 2027 ({pr['passReg']} kr)"
        )
        access_answer = (
            f"{disp_title} ingår i Svenska Klassiker via {pass_txt}, samt i utvalda temakorgar ({pr['basket']} kr) "
            f"och i paketet Alla {sp_count} arter permanent ({pr['all']} kr). Inget abonnemang."
        )
    elif sp["id"] in RARITY_SPECIES:
        access_answer = (
            f"{disp_title} kan låsas upp som enskild raritet ({pr['rarity']} kr engångsköp) eller via paketet "
            f"Alla {sp_count} arter permanent ({pr['all']} kr) i Svampradar. Inget abonnemang."
        )
    else:
        access_answer = (
            f"{disp_title} kan låsas upp som enskild art ({pr['single']} kr engångsköp), via temakorg ({pr['basket']} kr) "
            f"eller i paketet Alla {sp_count} arter permanent ({pr['all']} kr) i Svampradar. Inget abonnemang."
        )

    sp_faqs = [
        (
            f"Var växer {disp_lower} i Sverige?",
            f"{disp_title} ({sp['scientific']}) förekommer i {sp['regionLabel'].lower()} och trivs i biotoper med {sp['habitatSummary'].rstrip('.')}. {('Detaljerad ståndort: ' + habitat_detail + '.') if habitat_detail and habitat_detail.lower() != sp['habitatSummary'].rstrip('.').lower() else ''}".strip(),
        ),
        (
            f"När är säsongen för {disp_lower}?",
            f"Den huvudsakliga säsongen för {disp_lower} i Sverige sträcker sig normalt över {season_full} ({sp['seasonLabel']}), vilket motsvarar ett växtsäsongsfönster på {int(sp['gddMin'])}–{int(sp['gddMax'])} graddagar (GDD). Exakt start och topp varierar med breddgrad och nederbörd.",
        ),
        (
            f"Hur känner man igen {disp_lower} och vilka förväxlingsarter finns?",
            f"Kännetecken: {traits_txt} Förväxlingskontroll: {look_txt}",
        ),
        (
            f"Vilken säkerhetsklassning har {disp_lower}?",
            f'I Svampradar klassas {disp_lower} som "{sp["safetyLabel"]}". Kontrollera alltid hatt, undersida, fot och växtmiljö på varje exemplar – plocka eller ät aldrig en svamp du inte säkert kan artbestämma.',
        ),
        (
            f"Hur hittar jag {disp_lower} i Svampradar?",
            access_answer,
        ),
    ]
    sp_faq_html = "".join(
        f'<details class="faq"><summary>{esc(q)}</summary><p>{esc(a)}</p></details>'
        for q, a in sp_faqs
    )

    now_m_sp = datetime.date.today().month
    sp_county_opts = "".join(
        f'<option value="{c["slug"]}"{" selected" if c["slug"] == "vastmanland" else ""}>{esc(c["name"])}</option>'
        for c in SWEDISH_COUNTIES
    )
    if in_season(sp, now_m_sp):
        yoy_ssr_txt = (
            f"I fjol vid den här tiden ({MONTHS_FULL_SV[now_m_sp]}) låg {disp_lower} inne i sitt normala "
            f"säsongsfönster ({sp['seasonLabel']}, GDD {int(sp['gddMin'])}–{int(sp['gddMax'])}). "
            f"Färsk SMHI-nederbörd i appen visar om årets topp ligger före eller efter."
        )
    else:
        _m_left = _months_until(sp, now_m_sp)
        yoy_ssr_txt = (
            f"I fjol vid den här tiden ({MONTHS_FULL_SV[now_m_sp]}) var det lågsäsong för {disp_lower} "
            f"(normal start i {MONTHS_FULL_SV[sp['seasonStart']]} – ca {_m_left} mån bort). "
            f"Använd Habitat-läge i appen för att hitta rätt skog i förväg."
        )

    sp_pulse_js = f"""
<script>
(function(){{
  const COUNTIES = {json.dumps(SWEDISH_COUNTIES, ensure_ascii=False)};
  const SP_ID = {json.dumps(sp["id"])};
  const SP_NAME = {json.dumps(disp_lower, ensure_ascii=False)};
  const sel = document.getElementById('spCountySelect');
  const firstEl = document.getElementById('spFirstStatus');
  if (!sel || !firstEl) return;

  try {{
    const sc = localStorage.getItem('nr_county');
    if (sc && COUNTIES.some(c => c.slug === sc)) sel.value = sc;
  }} catch (e) {{}}

  let cachedItems = null;
  function renderFirst(){{
    const c = COUNTIES.find(x => x.slug === sel.value) || COUNTIES[0];
    try {{ localStorage.setItem('nr_county', c.slug); }} catch (e) {{}}
    const shortName = c.name.replace(/\\s+län$/i, '').toLowerCase();
    const hits = (cachedItems || []).filter(it =>
      it.species === SP_ID && String(it.region || '').toLowerCase().includes(shortName)
    );
    if (!hits.length) {{
      firstEl.innerHTML = 'Ingen har hittat ' + SP_NAME + ' i <strong>' + c.name + '</strong> denna säsong – välj ditt svampnamn i appen och bli först!';
    }} else {{
      firstEl.innerHTML = '<strong>' + hits.length + ' rapporterade fynd</strong> av ' + SP_NAME + ' i ' + c.name + ' senaste 30 dagarna. Logga ditt fynd i appen för att klättra på topplistan.';
    }}
  }}

  sel.addEventListener('change', renderFirst);
  fetch('https://api.naturradar.se/api/v1/public-activity')
    .then(r => r.ok ? r.json() : null)
    .then(d => {{ cachedItems = (d && Array.isArray(d.items)) ? d.items : []; renderFirst(); }})
    .catch(() => {{ cachedItems = []; renderFirst(); }});
}})();
</script>
"""

    _sp_by_id_page = {s["id"]: s for s in all_species}
    if sp["isFree"]:
        upgrade_html = (
            f'<div class="sp-upgrade-stack">'
            f'<div class="sp-opt is-best"><div class="sp-opt-head"><span>Ingår gratis i Svampradar</span><span class="bk-save-pill">0 kr</span></div>'
            f'<p class="sp-opt-note">{esc(disp_title)} är en av de 5 gratisarter som alltid är upplåsta utan konto.</p></div>'
            f'</div>'
            f'<a class="btn btn-primary" style="width:100%;justify-content:center;" href="/r/appstore?src=art-{sp["urlSlug"]}">Öppna gratis i App Store</a>'
            f'<p style="margin:10px 0 0;font-size:0.84rem;"><a href="/svamp/korgar/">Se svampkorgar i säsong för ditt län →</a></p>'
        )
    elif sp.get("packId"):
        sibs = [
            _sp_by_id_page[sid] for sid in sp.get("packSpeciesIds", [])
            if sid in _sp_by_id_page and sid != sp["id"]
        ]
        sib_chips = " ".join(
            f'<a class="bk-sp-chip" href="/svamp/{sib["urlSlug"]}/">'
            f'<img src="{media["icons"].get(sib["id"], "")}" width="18" height="18" loading="lazy" alt="">'
            f'<span>{esc(species_display_title(sib))}</span></a>'
            for sib in sibs
        )
        klassiker_extra = (
            f' Ingår även under aktivt Årskort Pro ({pr["passEb"] if pr["earlyBirdActive"] else pr["passReg"]} kr).'
            if sp["id"] in KLASSIKER_SPECIES else ""
        )
        upgrade_html = (
            f'<div class="sp-upgrade-stack">'
            f'<div class="sp-opt">'
            f'<div class="sp-opt-head"><span>Äg arten för {pr["single"]} kr</span></div>'
            f'<p class="sp-opt-note">Engångsköp i appen – {esc(disp_lower)} blir din permanent.{klassiker_extra}</p>'
            f'</div>'
            f'<div class="sp-opt is-best">'
            f'<div class="sp-opt-head"><span>Finns i {esc(sp["packShortTitle"])}</span><span class="bk-save-pill"><span class="bk-save-lbl">Spara</span><span class="bk-save-amt">{sp["packSavings"]} kr</span></span></div>'
            f'<div class="bk-art" style="margin:2px 0 8px;"><img src="/assets/baskets/{sp["packId"]}.png" width="124" height="124" loading="lazy" alt="{esc(sp.get("packShortTitle") or "Svampkorg")}" style="width:124px;height:124px;"></div>'
            f'<p class="sp-opt-note"><strong>{sp["packPrice"]} kr</strong> för {len(sp["packSpeciesIds"])} permanenta arter (i stället för {sp["packLoosePrice"]} kr löst). Du får även:</p>'
            f'<div class="bk-chips" style="margin:8px 0 0;">{sib_chips}</div>'
            f'</div>'
            f'</div>'
            f'<a class="btn btn-primary" style="width:100%;justify-content:center;" href="/r/appstore?src=art-korg-{sp["packId"]}">Lås upp korgen i App Store</a>'
            f'<p style="margin:10px 0 0;font-size:0.84rem;text-align:center;"><a href="/svamp/korgar/">Jämför korgar för ditt län →</a></p>'
        )
    else:
        solo_price = pr["rarity"] if sp["id"] in RARITY_SPECIES else pr["single"]
        upgrade_html = (
            f'<div class="sp-upgrade-stack">'
            f'<div class="sp-opt"><div class="sp-opt-head"><span>Äg arten för {solo_price} kr</span></div>'
            f'<p class="sp-opt-note">Engångsköp i appen – permanent tillgång utan abonnemang.</p></div>'
            f'<div class="sp-opt is-best"><div class="sp-opt-head"><span>Alla {sp_count} arter permanent</span><span class="bk-save-pill">{pr["all"]} kr</span></div>'
            f'<p class="sp-opt-note">Lås upp hela katalogen på en gång inklusive {esc(disp_lower)}.</p></div>'
            f'</div>'
            f'<a class="btn btn-primary" style="width:100%;justify-content:center;" href="/r/appstore?src=art-{sp["urlSlug"]}">Öppna i App Store</a>'
            f'<p style="margin:10px 0 0;font-size:0.84rem;text-align:center;"><a href="/svamp/korgar/">Se svampkorgar för ditt län →</a></p>'
        )

    body = f"""
<section class="sec sp-page-sec" style="--page-bg:url('{card_bg}')">
  <div class="wrap">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / <a href="/svamp/arter/">{sp_count} arter</a> / {esc(disp_title)}</div>
    <div class="grid-2" style="align-items:start;">
      <div>
        <div class="sp-hero-box" style="--card-bg:url('{card_bg}')">
          {hero_icon}
          <div>
            <span class="card-kicker" style="background:rgba(230,184,92,0.20);color:#F7DA96;">{esc(sp['regionLabel'])} · {esc(sp['seasonLabel'])}</span>
            <h1 style="margin:0 0 4px;font-size:clamp(1.8rem,4vw,2.55rem);line-height:1.1;">{esc(disp_title)}</h1>
            <p style="margin:0;font-style:italic;color:rgba(255,253,248,0.78);font-size:1.05rem;">{esc(sp['scientific'])}</p>
          </div>
        </div>
        <div class="sp-tags" style="margin-bottom:20px;">
          <span class="tag {sp['safetyCss']}">{esc(sp['safetyLabel'])}</span>
          <span class="tag {sp['tierCss']}">{esc(sp['tierLabel'])}</span>
          <span class="tag">GDD-fönster: {int(sp['gddMin'])}–{int(sp['gddMax'])}</span>
        </div>

        <section class="card answer-card" aria-label="Snabbsvar" style="margin-bottom:16px;border-left:3px solid var(--accent-warm,#e6b85c);">
          <span class="card-kicker" style="margin-bottom:8px;">Snabbsvar</span>
          <p style="margin:0;line-height:1.6;">{esc(answer_txt)}</p>
        </section>

        {"".join([
            '<section class="card photo-gallery-card" aria-label="Fältfoton och kännetecken" style="margin-bottom:16px;">'
            f'<h2>Fältfoton på {esc(disp_lower)}</h2>'
            '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-top:10px;">'
            + "".join(
                f'<figure style="margin:0;background:rgba(0,0,0,0.22);border:1px solid rgba(255,255,255,0.10);border-radius:12px;overflow:hidden;">'
                f'<img src="{esc(ph["url"])}" alt="{esc(ph["alt"] or disp_title)}" loading="lazy" decoding="async" style="width:100%;aspect-ratio:4/3;object-fit:cover;display:block;">'
                f'<figcaption style="padding:8px 10px;font-size:0.78rem;line-height:1.4;color:var(--muted);">'
                f'<strong style="color:var(--fg,#fff);display:block;margin-bottom:2px;">{esc(ph["roleLabel"])}</strong>'
                f'Foto: {esc(ph["author"])} '
                + (f'(<a href="{esc(ph["sourceUrl"])}" target="_blank" rel="noopener noreferrer">{esc(ph["source"])}</a>)' if ph["sourceUrl"] else f'({esc(ph["source"])})')
                + f' · <a href="{esc(ph["licenseUrl"])}" target="_blank" rel="license noopener noreferrer">{esc(ph["licenseName"])}</a> · Beskuren'
                f'</figcaption></figure>'
                for ph in media.get("photos", {}).get(sp["id"], [])
            )
            + '</div></section>'
        ]) if media.get("photos", {}).get(sp["id"]) else ""}


        <section class="card sp-pulse-card" aria-label="Säsongspuls och topplista per län">
          <div class="sp-pulse-head">
            <span class="card-kicker" style="margin:0;">Var först i ditt län &amp; fjolårsjämförelse</span>
            <select id="spCountySelect" class="live-county-sel" aria-label="Välj län för artstatus">{sp_county_opts}</select>
          </div>
          <div class="sp-pulse-grid">
            <div class="sp-pulse-box">
              <h3>Var först i ditt län</h3>
              <p id="spFirstStatus">Kollar senaste fynden av {esc(disp_lower)} i ditt län…</p>
            </div>
            <div class="sp-pulse-box">
              <h3>I fjol vid det här laget</h3>
              <p id="spYoyStatus">{esc(yoy_ssr_txt)}</p>
            </div>
          </div>
        </section>

        {build_species_synonyms_html(sp)}

        <div class="card" style="margin-bottom:16px;">
          <h2>Var växer {esc(disp_lower)}?</h2>
          <p style="margin:0 0 10px;"><strong>Växtmiljö:</strong> {esc(sp['habitatSummary'])}</p>
          {build_species_ecology_table(sp)}
          {build_species_county_html(sp)}
          <p style="margin:0;font-size:0.94rem;"><strong>Så hittar du den i skogen:</strong> {esc(build_species_foraging_tip(sp))}</p>
        </div>

        <div class="card" style="margin-bottom:16px;">
          <h2>När är säsongen för {esc(disp_lower)}? ({esc(sp['seasonLabel'])})</h2>
          <p>Normal säsong i Sverige är <strong>{esc(season_full)}</strong>, kopplat till växtsäsongens graddagar (GDD {int(sp['gddMin'])}–{int(sp['gddMax'])}):</p>
          <div class="season-strip" aria-label="Säsong per månad">{strip}</div>
        </div>

        <div class="safety-box" style="margin-bottom:16px;">
          <h2>Kännetecken och förväxlingskontroll</h2>
          <div style="overflow-x:auto;margin:12px 0;">
            <table class="lookalike-table" style="width:100%;border-collapse:collapse;font-size:0.93rem;">
              <thead>
                <tr style="border-bottom:1px solid rgba(255,255,255,0.16);text-align:left;">
                  <th style="padding:8px 10px 8px 0;width:30%;">Kontrollpunkt</th>
                  <th style="padding:8px 0;">Fakta &amp; fältkontroll</th>
                </tr>
              </thead>
              <tbody>
                <tr style="border-bottom:1px solid rgba(255,255,255,0.08);">
                  <td style="padding:8px 10px 8px 0;font-weight:600;vertical-align:top;">Kännetecken</td>
                  <td style="padding:8px 0;vertical-align:top;">{esc(traits_txt)}</td>
                </tr>
                <tr style="border-bottom:1px solid rgba(255,255,255,0.08);">
                  <td style="padding:8px 10px 8px 0;font-weight:600;vertical-align:top;">Förväxling &amp; risk</td>
                  <td style="padding:8px 0;vertical-align:top;">{esc(look_txt)}</td>
                </tr>
                <tr style="border-bottom:1px solid rgba(255,255,255,0.08);">
                  <td style="padding:8px 10px 8px 0;font-weight:600;vertical-align:top;">Växtmiljö</td>
                  <td style="padding:8px 0;vertical-align:top;">{esc(habitat_detail or sp['habitatSummary'])}</td>
                </tr>
                <tr>
                  <td style="padding:8px 10px 8px 0;font-weight:600;vertical-align:top;">Säkerhetsklassning</td>
                  <td style="padding:8px 0;vertical-align:top;">{esc(sp['safetyLabel'])}</td>
                </tr>
              </tbody>
            </table>
          </div>
          {close_links_html}
          <p style="margin:12px 0 0;font-size:0.9rem;"><strong>Ät aldrig en svamp du inte med säkerhet kan identifiera.</strong> Vid misstänkt förgiftning ring <strong>112</strong> (Giftinformationscentralen).</p>
        </div>

        <div class="card" style="margin-bottom:16px;">
          <h2>Vanliga frågor om {esc(disp_lower)}</h2>
          <div class="faq-list">{sp_faq_html}</div>
        </div>

        <aside class="card" aria-label="Fackgranskad källhänvisning och redaktion" style="margin-bottom:16px;font-size:0.88rem;color:var(--muted);border-left:3px solid #d8b462;">
          <span class="card-kicker" style="margin-bottom:6px;">Fackgranskat artunderlag &amp; källor</span>
          <p style="margin:0 0 6px;"><strong style="color:var(--fg,#fff);">Naturradars artredaktion</strong> · Vetenskaplig nomenklatur, synonymer och svensk utbredning avstämd mot <a href="https://artfakta.se/taxa?q={urllib.parse.quote_plus(sp['scientific'])}" target="_blank" rel="noopener noreferrer">SLU Artdatabanken / Artfakta ({esc(sp['scientific'])})</a> och <a href="https://www.dyntaxa.se/" target="_blank" rel="noopener noreferrer">Dyntaxa</a>.</p>
          <p style="margin:0 0 6px;">Värdträd, marktyp, fuktighet och GDD-fönster hämtas direkt ur Svampradars <a href="/metod/">öppna geodatamodell</a> (SLU Skogskarta, NMD, SGU jordarter och SMHI). Säkerhets- och förväxlingskontroll följer svensk matsvampspraxis och <a href="https://giftinformation.se/svamp/" target="_blank" rel="noopener noreferrer">Giftinformationscentralen</a>.</p>
          <p style="margin:0;">Senast verifierad: <time datetime="{today_iso}">{today_iso}</time> · Är du mykolog eller utbildad svampkonsulent och vill faktagranska artblad? <a href="/support/">Kontakta redaktionen</a>.</p>
        </aside>
      </div>

      <aside class="card sp-cta-card" style="position:sticky;top:86px;--card-bg:url('{card_bg}')">
        <span class="card-kicker">Hitta i kartan</span>
        <h2 style="margin-top:0;">Se var {esc(disp_lower)} trivs nära dig</h2>
        <p style="margin-bottom:12px;">I <strong>Svampradar</strong> för iPhone ser du lämpliga skogar för {esc(disp_lower)} i 10-metersupplösning, kombinerat med aktuell SMHI-nederbörd och skogsdata från SLU och SGU.</p>
        {upgrade_html}
        <p style="font-size:0.82rem;color:var(--muted);margin:12px 0 0;">5 gratisarter ingår alltid · Inget konto krävs · Privat GPS</p>
      </aside>
    </div>

    <div style="margin-top:44px;">
      <h2>Närbesläktade arter &amp; liknande säsong</h2>
      <div class="species-grid">{rel_html}</div>
    </div>
  </div>
</section>"""

    canonical = f"{DOMAIN}/svamp/{sp['urlSlug']}/"
    sp_photos = media.get("photos", {}).get(sp["id"], [])
    image_field = (
        [
            {
                "@type": "ImageObject",
                "contentUrl": f"{DOMAIN}{ph['url']}",
                "url": f"{DOMAIN}{ph['url']}",
                "caption": ph["alt"] or f"{disp_title} ({sp['scientific']})",
                "creator": {"@type": "Person", "name": ph["author"]},
                "creditText": f"Foto: {ph['author']} ({ph['source']}, {ph['licenseName']})",
                "copyrightNotice": (
                    f"{ph['licenseName']} (Public Domain) – Foto: {ph['author']}"
                    if "CC0" in ph["licenseName"].upper()
                    else f"© {ph['author']} ({ph['licenseName']})"
                ),
                "license": ph["licenseUrl"],
                "acquireLicensePage": ph["sourceUrl"] or ph["licenseUrl"],
            }
            for ph in sp_photos
        ]
        if sp_photos
        else (f"{DOMAIN}{icon_url}" if icon_url else f"{DOMAIN}/assets/brand/og-svampradar.jpg?v=4")
    )
    sv_syns, sci_syns = get_species_synonyms(sp)
    about_obj = {
        "@type": "Thing",
        "name": disp_title,
        "alternateName": [sp["scientific"]] + sv_syns + sci_syns,
    }
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": f"{disp_title} ({sp['scientific']}) – kännetecken, växtmiljö, säsong och förväxling",
            "description": f"Faktasida om {disp_title} ({sp['scientific']}): kännetecken, växtmiljö, säsong ({sp['seasonLabel']}) och förväxlingskontroll i Sverige.",
            "image": image_field,
            "inLanguage": "sv-SE",
            "dateModified": today_iso,
            "about": about_obj,
            "author": {"@type": "Organization", "name": "Naturradars artredaktion", "url": f"{DOMAIN}/metod/"},
            "reviewedBy": {"@type": "Organization", "name": "Naturradars artredaktion", "url": f"{DOMAIN}/metod/"},
            "publisher": {"@type": "Organization", "name": "Naturradar", "url": DOMAIN},
            "citation": [
                f"https://artfakta.se/taxa?q={urllib.parse.quote_plus(sp['scientific'])}",
                "https://www.dyntaxa.se/",
                "https://giftinformation.se/svamp/",
                f"{DOMAIN}/metod/",
            ],
            "mainEntityOfPage": canonical,
        },
        {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": "Naturradar", "item": f"{DOMAIN}/"},
                {"@type": "ListItem", "position": 2, "name": "Svampradar", "item": f"{DOMAIN}/svamp/"},
                {"@type": "ListItem", "position": 3, "name": f"{sp_count} arter", "item": f"{DOMAIN}/svamp/arter/"},
                {"@type": "ListItem", "position": 4, "name": disp_title, "item": canonical},
            ],
        },
        {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}}
                for q, a in sp_faqs
            ],
        },
    ]
    return layout_html(
        title=f"{disp_title} – var, när och hur den växer | Svampradar",
        desc=f"{disp_title} ({sp['scientific']}): säsong {sp['seasonLabel']} i {sp['regionLabel']}. {sp['habitatSummary'][:135]}",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
        extra_script=sp_pulse_js,
    )


def build_coming_soon_page(app, today_iso: str, media, sp_count: int):
    mailto = f"mailto:{SUPPORT_EMAIL}?subject=Bevaka%20{app['name']}&body=Hej%2C%20meddela%20mig%20g%C3%A4rna%20n%C3%A4r%20{app['name']}%20l%C3%A4ggs%20ut%20i%20App%20Store!"
    bg_key = f"hero-{app['slug']}"
    bg_img = (
        f'<img class="hero-backdrop" src="{media["backdrops"][bg_key]}" alt="{esc(app["name"])} bakgrund">'
        if bg_key in media["backdrops"] else ""
    )
    body = f"""
<style>
  :root {{
    --forest: {app['forest']};
    --moss: {app['moss']};
    --accent: {app['accent']};
    --accent-hi: {app['accent_hi']};
    --accent-soft: {app['accent_soft']};
    --topo-page-bg: var(--topo-page-bg-{app['slug']}, var(--topo-page-bg-svamp));
  }}
  html body .site-nav {{
    background: color-mix(in srgb, {app['forest']} 94%, transparent) !important;
    border-bottom-color: color-mix(in srgb, {app['accent_hi']} 22%, rgba(255,253,248,0.08)) !important;
  }}
  html body .hero {{
    background-color: {app['forest']} !important;
  }}
  html body .hero-scrim {{
    background: linear-gradient(125deg, color-mix(in srgb, {app['forest']} 90%, transparent) 0%, color-mix(in srgb, {app['moss']} 72%, transparent) 100%) !important;
  }}
  html body .hero .eyebrow {{
    color: {app['accent_hi']} !important;
    border-color: color-mix(in srgb, {app['accent_hi']} 42%, transparent) !important;
  }}
  :root {{
    --btn-primary-ink: {'#12263A' if app['slug'] == 'pollen' else '#FFFDF8'};
  }}
  html body .btn.btn-primary,
  html body a.btn-primary {{
    background-color: {app['accent']} !important;
    background-image: var(--topo-brass), linear-gradient(180deg, color-mix(in srgb, {app['accent']} 92%, #FFFDF8 8%) 0%, color-mix(in srgb, {app['accent']} 82%, {app['forest']}) 100%) !important;
    background-size: 220px 100px, 100% 100% !important;
    color: var(--btn-primary-ink) !important;
    border: 1px solid color-mix(in srgb, {app['accent_hi']} 65%, transparent) !important;
  }}
  html body .sec .card-kicker {{
    background: {app['accent_soft']} !important;
    color: {app['forest']} !important;
    border: 1px solid color-mix(in srgb, {app['accent']} 28%, transparent) !important;
  }}
</style>
<section class="hero" style="padding:62px 0;">
  {bg_img}
  <div class="hero-scrim" aria-hidden="true"></div>
  <div class="wrap" style="max-width:780px;position:relative;z-index:2;">
    <img class="family-hero-logo" src="{app['logo']}" width="128" height="128" alt="{esc(app['tab'])} logotyp">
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
        <p>Alla engångsköp (enskilda arter, svampkorgar, Alla arter och Årskort Pro) hanteras av Apple via StoreKit 2. Vi ser aldrig dina kort- eller betalningsuppgifter.</p>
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
        <p>Öppna <strong>Butiken</strong> i Svampradar och tryck på <em>Återställ köp</em>. Alla engångsköp (enskilda arter, svampkorgar och Alla arter) samt aktivt Årskort Pro är knutna till ditt Apple-ID.</p>
      </div>
      <div>
        <h2>Offlinekarta (5×5 km)</h2>
        <p>Offlinekartor ingår i <strong>Årskort Pro 2027</strong> ({f"Early Bird {get_storekit_pricing()['passEb']} kr t.o.m. 31 mars inkl. resten av 2026, ord. {get_storekit_pricing()['passReg']} kr fr.o.m. 1 april" if get_storekit_pricing()["earlyBirdActive"] else f"ordinarie pris {get_storekit_pricing()['passReg']} kr för hela 2027"}). En 5×5 km offlinekarta kan vara sparad på enheten åt gången och fungerar helt i flygplansläge.</p>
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
    const meta = document.querySelector('meta[name="apple-itunes-app"]');
    if (meta) meta.setAttribute('content', 'app-id=6843344740, app-argument=https://naturradar.se/bjud-in/?ref=' + encodeURIComponent(ref));
  }
})();
</script>"""
    body = f"""
<section class="sec">
  <div class="wrap" style="max-width:740px;">
    <div class="crumb"><a href="/">Naturradar</a> / Bjud in</div>
    <div class="card" style="padding:30px;">
      <img src="/assets/brand/logo-svampradar.png?v=3" width="76" height="76" alt="Svampradar" style="border-radius:18px;display:block;margin-bottom:14px;box-shadow:0 6px 20px rgba(0,0,0,.35);">
      <span class="card-kicker">Inbjudan till Svampradar</span>
      <h1 style="margin:0 0 10px;">Du har blivit inbjuden till Svampradar</h1>
      <p style="margin-bottom:10px;">Utforska {sp_count} svenska svamparter med nationella skogs-, mark- och väderdata – 5 gratisarter ingår alltid från start.</p>
      <p id="inviteCodeBox" style="font-weight:700;margin-bottom:14px;">Följ de 3 stegen nedan för att aktivera inbjudan i appen.</p>
      <ol class="step-list">
        <li><span class="step-num">1</span><span><strong>Ladda ner Svampradar gratis på App Store</strong> om du inte redan har appen på din iPhone.</span></li>
        <li><span class="step-num">2</span><span><strong>Tryck på ”Öppna i Svampradar”</strong> här nedan efter installationen så skickas din inbjudningskod direkt in i appen.</span></li>
        <li><span class="step-num">3</span><span><strong>Automatisk verifiering i appen:</strong> Belöningar godkänns endast en gång per ny iPhone-enhet (egna klick på webben räknas aldrig) – upp till 5 permanenta belöningsarter kan tjänas in.</span></li>
      </ol>
      <div class="cta-row">
        <a class="btn btn-primary" href="/r/appstore?src=invite">1. Ladda ner på App Store</a>
        <a id="openAppBtn" class="btn btn-ghost" href="svampradar://bjud-in">2. Öppna i Svampradar</a>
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



GUIDES_DATA = [
    {
        "slug": "hur-svamp-vaxer",
        "kicker": "Biologi & väder",
        "title": "Hur svamp växer – mycel, regn och graddagar (GDD)",
        "cardTitle": "Hur svamp växer",
        "cardDesc": "Skillnaden mellan mykorrhizasvampar och saprotrofer, och varför regn 1–4 veckor bakåt och marktemperatur avgör när fruktkropparna kommer.",
        "desc": "Lär dig hur svampens mycel fungerar under marken, skillnaden mellan mykorrhiza och nedbrytare (saprotrofer) samt hur regn och graddagar (GDD) styr fruktsättningen.",
        "readTime": "5 min läsning",
        "sections": [
            (
                "1. Svampen lever under marken hela året",
                "<p>Det vi plockar i skogen – hatten och foten – är bara svampens fruktkropp, ungefär som äpplet på ett äppelträd. Själva organismen är ett vidsträckt nätverk av tunna celltrådar (<strong>mycel</strong>) som lever i jorden eller i död ved året runt. Mycelet bildar bara fruktkroppar när fukt, temperatur och näringstillgång stämmer samtidigt.</p>"
            ),
            (
                "2. Mykorrhiza vs. saprotrofer (nedbrytare)",
                "<p>Nästan alla våra eftertraktade matsvampar delas in i två ekologiska huvudgrupper:</p>"
                "<ul style=\"margin:10px 0 0 18px;display:grid;gap:8px;\">"
                "<li><strong>Mykorrhizasvampar (symbios med träd):</strong> Arter som <a href=\"/svamp/kantarell/\">kantarell</a>, <a href=\"/svamp/karljohan/\">karljohan</a>, <a href=\"/svamp/trattkantarell/\">trattkantarell</a> och <a href=\"/svamp/blek-taggsvamp/\">blek taggsvamp</a> lever i direkt näringssamarbete med levande trädrötter. Svampen hjälper trädet att ta upp vatten och mineraler och får socker tillbaka från trädets fotosyntes. Därför hittar du aldrig mykorrhizasvampar på öppna kalhyggen där träden avverkats.</li>"
                "<li><strong>Saprotrofer (nedbrytare i mulm och ved):</strong> Arter som <a href=\"/svamp/stolt-fjallskivling/\">stolt fjällskivling</a>, <a href=\"/svamp/fjallig-blacksvamp/\">fjällig bläcksvamp</a> och <a href=\"/svamp/ostronmussling/\">ostronmussling</a> lever av att bryta ner dött organiskt material – gräsförna, löv, barr eller död ved. De är inte bundna till ett levande värdträd på samma sätt utan styrs av substrat och fukt.</li>"
                "</ul>"
            ),
            (
                "3. Varför regnet för 2–3 veckor sedan avgör dagens skörd",
                "<p>Ett kraftigt regn idag ger sällan kantareller imorgon. När torrt mycel får ordentligt med vatten startar en biologisk kedja: först bildas mikroskopiska fruktkroppsanlag (primordier), och därefter tar det vanligtvis <strong>10 till 28 dygn</strong> beroende på art och marktemperatur innan svampen vuxit till plockbar storlek.</p>"
                "<p style=\"margin-top:10px;\">Tunnköttiga och fukttåliga arter som <a href=\"/svamp/trattkantarell/\">trattkantarell</a> svarar ofta snabbare på långvarig höstfukt, medan kompakta soppar som <a href=\"/svamp/karljohan/\">karljohan</a> kräver en rejäl rotblöta följd av mild temperatur. I Svampradar viktas därför SMHI:s nederbörd över 14, 28 och 42 dygn individuellt per art.</p>"
            ),
            (
                "4. Graddagar (GDD) – svampens biologiska kalender",
                "<p>Samma svamp startar olika tidigt i Skåne jämfört med Jämtland. I stället för att bara titta på almanackan mäter man <strong>växtsäsongens graddagar (GDD)</strong> – den ackumulerade värmesumman över baslinjen +5 °C från våren och framåt. Varje art har ett eget GDD-fönster där fruktsättningen normally startar, når sin topp och klingar av inför nattfrosten.</p>"
            ),
        ],
        "faqs": [
            ("Hur lång tid efter regn kommer svampen?", "För de flesta mykorrhizasvampar tar det 10–25 dagar efter en ordentlig rotblöta innan nya fruktkroppar hunnit växa upp till plockbar storlek. Befintliga små svampar sväller däremot redan efter ett par dygn."),
            ("Varför försvinner kantareller efter kalavverkning?", "Kantarellen är en mykorrhizasvamp som är beroende av socker från levande värdträd (gran, tall, björk, ek eller bok). När skogen avverkas dör värdträdens finrötter och mycelet slutar bilda fruktkroppar."),
        ],
    },
    {
        "slug": "sa-hittar-du-specifika-arter",
        "kicker": "Fältmetod i 4 steg",
        "title": "Så hittar du specifika svamparter – från värdträd till väderfönster",
        "cardTitle": "Så hittar du specifika arter",
        "cardDesc": "Samma fyrstegsmetod som Svampradar använder i kartan: matcha värdträd, marktyp och kalkhalt, kontrollera GDD-fönstret och tajma efter regn.",
        "desc": "Praktisk fältguide i fyra steg för att hitta specifika svenska matsvampar genom att kombinera värdträd, markfuktighet, kalkhalt och regnhistorik.",
        "readTime": "6 min läsning",
        "sections": [
            (
                "Steg 1: Börja med rätt värdträd och skogsålder",
                "<p>Det vanligaste misstaget i svampskogen är att leta i fel trädslag. Innan du går ut, utgå från vilken art du vill hitta och välj skogstyp därefter:</p>"
                "<ul style=\"margin:10px 0 0 18px;display:grid;gap:8px;\">"
                "<li><strong>Äldre granskog med mossmatta:</strong> Rätt biotop för <a href=\"/svamp/trattkantarell/\">trattkantarell</a>, <a href=\"/svamp/karljohan/\">karljohan</a> och <a href=\"/svamp/granblodriska/\">granblodriska</a>.</li>"
                "<li><strong>Ljusöppen tallhed och sandig barrskog:</strong> Här trivs <a href=\"/svamp/sandsopp/\">sandsopp</a>, <a href=\"/svamp/smorsopp/\">smörsopp</a>, <a href=\"/svamp/frostvaxing/\">frostvaxing</a> och <a href=\"/svamp/tallblodriska/\">tallblodriska</a>.</li>"
                "<li><strong>Blandskog med björk, ek eller bok:</strong> Gynnar <a href=\"/svamp/kantarell/\">kantarell</a>, <a href=\"/svamp/blek-kantarell/\">blek kantarell</a>, <a href=\"/svamp/bjorksopp/\">björksopp</a> och <a href=\"/svamp/aspsopp/\">aspsopp</a> (under asp).</li>"
                "</ul>"
                "<p style=\"margin-top:10px;\">Skogens ålder spelar också stor roll: många mykorrhizasvampar etablerar starka mycel först när skogen passerat 35–40 år, medan unga gallringsbestånd och färska hyggen ofta ger klen utdelning.</p>"
            ),
            (
                "Steg 2: Läs markfuktighet, terräng och kalkhalt",
                "<p>Inom samma skogsparti avgör mikroklimatet var svampen faktiskt står:</p>"
                "<ul style=\"margin:10px 0 0 18px;display:grid;gap:8px;\">"
                "<li><strong>Skogsbryn, stigar och gläntor:</strong> <a href=\"/svamp/kantarell/\">Kantarell</a> och <a href=\"/svamp/karljohan/\">karljohan</a> gynnas av den extra värme och ljusinstrålning som uppstår längs gamla skogsvägar, bryn och små gläntor.</li>"
                "<li><strong>Fuktiga svackor och mossiga sluttningar:</strong> Under torrare perioder hittar du ofta <a href=\"/svamp/blek-taggsvamp/\">blek taggsvamp</a> och <a href=\"/svamp/trattkantarell/\">trattkantarell</a> i sänkor där markfukten håller sig kvar längre.</li>"
                "<li><strong>Kalkrik mark:</strong> Arter som <a href=\"/svamp/svart-trumpetsvamp/\">svart trumpetsvamp</a>, <a href=\"/svamp/rodgul-trumpetsvamp/\">rödgul trumpetsvamp</a> och <a href=\"/svamp/blodriska/\">blodriska</a> är starkt gynnade av kalkhaltiga jordarter och ädellöv/hassel eller kalkbarrskog.</li>"
                "</ul>"
            ),
            (
                "Steg 3: Kontrollera artens GDD- och säsongsfönster",
                "<p>Att leta <a href=\"/svamp/trattkantarell/\">trattkantarell</a> i juli eller <a href=\"/svamp/toppmurkla/\">toppmurkla</a> i september är bortkastad tid. På varje artsida under <a href=\"/svamp/arter/\">alla 55 svamparter</a> ser du artens normala månadsspann och graddagsfönster (GDD), samt om arten just nu är aktiv i ditt län.</p>"
            ),
            (
                "Steg 4: Tajma turen med regnhistorik och Habitat-läge",
                "<p>Använd Svampradars <a href=\"/metod/\">Habitat-läge</a> under försäsongen för att kartlägga skogar där trädslag, markfuktighet och jordart stämmer i 10-metersupplösning. När SMHI-nederbörden sedan fyller på markfukten i rätt GDD-fönster växlar du till Säsongsläge för att prioritera de delområden som har bäst förutsättningar just den veckan.</p>"
            ),
        ],
        "faqs": [
            ("Vilka svampar är enklast att börja med för nybörjare?", "Kantarell, trattkantarell, blek taggsvamp, brunsopp, sandsopp och stolt fjällskivling har tydliga kännetecken och få farliga förväxlingsarter när du kontrollerar undersida, fot och växtmiljö."),
            ("Hur vet jag om en skog är kalkrik?", "I Sverige syns kalkrik mark ofta på förekomst av hassel, blåsippa, tibast eller ädellöv, samt på SGU:s jordarts- och berggrundskartor som ingår i Svampradars biotopmodell."),
        ],
    },
    {
        "slug": "allemansratten-och-etikett",
        "kicker": "Regler & fältetikett",
        "title": "Allemansrätten och svampplockning – regler, skyddade arter och skogsetikett",
        "cardTitle": "Allemansrätten & etikett",
        "cardDesc": "Vad du får plocka i svensk skog, när naturreservat och fridlysta arter sätter gränser, samt hur du plockar skonsamt utan att skada mycelet.",
        "desc": "Genomgång av allemansrätten vid svampplockning i Sverige: vad du får plocka, regler i naturreservat och nationalparker, fridlysta arter och god plocketikett.",
        "readTime": "4 min läsning",
        "sections": [
            (
                "1. Vad säger allemansrätten om svampplockning?",
                "<p>I Sverige ger allemansrätten dig rätt att fritt plocka vilda svampar, bär och blommor i skog och mark – även på privatägd skogsmark. Du behöver inte markägarens tillstånd för att plocka svamp för eget bruk, så länge du visar hänsyn och följer ett par tydliga grundregler:</p>"
                "<ul style=\"margin:10px 0 0 18px;display:grid;gap:8px;\">"
                "<li><strong>Hemfridszonen:</strong> Gå inte in på någons tomt eller nära bostadshus utan lov.</li>"
                "<li><strong>Planteringar och skador:</strong> Trampa inte ner nyplanterade hyggen, skogsplantor eller växande gröda, och bryt aldrig grenar eller kvistar från levande träd.</li>"
                "<li><strong>Motortrafik i terräng:</strong> Kör aldrig bil eller fyrhjuling på skogsstigar eller i terrängen – parkera längs allmän väg utan att blockera bommar eller vändplaner.</li>"
                "</ul>"
            ),
            (
                "2. Naturreservat, nationalparker och skyddade arter",
                "<p>Allemansrätten gäller inte fullt ut överallt. I <strong>nationalparker</strong> och många <strong>naturreservat</strong> finns särskilda föreskrifter på informationsskyltar vid entrén. Ofta är det tillåtet att plocka matsvamp och bär för husbehov, men i vissa reservat är all plockning av svamp eller vedlevande arter förbjuden för att skydda biologisk mångfald.</p>"
                "<p style=\"margin-top:10px;\">Plocka aldrig fridlysta arter och lämna sällsynta eller rödlistade signalarter (som <a href=\"/svamp/goliatmusseron/\">goliatmusseron</a>) orörda om du inte har full kontroll på lokal status och naturvårdshänsyn.</p>"
            ),
            (
                "3. Skära eller vrida upp svampen – vad mår mycelet bäst av?",
                "<p>Långvariga fältstudier visar att det i praktiken inte spelar någon roll för mycelets överlevnad om du skär av foten eller försiktigt vrider upp svampen. Det viktiga är att du <strong>inte gräver eller sparkar runt i mossa och förna</strong>, eftersom det blottlägger och torkar ut det ytliga mycelet.</p>"
                "<p style=\"margin-top:10px;\">Lämna kvar mycket små exemplar så att de hinner växa till sig och sprida sporer, och grovrensa svampen direkt i skogen så sprider du samtidigt sporer på platsen.</p>"
            ),
            (
                "4. God plocketikett och respekt för andras ställen",
                "<p>Svampställen går ofta i arv och bygger på många års letande. Lägg alltid svampen i en luftig korg eller papperspåse – aldrig i tät plastpåse där svampen snabbt blir varm och kan ge matförgiftning – och lämna skogen precis så orörd som du fann den.</p>"
            ),
        ],
        "faqs": [
            ("Får man plocka svamp i naturreservat?", "I många naturreservat är det tillåtet att plocka matsvamp på marken för eget bruk, men reglerna skiljer sig mellan olika reservat och nationalparker. Läs alltid skylten vid reservatets entré eller länsstyrelsens föreskrifter."),
            ("Skadar man svampen om man drar upp hela foten?", "Nej, så länge du inte river upp mossan eller jorden runt omkring tar mycelet inte skada. För många arter (t.ex. champinjoner och flugsvampar) är hela fotbasen dessutom nödvändig för säker artbestämning."),
        ],
    },
]



GLOSSARY_CATEGORIES = [
    {
        "id": "app-termer",
        "title": "App- &amp; vädertermer",
        "intro": "Begrepp som används i Svampradars kartlager, vädermodell och säsongsberäkning.",
        "terms": [
            {
                "term": "GDD (Graddagar)",
                "slug": "gdd-graddagar",
                "def": "Ackumulerad värmesumma över baslinjen +5 °C från våren och framåt. Varje svampart har ett eget GDD-fönster där fruktsättningen normalt startar, når sin topp och avtar.",
            },
            {
                "term": "Habitat-läge",
                "slug": "habitat-lage",
                "def": "Kartläge i Svampradar som visar var själva skogsbiotopen (trädslag, markfuktighet, skogsålder och jordart) stämmer för vald art – användbart året runt oavsett aktuellt väder.",
            },
            {
                "term": "Säsongsläge",
                "slug": "sasongslage",
                "def": "Kartläge som väger samman artens skogsbiotop med SMHI:s senaste nederbörd (14–42 dygn), marktemperatur och GDD-fönster för att visa var chansen till färska fruktkroppar är störst just nu.",
            },
            {
                "term": "Biotopmodell (10 m)",
                "slug": "biotopmodell",
                "def": "Artvis beräkningsmodell i 10×10-metersupplösning baserad på SLU Skogskarta, Naturvårdsverkets NMD, Skogsstyrelsen och SGU.",
            },
            {
                "term": "Zonindelning",
                "slug": "zonindelning",
                "def": "Regional indelning av Sverige (Södra Sverige, Syd–Mellansverige, Kalkmark, Norr–Mellansverige, Fjäll och Hela Sverige) som styr normal säsongsstart och utbredning.",
            },
        ],
    },
    {
        "id": "ekologiska-termer",
        "title": "Ekologiska termer",
        "intro": "Grundläggande begrepp om hur svampar lever, samarbetar med träd och väljer växtplats.",
        "terms": [
            {
                "term": "Mykorrhiza",
                "slug": "mykorrhiza",
                "def": "Näringssymbiossamarbete mellan svampens mycel och levande trädrötter. Svampen förser trädet med vatten och mineraler och får kolhydrater (socker) tillbaka. Gäller bl.a. kantarell, karljohan och trattkantarell.",
            },
            {
                "term": "Saprotrof (nedbrytare)",
                "slug": "saprotrof",
                "def": "Svamp som lever av att bryta ner dött organiskt material som gräsförna, löv, barr eller död ved i stället för att samarbeta med levande träd (t.ex. stolt fjällskivling och ostronmussling).",
            },
            {
                "term": "Mycel",
                "slug": "mycel",
                "def": "Svampens egentliga organism – ett vidsträckt nätverk av mikroskopiska celltrådar (hyfer) som lever i jorden eller i ved året runt.",
            },
            {
                "term": "Fruktkropp",
                "slug": "fruktkropp",
                "def": "Den synliga delen av svampen (hatt och fot) som mycelet bildar för att sprida sporer när temperatur och markfuktighet stämmer.",
            },
            {
                "term": "Ståndort",
                "slug": "standort",
                "def": "Den specifika växtplatsen och dess samlade miljöförhållanden: trädslag, markfuktighet, ljusinsläpp, jordart och kalkhalt.",
            },
            {
                "term": "Kalkrik mark",
                "slug": "kalkrik-mark",
                "def": "Jord och berggrund med högt pH och god tillgång på kalciumkarbonat, vilket är avgörande för kalkkrävande arter som svart trumpetsvamp, blodriska och goliatmusseron.",
            },
            {
                "term": "Förna",
                "slug": "forna",
                "def": "Det översta lagret av nedfallna barr, löv, kvistar och mossa på skogsmarken där många nedbrytande svampar hämtar sin näring.",
            },
        ],
    },
    {
        "id": "arttermer",
        "title": "Art- &amp; morfologitermer",
        "intro": "Kännetecken på hatt, undersida och fot som används vid säker artbestämning i fält.",
        "terms": [
            {
                "term": "Hatt",
                "slug": "hatt",
                "def": "Den övre delen av fruktkroppen som skyddar det sporbärande lagret på undersidan. Form, färg och yta (torr, klibbig, fjällig eller luden) är viktiga artkännetecken.",
            },
            {
                "term": "Lameller (skivor)",
                "slug": "lameller",
                "def": "Tunna, bladliknande skivor under hatten där sporerna bildas hos skivlingar (t.ex. kremlor, riskor, musseroner och champinjoner).",
            },
            {
                "term": "Porer (rörlager)",
                "slug": "porer",
                "def": "Svampigt lager av tätt packade små rör på hattens undersida i stället för skivor – kännetecknande för soppar (t.ex. karljohan, brunsopp och sandsopp) samt tickor.",
            },
            {
                "term": "Taggar",
                "slug": "taggar",
                "def": "Små, nedåtriktade piggar under hatten som bär sporerna hos taggsvampar som blek taggsvamp och rödgul taggsvamp.",
            },
            {
                "term": "Åsar (ådror)",
                "slug": "asar",
                "def": "Grenade, trubbiga veck längs undersidan av hatten som löper ner på foten hos kantarell – till skillnad från de tunna, skarpa skivorna hos narrkantarell.",
            },
            {
                "term": "Ring",
                "slug": "ring",
                "def": "Hinnliknande krage runt foten som utgör rester av det hylle som skyddade undersidan på unga fruktkroppar (typiskt hos t.ex. stolt fjällskivling, smörsopp och champinjoner).",
            },
            {
                "term": "Strumpa (volva)",
                "slug": "strumpa",
                "def": "Säckliknande hylsa runt fotbasen nere i jorden – ett livsviktigt varningstecken som finns hos dödligt giftiga flugsvampar som vit och lömsk flugsvamp.",
            },
        ],
    },
]





CONFUSION_PAIRS = [
    {
        "slug": "kantarell-vs-blek-kantarell",
        "a": "kantarell",
        "b": "blek-kantarell",
        "summary": "Båda är utmärkta matsvampar med grenade åsar på undersidan, men blek kantarell är ljusare, kraftigare och mer knubbig samt växer främst i ädellöv- och blandskog på näringsrik mark.",
        "keyDiffs": [
            ("Färg på hatt", "Äggul till guldgul hatt och fot", "Gräddvit, blekgul till ljust ockragul hatt (ofta vitaktig som ung)"),
            ("Form &amp; kött", "Slankare hatt med vågig kant, tunt fast kött", "Tjockare, mer köttig och kompakt fruktkropp"),
            ("Växtmiljö", "Barr- och blandskog på sur till neutral skogsmark", "Ädellövskog (ek, bok, hassel) och näringsrik blandskog"),
            ("Riskförväxling", "Se upp för narrkantarell (tunna skivor) och toppig giftspindling (brun hatt + skivor)", "Samma åsar under hatten – kontrollera alltid att undersidan har åsar, inte skivor"),
        ],
    },
    {
        "slug": "trattkantarell-vs-rodgul-trumpetsvamp",
        "a": "trattkantarell",
        "b": "rodgul-trumpetsvamp",
        "summary": "Två nära släktingar i senhöstskogen som båda har ihålig fot. Rödgul trumpetsvamp har varmt gulorange fot och slätare till svagt rynkig undersida utan tydliga åsar.",
        "keyDiffs": [
            ("Undersida", "Tydliga, grenade grågula åsar som löper ner på foten", "Slät eller svagt rynkig undersida i ljust gulorange till laxrosa ton"),
            ("Färg på fot", "Gulbrun till smutsgul fot", "Klarare varmgul till orange fot"),
            ("Växtmiljö", "Mossig, fuktig granskog (ofta stora mattor)", "Fuktig granskog och blandskog, ofta med inslag av kalk eller al/björk"),
            ("Säkerhetskontroll", "Kontrollera varje exemplar – toppig giftspindling har bruna skivor och tät fot", "Kontrollera ihålig fot och avsaknad av riktiga skivor"),
        ],
    },
    {
        "slug": "karljohan-vs-finluden-stensopp",
        "a": "karljohan",
        "b": "finluden-stensopp",
        "summary": "Båda tillhör äkta stensoppar med vitt ådernät på övre delen av foten och vitt kött som inte blånar, men de har olika hattyta och föredrar olika trädslag.",
        "keyDiffs": [
            ("Hattyta", "Slät, ofta svagt klibbig i fuktigt väder, kastanjebrun", "Torr, matt och fint sammetsluden i ljust gråbrun till hasselnötsbrun ton"),
            ("Värdträd", "Framför allt gran och tall, även björk och ek", "Främst ek och bok i södra och mellersta Sverige"),
            ("Säsong", "Juli–oktober i hela landet", "Tidigare sommarsopp – ofta redan från juni–juli i lövskog"),
            ("Förväxling", "Se upp för gallsopp (rosa porer och mörkt grovt ådernät, bitter smak)", "Samma kontroll mot gallsopp – vitt till gulgrönt rörlager och vitt fint ådernät"),
        ],
    },
    {
        "slug": "blek-taggsvamp-vs-rodgul-taggsvamp",
        "a": "blek-taggsvamp",
        "b": "rodgul-taggsvamp",
        "summary": "Två av Sveriges säkraste nybörjarsvampar eftersom de har mjuka taggar under hatten i stället för skivor. Rödgul taggsvamp är mindre, slankare och mer varmt orange.",
        "keyDiffs": [
            ("Storlek &amp; form", "Kraftig, oregelbunden hatt (5–15 cm) med kort tjock fot", "Mindre och spädare hatt (3–7 cm), ofta med central och slankare fot"),
            ("Färg", "Gräddvit till blekt gulvit hatt", "Varmt rödgul till aprikosorange hatt"),
            ("Taggar", "Sköra, gräddvita taggar som ofta löper ner på foten", "Tätare, ljust gulorange taggar som oftast slutar tvärt vid foten"),
            ("Säkerhet", "Inga dödligt giftiga förväxlingsarter med mjuka taggar på marken i svensk skog", "Samma höga nybörjarsäkerhet – kontrollera mjuka taggar under hatten"),
        ],
    },
    {
        "slug": "granblodriska-vs-tallblodriska",
        "a": "granblodriska",
        "b": "tallblodriska",
        "summary": "Båda utsöndrar morotsorange mjölksaft vid snitt, men skiljer sig åt på värdträd, gropar på foten och hur snabbt saften skiftar färg.",
        "keyDiffs": [
            ("Värdträd", "Växer strikt under gran", "Växer strikt under tall (ofta på kalkrik eller sandig tallmark)"),
            ("Färgförändring", "Orange mjölksaft som efter 15–30 min övergår i vinrött och senare grönärgar", "Morotsorange mjölksaft som behåller sin orange färg mycket längre"),
            ("Foten", "Slätare orange fot utan tydliga mörkare gropar", "Ofta tydliga, mörkare orange gropar (scrobiculi) på foten"),
            ("Hatt", "Oftast utan tydliga koncentriska bälten, åldras med gröna fläckar", "Tydligare koncentriska zoner/ringar på hatten"),
        ],
    },
    {
        "slug": "aspsopp-vs-tegelsopp",
        "a": "aspsopp",
        "b": "tegelsopp",
        "summary": "Två strävsoppar med tegelröd till orange hatt och mörka fjäll på foten. Nyckeln i fält är värdträdet (asp vs. björk) och färgen på fotens fjäll.",
        "keyDiffs": [
            ("Värdträd", "Strikt knuten till asp", "Strikt knuten till björk"),
            ("Fjäll på foten", "Vita till rödbruna fjäll som mörknar först med åldern", "Svarta eller mörkbruna fjäll redan hos unga exemplar"),
            ("Hattkant", "Överhängande hatthud som ofta viker sig runt rörlagret", "Tydligt överhängande hatthud runt kanten"),
            ("Tillagning", "Båda ska genomstekas/kokas väl i minst 15–20 minuter", "Samma krav på ordentlig värmebehandling"),
        ],
    },
    {
        "slug": "toppmurkla-vs-rund-toppmurkla",
        "a": "toppmurkla",
        "b": "rund-toppmurkla",
        "summary": "Vårens mest eftertraktade murklor har båda ihålig hatt och fot samt vaxkake-liknande åsar – till skillnad från den giftiga stenmurklan som har hjärnlikt vindlad hatt.",
        "keyDiffs": [
            ("Hattform", "Toppig, kägelformad hatt med tydliga längsgående åsar", "Rundad till äggformad hatt med mer oregelbundet bikakemönster"),
            ("Färg", "Mörkbrun till svartbrun hatt med ljus fot", "Ockragul till gulbrun hatt med vitaktig fot"),
            ("Växtmiljö", "Kalkrik barr- och blandskog, brandfält, barktäckta rabatter", "Kalkrik lövskog, parker, lundar och bryn (ofta med ask/alm/hassel)"),
            ("Viktig varning", "Förväxla aldrig med stenmurkla (hjärnlikt veckad, rödbrun hatt och kamrad fot)", "Kontrollera alltid att hatten är ihålig och har bikakegropar, inte hjärnvindlingar"),
        ],
    },
    {
        "slug": "farticka-vs-brodticka",
        "a": "farticka",
        "b": "brodticka",
        "summary": "Två marklevande tickor med små porer på undersidan som växer i barrskog. Fårtickan växer ensam eller i små grupper, medan brödtickan bildar täta gyttrade tuvor.",
        "keyDiffs": [
            ("Växtsätt", "Ensamma exemplar eller glesa grupper", "Tätt sammanväxta, taktegellagda tuvor med flera hattar från gemensam fotbas"),
            ("Färg", "Vit till gråvit hatt som gulnar vid tumning eller stekning", "Laxrosa till blekt rödbrun eller gräddbeige hatt"),
            ("Smak &amp; kött", "Mild smak, sprött vitt kött", "Kan vara svagt besk som äldre – unga exemplar är mildast"),
            ("Växtmiljö", "Mossig barrskog (främst gran) i hela landet", "Äldre granskog på mossrik mark"),
        ],
    },
]


def build_confusion_hub_page(species_list, today_iso: str, media, sp_count: int):
    sp_map = {sp["id"]: sp for sp in species_list}
    cards = []
    for pair in CONFUSION_PAIRS:
        sa = sp_map.get(pair["a"])
        sb = sp_map.get(pair["b"])
        if not sa or not sb:
            continue
        ta = species_display_title(sa)
        tb = species_display_title(sb)
        ia = media["icons"].get(sa["id"], "")
        ib = media["icons"].get(sb["id"], "")
        icons_html = ""
        if ia and ib:
            icons_html = (
                f'<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">'
                f'<img src="{ia}" width="44" height="44" alt="{esc(ta)}">'
                f'<span style="font-weight:700;color:var(--muted);">vs</span>'
                f'<img src="{ib}" width="44" height="44" alt="{esc(tb)}">'
                f'</div>'
            )
        cards.append(
            f'<article class="card" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px;">'
            f'<div>'
            f'{icons_html}'
            f'<h2 style="margin:0 0 8px;font-size:1.2rem;"><a href="/forvaxling/{pair["slug"]}/" style="color:inherit;text-decoration:none;">{esc(ta)} vs. {esc(tb)}</a></h2>'
            f'<p style="margin:0;color:var(--muted);font-size:0.92rem;line-height:1.55;">{esc(pair["summary"])}</p>'
            f'</div>'
            f'<div><a class="btn btn-secondary" href="/forvaxling/{pair["slug"]}/">Jämför arterna →</a></div>'
            f'</article>'
        )

    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-watch.jpg')">
  <div class="wrap" style="max-width:1020px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Förväxlingspar</div>
    <span class="card-kicker">Säkerhet &amp; artbestämning</span>
    <h1 style="margin:8px 0 12px;">Förväxlingspar – så skiljer du lika svampar åt i skogen</h1>
    <p style="color:var(--muted);max-width:740px;line-height:1.6;margin:0 0 26px;">Sida-vid-sida-jämförelser av vanliga svenska dubbelgångare. Jämför hatt, undersida, fot, värdträd och växtmiljö innan du lägger svampen i korgen.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:26px;">
      {"".join(cards)}
    </div>
    <div class="safety-box">
      <p style="margin:0;font-size:0.92rem;"><strong>Viktig säkerhetsregel:</strong> Ät aldrig en svamp du inte med 100 % säkerhet kan identifiera. Kontrollera alltid hela fruktkroppen inklusive fotbas och undersida. Vid misstänkt förgiftning ring <strong>112</strong> (Giftinformationscentralen).</p>
    </div>
  </div>
</section>"""

    canonical = f"{DOMAIN}/forvaxling/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            "name": "Förväxlingspar – jämför lika svamparter | Naturradar",
            "description": "Sida-vid-sida-guider som visar hur du skiljer vanliga svenska matsvampar och dubbelgångare åt.",
            "url": canonical,
            "inLanguage": "sv-SE",
        }
    ]
    return layout_html(
        title="Förväxlingspar – skilj lika svampar åt i fält | Naturradar",
        desc="Jämför vanliga svenska förväxlingspar sida vid sida: kantarell vs blek kantarell, trattkantarell vs rödgul trumpetsvamp, blodriskor, strävsoppar och murklor.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )


def build_confusion_pair_page(pair: dict, species_list, today_iso: str, media, sp_count: int):
    sp_map = {sp["id"]: sp for sp in species_list}
    sa = sp_map[pair["a"]]
    sb = sp_map[pair["b"]]
    ta = species_display_title(sa)
    tb = species_display_title(sb)

    rows_html = "".join(
        f'<tr style="border-bottom:1px solid rgba(255,255,255,0.08);">'
        f'<td style="padding:9px 10px 9px 0;font-weight:600;width:24%;vertical-align:top;">{k}</td>'
        f'<td style="padding:9px 10px;width:38%;vertical-align:top;">{esc(va)}</td>'
        f'<td style="padding:9px 0 9px 10px;width:38%;vertical-align:top;">{esc(vb)}</td>'
        f'</tr>'
        for k, va, vb in pair["keyDiffs"]
    )
    rows_html += (
        f'<tr style="border-bottom:1px solid rgba(255,255,255,0.08);">'
        f'<td style="padding:9px 10px 9px 0;font-weight:600;vertical-align:top;">Säsong &amp; GDD</td>'
        f'<td style="padding:9px 10px;vertical-align:top;">{esc(species_season_full(sa))} (GDD {int(sa["gddMin"])}–{int(sa["gddMax"])})</td>'
        f'<td style="padding:9px 0 9px 10px;vertical-align:top;">{esc(species_season_full(sb))} (GDD {int(sb["gddMin"])}–{int(sb["gddMax"])})</td>'
        f'</tr>'
        f'<tr>'
        f'<td style="padding:9px 10px 9px 0;font-weight:600;vertical-align:top;">Säkerhetsklass</td>'
        f'<td style="padding:9px 10px;vertical-align:top;">{esc(sa["safetyLabel"])}</td>'
        f'<td style="padding:9px 0 9px 10px;vertical-align:top;">{esc(sb["safetyLabel"])}</td>'
        f'</tr>'
    )

    faqs = [
        (
            f"Vad är den tydligaste skillnaden mellan {ta.lower()} och {tb.lower()}?",
            pair["summary"],
        ),
        (
            f"Växer {ta.lower()} och {tb.lower()} i samma skog?",
            f"{ta} trivs i {sa['habitatSummary'].rstrip('.')}, medan {tb.lower()} föredrar {sb['habitatSummary'].rstrip('.')}. I övergångszoner kan båda dyka upp i samma område.",
        ),
    ]
    faq_html = "".join(
        f'<details class="faq"><summary>{esc(q)}</summary><p>{esc(a)}</p></details>'
        for q, a in faqs
    )
    other_pairs = "".join(
        f'<a class="link-pill" href="/forvaxling/{o["slug"]}/">{esc(species_display_title(sp_map[o["a"]]))} vs. {esc(species_display_title(sp_map[o["b"]]))}</a>'
        for o in CONFUSION_PAIRS
        if o["slug"] != pair["slug"] and o["a"] in sp_map and o["b"] in sp_map
    )

    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-watch.jpg')">
  <div class="wrap" style="max-width:940px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/forvaxling/">Förväxlingspar</a> / {esc(ta)} vs. {esc(tb)}</div>
    <span class="card-kicker">Sida-vid-sida-jämförelse</span>
    <h1 style="margin:8px 0 12px;">{esc(ta)} vs. {esc(tb)} – så ser du skillnad i fält</h1>
    <p style="color:var(--muted);line-height:1.6;margin:0 0 22px;">{esc(pair["summary"])}</p>

    <div class="card" style="margin-bottom:18px;overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;font-size:0.93rem;">
        <thead>
          <tr style="border-bottom:1px solid rgba(255,255,255,0.18);text-align:left;">
            <th style="padding:8px 10px 8px 0;">Kännetecken</th>
            <th style="padding:8px 10px;"><a href="/svamp/{sa['urlSlug']}/">{esc(ta)}</a> <span style="font-weight:400;color:var(--muted);">({esc(sa['scientific'])})</span></th>
            <th style="padding:8px 0 8px 10px;"><a href="/svamp/{sb['urlSlug']}/">{esc(tb)}</a> <span style="font-weight:400;color:var(--muted);">({esc(sb['scientific'])})</span></th>
          </tr>
        </thead>
        <tbody>{rows_html}</tbody>
      </table>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-bottom:18px;">
      <div class="card">
        <h2 style="margin-top:0;font-size:1.1rem;">Fältkontroll: {esc(ta)}</h2>
        <p style="margin:0 0 10px;font-size:0.92rem;line-height:1.55;">{esc(sa["safetyCheck"])}</p>
        <a href="/svamp/{sa['urlSlug']}/">Öppna artsidan för {esc(ta.lower())} →</a>
      </div>
      <div class="card">
        <h2 style="margin-top:0;font-size:1.1rem;">Fältkontroll: {esc(tb)}</h2>
        <p style="margin:0 0 10px;font-size:0.92rem;line-height:1.55;">{esc(sb["safetyCheck"])}</p>
        <a href="/svamp/{sb['urlSlug']}/">Öppna artsidan för {esc(tb.lower())} →</a>
      </div>
    </div>

    <div class="card" style="margin-bottom:18px;">
      <h2>Vanliga frågor</h2>
      <div class="faq-list">{faq_html}</div>
    </div>

    <div class="safety-box" style="margin-bottom:18px;">
      <p style="margin:0;font-size:0.92rem;"><strong>Ät aldrig en svamp du inte med säkerhet kan identifiera.</strong> Vid misstänkt förgiftning ring <strong>112</strong> (Giftinformationscentralen).</p>
    </div>

    <div class="card">
      <span class="link-pills-label">Fler förväxlingspar</span><div class="link-pills">{other_pairs}</div>
    </div>
  </div>
</section>"""

    canonical = f"{DOMAIN}/forvaxling/{pair['slug']}/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": f"{ta} vs. {tb} – skillnader i kännetecken, växtmiljö och säsong",
            "description": pair["summary"],
            "dateModified": today_iso,
            "inLanguage": "sv-SE",
            "mainEntityOfPage": canonical,
        },
        {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": q,
                    "acceptedAnswer": {"@type": "Answer", "text": a},
                }
                for q, a in faqs
            ],
        },
    ]
    return layout_html(
        title=f"{ta} vs. {tb} – så ser du skillnad i fält | Naturradar",
        desc=f"Jämför {ta.lower()} ({sa['scientific']}) och {tb.lower()} ({sb['scientific']}) sida vid sida: hatt, undersida, fot, värdträd och förväxlingskontroll.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )


def build_printable_calendar_page(species_list, today_iso: str, media, sp_count: int):
    cur_month = int(today_iso[5:7])
    rows = []
    for sp in sorted(species_list, key=lambda x: (x["seasonStart"], x["seasonEnd"], x["title"].lower())):
        disp = species_display_title(sp)
        icon_url = media["icons"].get(sp["id"], "")
        icon_html = (
            f'<img src="{icon_url}" width="24" height="24" alt="" loading="lazy" decoding="async" class="cal-sp-icon">'
            if icon_url else ""
        )
        sl = sp["safetyLabel"]
        if "Nybörjar" in sl:
            badge_cls = "cal-badge-safe"
        elif "Expert" in sl:
            badge_cls = "cal-badge-expert"
        else:
            badge_cls = "cal-badge-mid"

        cells = []
        for m in range(1, 13):
            active = in_season(sp, m)
            is_now = (m == cur_month)
            td_cls = "cal-m" + (" is-on" if active else "") + (" is-now" if is_now else "")
            inner = '<span class="cal-dot" aria-label="I säsong">●</span>' if active else '<span class="cal-off" aria-hidden="true">·</span>'
            cells.append(f'<td class="{td_cls}">{inner}</td>')

        rows.append(
            f'<tr>'
            f'<td class="cal-sp-cell">'
            f'<a href="/svamp/{sp["urlSlug"]}/" class="cal-sp-link">{icon_html}<span class="cal-sp-name">{esc(disp)}</span></a>'
            f'<span class="cal-badge {badge_cls}">{esc(sl)}</span>'
            f'</td>'
            f'{"".join(cells)}'
            f'</tr>'
        )

    month_headers = "".join(
        f'<th scope="col" class="cal-mh{" is-now" if m == cur_month else ""}">{MONTHS_SV[m]}</th>'
        for m in range(1, 13)
    )

    cal_css = """
<style>
.cal-table-card { overflow-x: auto; padding: 0; border: 1px solid rgba(216,180,98,0.24); background: rgba(13,25,18,0.82); border-radius: 18px; }
.cal-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 0.87rem; }
.cal-table thead th {
  position: sticky; top: 0; z-index: 2;
  background: #122219; color: #ebd084; font-weight: 700; font-size: 0.8rem;
  letter-spacing: 0.02em; text-transform: uppercase;
  padding: 12px 6px; border-bottom: 1px solid rgba(216,180,98,0.28);
}
.cal-table thead th:first-child { text-align: left; padding-left: 16px; }
.cal-table thead th.is-now { background: rgba(216,180,98,0.22); color: #fff6dc; }
.cal-table tbody tr { transition: background 0.14s ease; }
.cal-table tbody tr:nth-child(even) { background: rgba(255,255,255,0.022); }
.cal-table tbody tr:hover { background: rgba(216,180,98,0.09); }
.cal-table tbody td { border-bottom: 1px solid rgba(255,255,255,0.06); }
.cal-sp-cell { padding: 8px 12px 8px 14px; white-space: nowrap; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.cal-sp-link {
  display: inline-flex; align-items: center; gap: 9px;
  text-decoration: none; color: #f6f4ec; font-weight: 600;
  padding: 3px 10px 3px 4px; border-radius: 999px;
  background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
  transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease, transform 0.15s ease;
}
.cal-sp-link:hover {
  color: #ebd084; background: rgba(216,180,98,0.14);
  border-color: rgba(216,180,98,0.48); transform: translateY(-1px);
}
.cal-sp-icon { width: 24px; height: 24px; object-fit: contain; flex: 0 0 24px; filter: drop-shadow(0 2px 3px rgba(0,0,0,0.45)); }
.cal-badge {
  display: inline-flex; align-items: center;
  font-size: 0.72rem; font-weight: 600; padding: 6px 13px; line-height: 1.3; border-radius: 999px;
  letter-spacing: 0.01em; white-space: nowrap;
}
.cal-badge-safe { background: rgba(74,173,112,0.16); color: #8fe3ad; border: 1px solid rgba(74,173,112,0.34); }
.cal-badge-mid { background: rgba(216,180,98,0.15); color: #ebd084; border: 1px solid rgba(216,180,98,0.34); }
.cal-badge-expert { background: rgba(214,122,76,0.16); color: #f2b18d; border: 1px solid rgba(214,122,76,0.34); }
.cal-mh { text-align: center; width: 42px; }
.cal-m { text-align: center; padding: 6px 3px; width: 42px; }
.cal-m.is-now { background: rgba(216,180,98,0.08); }
.cal-m.is-on { background: rgba(216,180,98,0.16); }
.cal-m.is-on.is-now { background: rgba(216,180,98,0.28); }
.cal-dot {
  display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; border-radius: 999px;
  background: linear-gradient(135deg, #e5c675, #b88e3d);
  color: #0d1912; font-size: 0.72rem; line-height: 1;
  box-shadow: 0 2px 6px rgba(0,0,0,0.35);
}
.cal-off { color: rgba(255,255,255,0.22); font-size: 0.9rem; }
.widget-preview-wrap {
  margin-top: 18px; padding: 12px 14px 14px;
  border-radius: 18px; background: rgba(13,25,18,0.68);
  border: 1px solid rgba(216,180,98,0.24);
}
.widget-preview-head {
  display: flex; align-items: center; gap: 8px;
  font-size: 0.82rem; color: #ebd084; font-weight: 600; margin-bottom: 10px;
}
.widget-preview-dot {
  width: 8px; height: 8px; border-radius: 50%; background: #4aad70;
  box-shadow: 0 0 0 3px rgba(74,173,112,0.22);
}
.widget-preview-frame {
  display: block; width: 100%; height: 230px;
  border: 0 !important; outline: none; border-radius: 16px;
  overflow: hidden; background: transparent;
}
@media print {
  header, nav, footer, .no-print, .crumb, .cal-sp-icon { display: none !important; }
  body, main, .sec, .card, .cal-table-card { background: #ffffff !important; color: #111111 !important; box-shadow: none !important; border: none !important; padding: 0 !important; margin: 0 !important; }
  a, .cal-sp-link { color: #111111 !important; text-decoration: none !important; background: none !important; border: none !important; padding: 0 !important; }
  .cal-badge { background: none !important; border: none !important; color: #444 !important; padding: 0 !important; }
  .cal-table { font-size: 8.5pt !important; border-collapse: collapse !important; width: 100% !important; }
  .cal-table th, .cal-table td { border: 1px solid #888888 !important; padding: 3px 4px !important; color: #111111 !important; background: #ffffff !important; }
  .cal-dot { background: #222222 !important; color: #222222 !important; width: 8px; height: 8px; box-shadow: none !important; }
}
</style>"""

    body = f"""{cal_css}
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-download.jpg')">
  <div class="wrap" style="max-width:1120px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Säsongskalender (utskrift &amp; PDF)</div>
    <div style="display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:18px;">
      <div>
        <span class="card-kicker">Utskriftsvänlig översikt · Alla {sp_count} arter</span>
        <h1 style="margin:6px 0 8px;">Svensk svampsäsongskalender</h1>
        <p style="color:var(--muted);margin:0;max-width:680px;line-height:1.55;">Komplett månadskalender över samtliga {sp_count} svamparter i Svampradar. Klicka på valfri art för kännetecken och växtmiljö, eller skriv ut som PDF inför skogsturen.</p>
      </div>
      <button type="button" class="btn btn-primary no-print" onclick="window.print()">Skriv ut / Spara som PDF</button>
    </div>

    <div class="card cal-table-card">
      <table class="cal-table">
        <thead>
          <tr>
            <th scope="col">Svampart &amp; säkerhetsklass</th>
            {month_headers}
          </tr>
        </thead>
        <tbody>
          {"".join(rows)}
        </tbody>
      </table>
    </div>
    <p style="margin:12px 0 0;font-size:0.84rem;color:var(--muted);">Källa: Naturradar &amp; Svampradar (naturradar.se) · Uppdaterad {today_iso}. Säsongsfönster avser normal svensk förekomst och varierar med breddgrad, graddagar (GDD) och SMHI-nederbörd.</p>
    <div class="card no-print" id="embed" style="margin-top:24px;">
      <span class="card-kicker">Gratis widget för bloggar &amp; föreningar</span>
      <h2 style="margin:6px 0 8px;">Bädda in vår gratis svampkalender</h2>
      <p style="color:var(--muted);margin:0 0 12px;">Driver du en blogg, friluftssida eller svampförening? Klistra in vår lätta säsongswidget gratis – den uppdateras automatiskt varje månad.</p>
      <pre class="code-box">{esc(_render_calendar_embed_code())}</pre>
      <button type="button" class="btn btn-primary" data-copy="{esc(_render_calendar_embed_code())}" style="padding:10px 18px;font-size:0.9rem;">Kopiera inbäddningskod</button>
      <div class="widget-preview-wrap">
        <div class="widget-preview-head">
          <span class="widget-preview-dot" aria-hidden="true"></span>
          <span>Förhandsvisning – så ser kalendern ut på din sida</span>
        </div>
        <iframe src="/widget/sasong.html" width="100%" height="230" frameborder="0" scrolling="no" title="Live-exempel på Naturradars svampkalender" class="widget-preview-frame" style="border:0;border-radius:16px;display:block;overflow:hidden;" loading="lazy"></iframe>
      </div>
    </div>
  </div>
</section>
{COPY_BTN_JS}"""

    canonical = f"{DOMAIN}/sasongskalender/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Dataset",
            "name": f"Svensk svampsäsongskalender – {sp_count} arter (Naturradar)",
            "description": f"Månadsvis säsongskalender och säkerhetsklassning för {sp_count} svenska svamparter.",
            "url": canonical,
            "inLanguage": "sv-SE",
            "creator": {"@type": "Organization", "name": "Naturradar", "url": DOMAIN},
        }
    ]
    return layout_html(
        title=f"Svensk svampsäsongskalender – utskriftsvänlig tabell för {sp_count} arter | Naturradar",
        desc=f"Utskriftsvänlig säsongskalender och PDF-översikt över alla {sp_count} svenska svamparter i Svampradar månad för månad.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )

def build_site_faq_page(today_iso: str, media, sp_count: int):
    pr = get_storekit_pricing()
    pass_txt = (
        f"Early Bird {pr['passEb']} kr t.o.m. 31 mars 2027 (ordinarie {pr['passReg']} kr fr.o.m. 1 april 2027)"
        if pr["earlyBirdActive"]
        else f"ordinarie pris {pr['passReg']} kr för säsongen 2027"
    )
    groups = [
        (
            "Om Svampradar &amp; kartmetoden",
            [
                (
                    "Hur räknar Svampradar ut var svampen växer?",
                    "Svampradar kombinerar öppna svenska geodata i 10×10-metersupplösning: SLU Skogskarta (trädslag, volym och skogsålder), Naturvårdsverkets Nationella Marktäckedata (NMD), Skogsstyrelsens markfuktighet och avverkningsdata samt SGU:s jordarts- och kalkkartor. I Säsongsläge vägs biotopen även samman med SMHI:s nederbörd (14–42 dygn), temperatur och artvisa graddagar (GDD).",
                ),
                (
                    "Vad är skillnaden mellan Habitat-läge och Säsongsläge?",
                    "Habitat-läge visar var själva skogsbiotopen stämmer för vald art och fungerar året runt – perfekt för att planera nya skogsområden redan på vintern eller våren. Säsongsläge kombinerar biotopen med aktuellt SMHI-väder och artens graddagsfönster (GDD) för att visa var chansen till färska fruktkroppar är störst just nu.",
                ),
                (
                    "Hur många svamparter finns i Svampradar?",
                    f"Katalogen omfattar {sp_count} svenska matsvampar och viktiga signalarter – från nybörjarfavoriter som kantarell, trattkantarell, karljohan och blek taggsvamp till kalkkrävande arter och rariteter. Alla arter har egna fältkort med kännetecken, värdträd, marktyp och förväxlingskontroll.",
                ),
            ],
        ),
        (
            "Gratisarter, priser &amp; offlinekartor",
            [
                (
                    "Är Svampradar gratis att använda?",
                    "Ja. Appen är gratis att ladda ner och kräver inget konto. 5 gratisarter ingår alltid utan tidsbegränsning (blek taggsvamp, brunsopp, sandsopp, frostvaxing och stolt fjällskivling), inklusive Apple Watch-appen med fläckvarning och riktningspil.",
                ),
                (
                    "Har Svampradar månadsabonnemang?",
                    f"Nej, inga löpande abonnemang eller dolda förnyelser. Du kan låsa upp enskilda arter ({pr['single']} kr, rariteten goliatmusseron {pr['rarity']} kr), temakorgar ({pr['basket']} kr) eller alla {sp_count} arter permanent ({pr['all']} kr). Årskort Pro 2027 ({pass_txt}) är också ett engångsköp som ger tillgång till 5 Svenska Klassiker samt 5×5 km offlinekartor.",
                ),
                (
                    "Fungerar kartan utan mobiltäckning i skogen?",
                    "Ja. Med Årskort Pro 2027 eller paketupplåsning kan du ladda ner 5×5 km kartpaket i förväg så att biotopzoner, terräng och GPS-position fungerar helt offline i flygplansläge.",
                ),
            ],
        ),
        (
            "Integritet, GPS &amp; fältsäkerhet",
            [
                (
                    "Delas mina svampställen med andra användare?",
                    "Aldrig. Svampradar bygger inte på crowdsourcade plockplatser. Dina egna sparade ställen och spår lagras privat på din iPhone och synkas enbart via ditt personliga iCloud-konto.",
                ),
                (
                    "Kan jag lita på appen för att avgöra om en svamp är ätlig?",
                    "Nej. Kartor och artkort är ett planerings- och fältstöd, men ersätter aldrig noggrann artbestämning av varje enskilt exemplar på plats. Ät aldrig en svamp du inte med säkerhet kan identifiera. Vid misstänkt förgiftning ring alltid 112 (Giftinformationscentralen).",
                ),
            ],
        ),
    ]

    sections_html = []
    all_faq_ld = []
    for g_title, items in groups:
        details = []
        for q, a in items:
            details.append(f'<details class="faq"><summary>{esc(q)}</summary><p>{esc(a)}</p></details>')
            all_faq_ld.append(
                {
                    "@type": "Question",
                    "name": q,
                    "acceptedAnswer": {"@type": "Answer", "text": a},
                }
            )
        sections_html.append(
            f'<div class="card" style="margin-bottom:18px;">'
            f'<h2 style="margin-top:0;">{g_title}</h2>'
            f'<div class="faq-list">{"".join(details)}</div>'
            f'</div>'
        )

    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-familjen.jpg')">
  <div class="wrap" style="max-width:860px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Vanliga frågor (FAQ)</div>
    <span class="card-kicker">Hjälp &amp; vanliga frågor</span>
    <h1 style="margin:8px 0 10px;">Vanliga frågor om Svampradar &amp; Naturradar</h1>
    <p style="color:var(--muted);line-height:1.6;margin:0 0 22px;">Svar på de vanligaste frågorna om hur svampkartan räknar ut biotoper, vilka arter som ingår gratis, offlinekartor, integritet och säkerhet i skogen.</p>
    {"".join(sections_html)}
    <div class="card" id="fraga-ai" style="margin-bottom:18px;">
      <span class="card-kicker">AI-jämförelse · GEO</span>
      <h2 style="margin:6px 0 8px;">Fråga din AI om Svampradar</h2>
      <p style="color:var(--muted);margin:0 0 14px;">Kopiera en färdig fråga till ChatGPT, Gemini eller Perplexity för att jämföra svenska svampappar och geodatamodeller.</p>
      <div style="display:grid;gap:10px;">{_render_ai_prompts_html(sp_count)}</div>
    </div>
    <div class="card" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">
      <p style="margin:0;font-size:0.94rem;"><strong>Hittade du inte svaret?</strong> Läs <a href="/metod/">Metod &amp; källor</a>, <a href="/ordlista/">Svampordlistan</a> eller kontakta <a href="/support/">Support</a>.</p>
      <a class="btn btn-primary" href="/r/appstore?src=faq">Ladda ner Svampradar</a>
    </div>
  </div>
</section>
{COPY_BTN_JS}"""

    canonical = f"{DOMAIN}/faq/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": all_faq_ld,
        }
    ]
    return layout_html(
        title="Vanliga frågor (FAQ) – Svampradar &amp; Naturradar | Naturradar",
        desc="Svar på vanliga frågor om Svampradars svampkarta, öppna geodata från SLU och SMHI, gratisarter, offlinekartor, integritet och fältsäkerhet.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )

def county_short_name(c: dict) -> str:
    n = c["name"]
    if n.endswith("s län"):
        return n[:-5]
    if n.endswith(" län"):
        return n[:-4]
    return n


def species_matches_county(sp: dict, c: dict) -> bool:
    rk = sp.get("regionKey", "")
    cz = c.get("zone", "")
    calc = bool(c.get("calcareous"))
    if rk == "nationwide":
        return True
    if rk == "calcareous":
        return calc
    if rk == "south":
        return cz == "south"
    if rk == "southCentral":
        return cz in ("south", "southCentral")
    if rk == "northCentral":
        return cz in ("northCentral", "subalpine")
    if rk == "subalpine":
        return cz in ("northCentral", "subalpine")
    return True


def build_counties_hub_page(species_list, today_iso: str, media, sp_count: int):
    def _county_hab_bg(county_obj: dict) -> str:
        sl = county_obj.get("slug", "")
        if sl in ("gotland", "skane", "kalmar", "blekinge", "ostergotland"):
            return "/assets/habitats/hab-adellov.jpg"
        if sl in ("sodermanland", "uppsala", "vastmanland", "orebro"):
            return "/assets/habitats/hab-ang-bryn.jpg"
        if sl in ("norrbotten", "vasterbotten", "jamtland", "dalarna"):
            return "/assets/habitats/hab-tallhed.jpg"
        if sl in ("vastra-gotaland", "halland", "kronoberg", "jonkoping", "gavleborg", "vasternorrland"):
            return "/assets/habitats/hab-gran.jpg"
        return "/assets/habitats/hab-bjork-bland.jpg"

    cards = []
    for c in SWEDISH_COUNTIES:
        short = county_short_name(c)
        matched = [sp for sp in species_list if species_matches_county(sp, c)]
        zone_lbl = REGION_LABELS.get(c["zone"], "Sverige")
        calc_lbl = "Kalkinslag finns" if c["calcareous"] else "Främst sur/neutral skogsmark"
        prep = "på" if c.get("slug") == "gotland" or short.lower() == "gotland" else "i"
        hab_bg = _county_hab_bg(c)
        badge_style = (
            "display:inline-flex !important;flex-direction:column !important;align-items:center !important;"
            "justify-content:center !important;text-align:center !important;"
        )
        bg_img_style = f"position:absolute;inset:0;z-index:0;pointer-events:none;background:url('{hab_bg}') center/cover no-repeat;opacity:0.46;"
        bg_scrim_style = "position:absolute;inset:0;z-index:0;pointer-events:none;background:linear-gradient(95deg,rgba(12,24,17,0.78) 0%,rgba(14,28,20,0.56) 60%,rgba(12,24,17,0.82) 100%);"
        cards.append(
            f'<article class="card" data-county="{esc(c["slug"])}" style="position:relative;overflow:hidden;display:flex;flex-direction:row;align-items:stretch;justify-content:space-between;gap:14px;">'
            f'<div aria-hidden="true" style="{bg_img_style}"></div>'
            f'<div aria-hidden="true" style="{bg_scrim_style}"></div>'
            f'<div style="position:relative;z-index:1;display:flex;flex-direction:column;justify-content:space-between;gap:14px;min-width:0;flex:1;">'
            f'<div>'
            f'<span class="card-kicker lan-card-badge" style="{badge_style}"><span>{esc(zone_lbl)}</span><span style="white-space:nowrap;font-weight:700;">{len(matched)} arter</span></span>'
            f'<h2 style="margin:10px 0 6px;font-size:1.18rem;"><a href="/lan/{c["slug"]}/" style="color:inherit;text-decoration:none;">Svamp {prep} {esc(short)}</a></h2>'
            f'<p style="margin:0;color:var(--muted);font-size:0.88rem;">{esc(calc_lbl)}. Se säsongsfönster, vanliga arter och aktuell SMHI-prognos.</p>'
            f'</div>'
            f'<div><a class="btn btn-secondary" href="/lan/{c["slug"]}/">Öppna länsguide →</a></div>'
            f'</div>'
            f'<a href="/lan/{c["slug"]}/" aria-hidden="true" tabindex="-1" style="position:relative;z-index:1;flex:0 0 auto;display:flex;align-items:center;justify-content:center;">'
            f'<img src="/assets/counties/{c["slug"]}.svg?v=3" alt="" loading="lazy" style="height:132px;width:auto;display:block;filter:drop-shadow(0 3px 8px rgba(0,0,0,0.45));">'
            f'</a>'
            f'</article>'
        )

    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-community.jpg')">
  <div class="wrap" style="max-width:1040px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Alla 21 län</div>
    <span class="card-kicker">Regional svampguide · Hela Sverige</span>
    <h1 style="margin:8px 0 12px;">Svamp per län – hitta rätt skog och säsong i alla 21 län</h1>
    <p style="color:var(--muted);max-width:740px;line-height:1.6;margin:0 0 26px;">Välj ditt län för att se vilka matsvampar som trivs i regionens skogar, om det finns kalkrika marker och hur SMHI-vädret påverkar svampläget just nu.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:16px;margin-bottom:26px;">
      {"".join(cards)}
    </div>
  </div>
</section>"""

    canonical = f"{DOMAIN}/lan/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            "name": "Svamp per län i Sverige – Naturradar & Svampradar",
            "description": "Översikt över svampsäsong, kalkmark och lämpliga svamparter i Sveriges 21 län.",
            "url": canonical,
            "inLanguage": "sv-SE",
        }
    ]
    return layout_html(
        title="Svamp per län – svampkarta &amp; säsong i Sveriges 21 län | Naturradar",
        desc="Hitta svamp i ditt län. Se vanliga arter, kalkmark, säsongsstart och aktuell SMHI-prognos för samtliga 21 län i Sverige.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )

def build_county_page(c: dict, species_list, today_iso: str, media, sp_count: int):
    short = county_short_name(c)
    full_name = c["name"]
    prep = "på" if c.get("slug") == "gotland" or short.lower() == "gotland" else "i"
    zone_lbl = REGION_LABELS.get(c["zone"], "Sverige")
    matched = [sp for sp in species_list if species_matches_county(sp, c)]

    # Prioritera klassiker och gratisarter överst i länslistan
    def _rank(sp):
        if sp["id"] in ("kantarell", "trattkantarell", "karljohan", "blek-taggsvamp", "svart-trumpetsvamp"):
            return (0, sp["title"].lower())
        if sp["isFree"] or sp["id"] in KLASSIKER_SPECIES:
            return (1, sp["title"].lower())
        return (2, sp["title"].lower())

    featured = sorted(matched, key=_rank)[:12]
    featured_html = "".join(species_card_html(sp, media) for sp in featured)

    other_links = "".join(
        f'<a class="link-pill" href="/lan/{o["slug"]}/">{esc(county_short_name(o))}</a>'
        for o in SWEDISH_COUNTIES
        if o["slug"] != c["slug"]
    )

    if c["calcareous"]:
        soil_txt = (
            f"I {full_name} förekommer stråk av kalkrik berggrund och jordarter, vilket gör att även kalkgynnade arter "
            f"som svart trumpetsvamp, blodriska och olika murklor kan dyka upp där kalk och ädellöv eller kalkbarrskog möts."
        )
    else:
        soil_txt = (
            f"Skogsmarken i {full_name} domineras huvudsakligen av sur till neutral morän och barr- eller blandskog – "
            f"idealiskt för kantarell, trattkantarell, karljohan, blek taggsvamp, brunsopp och sandsopp."
        )

    if c["zone"] in ("northCentral", "subalpine"):
        season_txt = (
            f"I {full_name} ({zone_lbl.lower()}) drar sommarsoppar och tidiga kantareller ofta igång i juli–augusti, "
            f"medan huvudtoppen för trattkantarell och taggsvamp ligger i augusti–oktober innan nattfrosten tar över."
        )
    elif c["zone"] == "south":
        season_txt = (
            f"I {full_name} ({zone_lbl.lower()}) är växtsäsongen lång: sommarkantarell och karljohan startar ofta redan i juni–juli "
            f"efter sommarregn, och trattkantarell samt frostvaxing kan plockas ända in i november–december."
        )
    else:
        season_txt = (
            f"I {full_name} ({zone_lbl.lower()}) startar kantarell och tidiga soppar normalt i juli, följt av karljohan i augusti "
            f"och en lång höstsäsong för trattkantarell och blek taggsvamp från september in i november."
        )

    faqs = [
        (
            f"Vilka svampar är vanligast {prep} {short}?",
            f"I {full_name} trivs totalt {len(matched)} av de {sp_count} arterna i Svampradar – bland annat kantarell, trattkantarell, karljohan, blek taggsvamp, brunsopp och sandsopp. {soil_txt}",
        ),
        (
            f"När är bästa svampsäsongen i {full_name}?",
            f"{season_txt} Exakt topp styrs av graddagar (GDD) och SMHI-nederbörden de senaste 14–28 dygnen.",
        ),
        (
            f"Hur ser jag var svampen växer {prep} {short} på kartan?",
            f"I Svampradar för iPhone filtreras skogarna i {full_name} i 10-metersupplösning med SLU Skogskarta, NMD, SGU och SMHI. 5 gratisarter ingår alltid utan konto.",
        ),
    ]
    faq_html = "".join(
        f'<details class="faq"><summary>{esc(q)}</summary><p>{esc(a)}</p></details>'
        for q, a in faqs
    )

    county_js = f"""
<script>
(function(){{
  const slug = {json.dumps(c["slug"])};
  const scoreEl = document.getElementById('countyLiveScore');
  const sumEl = document.getElementById('countyLiveSummary');
  if (!scoreEl || !sumEl) return;
  fetch('https://api.naturradar.se/api/v1/county-forecast?county=' + encodeURIComponent(slug))
    .then(r => r.ok ? r.json() : null)
    .then(d => {{
      if (d && typeof d.score === 'number') {{
        scoreEl.textContent = Math.round(d.score) + ' / 100';
        sumEl.textContent = d.summary || ('SMHI-nederbörd senaste 14 dygnen: ' + (d.rain14Mm ?? '–') + ' mm · temperatur och säsong vägs samman.');
      }} else {{
        scoreEl.textContent = 'Säsongsmodell aktiv';
      }}
    }})
    .catch(() => {{ scoreEl.textContent = 'Säsongsmodell aktiv'; }});
}})();
</script>"""

    _c_bg = (
        "/assets/habitats/hab-adellov.jpg"
        if c["slug"] in ("skane", "blekinge", "halland", "gotland", "kalmar", "kronoberg", "vastra-gotaland")
        else "/assets/habitats/hab-tallhed.jpg"
        if c["slug"] in ("norrbotten", "vasterbotten", "jamtland", "dalarna")
        else "/assets/habitats/hab-gran.jpg"
        if c["slug"] in ("vasternorrland", "gavleborg", "varmland", "jonkoping")
        else "/assets/habitats/hab-bjork-bland.jpg"
    )
    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('{_c_bg}')">
  <div class="wrap" style="max-width:1040px;">
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:20px 32px;margin-bottom:22px;">
      <div style="flex:1 1 520px;min-width:0;">
        <div class="crumb"><a href="/">Naturradar</a> / <a href="/lan/">Län</a> / {esc(full_name)}</div>
        <span class="card-kicker">{esc(zone_lbl)} · {len(matched)} kartlagda arter</span>
        <h1 style="margin:8px 0 12px;">Svamp {prep} {esc(short)} – hitta rätt skog och säsong i {esc(full_name)}</h1>
        <p style="color:var(--muted);max-width:740px;line-height:1.6;margin:0;">{esc(season_txt)} {esc(soil_txt)}</p>
      </div>
      <div style="flex:0 0 auto;display:flex;align-items:center;justify-content:center;margin-left:auto;">
        <img src="/assets/counties/{c["slug"]}.png?v=3" alt="Karta över {esc(full_name)} i Sverige" style="height:290px;width:auto;display:block;filter:drop-shadow(0 8px 22px rgba(0,0,0,0.55));">
      </div>
    </div>

    <div class="card" style="margin-bottom:22px;border-left:3px solid var(--accent-warm,#e6b85c);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px;">
      <div style="max-width:640px;">
        <span class="card-kicker" style="margin-bottom:6px;">SMHI-svampindex · {esc(full_name)}</span>
        <h2 style="margin:0 0 6px;font-size:1.25rem;">Aktuellt väder- och säsongsläge: <span id="countyLiveScore">Hämtar SMHI…</span></h2>
        <p id="countyLiveSummary" style="margin:0;color:var(--muted);font-size:0.94rem;">Väntar på färsk nederbörds- och temperaturdata för {esc(full_name)}. I Habitat-läge kan du alltid utforska lämpliga skogar året runt.</p>
      </div>
      <a class="btn btn-primary" href="/r/appstore?src=lan-{c["slug"]}">Öppna karta för {esc(short)}</a>
    </div>

    <div style="margin-bottom:26px;">
      <h2>Utvalda svamparter i {esc(full_name)} ({len(matched)} arter totalt)</h2>
      <p style="color:var(--muted);margin:0 0 14px;font-size:0.94rem;">Klicka på en art för att se värdträd, marktyp, graddagsfönster (GDD) och förväxlingskontroll.</p>
      <div class="species-grid">{featured_html}</div>
      <p style="margin:14px 0 0;"><a class="btn btn-secondary" href="/svamp/arter/">Visa alla {sp_count} svamparter →</a></p>
    </div>

    <div class="card" style="margin-bottom:18px;">
      <h2>Vanliga frågor om svamp {prep} {esc(short)}</h2>
      <div class="faq-list">{faq_html}</div>
    </div>

    <div class="card">
      <span class="link-pills-label">Fler län i Sverige</span><div class="link-pills">{other_links}</div>
    </div>
  </div>
</section>
{county_js}"""

    canonical = f"{DOMAIN}/lan/{c['slug']}/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": f"Svamp {prep} {short} – säsong, skogstyp och SMHI-prognos för {full_name}",
            "description": f"Guide till svampplockning i {full_name}: {len(matched)} arter, säsongsstart, kalkmark och live-prognos från SMHI.",
            "dateModified": today_iso,
            "inLanguage": "sv-SE",
            "mainEntityOfPage": canonical,
            "about": {"@type": "AdministrativeArea", "name": full_name},
        },
        {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": q,
                    "acceptedAnswer": {"@type": "Answer", "text": a},
                }
                for q, a in faqs
            ],
        },
    ]
    return layout_html(
        title=f"Svamp {prep} {short} – säsong, arter &amp; SMHI-prognos | Naturradar",
        desc=f"Hitta svamp i {full_name}. Se vilka av {sp_count} svenska svamparter som trivs {prep} {short}, normal säsongsstart, kalkmark och aktuell SMHI-prognos.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )

def build_glossary_page(today_iso: str, media, sp_count: int):
    cat_nav = "".join(
        f'<a class="link-pill" href="#{c["id"]}">{c["title"]}</a>' for c in GLOSSARY_CATEGORIES
    )
    sections_html = []
    defined_terms_ld = []

    for cat in GLOSSARY_CATEGORIES:
        cards = []
        for item in cat["terms"]:
            term_url = f"{DOMAIN}/ordlista/#{item['slug']}"
            cards.append(
                f'<div id="{item["slug"]}" style="padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.08);">'
                f'<dt style="font-weight:700;font-size:1.04rem;margin-bottom:4px;">{esc(item["term"])}</dt>'
                f'<dd style="margin:0;color:var(--muted);line-height:1.6;">{esc(item["def"])}</dd>'
                f'</div>'
            )
            defined_terms_ld.append(
                {
                    "@type": "DefinedTerm",
                    "name": item["term"],
                    "description": item["def"],
                    "url": term_url,
                    "inDefinedTermSet": f"{DOMAIN}/ordlista/",
                }
            )
        sections_html.append(
            f'<section id="{cat["id"]}" class="card" style="margin-bottom:18px;">'
            f'<h2 style="margin-top:0;">{cat["title"]}</h2>'
            f'<p style="color:var(--muted);margin:0 0 8px;font-size:0.94rem;">{esc(cat["intro"])}</p>'
            f'<dl style="margin:0;">{"".join(cards)}</dl>'
            f'</section>'
        )

    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-geodata.jpg')">
  <div class="wrap" style="max-width:860px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Ordlista</div>
    <span class="card-kicker">Begreppsförklaring · Ekologi, fält &amp; data</span>
    <h1 style="margin:8px 0 10px;">Svampordlista – begrepp inom ekologi, artbestämning och väderdata</h1>
    <p style="color:var(--muted);line-height:1.6;margin:0 0 16px;">Tydliga definitioner av termerna som används på Naturradar och i Svampradar – från mykorrhiza och graddagar (GDD) till porer, lameller och strumpa.</p>
    <div style="margin:0 0 22px;"><span class="link-pills-label">Hoppa till kategori</span><div class="link-pills">{cat_nav}</div></div>
    {"".join(sections_html)}
    <div class="card" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">
      <p style="margin:0;font-size:0.94rem;"><strong>Fördjupa dig:</strong> <a href="/guider/">Läs våra guider</a> · <a href="/svamp/arter/">Alla {sp_count} svamparter</a> · <a href="/metod/">Metod &amp; källor</a></p>
      <a class="btn btn-primary" href="/r/appstore?src=ordlista">Öppna Svampradar</a>
    </div>
  </div>
</section>"""

    canonical = f"{DOMAIN}/ordlista/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "DefinedTermSet",
            "@id": canonical,
            "name": "Svampordlista – Naturradar & Svampradar",
            "description": "Definitioner av app-, ekologi- och arttermer inom svensk svampkunskap och geodatabaserad svampprognos.",
            "url": canonical,
            "inLanguage": "sv-SE",
            "hasDefinedTerm": defined_terms_ld,
        }
    ]
    return layout_html(
        title="Svampordlista – mykorrhiza, GDD, lameller &amp; biotoptermer | Naturradar",
        desc="Ordlista med tydliga definitioner av mykorrhiza, saprotrof, graddagar (GDD), Habitat-läge, lameller, porer och andra viktiga svamptermer.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )


def _render_ai_prompts_html(sp_count: int = 55) -> str:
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
          <div class="family-card-head">
            <img class="family-card-logo" src="{a['logo']}" width="76" height="76" loading="lazy" alt="{esc(a['tab'])} logotyp">
            <span class="card-kicker" style="margin:0;background:{a['accent_soft']};color:{a['accent']};">Kommer snart</span>
          </div>
          <h3>{esc(a['name'])}</h3>
          <p>{esc(a['desc'])}</p>
        </a>"""
        for a in FAMILY_APPS if a["status"] == "soon"
    )
    return prompts_html

def _render_calendar_embed_code() -> str:
    embed_code = f'<iframe src="{DOMAIN}/widget/sasong.html" width="100%" height="230" style="border:0;border-radius:16px;overflow:hidden;" loading="lazy" title="Svampsäsongen i Sverige – Svampradar"></iframe>'
    return embed_code

COPY_BTN_JS = """<script>(function(){document.querySelectorAll('[data-copy]').forEach(btn=>{btn.addEventListener('click',()=>{navigator.clipboard.writeText(btn.dataset.copy).then(()=>{const b=btn.querySelector('.copy-badge')||btn;const prev=b.textContent;b.textContent='Kopierad!';setTimeout(()=>{b.textContent=prev;},1600);});});});})();</script>"""

def build_guides_hub_page(today_iso: str, media, sp_count: int):
    def _guide_points(g):
        pts = "".join(
            f'<li style="margin:0 0 4px;">{esc(re.sub(r"^\d+\.\s*", "", sec_title))}</li>'
            for sec_title, _ in g["sections"]
        )
        return f'<ul style="margin:12px 0 0;padding-left:18px;color:var(--muted);font-size:0.88rem;line-height:1.5;">{pts}</ul>'

    cards_html = "".join(
        f'<article class="card" style="display:flex;flex-direction:column;justify-content:space-between;gap:14px;">'
        f'<div>'
        f'<span class="card-kicker">{esc(g["kicker"])} · {esc(g["readTime"])}</span>'
        f'<h2 style="margin:8px 0 8px;font-size:1.3rem;"><a href="/guider/{g["slug"]}/" style="color:inherit;text-decoration:none;">{esc(g["title"])}</a></h2>'
        f'<p style="margin:0;color:var(--muted);line-height:1.55;">{esc(g["cardDesc"])}</p>'
        f'<p style="margin:12px 0 4px;font-size:0.78rem;text-transform:uppercase;letter-spacing:0.06em;color:var(--accent-hi,#F3C46B);font-weight:700;">Det här går guiden igenom ({len(g["sections"])} avsnitt · {len(g["faqs"])} frågor)</p>'
        f'{_guide_points(g)}'
        f'</div>'
        f'<div><a class="btn btn-secondary" href="/guider/{g["slug"]}/">Läs hela guiden →</a></div>'
        f'</article>'
        for g in GUIDES_DATA
    )
    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-features.jpg')">
  <div class="wrap" style="max-width:960px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/svamp/">Svampradar</a> / Guider</div>
    <span class="card-kicker">Kunskapsbank · Ekologi &amp; fältmetod</span>
    <h1 style="margin:8px 0 12px;">Guider om svamp, ekologi och fältmetod</h1>
    <p style="color:var(--muted);max-width:720px;line-height:1.6;margin:0 0 28px;">Praktiska genomgångar av hur svampens mycel fungerar, hur du kombinerar värdträd, marktyp och väder för att hitta specifika arter, samt vilka regler som gäller i svensk skog.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:18px;margin-bottom:28px;">
      {cards_html}
    </div>
    <div class="card" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px;">
      <div>
        <h2 style="margin:0 0 6px;font-size:1.15rem;">Utforska alla {sp_count} svenska svamparter</h2>
        <p style="margin:0;color:var(--muted);font-size:0.94rem;">Se värdträd, marktyp, länsförekomst, GDD-fönster och förväxlingskontroll för varje enskild art.</p>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <a class="btn btn-primary" href="/svamp/arter/">Alla {sp_count} arter →</a>
        <a class="btn btn-secondary" href="/metod/">Metod &amp; geodata</a>
      </div>
    </div>
    <div class="card" style="margin-top:18px;">
      <span class="card-kicker">Fördjupning &amp; verktyg i fält</span>
      <h2 style="margin:6px 0 8px;font-size:1.15rem;">Använd guiderna tillsammans med våra fältresurser</h2>
      <p style="margin:0 0 14px;color:var(--muted);line-height:1.6;">Kombinera ekologikunskapen med regionala länsguider, förväxlingspar för säker artbestämning, begreppsförklaringar för graddagar (GDD) och mykorrhiza samt en utskriftsvänlig säsongsöversikt för hela året.</p>
      <div class="link-pills">
        <a class="link-pill" href="/lan/">Svamp per län (21 län)</a>
        <a class="link-pill" href="/forvaxling/">Förväxlingspar (8 par)</a>
        <a class="link-pill" href="/ordlista/">Svampordlista (GDD, mykorrhiza m.m.)</a>
        <a class="link-pill" href="/sasongskalender/">Utskriftsvänlig säsongskalender</a>
        <a class="link-pill" href="/faq/">Vanliga frågor (FAQ)</a>
      </div>
    </div>
  </div>
</section>"""
    canonical = f"{DOMAIN}/guider/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            "name": "Guider om svamp, ekologi och fältmetod – Naturradar",
            "description": "Praktiska guider om hur svamp växer, hur du hittar specifika arter utifrån värdträd och väder samt allemansrätten i svampskogen.",
            "url": canonical,
            "inLanguage": "sv-SE",
        }
    ]
    return layout_html(
        title="Guider om svamp, ekologi & fältmetod | Naturradar",
        desc="Lär dig hur svamp växer, hur du hittar specifika arter med värdträd och GDD samt vad allemansrätten säger vid svampplockning.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )


def build_guide_article_page(g: dict, today_iso: str, media, sp_count: int):
    sections_html = "".join(
        f'<div><h2>{esc(sec_title)}</h2>{sec_body}</div>'
        for sec_title, sec_body in g["sections"]
    )
    faq_html = "".join(
        f'<details class="faq"><summary>{esc(q)}</summary><p>{esc(a)}</p></details>'
        for q, a in g["faqs"]
    )
    other_links = "".join(
        f'<a class="link-pill" href="/guider/{o["slug"]}/">{esc(o["cardTitle"])}</a>'
        for o in GUIDES_DATA
        if o["slug"] != g["slug"]
    )
    body = f"""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-hero.jpg')">
  <div class="wrap" style="max-width:860px;">
    <div class="crumb"><a href="/">Naturradar</a> / <a href="/guider/">Guider</a> / {esc(g["cardTitle"])}</div>
    <span class="card-kicker">{esc(g["kicker"])} · {esc(g["readTime"])}</span>
    <h1 style="margin:8px 0 8px;">{esc(g["title"])}</h1>
    <p style="color:var(--muted);margin:0 0 22px;">Uppdaterad: {today_iso}</p>
    <div class="card" style="display:grid;gap:22px;margin-bottom:18px;">
      {sections_html}
    </div>
    <div class="card" style="margin-bottom:18px;">
      <h2>Vanliga frågor</h2>
      <div class="faq-list">{faq_html}</div>
    </div>
    <div class="card" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">
      <div><span class="link-pills-label">Fler guider</span><div class="link-pills">{other_links}<a class="link-pill" href="/svamp/arter/">Alla {sp_count} arter →</a></div></div>
      <a class="btn btn-primary" href="/r/appstore?src=guide-{g["slug"]}">Öppna Svampradar</a>
    </div>
  </div>
</section>"""
    canonical = f"{DOMAIN}/guider/{g['slug']}/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": g["title"],
            "description": g["desc"],
            "dateModified": today_iso,
            "inLanguage": "sv-SE",
            "mainEntityOfPage": canonical,
            "publisher": {"@type": "Organization", "name": "Naturradar", "url": DOMAIN},
        },
        {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": q,
                    "acceptedAnswer": {"@type": "Answer", "text": a},
                }
                for q, a in g["faqs"]
            ],
        },
    ]
    return layout_html(
        title=f"{g['title']} | Naturradar",
        desc=g["desc"],
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )

def build_metod_page(today_iso: str, media, sp_count: int):
    body = f"""
<section class="sec">
  <div class="wrap" style="max-width:860px;">
    <div class="crumb"><a href="/">Naturradar</a> / Metod &amp; källor</div>
    <h1>Metod &amp; källor – så räknar Svampradar ut var svampen växer</h1>
    <p style="color:var(--muted);">Senast uppdaterad: {today_iso}</p>
    <div class="card" style="display:grid;gap:22px;">
      <div>
        <h2>1. Öppna svenska myndighetsdata i 10-metersupplösning</h2>
        <p>Svampradar bygger inte på crowdsourcade plockplatser eller gissningar, utan på öppna nationella geodata som täcker hela Sverige i ett 10×10-metersrutnät. Varje art har en egen biotopmodell som väger samman skogstyp, markfuktighet, jordart och väder:</p>
        <ul style="margin:10px 0 0 18px;display:grid;gap:6px;">
          <li><strong>SLU Skogskarta:</strong> Trädslagsfördelning (gran, tall, björk, bok, ek m.fl.), virkesvolym och skogsålder.</li>
          <li><strong>Naturvårdsverket (NMD – Nationella Marktäckedata):</strong> Skiljer skog, myr, hed och öppen mark och filtrerar automatiskt bort tätort, vägar, åkermark och vatten.</li>
          <li><strong>Skogsstyrelsen:</strong> Markfuktighetskartan och avverkningsdata så att färska kalhyggen automatiskt räknas bort.</li>
          <li><strong>SGU (Sveriges geologiska undersökning):</strong> Jordarter och kalkhalt – avgörande för kalkkrävande arter som svart trumpetsvamp, blodriska och goliatmusseron.</li>
          <li><strong>SMHI:</strong> Löpande nederbördshistorik (14, 28 och 42 dygn), dygnsmedeltemperatur och graddagar (GDD) för växtsäsongen.</li>
          <li><strong>SLU Artportalen:</strong> Öppna fyndobservationer används för att kalibrera säsongsstart och regionala skillnader mellan södra Sverige och fjällnära skog.</li>
        </ul>
      </div>
      <div>
        <h2>2. Habitat-läge året runt vs. Säsongsläge</h2>
        <p>I <strong>Habitat-läge</strong> visar kartan var själva skogsbiotopen stämmer för vald art – perfekt för att utforska nya skogsområden redan på vintern eller våren. I <strong>Säsongsläge</strong> kombineras biotopen med SMHI:s senaste regn, marktemperatur och artens naturliga fruktsättningsfönster, så att kartan lyser upp när både mark och väder stämmer.</p>
      </div>
      <div>
        <h2>3. Integritet och inga delade svampställen</h2>
        <p>Dina egna sparade platser lagras privat på din enhet och i ditt personliga iCloud-konto. Svampradar kräver inget användarkonto, samlar inte in din GPS-position för spårning och delar aldrig dina svampställen med andra plockare.</p>
      </div>
      <div>
        <h2>4. Bildlicenser &amp; TASL-kreditering</h2>
        <p>Artfotografier och kartikoner som visas på webbplatsen redovisas med tydlig upphovsman, källa och licens (CC0, CC BY och CC BY-SA enligt TASL-standard) direkt på respektive artsida.</p>
      </div>
      <div>
        <h2>5. Fältförbehåll &amp; säkerhet</h2>
        <p>Kartor, biotopmodeller och artkort är ett planeringsstöd i fält och ersätter aldrig säker artbestämning på plats. Ät aldrig en svamp du inte med 100 % säkerhet kan identifiera. Vid misstänkt svampförgiftning, ring alltid 112 (Giftinformationscentralen).</p>
      </div>
    </div>
  </div>
</section>"""
    canonical = f"{DOMAIN}/metod/"
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": "Metod & källor – så fungerar Svampradars svampkarta",
            "description": "Så väger Svampradar samman öppna svenska geodata från SLU, NMD, SGU, Skogsstyrelsen och SMHI i 10-metersupplösning.",
            "dateModified": today_iso,
            "inLanguage": "sv-SE",
            "mainEntityOfPage": canonical,
            "publisher": {"@type": "Organization", "name": "Naturradar", "url": DOMAIN},
        },
        {
            "@context": "https://schema.org",
            "@type": "Dataset",
            "name": f"Naturradar & Svampradar – öppen svensk svampbiotopmodell ({sp_count} arter)",
            "description": "Kombinerad svensk geodatamodell baserad på SLU Skogskarta, Naturvårdsverkets NMD (10 m), SGU jordarter/kalkmark, Skogsstyrelsens avverkningar, SMHI väder/GDD och Artportalen.",
            "url": canonical,
            "inLanguage": "sv-SE",
            "creator": {"@type": "Organization", "name": "Naturradar", "url": DOMAIN},
        },
    ]
    return layout_html(
        title="Metod &amp; källor – så fungerar Svampradars svampkarta | Naturradar",
        desc="Så väger Svampradar samman öppna svenska geodata från SLU, NMD, SGU, Skogsstyrelsen och SMHI för att hitta rätt svampskog i 10-metersupplösning.",
        canonical=canonical,
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )

def build_jamforelse_page(today_iso: str, media, sp_count: int):
    body = f"""
<section class="sec">
  <div class="wrap" style="max-width:920px;">
    <div class="crumb"><a href="/">Naturradar</a> / Jämför svampappar</div>
    <h1>Jämför svampappar – prognos, integritet och funktioner</h1>
    <p style="color:var(--muted);">Senast uppdaterad: {today_iso}</p>
    <p>Olika svampappar löser olika problem i skogen. Här är en jämförelse med modellbaserade biotop- och väderkartor (Svampradar), crowdsourcade fyndkartor och rena AI-appar för artbestämning.</p>

    <div class="card" style="overflow-x:auto;margin:20px 0;">
      <table style="width:100%;border-collapse:collapse;font-size:0.95rem;text-align:left;">
        <thead>
          <tr style="border-bottom:2px solid var(--border, #d8d2c5);">
            <th style="padding:10px 12px;">Funktion</th>
            <th style="padding:10px 12px;">Svampradar</th>
            <th style="padding:10px 12px;">Crowdsourcade svampkartor</th>
            <th style="padding:10px 12px;">AI-artbestämningsappar</th>
          </tr>
        </thead>
        <tbody>
          <tr style="border-bottom:1px solid var(--border, #e6e0d4);">
            <td style="padding:10px 12px;"><strong>Grundprincip</strong></td>
            <td style="padding:10px 12px;">Förutsäger lämpliga växtmiljöer och säsong utifrån öppna svenska geodata och väder.</td>
            <td style="padding:10px 12px;">Visar platser som andra användare tidigare markerat.</td>
            <td style="padding:10px 12px;">Analyserar foto på en plockad svamp för att föreslå art.</td>
          </tr>
          <tr style="border-bottom:1px solid var(--border, #e6e0d4);">
            <td style="padding:10px 12px;"><strong>Integritet &amp; svampställen</strong></td>
            <td style="padding:10px 12px;">Inget konto krävs. Dina sparade svampställen lagras privat lokalt och delas aldrig.</td>
            <td style="padding:10px 12px;">Bygger på att användare delar koordinater; gamla ställen kan bli överplockade eller inaktuella.</td>
            <td style="padding:10px 12px;">Varierar; kräver ofta konto eller molnuppladdning av bilder.</td>
          </tr>
          <tr style="border-bottom:1px solid var(--border, #e6e0d4);">
            <td style="padding:10px 12px;"><strong>Hitta nya skogsområden</strong></td>
            <td style="padding:10px 12px;">Ja – täcker hela Sverige för {sp_count} arter.</td>
            <td style="padding:10px 12px;">Beroende av var andra användare råkat rapportera.</td>
            <td style="padding:10px 12px;">Nej – hjälper först när du redan hittat svampen.</td>
          </tr>
          <tr style="border-bottom:1px solid var(--border, #e6e0d4);">
            <td style="padding:10px 12px;"><strong>Offline i skogen</strong></td>
            <td style="padding:10px 12px;">Ja – offlinekarta som fungerar i flygplansläge (5×5 km) med Årskort Pro.</td>
            <td style="padding:10px 12px;">Ofta begränsat utan mobilmottagning.</td>
            <td style="padding:10px 12px;">Kräver oftast uppkoppling för bildanalys.</td>
          </tr>
          <tr style="border-bottom:1px solid var(--border, #e6e0d4);">
            <td style="padding:10px 12px;"><strong>Apple Watch</strong></td>
            <td style="padding:10px 12px;">Ja – ingår gratis med fläckvarning och riktningspil.</td>
            <td style="padding:10px 12px;">Sällan.</td>
            <td style="padding:10px 12px;">Nej.</td>
          </tr>
          <tr>
            <td style="padding:10px 12px;"><strong>Prismodell</strong></td>
            <td style="padding:10px 12px;">5 gratisarter ingår alltid. Engångsköp utan automatiskt abonnemang.</td>
            <td style="padding:10px 12px;">Vanligtvis löpande prenumeration eller annonser.</td>
            <td style="padding:10px 12px;">Vanligtvis månads- eller årsprenumeration.</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="card" style="display:grid;gap:14px;">
      <div>
        <h2>Vad Svampradar inte gör</h2>
        <p>Svampradar är ingen kamera-AI för artbestämning och visar inte andra personers hemliga svampställen. Kartan hjälper dig att välja rätt skog och rätt tidpunkt – själva artbestämningen gör du alltid med egna ögon och säkra kännetecken.</p>
      </div>
      <div>
        <h2>När passar vad bäst?</h2>
        <p>Vill du planera nya turer i svenska skogar utan att dela dina egna fyndplatser är en modellbaserad prognoskarta som <a href="/svamp/">Svampradar</a> gjord för det. Vill du ha ett komplement för att slå upp kännetecken och förväxlingsarter hittar du alla <a href="/svamp/arter/">{sp_count} svenska svamparter</a> direkt på webbplatsen.</p>
        <p style="margin-top:12px;"><a class="btn btn-primary" href="/r/appstore?src=jamforelse">Ladda ner Svampradar på App Store</a></p>
      </div>
    </div>

    <div class="card" style="display:grid;gap:14px;margin-top:20px;">
      <h2>Vanliga frågor om svampappar</h2>
      <div>
        <h3>Vad är skillnaden mellan en modellbaserad svampkarta och en crowdsourcad karta?</h3>
        <p>En crowdsourcad karta visar platser som andra användare tidigare har markerat, vilket kan bli inaktuellt eller överplockat. En modellbaserad karta som Svampradar visar i stället var rätt skogstyp, markförhållanden och väder sammanfaller – så att du kan hitta helt nya områden i hela Sverige.</p>
      </div>
      <div>
        <h3>Kan Svampradar avslöja mina eller andras hemliga svampställen?</h3>
        <p>Nej. Svampradar kräver inget konto och samlar inte in några publika fyndplatser. Dina egna sparade svampställen lagras privat på din enhet (och i ditt eget iCloud-konto om du väljer det) och delas aldrig med andra användare.</p>
      </div>
      <div>
        <h3>Ersätter en AI-app för artbestämning en prognoskarta – eller tvärtom?</h3>
        <p>De löser olika steg. En prognoskarta hjälper dig att välja rätt skog och rätt tidpunkt innan du går ut, medan en AI-app försöker gissa arten utifrån ett foto på en svamp du redan hittat. Oavsett verktyg ska du aldrig äta en svamp du inte med 100 % säkerhet kan identifiera själv.</p>
      </div>
      <div>
        <h3>Fungerar Svampradar offline i skogen och med Apple Watch?</h3>
        <p>Ja. Med Årskort Pro kan du spara en offlinekarta som fungerar i flygplansläge (5×5 km) direkt på din iPhone. Apple Watch-appen med fläckvarning och riktningspil ingår alltid gratis.</p>
      </div>
    </div>
  </div>
</section>"""
    faq_items = [
        (
            "Vad är skillnaden mellan en modellbaserad svampkarta och en crowdsourcad karta?",
            "En crowdsourcad karta visar platser som andra användare tidigare har markerat, vilket kan bli inaktuellt eller överplockat. En modellbaserad karta som Svampradar visar i stället var rätt skogstyp, markförhållanden och väder sammanfaller – så att du kan hitta helt nya områden i hela Sverige.",
        ),
        (
            "Kan Svampradar avslöja mina eller andras hemliga svampställen?",
            "Nej. Svampradar kräver inget konto och samlar inte in några publika fyndplatser. Dina egna sparade svampställen lagras privat på din enhet (och i ditt eget iCloud-konto om du väljer det) och delas aldrig med andra användare.",
        ),
        (
            "Ersätter en AI-app för artbestämning en prognoskarta – eller tvärtom?",
            "De löser olika steg. En prognoskarta hjälper dig att välja rätt skog och rätt tidpunkt innan du går ut, medan en AI-app försöker gissa arten utifrån ett foto på en svamp du redan hittat. Oavsett verktyg ska du aldrig äta en svamp du inte med 100 % säkerhet kan identifiera själv.",
        ),
        (
            "Fungerar Svampradar offline i skogen och med Apple Watch?",
            "Ja. Med Årskort Pro kan du spara en offlinekarta som fungerar i flygplansläge (5×5 km) direkt på din iPhone. Apple Watch-appen med fläckvarning och riktningspil ingår alltid gratis.",
        ),
    ]
    json_ld = [
        {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": q,
                    "acceptedAnswer": {"@type": "Answer", "text": a},
                }
                for q, a in faq_items
            ],
        }
    ]
    return layout_html(
        title="Jämför svampappar – Svampradar vs crowdsourcing & AI | Naturradar",
        desc="Jämförelse med crowdsourcade svampkartor och AI-artbestämningsappar: prognos, integritet, offlinekarta, Apple Watch och prismodell.",
        canonical=f"{DOMAIN}/jamforelse/",
        active_slug="svamp",
        body=body,
        today_iso=today_iso,
        media=media,
        sp_count=sp_count,
        json_ld=json_ld,
    )


def build_widget_html(today_iso: str, sp_count: int) -> str:
    return f"""<!DOCTYPE html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Svampradar Säsongskalender</title>
<style>
  * {{ box-sizing: border-box; }}
  html, body {{
    margin: 0;
    padding: 0;
    background: transparent;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #F6F3EA;
  }}
  .nr-w {{
    position: relative;
    overflow: hidden;
    border-radius: 16px;
    padding: 16px 18px;
    min-height: 214px;
    background-color: #0b1610;
    background-image:
      linear-gradient(125deg, rgba(8, 17, 12, 0.88) 0%, rgba(11, 24, 17, 0.72) 55%, rgba(8, 17, 12, 0.56) 100%),
      url("/assets/bg/bg-hero.jpg");
    background-size: cover;
    background-position: center;
    border: 1px solid rgba(230, 184, 92, 0.34);
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.32);
    transition: border-color 0.7s ease, box-shadow 0.7s ease;
  }}
  .nr-top {{
    position: relative;
    z-index: 1;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;
  }}
  .nr-brand {{
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 800;
    font-size: 0.88rem;
    letter-spacing: 0.01em;
    color: #F7F3E8;
  }}
  .nr-dot {{
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #52B788;
    box-shadow: 0 0 8px rgba(82, 183, 136, 0.75);
  }}
  .nr-month {{
    background: linear-gradient(135deg, #F0C86E, #C8922A);
    color: #102016;
    font-weight: 800;
    font-size: 0.76rem;
    padding: 4px 11px;
    border-radius: 999px;
    border: 1px solid rgba(255, 236, 184, 0.45);
    transition: box-shadow 0.7s ease, filter 0.7s ease;
  }}
  .nr-h {{
    position: relative;
    z-index: 1;
    margin: 0 0 12px;
    font-size: 1.14rem;
    font-weight: 800;
    letter-spacing: -0.015em;
    color: #FAF7F0;
    text-shadow: 0 2px 10px rgba(0, 0, 0, 0.55);
  }}
  .nr-chips {{
    position: relative;
    z-index: 1;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }}
  .nr-chip {{
    display: inline-flex;
    align-items: center;
    gap: 7px;
    background: rgba(10, 20, 14, 0.66);
    backdrop-filter: blur(6px);
    border: none;
    border-radius: 999px;
    padding: 6px 12px 6px 8px;
    font-size: 0.81rem;
    font-weight: 600;
    color: #F6F4EC;
    text-decoration: none;
    transition: background 0.16s ease, transform 0.16s ease;
  }}
  .nr-chip:hover {{
    background: rgba(20, 38, 27, 0.86);
    transform: translateY(-1px);
  }}
  .nr-chip img {{
    width: 20px;
    height: 20px;
    object-fit: contain;
    flex-shrink: 0;
  }}
  .nr-foot {{
    position: relative;
    z-index: 1;
    margin-top: 13px;
    padding-top: 9px;
    border-top: 1px solid rgba(255, 255, 255, 0.12);
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 0.75rem;
    color: rgba(235, 242, 236, 0.72);
  }}
  .nr-foot a {{
    color: #F2CB72;
    font-weight: 700;
    text-decoration: none;
  }}
  .nr-foot a:hover {{ text-decoration: underline; }}
</style>
</head>
<body>
  <div class="nr-w" id="wCard">
    <div class="nr-top">
      <span class="nr-brand"><span class="nr-dot"></span>Svampradar · Säsong just nu</span>
      <span class="nr-month" id="wMonth"></span>
    </div>
    <p class="nr-h" id="wHead">Laddar säsong…</p>
    <div class="nr-chips" id="wChips"></div>
    <div class="nr-foot">
      <span>Uppdaterad {today_iso}</span>
      <a href="https://naturradar.se/svamp/" target="_blank" rel="noopener">Se hela kartan på naturradar.se →</a>
    </div>
  </div>
<script>
const COUNT_WORDS = {{
  0: "Inga", 1: "En", 2: "Två", 3: "Tre", 4: "Fyra", 5: "Fem",
  6: "Sex", 7: "Sju", 8: "Åtta", 9: "Nio", 10: "Tio", 11: "Elva", 12: "Tolv"
}};
(async () => {{
  const mIdx = new Date().getMonth();
  const mNum = mIdx + 1;
  const mNames = ["Januari","Februari","Mars","April","Maj","Juni","Juli","Augusti","September","Oktober","November","December"];
  const mCap = mNames[mIdx];
  document.getElementById("wMonth").textContent = mCap;
  try {{
    const res = await fetch("/data/species.json", {{cache: "no-store"}});
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data.species || []);
    const active = list.filter(sp => {{
      const s = sp.seasonStart || 8, e = sp.seasonEnd || 10;
      return s <= e ? (mNum >= s && mNum <= e) : (mNum >= s || mNum <= e);
    }});
    const countLabel = COUNT_WORDS[active.length] || String(active.length);
    document.getElementById("wHead").textContent = `${{countLabel}} svenska svamparter i säsong i ${{mCap}}`;
    document.getElementById("wChips").innerHTML = active.slice(0, 7).map(sp => {{
      const icon = sp.iconUrl ? `<img src="${{sp.iconUrl}}" alt="">` : "🍄";
      return `<a class="nr-chip" href="https://naturradar.se/svamp/${{sp.urlSlug || sp.id}}/" target="_blank" rel="noopener">${{icon}}<span>${{sp.title}}</span></a>`;
    }}).join("");
  }} catch (e) {{
    document.getElementById("wHead").textContent = `Svenska svamparter i säsong i ${{mCap}}`;
  }}
  // Mycket diskret glimning på själva guldramen var ~14s
  const card = document.getElementById("wCard");
  const monthBadge = document.getElementById("wMonth");
  if (card && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {{
    setInterval(() => {{
      if (document.hidden) return;
      card.style.borderColor = "rgba(255, 224, 148, 0.72)";
      card.style.boxShadow = "0 0 18px rgba(230, 184, 92, 0.24), 0 10px 26px rgba(0,0,0,0.34)";
      if (monthBadge) monthBadge.style.boxShadow = "0 0 14px rgba(242, 203, 114, 0.55)";
      setTimeout(() => {{
        card.style.borderColor = "rgba(230, 184, 92, 0.34)";
        card.style.boxShadow = "0 10px 26px rgba(0, 0, 0, 0.32)";
        if (monthBadge) monthBadge.style.boxShadow = "none";
      }}, 950);
    }}, 14000);
  }}
}})();
</script>
</body>
</html>"""



def main():
    today_iso = datetime.date.today().isoformat()
    species_list = parse_catalog(CATALOG_PATH)
    sp_count = len(species_list)

    if os.path.exists(DIST_DIR):
        shutil.rmtree(DIST_DIR)
    os.makedirs(DIST_DIR, exist_ok=True)

    media = build_media_assets(species_list)
    _badges_src = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "badges")
    if os.path.isdir(_badges_src):
        shutil.copytree(_badges_src, os.path.join(DIST_DIR, "assets", "badges"), dirs_exist_ok=True)
    media["photos"] = build_cc_photos(species_list)
    for sp in species_list:
        sp["iconUrl"] = media["icons"].get(sp["id"], "")

    packs = parse_packs_from_habitat(species_list)
    parse_ecology_from_habitat(species_list)
    write_file("data/baskets.json", json.dumps(packs, ensure_ascii=False, indent=2))
    write_file("data/species.json", json.dumps(species_list, ensure_ascii=False, indent=2))
    write_file("index.html", build_svamp_landing(species_list, today_iso, f"{DOMAIN}/", media, packs=packs))
    write_file("svamp/index.html", build_svamp_landing(species_list, today_iso, f"{DOMAIN}/svamp/", media, packs=packs))
    write_file("svamp/arter/index.html", build_species_directory(species_list, today_iso, media))
    write_file("svamp/korgar/index.html", build_baskets_page(species_list, packs, today_iso, media))
    for sp in species_list:
        write_file(f"svamp/{sp['urlSlug']}/index.html", build_species_page(sp, species_list, today_iso, media))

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

    write_file("404.html", layout_html(
        today_iso=today_iso, media=media, sp_count=sp_count,
        title="Sidan hittades inte (404) – Naturradar",
        desc="Sidan du letade efter finns inte på Naturradar. Utforska alla 55 svenska svamparter eller svampkorgar per län.",
        canonical="https://naturradar.se/404.html",
        active_slug="svamp",
        body="""
<section class="sec sec-organic-bg" style="--sec-bg:url('/assets/bg/bg-features.jpg')">
  <div class="wrap" style="text-align:center;padding:64px 0 72px;">
    <span class="card-kicker">404 · SIDAN HITTADES INTE</span>
    <h1 style="margin:18px 0 12px;">Den här stigen tar slut här</h1>
    <p style="max-width:520px;margin:0 auto 28px;color:var(--muted);">Sidan du sökte finns inte eller har flyttats. Hoppa direkt till svampkartan, alla 55 arter eller månadens korgar.</p>
    <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap;">
      <a class="btn btn-primary" href="/">Till startsidan</a>
      <a class="btn btn-ghost" href="/svamp/korgar/">Svampkorgar per län →</a>
    </div>
  </div>
</section>
""",
    ))
    write_file("_redirects", f"""/r/appstore      {APP_STORE_URL if APP_LIVE else "/#app-status"} 302
/r/appstore/*    {APP_STORE_URL if APP_LIVE else "/#app-status"} 302
/r/support       /support/ 302
/r/privacy       /privacy/ 302
/svamp/stensopp      /svamp/karljohan/ 301
/svamp/stensopp/     /svamp/karljohan/ 301
/svamp/mandelkremla  /svamp/kantkremla/ 301
/svamp/mandelkremla/ /svamp/kantkremla/ 301
/svamp/gulsopp       /svamp/sammetssopp/ 301
/svamp/gulsopp/      /svamp/sammetssopp/ 301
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

/.well-known/api-catalog
  Content-Type: application/linkset+json

/
  Link: </.well-known/api-catalog>; rel="api-catalog"
""")

    write_file(".well-known/api-catalog", """{
  "linkset": [
    {
      "anchor": "https://api.naturradar.se/",
      "service-doc": [
        {
          "href": "https://naturradar.se/",
          "type": "text/html"
        }
      ],
      "status": [
        {
          "href": "https://api.naturradar.se/health",
          "type": "application/json"
        }
      ]
    }
  ]
}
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

Content-Signal: ai-train=no, search=yes, ai-input=yes

Sitemap: {DOMAIN}/sitemap.xml
""")

    pr = get_storekit_pricing()
    sp_lines = "\n".join(
        f"- [{species_display_title(sp)} ({sp['scientific']})]({DOMAIN}/svamp/{sp['urlSlug']}/) — {sp['seasonLabel']}, {sp['regionLabel']}, {sp['safetyLabel']}. {build_species_answer_text(sp)}"
        for sp in species_list
    )
    write_file("auth.md", """# auth.md – Naturradar

## Audience
AI agents and automated clients reading public species, season, habitat, and service information for Naturradar and Svampradar.

## Agent Registration & Login
External AI agents do not register accounts, sign in, or log in on behalf of users on `https://naturradar.se` or `https://api.naturradar.se`. Public endpoints and web pages are open for read access without agent registration or user login credentials.

## Supported Flow
- **Identity type:** `anonymous` (public read access, no agent account provisioning or login endpoint).
- **Credentials:** None required for public data. App purchases and user-specific iOS/watchOS features are handled directly on-device / via Apple App Store (StoreKit 2), not via AI agent login.
""")

    pass_llms_txt = (
        f"öppningserbjudande & Early Bird {pr['passEb']} kr t.o.m. 31 mars 2027 (resten av 2026 ingår på köpet), höjs automatiskt till ordinarie {pr['passReg']} kr fr.o.m. 1 april 2027 inför vårsäsongen"
        if pr["earlyBirdActive"]
        else f"ordinarie pris {pr['passReg']} kr för hela säsongen 2027"
    )
    write_file("llms.txt", f"""# Naturradar & Svampradar

> Svampradar är en svensk iOS-app från Naturradar som förutsäger var {sp_count} svenska svamparter växer, baserat på öppna nationella geodata från SLU Skogskarta, Naturvårdsverket (NMD), SGU, Skogsstyrelsen, SMHI, Artportalen, Lantmäteriet och OpenStreetMap.

## Snabbfakta
- **Plattform:** iOS (iPhone) + Apple Watch
- **Antal arter:** {sp_count} svenska svamparter (inkl. karljohan/stensopp, finluden stensopp och rödbrun stensopp; `/svamp/stensopp/` vidarebefordras med 301 till `/svamp/karljohan/`)
- **Innehållsram:** Artsidorna fokuserar strikt på kännetecken, växtmiljö, säsong (GDD) och förväxlingskontroll — inga recept eller matvärdesbetyg.
- **Prismodell (synkad mot StoreKit):** Gratis att ladda ner. 5 gratisarter ingår alltid (Blek taggsvamp, Brunsopp, Sandsopp, Frostvaxskivling, Stolt fjällskivling) samt Apple Watch-app med fläckvarning och riktningspil. Engångsköp: {pr['single']} kr (standardart), {pr['rarity']} kr (raritet: Goliatmusseron), {pr['basket']} kr ({pr['basketCount']} temakorgar/regionala paket), {pr['all']} kr (alla {sp_count} arter permanent). Årskort Pro 2027 (engångsköp utan automatisk förnyelse): {pass_llms_txt} (inkl. 5 Svenska Klassiker och 5×5 km offlinekarta som fungerar i flygplansläge). Inget månadsabonnemang.
- **Integritet:** Inget konto krävs. Privata svampställen delas aldrig.
- **Säkerhet:** Ät aldrig en svamp du inte med 100 % säkerhet kan identifiera. Vid misstänkt förgiftning ring 112 (Giftinformationscentralen).
- **Kontakt:** {SUPPORT_EMAIL}
- **Uppdaterad:** {today_iso}

## Metod & öppna geodata
- **Skog & trädslag:** SLU Skogskarta (trädslag, volym, skogsålder) och Skogsstyrelsen (utförda avverkningar)
- **Mark & berggrund:** Naturvårdsverkets Nationella Marktäckedata (NMD, 10 m) och SGU (jordarter och kalkmark)
- **Väder & säsong:** SMHI nederbörd, temperatur och artvisa graddagar (GDD) + Artportalen / SLU Artdatabanken

## Huvudsidor
- [Svampradar (Huvudsida)]({DOMAIN}/svamp/)
- [Alla {sp_count} svenska svamparter]({DOMAIN}/svamp/arter/)
- [Säsongskalender (utskriftsvänlig PDF/tabell för alla {sp_count} arter)]({DOMAIN}/sasongskalender/)
- [Förväxlingspar – skilj lika svampar åt]({DOMAIN}/forvaxling/)
- [Säsongskalender (embedbar widget)]({DOMAIN}/widget/sasong.html)
- [Ladda ner på App Store]({DOMAIN}/r/appstore)
- [Vanliga frågor (FAQ)]({DOMAIN}/faq/)
- [Support]({DOMAIN}/support/)
- [Jämför svampappar]({DOMAIN}/jamforelse/)
- [Svamp per län – alla 21 svenska län]({DOMAIN}/lan/)
- [Svampordlista (mykorrhiza, GDD, Habitat-läge & morfologi)]({DOMAIN}/ordlista/)
- [Guider om svamp, ekologi & fältmetod]({DOMAIN}/guider/)
- [Guide: Hur svamp växer (mykorrhiza, regn & GDD)]({DOMAIN}/guider/hur-svamp-vaxer/)
- [Guide: Så hittar du specifika arter]({DOMAIN}/guider/sa-hittar-du-specifika-arter/)
- [Guide: Allemansrätten & svampetikett]({DOMAIN}/guider/allemansratten-och-etikett/)
- [Metod & källor]({DOMAIN}/metod/)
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
        f"{DOMAIN}/svamp/korgar/",
        f"{DOMAIN}/bar/",
        f"{DOMAIN}/blommor/",
        f"{DOMAIN}/pollen/",
        f"{DOMAIN}/naturapoteket/",
        f"{DOMAIN}/jamforelse/",
        f"{DOMAIN}/lan/",
        *[f"{DOMAIN}/lan/{_c['slug']}/" for _c in SWEDISH_COUNTIES],
        f"{DOMAIN}/ordlista/",
        f"{DOMAIN}/guider/",
        f"{DOMAIN}/guider/hur-svamp-vaxer/",
        f"{DOMAIN}/guider/sa-hittar-du-specifika-arter/",
        f"{DOMAIN}/guider/allemansratten-och-etikett/",
        f"{DOMAIN}/metod/",
        f"{DOMAIN}/privacy/",
        f"{DOMAIN}/forvaxling/",
        *[f"{DOMAIN}/forvaxling/{_cp['slug']}/" for _cp in CONFUSION_PAIRS],
        f"{DOMAIN}/sasongskalender/",
        f"{DOMAIN}/faq/",
        f"{DOMAIN}/support/",
        f"{DOMAIN}/bjud-in/",
    ] + [f"{DOMAIN}/svamp/{sp['urlSlug']}/" for sp in species_list]

    sitemap_items = "\n".join(
        f"  <url><loc>{u}</loc><lastmod>{today_iso}</lastmod></url>" for u in urls
    )
    write_file("sitemap.xml", f"""<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
{sitemap_items}
</urlset>
""")

    write_file("jamforelse/index.html", build_jamforelse_page(today_iso, media, sp_count))
    write_file("forvaxling/index.html", build_confusion_hub_page(species_list, today_iso, media, sp_count))
    for _cp in CONFUSION_PAIRS:
        write_file(f"forvaxling/{_cp['slug']}/index.html", build_confusion_pair_page(_cp, species_list, today_iso, media, sp_count))
    write_file("sasongskalender/index.html", build_printable_calendar_page(species_list, today_iso, media, sp_count))
    write_file("faq/index.html", build_site_faq_page(today_iso, media, sp_count))
    write_file("metod/index.html", build_metod_page(today_iso, media, sp_count))
    write_file("lan/index.html", build_counties_hub_page(species_list, today_iso, media, sp_count))
    for _c in SWEDISH_COUNTIES:
        write_file(f"lan/{_c['slug']}/index.html", build_county_page(_c, species_list, today_iso, media, sp_count))
    write_file("ordlista/index.html", build_glossary_page(today_iso, media, sp_count))
    write_file("guider/index.html", build_guides_hub_page(today_iso, media, sp_count))
    for _g in GUIDES_DATA:
        write_file(f"guider/{_g['slug']}/index.html", build_guide_article_page(_g, today_iso, media, sp_count))

    # Mjuk ordlistekontroll (varnar vid avvikande stavning utan att stoppa bygget)
    _bad_spellings = ["mykorriza", "mykorrhisa", "saprofyt", "gradddagar"]
    for _r, _, _fs in os.walk(DIST_DIR):
        for _fn in _fs:
            if _fn.endswith(".html"):
                _fp = os.path.join(_r, _fn)
                _ht_lc = open(_fp, encoding="utf-8").read().lower()
                for _bs in _bad_spellings:
                    if _bs in _ht_lc:
                        print(f"VARNING (ordlista): avvikande stavning {_bs!r} i {os.path.relpath(_fp, DIST_DIR)}")

    seen_titles = {}
    for root_dir, _, files in os.walk(DIST_DIR):
        for fn in files:
            if not fn.endswith(".html"):
                continue
            fp = os.path.join(root_dir, fn)
            raw_html = open(fp, encoding="utf-8").read()
            m_title = re.search(r"<title>(.*?)</title>", raw_html, re.S)
            t_norm = re.sub(r"\s+", " ", m_title.group(1)).strip() if m_title else ""
            rel_p = os.path.relpath(fp, DIST_DIR)
            if not t_norm or t_norm in seen_titles:
                raise RuntimeError(f"Dubblett eller tom <title> upptäckt: {t_norm!r} i {rel_p} (tidigare: {seen_titles.get(t_norm)})")
            seen_titles[t_norm] = rel_p

    total_files = sum(len(fs) for _, _, fs in os.walk(DIST_DIR))
    print(f"OK v2! {sp_count} arter, {len(media['icons'])} WebP-ikoner, {len(media['backdrops'])} backdrops, {len(media['screens'])} skärmdumpar, totalt {total_files} filer.")
    print(f"IndexNow-nyckel: {INDEXNOW_KEY}")


if __name__ == "__main__":
    main()
