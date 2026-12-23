#!/usr/bin/env python3
"""
Ärlig 35-sekunders Artportalen-preflight för Bärradar r3 (100% svensk landyta).
Mäter både enkelpixel-poängfördelning (det som faktiskt bakas) och ±50/±100m mikroprov för AUC.
"""

import json
import math
import random
import statistics
import time
from collections import Counter
from pathlib import Path

from berry_model_r3 import BERRY_RULES_R3, RasterSampler, score_berry_r3

VAL_DIR = Path("/Users/stefanh/Projects/mushroom/data/validation/berries")
OFFSETS_MICRO = ((0, 0), (50, 0), (-50, 0), (0, 50), (0, -50), (100, 0), (-100, 0), (0, 100), (0, -100))


def quantile(vals, q: float):
    s = sorted(vals)
    i = (len(s) - 1) * q
    lo = int(math.floor(i))
    hi = min(len(s) - 1, lo + 1)
    return s[lo] * (1.0 - (i - lo)) + s[hi] * (i - lo)


def roc_auc(pos, bg):
    if not pos or not bg:
        return 0.0
    tagged = [(s, 1) for s in pos] + [(s, 0) for s in bg]
    tagged.sort(key=lambda x: x[0])
    n_pos, n_bg = len(pos), len(bg)
    rank_sum = 0.0
    i = 0
    n = len(tagged)
    while i < n:
        j = i
        while j < n and tagged[j][0] == tagged[i][0]:
            j += 1
        avg_r = (i + 1 + j) / 2.0
        rank_sum += sum(1 for k in range(i, j) if tagged[k][1] == 1) * avg_r
        i = j
    return (rank_sum - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_bg)


def sample_cross(sampler: RasterSampler, e: float, n: float):
    pts = []
    for de, dn in OFFSETS_MICRO:
        p = sampler.sample_point(e + de, n + dn)
        if p is not None:
            pts.append(p)
    return pts


def main():
    t0 = time.time()
    sampler = RasterSampler()

    rng = random.Random(20261220)
    bg_items = []
    nmd_bg = Counter()
    attempts = 0
    while len(bg_items) < 1600 and attempts < 25000:
        attempts += 1
        e = rng.uniform(270000, 910000)
        n = rng.uniform(6132000, 7660000)
        p0 = sampler.sample_point(e, n)
        if p0 is None:
            continue
        pts = sample_cross(sampler, e, n)
        bg_items.append((p0, pts))
        nmd_bg[p0["nmd"]] += 1

    hit_rate_box = 100.0 * len(bg_items) / max(1, attempts)
    print(f"Svensk landbakgrund: {len(bg_items)} punkter ({attempts} försök = {hit_rate_box:.1f}% av rutan) | Topp-NMD: "
          + ", ".join(f"{k}:{round(100*v/len(bg_items))}%" for k, v in nmd_bg.most_common(6)))

    print("\n=== ÄRLIG PREFLIGHT r3 v3 (100% SVENSK LANDYTA | ENKELPIXEL-POÄNGPROFIL) ===")
    hdr = f"{'Art':10s} {'NatAUC':>6s} {'RegAUC':>6s} {'Hit>=m':>7s} {'Land%':>6s} {'p50':>4s} {'p90':>4s} {'>=76%':>6s} {'LatΔ(S/M/N)':>16s}  Status"
    print(hdr)
    print("-" * len(hdr))

    passes = 0
    for sp, rule in BERRY_RULES_R3.items():
        obs_file = VAL_DIR / f"{sp}.json"
        if not obs_file.exists():
            continue
        obs = json.loads(obs_file.read_text(encoding="utf-8")).get("observations", [])
        if len(obs) > 300:
            obs = random.Random(42).sample(obs, 300)

        min_sc = rule["minScore"]
        pos_scores = []
        obs_lats = []
        for o in obs:
            pts = sample_cross(sampler, o["e"], o["n"])
            sc = max((score_berry_r3(sp, p) for p in pts), default=0.0)
            pos_scores.append(sc)
            obs_lats.append(o["lat"])

        lat_lo = quantile(obs_lats, 0.02) - 0.5
        lat_hi = quantile(obs_lats, 0.98) + 0.5
        bg_auc_scores = []
        reg_bg_scores = []
        baked_lats = []
        baked_scores = []

        for p0, pts in bg_items:
            # Symmetrisk mikroprov för AUC
            sc_micro = max((score_berry_r3(sp, p) for p in pts), default=0.0)
            bg_auc_scores.append(sc_micro)
            if lat_lo <= p0["lat"] <= lat_hi:
                reg_bg_scores.append(sc_micro)
            # Enkelpixel-poäng = exakt det som bakas till R2-pins
            sc_single = score_berry_r3(sp, p0)
            if sc_single >= min_sc:
                baked_lats.append(p0["lat"])
                baked_scores.append(int(round(sc_single * 100)))

        nat_auc = roc_auc(pos_scores, bg_auc_scores)
        reg_auc = roc_auc(pos_scores, reg_bg_scores) if reg_bg_scores else nat_auc
        hit_pct = 100.0 * sum(1 for s in pos_scores if s >= min_sc) / max(1, len(pos_scores))
        land_pct = 100.0 * len(baked_scores) / max(1, len(bg_items))
        p50 = statistics.median(baked_scores) if baked_scores else 0
        p90 = quantile(baked_scores, 0.90) if baked_scores else 0
        gold_pct = 100.0 * sum(1 for s in baked_scores if s >= 76) / max(1, len(baked_scores))

        flags = []
        lat_str = "-"
        if baked_lats:
            d05 = quantile(baked_lats, 0.05) - quantile(obs_lats, 0.05)
            d50 = quantile(baked_lats, 0.50) - quantile(obs_lats, 0.50)
            d95 = quantile(baked_lats, 0.95) - quantile(obs_lats, 0.95)
            lat_str = f"{d05:+.1f}/{d50:+.1f}/{d95:+.1f}"
            if d05 < -1.5:
                flags.append("SYD")
            if d95 > 1.8 and sp in ("bjornbar", "blahallon", "fladerbar", "slanbar", "nypon", "havtorn"):
                flags.append("NORD")

        if nat_auc < 0.65 and reg_auc < 0.65:
            flags.append("LÅG-AUC")
        if hit_pct < 45.0:
            flags.append("LÅG-TRÄFF")
        if land_pct > 75.0 and gold_pct > 35.0:
            flags.append("ÖVERHET")

        status = ", ".join(flags) if flags else "PASS"
        if status == "PASS":
            passes += 1
        print(f"{sp:10s} {nat_auc:6.3f} {reg_auc:6.3f} {hit_pct:6.1f}% {land_pct:5.1f}% {p50:4.0f} {p90:4.0f} {gold_pct:5.1f}% {lat_str:>16s}  {status}")

    print(f"\nKlart på {time.time() - t0:.1f}s | PASS: {passes}/{len(BERRY_RULES_R3)} arter")


if __name__ == "__main__":
    main()
