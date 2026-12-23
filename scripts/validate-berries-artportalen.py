#!/usr/bin/env python3
"""
Validerar Bärradars 17 GIS-bakade bärarter (r2 hotspots + overview) mot SLU Artportalen.
- Hämtar och cachar Artportalen-fynd via GBIF:s öppna API (collectionCode=Artportalen, country=SE)
  eller läser lokala CSV/JSON-filer i data/validation/berries/.
- Mäter träffgrad (500 m / 1500 m), ROC-AUC mot svenskt landbakgrundsnät,
  tröskelkurvor (minScore), latitud-/klimatzondrift, säsong/fenologi (Syd/Mellan/Nord)
  samt kors-art-balans över alla 17 arter.
"""

import argparse
import csv
import json
import math
import os
import random
import statistics
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

HOTSPOTS_ROOT = Path("/Volumes/APPAR2027/domains/berries/r3/hotspots")
OVERVIEW_ROOT = Path("/Volumes/APPAR2027/domains/berries/r3/overview")
VAL_DIR = Path("/Users/stefanh/Projects/mushroom/data/validation/berries")
REPORT_JSON = Path("/Users/stefanh/Projects/mushroom/data/validation/berries-artportalen-report.json")

# Alla 17 bärarter -> svenska namn, vetenskapliga namn för Artportalen/GBIF och zonklass
SPECIES_META = {
    "blabar":    {"sv": "Blåbär",    "zone": "matta", "sci": ["Vaccinium myrtillus"]},
    "lingon":    {"sv": "Lingon",    "zone": "matta", "sci": ["Vaccinium vitis-idaea"]},
    "hallon":    {"sv": "Hallon",    "zone": "bryn",  "sci": ["Rubus idaeus"]},
    "hjortron":  {"sv": "Hjortron",  "zone": "matta", "sci": ["Rubus chamaemorus"]},
    "smultron":  {"sv": "Smultron",  "zone": "bryn",  "sci": ["Fragaria vesca"]},
    "tranbar":   {"sv": "Tranbär",   "zone": "matta", "sci": ["Vaccinium oxycoccos", "Vaccinium microcarpum"]},
    "krakbar":   {"sv": "Kråkbär",   "zone": "matta", "sci": ["Empetrum nigrum"]},
    "nypon":     {"sv": "Nypon",     "zone": "snar",  "sci": ["Rosa canina", "Rosa dumalis", "Rosa rugosa"]},
    "bjornbar":  {"sv": "Björnbär",  "zone": "snar",  "sci": ["Rubus fruticosus", "Rubus plicatus", "Rubus nessensis"]},
    "blahallon": {"sv": "Blåhallon", "zone": "snar",  "sci": ["Rubus caesius"]},
    "akerbar":   {"sv": "Åkerbär",   "zone": "bryn",  "sci": ["Rubus arcticus"]},
    "havtorn":   {"sv": "Havtorn",   "zone": "snar",  "sci": ["Hippophae rhamnoides"]},
    "odon":      {"sv": "Odon",      "zone": "matta", "sci": ["Vaccinium uliginosum"]},
    "ronnbar":   {"sv": "Rönnbär",   "zone": "snar",  "sci": ["Sorbus aucuparia"]},
    "slanbar":   {"sv": "Slånbär",   "zone": "snar",  "sci": ["Prunus spinosa"]},
    "stenbar":   {"sv": "Stenbär",   "zone": "bryn",  "sci": ["Rubus saxatilis"]},
    "fladerbar": {"sv": "Fläderbär", "zone": "snar",  "sci": ["Sambucus nigra"]},
}

# --- Exakt WGS84 -> SWEREF 99 TM (EPSG:3006) ---
A_AXIS = 6378137.0
FLATTENING = 1.0 / 298.257222101
CENTRAL_MERIDIAN = math.radians(15.0)
SCALE = 0.9996
FALSE_EASTING = 500000.0
E2 = FLATTENING * (2.0 - FLATTENING)
N_VAL = FLATTENING / (2.0 - FLATTENING)
A_ROOF = A_AXIS / (1.0 + N_VAL) * (1.0 + N_VAL**2 / 4.0 + N_VAL**4 / 64.0)
C_A = E2
C_B = (5.0 * E2**2 - E2**3) / 6.0
C_C = (104.0 * E2**3 - 45.0 * E2**4) / 120.0
C_D = (1237.0 * E2**4) / 1260.0
BETA1 = N_VAL / 2.0 - 2.0 * N_VAL**2 / 3.0 + 5.0 * N_VAL**3 / 16.0 + 41.0 * N_VAL**4 / 180.0
BETA2 = 13.0 * N_VAL**2 / 48.0 - 3.0 * N_VAL**3 / 5.0 + 557.0 * N_VAL**4 / 1440.0
BETA3 = 61.0 * N_VAL**3 / 240.0 - 103.0 * N_VAL**4 / 140.0
BETA4 = 49561.0 * N_VAL**4 / 161280.0


def wgs84_to_sweref(lat: float, lon: float):
    phi = math.radians(lat)
    s = math.sin(phi)
    s2 = s * s
    phi_star = phi - s * math.cos(phi) * (C_A + s2 * (C_B + s2 * (C_C + s2 * C_D)))
    d_lam = math.radians(lon) - CENTRAL_MERIDIAN
    xi = math.atan(math.tan(phi_star) / math.cos(d_lam))
    eta = math.atanh(math.cos(phi_star) * math.sin(d_lam))
    n = SCALE * A_ROOF * (
        xi
        + BETA1 * math.sin(2 * xi) * math.cosh(2 * eta)
        + BETA2 * math.sin(4 * xi) * math.cosh(4 * eta)
        + BETA3 * math.sin(6 * xi) * math.cosh(6 * eta)
        + BETA4 * math.sin(8 * xi) * math.cosh(8 * eta)
    )
    e = SCALE * A_ROOF * (
        eta
        + BETA1 * math.cos(2 * xi) * math.sinh(2 * eta)
        + BETA2 * math.cos(4 * xi) * math.sinh(4 * eta)
        + BETA3 * math.cos(6 * xi) * math.sinh(6 * eta)
        + BETA4 * math.cos(8 * xi) * math.sinh(8 * eta)
    ) + FALSE_EASTING
    return e, n


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def quantile(vals, q: float):
    if not vals:
        return None
    s = sorted(vals)
    idx = (len(s) - 1) * q
    lo = int(math.floor(idx))
    hi = min(len(s) - 1, lo + 1)
    frac = idx - lo
    return s[lo] * (1.0 - frac) + s[hi] * frac


def compute_roc_auc(pos_scores, bg_scores):
    """Exakt Mann-Whitney U ROC-AUC i ren Python (O(n log n))."""
    if not pos_scores or not bg_scores:
        return None
    tagged = [(s, 1) for s in pos_scores] + [(s, 0) for s in bg_scores]
    tagged.sort(key=lambda x: x[0])
    n_pos = len(pos_scores)
    n_bg = len(bg_scores)
    rank_sum = 0.0
    i = 0
    n = len(tagged)
    while i < n:
        j = i
        while j < n and tagged[j][0] == tagged[i][0]:
            j += 1
        avg_rank = (i + 1 + j) / 2.0
        pos_in_tie = sum(1 for k in range(i, j) if tagged[k][1] == 1)
        rank_sum += pos_in_tie * avg_rank
        i = j
    u = rank_sum - (n_pos * (n_pos + 1)) / 2.0
    return u / (n_pos * n_bg)


def fetch_artportalen_gbif(sp: str, max_obs: int, max_unc_m: int):
    """Hämtar SLU Artportalen-fynd via GBIF REST API utan API-nyckel."""
    sci_list = SPECIES_META[sp]["sci"]
    per_sci = max(120, math.ceil(max_obs / len(sci_list)))
    rows = []
    seen = set()

    for sci in sci_list:
        offset = 0
        got_sci = 0
        while got_sci < per_sci and offset < 1800:
            params = urllib.parse.urlencode({
                "country": "SE",
                "collectionCode": "Artportalen",
                "scientificName": sci,
                "hasCoordinate": "true",
                "hasGeospatialIssue": "false",
                "limit": 300,
                "offset": offset,
            })
            url = f"https://api.gbif.org/v1/occurrence/search?{params}"
            req = urllib.request.Request(url, headers={"User-Agent": "Naturradar-Barradar-Validator/1.0"})
            try:
                with urllib.request.urlopen(req, timeout=25) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
            except Exception as exc:
                print(f"    [Warn] GBIF-fel för {sp} ({sci}): {exc}")
                break

            results = data.get("results") or []
            if not results:
                break

            for r in results:
                lat = r.get("decimalLatitude")
                lon = r.get("decimalLongitude")
                if lat is None or lon is None:
                    continue
                if not (55.0 <= lat <= 69.2 and 10.8 <= lon <= 24.5):
                    continue
                unc = r.get("coordinateUncertaintyInMeters")
                if unc is not None and unc > max_unc_m:
                    continue
                # Deduplicera på 250 m-rutnät + månad så en massrapporterad lokal inte dominerar
                e, n = wgs84_to_sweref(lat, lon)
                month = r.get("month")
                dedup_key = (int(e // 250), int(n // 250), month)
                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                rows.append({
                    "lat": round(float(lat), 5),
                    "lon": round(float(lon), 5),
                    "e": int(round(e)),
                    "n": int(round(n)),
                    "month": int(month) if isinstance(month, int) else None,
                    "year": r.get("year"),
                    "unc_m": int(unc) if isinstance(unc, (int, float)) else None,
                    "sci": sci,
                })
                got_sci += 1
                if got_sci >= per_sci:
                    break

            if data.get("endOfRecords"):
                break
            offset += 300
            time.sleep(0.15)

    # Slumpa ner deterministiskt om flera vetenskapliga namn gav > max_obs
    if len(rows) > max_obs:
        rng = random.Random(42)
        rows = rng.sample(rows, max_obs)
    return rows


def load_local_csv(csv_path: Path):
    """Läser manuell Artportalen CSV/TSV-export om sådan finns i data/validation/berries/."""
    rows = []
    with open(csv_path, "r", encoding="utf-8-sig", errors="ignore") as fh:
        sample = fh.read(2048)
        fh.seek(0)
        delim = ";" if sample.count(";") > sample.count(",") else ("\t" if "\t" in sample else ",")
        reader = csv.DictReader(fh, delimiter=delim)
        for r in reader:
            norm = {k.strip().lower(): (v.strip() if isinstance(v, str) else v) for k, v in r.items() if k}
            lat_s = norm.get("decimallatitude") or norm.get("lat") or norm.get("latitud")
            lon_s = norm.get("decimallongitude") or norm.get("lon") or norm.get("longitud")
            if not lat_s or not lon_s:
                continue
            try:
                lat = float(lat_s.replace(",", "."))
                lon = float(lon_s.replace(",", "."))
            except ValueError:
                continue
            e, n = wgs84_to_sweref(lat, lon)
            month = None
            for mk in ("month", "månad", "startdatum", "eventdate"):
                if norm.get(mk):
                    val = norm[mk]
                    if val.isdigit() and 1 <= int(val) <= 12:
                        month = int(val)
                        break
                    if "-" in val and len(val) >= 7 and val[5:7].isdigit():
                        month = int(val[5:7])
                        break
            rows.append({"lat": lat, "lon": lon, "e": int(round(e)), "n": int(round(n)), "month": month})
    return rows


def load_observations(sp: str, fetch: bool, max_obs: int, max_unc_m: int):
    VAL_DIR.mkdir(parents=True, exist_ok=True)
    cache_json = VAL_DIR / f"{sp}.json"
    local_csv = VAL_DIR / f"{sp}.csv"

    if local_csv.exists() and not fetch:
        return load_local_csv(local_csv), f"csv:{local_csv.name}"

    if cache_json.exists() and not fetch:
        data = json.loads(cache_json.read_text(encoding="utf-8"))
        return data.get("observations", []), "cache"

    if not fetch:
        return [], "missing"

    obs = fetch_artportalen_gbif(sp, max_obs=max_obs, max_unc_m=max_unc_m)
    payload = {
        "species": sp,
        "source": "SLU Artportalen via GBIF",
        "fetchedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "maxUncertaintyM": max_unc_m,
        "count": len(obs),
        "observations": obs,
    }
    cache_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return obs, "gbif-artportalen"


class BlockReader:
    """Cachad läsare för 10x10 km R2-hotspots utan att skanna hela disken."""
    def __init__(self, species: str):
        self.sp_dir = HOTSPOTS_ROOT / species
        self.cache = {}

    def get_block(self, bx: int, by: int):
        key = (bx, by)
        if key in self.cache:
            return self.cache[key]
        fp = self.sp_dir / f"{bx}_{by}.json"
        if not fp.exists() or fp.stat().st_size < 91:
            self.cache[key] = []
            return []
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            pins = []
            for p in data.get("pins") or []:
                lat = p.get("lat")
                lon = p.get("lon")
                if lat is None or lon is None:
                    continue
                sc = p.get("score")
                if sc is None:
                    sc = int(round((p.get("s") or 0) * 100))
                pins.append((lat, lon, int(sc)))
            self.cache[key] = pins
            return pins
        except Exception:
            self.cache[key] = []
            return []

    def score_at_point(self, lat: float, lon: float, e: int, n: int, r_strict=500.0, r_zone=1500.0):
        bx0 = (e // 10000) * 10000
        by0 = (n // 10000) * 10000
        # Kolla grannblock om punkten ligger nära 10 km-kanten
        bxs = [bx0]
        if e - bx0 < r_zone:
            bxs.append(bx0 - 10000)
        elif (bx0 + 10000) - e < r_zone:
            bxs.append(bx0 + 10000)
        bys = [by0]
        if n - by0 < r_zone:
            bys.append(by0 - 10000)
        elif (by0 + 10000) - n < r_zone:
            bys.append(by0 + 10000)

        best_strict = 0
        best_zone = 0
        nearest_m = None
        for bx in bxs:
            for by in bys:
                for plat, plon, sc in self.get_block(bx, by):
                    # Snabb grovfiltrering innan haversine
                    if abs(plat - lat) > 0.02 or abs(plon - lon) > 0.04:
                        continue
                    d = haversine_m(lat, lon, plat, plon)
                    if nearest_m is None or d < nearest_m:
                        nearest_m = d
                    if d <= r_zone and sc > best_zone:
                        best_zone = sc
                    if d <= r_strict and sc > best_strict:
                        best_strict = sc
        return best_strict, best_zone, nearest_m


def build_sweden_land_background(species_list, n_bg=1200):
    """Bygger landbakgrund från unionen av alla 17 arters 6 km overview-celler."""
    land_cells = {}
    for sp in species_list:
        ov_path = OVERVIEW_ROOT / f"{sp}.json"
        if not ov_path.exists():
            continue
        data = json.loads(ov_path.read_text(encoding="utf-8"))
        for c in data.get("cells") or []:
            ck = (c["e"] // 6000, c["n"] // 6000)
            if ck not in land_cells:
                land_cells[ck] = (c["lat"], c["lon"], c["e"], c["n"])

    all_pts = list(land_cells.values())
    if not all_pts:
        return [], 0
    rng = random.Random(20261220)
    sample = rng.sample(all_pts, min(n_bg, len(all_pts)))
    return sample, len(land_cells)


def summarize_phenology(obs):
    bands = {"syd": [], "mellan": [], "nord": []}
    for o in obs:
        m = o.get("month")
        if not isinstance(m, int) or not (1 <= m <= 12):
            continue
        lat = o["lat"]
        if lat < 59.5:
            bands["syd"].append(m)
        elif lat <= 63.0:
            bands["mellan"].append(m)
        else:
            bands["nord"].append(m)
    out = {}
    for k, months in bands.items():
        if not months:
            out[k] = "-"
            continue
        cnt = Counter(months)
        top = [str(m) for m, _ in cnt.most_common(3)]
        out[k] = f"m{','.join(top)} (n={len(months)})"
    return out


def main():
    ap = argparse.ArgumentParser(description="Validera 17 bärarter mot SLU Artportalen")
    ap.add_argument("--fetch", action="store_true", help="Hämta/uppdatera Artportalen-fynd via GBIF")
    ap.add_argument("--species", default="", help="Kommaseparerad lista (tom = alla 17)")
    ap.add_argument("--max-obs", type=int, default=450, help="Max antal Artportalen-fynd per art (default 450)")
    ap.add_argument("--max-unc", type=int, default=500, help="Max koordinatosäkerhet i meter (default 500)")
    ap.add_argument("--bg", type=int, default=1000, help="Antal svenska landbakgrundspunkter för AUC")
    args = ap.parse_args()

    # Självtest SWEREF
    te, tn = wgs84_to_sweref(59.07014, 17.70386)
    assert 650000 <= te <= 660000 and 6550000 <= tn <= 6560000, f"SWEREF-självtest fel: {te}, {tn}"
    assert HOTSPOTS_ROOT.is_dir(), f"Hittar inte {HOTSPOTS_ROOT} — är /Volumes/APPAR2027 inkopplad?"

    selected = [s.strip().lower() for s in args.species.split(",") if s.strip()] if args.species else list(SPECIES_META.keys())
    unknown = [s for s in selected if s not in SPECIES_META]
    assert not unknown, f"Okända arter: {unknown}"

    bg_points, total_land_cells = build_sweden_land_background(list(SPECIES_META.keys()), n_bg=args.bg)
    print(f"Landbakgrund: {len(bg_points)} punkter (ur {total_land_cells} unika 6 km-landceller i Sverige)")
    if not bg_points:
        print("  [Obs] overview/*.json saknas i /Volumes/APPAR2027/domains/berries/r3/overview — vänta tills overview-bakningen är klar för full AUC & latitudjämförelse.")

    report = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "totalLandCells6km": total_land_cells,
        "species": {},
    }

    print("\n=== 1. ARTNIVÅ: TRÄFFGRAD, ROC-AUC, TRÖSKEL & LATITUDDRIFT ===")
    hdr = f"{'Art':10s} {'Obs':>4s} {'Hit500':>7s} {'Hit1.5k':>7s} {'AUC':>6s} {'MedObs':>6s} {'RecMin':>6s} {'LatΔ(S/M/N)':>16s}  Flaggor"
    print(hdr)
    print("-" * len(hdr))

    balance_rows = []
    pheno_rows = []

    for sp in selected:
        obs, src = load_observations(sp, fetch=args.fetch, max_obs=args.max_obs, max_unc_m=args.max_unc)
        ov_path = OVERVIEW_ROOT / f"{sp}.json"
        ov_cells = json.loads(ov_path.read_text(encoding="utf-8")).get("cells", []) if ov_path.exists() else []

        # Kors-art-statistik från overview
        ov_scores = [c["max"] for c in ov_cells]
        ov_lats = [c["lat"] for c in ov_cells]
        ov_lons = [c["lon"] for c in ov_cells]
        n_cells = len(ov_cells)
        cov_pct = (100.0 * n_cells / total_land_cells) if total_land_cells else 0.0
        p50_sc = statistics.median(ov_scores) if ov_scores else 0
        p90_sc = quantile(ov_scores, 0.90) if ov_scores else 0
        ge70_pct = (100.0 * sum(1 for x in ov_scores if x >= 70) / n_cells) if n_cells else 0.0
        ge76_pct = (100.0 * sum(1 for x in ov_scores if x >= 76) / n_cells) if n_cells else 0.0

        balance_rows.append({
            "sp": sp, "zone": SPECIES_META[sp]["zone"], "cells": n_cells,
            "cov_pct": cov_pct, "p50": p50_sc, "p90": p90_sc,
            "ge70_pct": ge70_pct, "ge76_pct": ge76_pct,
        })

        if not obs:
            print(f"{sp:10s} {'0':>4s} {'-':>7s} {'-':>7s} {'-':>6s} {'-':>6s} {'-':>6s} {'-':>16s}  Saknar Artportalen-data (kör med --fetch)")
            continue

        reader = BlockReader(sp)
        strict_scores = []
        zone_scores = []
        for o in obs:
            s500, s1500, _ = reader.score_at_point(o["lat"], o["lon"], o["e"], o["n"])
            strict_scores.append(s500)
            zone_scores.append(s1500)

        bg_zone_scores = []
        for blat, blon, be, bn in bg_points:
            _, bs1500, _ = reader.score_at_point(blat, blon, be, bn)
            bg_zone_scores.append(bs1500)

        n_obs = len(obs)
        hit500 = 100.0 * sum(1 for s in strict_scores if s >= 45) / n_obs
        hit1500 = 100.0 * sum(1 for s in zone_scores if s >= 45) / n_obs
        auc = compute_roc_auc(zone_scores, bg_zone_scores)
        pos_nonzero = [s for s in zone_scores if s > 0]
        med_obs = statistics.median(pos_nonzero) if pos_nonzero else 0

        # Tröskelkurva & förslag på minScore (högsta tröskel som behåller >=70% av träffade fynd och <=45% bakgrund)
        thresholds = {}
        rec_min = 55
        for th in (45, 50, 55, 60, 65, 70, 75, 80):
            tp = 100.0 * sum(1 for s in zone_scores if s >= th) / n_obs
            fp = (100.0 * sum(1 for s in bg_zone_scores if s >= th) / len(bg_zone_scores)) if bg_zone_scores else 0.0
            thresholds[str(th)] = {"recallPct": round(tp, 1), "bgPct": round(fp, 1), "lift": round(tp / max(fp, 0.5), 2)}
            if tp >= 55.0 and fp <= 45.0:
                rec_min = th

        # Latitud- och kust/inlandsjämförelse (bakat minus Artportalen)
        obs_lats = [o["lat"] for o in obs]
        obs_lons = [o["lon"] for o in obs]
        flags = []
        lat_delta_str = "-"
        lat_stats = {}
        if ov_lats:
            d05 = quantile(ov_lats, 0.05) - quantile(obs_lats, 0.05)
            d50 = quantile(ov_lats, 0.50) - quantile(obs_lats, 0.50)
            d95 = quantile(ov_lats, 0.95) - quantile(obs_lats, 0.95)
            lat_delta_str = f"{d05:+.1f}/{d50:+.1f}/{d95:+.1f}"
            lat_stats = {
                "obsP05": round(quantile(obs_lats, 0.05), 2),
                "obsP50": round(quantile(obs_lats, 0.50), 2),
                "obsP95": round(quantile(obs_lats, 0.95), 2),
                "bakedP05": round(quantile(ov_lats, 0.05), 2),
                "bakedP50": round(quantile(ov_lats, 0.50), 2),
                "bakedP95": round(quantile(ov_lats, 0.95), 2),
            }
            if d05 < -1.2:
                flags.append("SYD-DRIFT")
            if d95 > 1.2:
                flags.append("NORD-DRIFT")
            if abs(d50) > 1.2:
                flags.append("MITT-SKIFT")
            # Longitudspridning (t.ex. kustarter som havtorn)
            obs_lon_span = quantile(obs_lons, 0.90) - quantile(obs_lons, 0.10)
            ov_lon_span = quantile(ov_lons, 0.90) - quantile(ov_lons, 0.10)
            if sp == "havtorn" and ov_lon_span > obs_lon_span + 1.5:
                flags.append("INLAND-DRIFT")

        if auc is not None and auc < 0.60:
            flags.append("LÅG-AUC")
        if hit1500 < 50.0:
            flags.append("LÅG-TRÄFF")
        if cov_pct > 75.0 and ge70_pct > 50.0:
            flags.append("ÖVERHET")

        auc_s = f"{auc:.3f}" if auc is not None else "-"
        print(f"{sp:10s} {n_obs:4d} {hit500:6.1f}% {hit1500:6.1f}% {auc_s:>6s} {med_obs:6.0f} {rec_min:6d} {lat_delta_str:>16s}  {', '.join(flags) or 'OK'}")

        pheno = summarize_phenology(obs)
        pheno_rows.append((sp, pheno))

        report["species"][sp] = {
            "swedishName": SPECIES_META[sp]["sv"],
            "zoneClass": SPECIES_META[sp]["zone"],
            "obsSource": src,
            "obsCount": n_obs,
            "hit500mPct": round(hit500, 1),
            "hit1500mPct": round(hit1500, 1),
            "rocAuc": round(auc, 4) if auc is not None else None,
            "medianScoreAtObs": med_obs,
            "recommendedMinScore": rec_min,
            "thresholds": thresholds,
            "latitude": lat_stats,
            "phenology": pheno,
            "coverage6kmCells": n_cells,
            "coverageLandPct": round(cov_pct, 1),
            "bakedMedian": p50_sc,
            "bakedP90": round(p90_sc, 1) if p90_sc else 0,
            "shareGe70Pct": round(ge70_pct, 1),
            "shareGold76Pct": round(ge76_pct, 1),
            "flags": flags,
        }

    # --- 2. KORS-ART-BALANS ---
    print("\n=== 2. KORS-ART-BALANS (TÄCKNING, POÄNGPROFIL & PYRAMID-DOMINANS) ===")
    bhdr = f"{'Art':10s} {'Zontyp':6s} {'6km-celler':>10s} {'Land%':>6s} {'p50':>5s} {'p90':>5s} {'>=70%':>6s} {'>=76%':>6s}  Balansnotis"
    print(bhdr)
    print("-" * len(bhdr))
    for r in sorted(balance_rows, key=lambda x: x["cells"], reverse=True):
        note = []
        if r["cov_pct"] > 70 and r["ge70_pct"] > 45:
            note.append("Dominant i pyramid (överväg +5 minScore)")
        elif r["cells"] > 0 and r["ge70_pct"] < 8:
            note.append("Svag topp (risk att dränkas av mattbär)")
        elif r["cells"] == 0:
            note.append("Saknar overview-fil")
        print(f"{r['sp']:10s} {r['zone']:6s} {r['cells']:10d} {r['cov_pct']:5.1f}% {r['p50']:5.0f} {r['p90']:5.0f} {r['ge70_pct']:5.1f}% {r['ge76_pct']:5.1f}%  {'; '.join(note) or 'Balanserad'}")

    # --- 3. FENOLOGI / SÄSONG ---
    if pheno_rows:
        print("\n=== 3. ARTPORTALEN FENOLOGI (TOPP-MÅNADER PER KLIMATZON) ===")
        print(f"{'Art':10s} {'Syd (<59.5°)':>20s} {'Mellan (59.5-63°)':>22s} {'Nord (>63°)':>20s}")
        for sp, ph in pheno_rows:
            print(f"{sp:10s} {ph['syd']:>20s} {ph['mellan']:>22s} {ph['nord']:>20s}")

    REPORT_JSON.parent.mkdir(parents=True, exist_ok=True)
    REPORT_JSON.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[OK] Full rapport sparad till: {REPORT_JSON}")


if __name__ == "__main__":
    main()
