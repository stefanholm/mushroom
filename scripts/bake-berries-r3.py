#!/usr/bin/env python3
"""
Snabb, flerprocessad GIS-baker för Bärradar r3 (hotspots + 6 km overview i ett svep).
- Öppnar de 10 GeoTIFF-rasterna EN gång per worker-process (ingen spawnSync-overhead).
- Standardgrid 16x16 per 10x10 km-block (625 m steg) -> 3.2x tätare än r2.
- Skriver enbart icke-tomma blockfiler (inga 65-bytes tomfiler på USB-disken).
- Spårar färdiga block i .done_blocks.txt för säker --resume efter avbrott.
"""

import argparse
import json
import math
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from berry_model_r3 import (
    BERRY_RULES_R3,
    DEFAULT_LAYERS_DIR,
    RasterSampler,
    score_berry_r3,
)

DEFAULT_OUT_ROOT = Path("/Volumes/APPAR2027/domains/berries/r3")

# 20 representativa 10x10 km-block över hela Sverige (kust, söder, mellan, skärgård, myr, norr, fjäll)
TEST_20_BLOCKS = [
    (380000, 6160000),  # Skåne (Söderåsen/bok/björnbär/fläder)
    (440000, 6170000),  # Skåne ostkust (nypon/slånbär/havtorn)
    (360000, 6280000),  # Halland kust (havtorn/kråkbär)
    (490000, 6310000),  # Småland skog/myr (blåbär/lingon/tranbär)
    (580000, 6280000),  # Öland (blåhallon/slånbär/nypon/havtorn)
    (690000, 6370000),  # Gotland (blåhallon/nypon/slånbär)
    (310000, 6440000),  # Bohuslän skärgård (havtorn/kråkbär)
    (430000, 6460000),  # Västergötland (smultron/hallon/rönnbär)
    (650000, 6550000),  # Tullinge/Botkyrka (referensblock!)
    (680000, 6580000),  # Stockholms skärgård
    (400000, 6610000),  # Värmland skog/myr (hjortron/odon/blåbär)
    (520000, 6720000),  # Dalarna (lingon/blåbär/stenbär)
    (610000, 6810000),  # Hälsingland kust/skog
    (470000, 7000000),  # Jämtland myr/fjällkant (hjortron/odon/kråkbär)
    (670000, 6980000),  # Höga Kusten (havtorn/åkerbär/hallon)
    (750000, 7090000),  # Umeå/Västerbotten kust (åkerbär/havtorn)
    (650000, 7180000),  # Västerbotten inland (hjortron/lingon/blåbär)
    (810000, 7290000),  # Luleå/Norrbotten kust (åkerbär/havtorn)
    (710000, 7410000),  # Gällivare/Jokkmokk (hjortron/odon/kråkbär)
    (630000, 7580000),  # Abisko/Kiruna (fjäll/hjortron/kråkbär)
]

# --- Worker-process globalt tillstånd (initieras 1 gång per kärna) ---
_SAMPLER = None


def _init_worker(layers_dir_str: str):
    global _SAMPLER
    _SAMPLER = RasterSampler(Path(layers_dir_str))


def _bake_one_block(task):
    e0, n0, grid, species_list, max_pins, hotspots_dir_str, dry_run = task
    blk_key = f"{e0}_{n0}"
    step = 10000.0 / grid
    hotspots_dir = Path(hotspots_dir_str)

    # 1. Sampla alla giltiga svenska landpunkter i blocket EN gång
    valid_pts = []
    for r in range(grid):
        pn = n0 + (r + 0.5) * step
        for c in range(grid):
            pe = e0 + (c + 0.5) * step
            p = _SAMPLER.sample_point(pe, pn)
            if p is not None:
                valid_pts.append(p)

    if not valid_pts:
        return blk_key, 0, {}, {}

    pin_counts = {}
    ov_peaks = {}

    # 2. Poängsätt alla valda bärarter på samma punkter i RAM
    for sp in species_list:
        min_sc = BERRY_RULES_R3[sp]["minScore"]
        spread_m = BERRY_RULES_R3[sp].get("forageSpreadM", 600)
        sp_max_pins = max(max_pins, int(round(max_pins * (spread_m / 600.0) ** 0.5)))
        scored = []
        cells = {}
        for p in valid_pts:
            sc = score_berry_r3(sp, p)
            if sc < min_sc:
                continue
            sc100 = int(round(sc * 100))
            lat_r = round(p["lat"], 5)
            lon_r = round(p["lon"], 5)
            s_r = round(sc, 2)
            scored.append((sc100, lon_r, lat_r, s_r))

            ck = (int(p["e"] // 6000), int(p["n"] // 6000))
            prev = cells.get(ck)
            if prev is None or sc100 > prev[4]:
                cells[ck] = (int(round(p["e"])), int(round(p["n"])), lat_r, lon_r, sc100)

        if not scored:
            continue

        if len(scored) > max_pins:
            scored.sort(key=lambda x: x[0], reverse=True)
            scored = scored[:sp_max_pins]

        pins = [{"lon": x[1], "lat": x[2], "s": x[3], "score": x[0]} for x in scored]
        pin_counts[sp] = len(pins)
        ov_peaks[sp] = list(cells.items())

        if not dry_run:
            sp_dir = hotspots_dir / sp
            out_file = sp_dir / f"{blk_key}.json"
            tmp_file = sp_dir / f".{blk_key}.tmp.{os.getpid()}"
            payload = {"block": blk_key, "species": sp, "rev": "r3", "pins": pins}
            tmp_file.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
            os.replace(tmp_file, out_file)

    return blk_key, len(valid_pts), pin_counts, ov_peaks


def build_sweden_blocks():
    blocks = []
    for n in range(6120000, 7670001, 10000):
        for e in range(260000, 910001, 10000):
            blocks.append((e, n))
    return blocks


def format_eta(sec: float) -> str:
    s = max(0, int(round(sec)))
    return f"{s // 3600:02d}:{(s % 3600) // 60:02d}:{s % 60:02d}"


def wgs84_to_sweref(lat: float, lon: float):
    a_axis = 6378137.0
    f = 1.0 / 298.257222101
    cm = math.radians(15.0)
    k0 = 0.9996
    e2 = f * (2.0 - f)
    nv = f / (2.0 - f)
    a_roof = a_axis / (1.0 + nv) * (1.0 + nv**2 / 4.0 + nv**4 / 64.0)
    ca = e2
    cb = (5.0 * e2**2 - e2**3) / 6.0
    cc = (104.0 * e2**3 - 45.0 * e2**4) / 120.0
    cd = (1237.0 * e2**4) / 1260.0
    b1 = nv / 2.0 - 2.0 * nv**2 / 3.0 + 5.0 * nv**3 / 16.0 + 41.0 * nv**4 / 180.0
    b2 = 13.0 * nv**2 / 48.0 - 3.0 * nv**3 / 5.0 + 557.0 * nv**4 / 1440.0
    b3 = 61.0 * nv**3 / 240.0 - 103.0 * nv**4 / 140.0
    b4 = 49561.0 * nv**4 / 161280.0
    phi = math.radians(lat)
    s = math.sin(phi)
    s2 = s * s
    phi_s = phi - s * math.cos(phi) * (ca + s2 * (cb + s2 * (cc + s2 * cd)))
    dl = math.radians(lon) - cm
    xi = math.atan(math.tan(phi_s) / math.cos(dl))
    eta = math.atanh(math.cos(phi_s) * math.sin(dl))
    n = k0 * a_roof * (xi + b1 * math.sin(2 * xi) * math.cosh(2 * eta) + b2 * math.sin(4 * xi) * math.cosh(4 * eta) + b3 * math.sin(6 * xi) * math.cosh(6 * eta) + b4 * math.sin(8 * xi) * math.cosh(8 * eta))
    e = k0 * a_roof * (eta + b1 * math.cos(2 * xi) * math.sinh(2 * eta) + b2 * math.cos(4 * xi) * math.sinh(4 * eta) + b3 * math.cos(6 * xi) * math.sinh(6 * eta) + b4 * math.cos(8 * xi) * math.sinh(8 * eta)) + 500000.0
    return e, n


def rebuild_overview_from_disk(hotspots_dir: Path, overview_dir: Path, species_list):
    overview_dir.mkdir(parents=True, exist_ok=True)
    for sp in species_list:
        sp_dir = hotspots_dir / sp
        cells = {}
        if sp_dir.is_dir():
            with os.scandir(sp_dir) as it:
                for entry in it:
                    if not entry.name.endswith(".json") or entry.name.startswith("."):
                        continue
                    try:
                        data = json.loads(Path(entry.path).read_text(encoding="utf-8"))
                    except Exception:
                        continue
                    for p in data.get("pins") or []:
                        sc = p.get("score")
                        if sc is None:
                            sc = int(round((p.get("s") or 0) * 100))
                        e, n = wgs84_to_sweref(p["lat"], p["lon"])
                        ck = (int(e // 6000), int(n // 6000))
                        prev = cells.get(ck)
                        if prev is None or sc > prev["max"]:
                            cells[ck] = {"e": int(round(e)), "n": int(round(n)), "lat": p["lat"], "lon": p["lon"], "max": int(sc)}
        out = {"species": sp, "rev": "r3", "cellSize": 6000, "cells": list(cells.values())}
        (overview_dir / f"{sp}.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="Flerprocessad GIS-baker för Bärradar r3")
    ap.add_argument("--out", default=str(DEFAULT_OUT_ROOT), help="Rotmapp (skapar hotspots/ & overview/)")
    ap.add_argument("--layers", default=str(DEFAULT_LAYERS_DIR), help="Mapp med GeoTIFF-raster")
    ap.add_argument("--species", default="", help="Kommaseparerade arter (tom = alla 17)")
    ap.add_argument("--grid", type=int, default=16, help="Punkter per sida i 10 km-block (16 = 625 m steg)")
    ap.add_argument("--max-pins", type=int, default=160, help="Max pins per block och art")
    ap.add_argument("--workers", type=int, default=min(8, os.cpu_count() or 4), help="Antal parallella processer")
    ap.add_argument("--test-20", action="store_true", help="Testbaka 20 representativa svenska block")
    ap.add_argument("--no-resume", action="store_true", help="Baka om alla block från start")
    ap.add_argument("--dry-run", action="store_true", help="Skriv inga filer")
    args = ap.parse_args()

    species_list = [s.strip().lower() for s in args.species.split(",") if s.strip()] if args.species else list(BERRY_RULES_R3.keys())
    unknown = [s for s in species_list if s not in BERRY_RULES_R3]
    assert not unknown, f"Okända arter: {unknown}"

    out_root = Path(args.out)
    hotspots_dir = out_root / "hotspots"
    overview_dir = out_root / "overview"
    done_log = out_root / ".done_blocks.txt"

    if not args.dry_run:
        hotspots_dir.mkdir(parents=True, exist_ok=True)
        overview_dir.mkdir(parents=True, exist_ok=True)
        for sp in species_list:
            (hotspots_dir / sp).mkdir(parents=True, exist_ok=True)

    all_blocks = TEST_20_BLOCKS if args.test_20 else build_sweden_blocks()
    done_set = set()
    if not args.no_resume and not args.test_20 and done_log.exists():
        done_set = set(line.strip() for line in done_log.read_text(encoding="utf-8").splitlines() if line.strip())

    pending = [(e, n) for (e, n) in all_blocks if f"{e}_{n}" not in done_set]
    skipped = len(all_blocks) - len(pending)

    print(
        f"[berries-r3] start | blocks={len(all_blocks)} (pending={len(pending)}, skip={skipped}) "
        f"| species={len(species_list)} | grid={args.grid}x{args.grid} ({10000/args.grid:.0f}m) "
        f"| workers={args.workers} | out={out_root} | dryRun={args.dry_run}"
    )

    t0 = time.time()
    total_pins = 0
    land_blocks = 0
    sp_totals = {sp: 0 for sp in species_list}
    sp_blocks = {sp: 0 for sp in species_list}
    ov_acc = {sp: {} for sp in species_list}

    tasks = [(e, n, args.grid, species_list, args.max_pins, str(hotspots_dir), args.dry_run) for (e, n) in pending]
    log_fh = None if (args.dry_run or args.test_20) else open(done_log, "a", encoding="utf-8")

    try:
        with ProcessPoolExecutor(max_workers=args.workers, initializer=_init_worker, initargs=(args.layers,)) as ex:
            futs = [ex.submit(_bake_one_block, t) for t in tasks]
            done_n = 0
            for fut in as_completed(futs):
                blk_key, n_valid, pin_counts, ov_peaks = fut.result()
                done_n += 1
                if n_valid > 0:
                    land_blocks += 1
                for sp, cnt in pin_counts.items():
                    total_pins += cnt
                    sp_totals[sp] += cnt
                    sp_blocks[sp] += 1
                for sp, items in ov_peaks.items():
                    acc = ov_acc[sp]
                    for ck, rec in items:
                        prev = acc.get(ck)
                        if prev is None or rec[4] > prev[4]:
                            acc[ck] = rec
                if log_fh is not None:
                    log_fh.write(blk_key + "\n")
                    if done_n % 50 == 0:
                        log_fh.flush()

                if done_n % 250 == 0 or done_n == len(pending) or (args.test_20 and done_n % 5 == 0):
                    dt = max(0.001, time.time() - t0)
                    rate = done_n / dt
                    eta = format_eta((len(pending) - done_n) / rate)
                    print(
                        f"  [r3] {done_n:5d}/{len(pending)} ({100*done_n/max(1,len(pending)):5.1f}%) "
                        f"| landBlk={land_blocks} | pins={total_pins} | {rate:6.1f} blk/s | ETA {eta}"
                    )
    finally:
        if log_fh is not None:
            log_fh.close()

    # Skriv 6 km overview/*.json
    if not args.dry_run:
        if skipped > 0 and not args.test_20:
            print("  [r3] --resume hoppade över block -> bygger komplett 6 km overview från disk...")
            rebuild_overview_from_disk(hotspots_dir, overview_dir, species_list)
        else:
            for sp in species_list:
                cells = [
                    {"e": rec[0], "n": rec[1], "lat": rec[2], "lon": rec[3], "max": rec[4]}
                    for rec in ov_acc[sp].values()
                ]
                out = {"species": sp, "rev": "r3", "cellSize": 6000, "cells": cells}
                (overview_dir / f"{sp}.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")

    dt = time.time() - t0
    print(f"\n[berries-r3] KLAR på {dt:.1f}s | landBlocks={land_blocks}/{len(pending)} | totalPins={total_pins}")
    if args.test_20 and dt > 0:
        est_full = (10296 / max(1, len(pending))) * dt * 0.55  # ~45% av 10296 är hav/utland (snabbare)
        print(f"  Uppskattad tid för HELA Sverige (10 296 block, alla 17 arter): ~{format_eta(est_full)}")
    print("\n  Art        | Block |  Pins | 6km-celler")
    print("  -------------------------------------")
    for sp in species_list:
        print(f"  {sp:10s} | {sp_blocks[sp]:5d} | {sp_totals[sp]:5d} | {len(ov_acc[sp]):5d}")


if __name__ == "__main__":
    main()
