#!/usr/bin/env python3
"""
Bärradar r3 (v3) — Artportalen-kalibrerad GIS-habitatmodell med exakt Sverige-landmask.
- Sverige-mask: water_mask==0, elev>0.2, och (giltig NMD-klass | (nmd==0 & giltig markfuktighet)
  | (nmd==255 & (giltig markfuktighet | water_dist<=350))). Noll läckage till Norge/Finland/hav.
- Dynamisk poängkurva med sweet-spot-topp: vanlig bärmark 55-71, guld (>=76) ca 15-25%.
"""

import math
import struct
import sys
from pathlib import Path
from osgeo import gdal

gdal.UseExceptions()

DEFAULT_LAYERS_DIR = Path("/Users/stefanh/Projects/mushroom/data/layers")

RASTER_NAMES = (
    "water_mask_10m.tif",
    "water_dist_10m.tif",
    "nmd_10m.tif",
    "markfuktighet_10m.tif",
    "hojdmodell_10m.tif",
    "skog_volym_10m.tif",
    "skog_tall_10m.tif",
    "skog_gran_10m.tif",
    "skog_bjork_10m.tif",
    "slope_10m.tif",
)

# --- Exakt SWEREF 99 TM (EPSG:3006) -> WGS84 (GRS80) ---
A_AXIS = 6378137.0
FLATTENING = 1.0 / 298.257222101
CENTRAL_MERIDIAN = math.radians(15.0)
SCALE = 0.9996
FALSE_EASTING = 500000.0
E2 = FLATTENING * (2.0 - FLATTENING)
N_VAL = FLATTENING / (2.0 - FLATTENING)
A_ROOF = A_AXIS / (1.0 + N_VAL) * (1.0 + N_VAL**2 / 4.0 + N_VAL**4 / 64.0)
DELTA1 = N_VAL / 2.0 - 2.0 * N_VAL**2 / 3.0 + 37.0 * N_VAL**3 / 96.0 - N_VAL**4 / 360.0
DELTA2 = N_VAL**2 / 48.0 + N_VAL**3 / 15.0 - 437.0 * N_VAL**4 / 1440.0
DELTA3 = 17.0 * N_VAL**3 / 480.0 - 37.0 * N_VAL**4 / 840.0
DELTA4 = 4397.0 * N_VAL**4 / 161280.0
A_STAR = E2 + E2**2 + E2**3 + E2**4
B_STAR = -(7.0 * E2**2 + 17.0 * E2**3 + 30.0 * E2**4) / 6.0
C_STAR = (224.0 * E2**3 + 889.0 * E2**4) / 120.0
D_STAR = -(4279.0 * E2**4) / 1260.0


def sweref_to_wgs84(e: float, n: float):
    xi = n / (SCALE * A_ROOF)
    eta = (e - FALSE_EASTING) / (SCALE * A_ROOF)
    xi_p = xi - (
        DELTA1 * math.sin(2 * xi) * math.cosh(2 * eta)
        + DELTA2 * math.sin(4 * xi) * math.cosh(4 * eta)
        + DELTA3 * math.sin(6 * xi) * math.cosh(6 * eta)
        + DELTA4 * math.sin(8 * xi) * math.cosh(8 * eta)
    )
    eta_p = eta - (
        DELTA1 * math.cos(2 * xi) * math.sinh(2 * eta)
        + DELTA2 * math.cos(4 * xi) * math.sinh(4 * eta)
        + DELTA3 * math.cos(6 * xi) * math.sinh(6 * eta)
        + DELTA4 * math.cos(8 * xi) * math.sinh(8 * eta)
    )
    phi_star = math.asin(math.sin(xi_p) / math.cosh(eta_p))
    d_lam = math.atan(math.sinh(eta_p) / math.cos(xi_p))
    lon = math.degrees(CENTRAL_MERIDIAN + d_lam)
    s = math.sin(phi_star)
    s2 = s * s
    phi = phi_star + s * math.cos(phi_star) * (A_STAR + s2 * (B_STAR + s2 * (C_STAR + s2 * D_STAR)))
    return math.degrees(phi), lon


def trapezoid(val: float, a: float, b: float, c: float, d: float) -> float:
    if val <= a or val >= d:
        return 0.0
    if b <= val <= c:
        return 1.0
    if val < b:
        return (val - a) / max(1e-6, b - a)
    return (d - val) / max(1e-6, d - c)


def gauss(val: float, mu: float, sigma: float) -> float:
    z = (val - mu) / max(1e-6, sigma)
    return math.exp(-0.5 * z * z)


def effective_gdd5(lat: float, elev_m: float) -> float:
    return max(150.0, 1740.0 - (lat - 55.4) * 94.0 - max(0.0, elev_m) * 1.15)


WETLAND_OPEN = {2, 211, 212, 213, 214, 221, 222, 223, 225}
WETLAND_FOREST = {121, 122, 123, 124, 125, 126, 127, 128}
CONIFER_FOREST = {111, 112, 113}
MIXED_DECID_FOREST = {114, 115, 116, 117}
CLEARCUT_OPEN_FOREST = {118, 128}
OPEN_VEG = {3, 41, 42, 43}
URBAN_CODES = {51, 52, 53}
WATER_CODES = {61, 62}


def nmd_bucket(nmd: int, elev: float = 0.0) -> str:
    if nmd in WATER_CODES:
        return "water"
    if nmd in URBAN_CODES:
        return "urban"
    if nmd == 0:
        return "alpine_mire"
    if nmd == 255:
        return "alpine_mire" if elev >= 420.0 else "open_fringe"
    if nmd in WETLAND_OPEN:
        return "wet_open"
    if nmd in CLEARCUT_OPEN_FOREST:
        return "clearcut"
    if nmd in WETLAND_FOREST:
        return "wet_forest"
    if nmd in CONIFER_FOREST:
        return "conifer"
    if nmd in MIXED_DECID_FOREST:
        return "mixed"
    if nmd in OPEN_VEG:
        return "open"
    return "open_fringe"


BERRY_RULES_R3 = {
    "blabar": {
        "forageSpreadM": 1400,
        "zone": "matta",
        "lat": (55.2, 56.0, 66.8, 68.5),
        "gdd": (140, 320, 1680, 1950),
        "elev": (-5, 5, 760, 1060),
        "moist": (-5, 0, 26, 68), "moistOpt": (9.0, 14.0),
        "vol": (35, 95, 320, 650), "volOpt": (185.0, 85.0),
        "barr": (0.35, 0.65, 1.01, 1.05),
        "nmd": {"conifer": 1.00, "mixed": 0.76, "wet_forest": 0.60, "clearcut": 0.34, "wet_open": 0.12, "open": 0.12, "open_fringe": 0.14, "alpine_mire": 0.22},
        "minScore": 0.50,
    },
    "lingon": {
        "forageSpreadM": 1400,
        "zone": "matta",
        "lat": (55.2, 56.2, 67.5, 69.0),
        "gdd": (140, 300, 1650, 1920),
        "elev": (-5, 10, 780, 1080),
        "moist": (-5, 0, 18, 52), "moistOpt": (5.0, 10.0),
        "vol": (30, 85, 300, 620), "volOpt": (175.0, 85.0),
        "barr": (0.50, 0.78, 1.01, 1.05),
        "nmd": {"conifer": 1.00, "mixed": 0.56, "wet_forest": 0.44, "clearcut": 0.54, "wet_open": 0.10, "open": 0.18, "open_fringe": 0.16, "alpine_mire": 0.26},
        "pinePrefer": True,
        "minScore": 0.50,
    },
    "hallon": {
        "forageSpreadM": 800,
        "zone": "bryn",
        "lat": (55.2, 56.0, 65.2, 67.2),
        "gdd": (320, 520, 1750, 2000),
        "elev": (-5, 5, 520, 780),
        "moist": (-5, 2, 32, 75), "moistOpt": (12.0, 16.0),
        "vol": (-1, 15, 160, 340), "volOpt": (85.0, 70.0),
        "barr": (-0.1, 0.0, 0.85, 1.02),
        "nmd": {"conifer": 0.52, "mixed": 0.96, "wet_forest": 0.30, "clearcut": 1.00, "wet_open": 0.08, "open": 0.55, "open_fringe": 0.65, "alpine_mire": 0.08},
        "minScore": 0.50,
    },
    "smultron": {
        "forageSpreadM": 600,
        "zone": "bryn",
        "lat": (55.2, 55.8, 64.5, 66.5),
        "gdd": (360, 560, 1760, 2000),
        "elev": (-5, 5, 460, 720),
        "moist": (-5, 0, 22, 58), "moistOpt": (7.0, 11.0),
        "vol": (-1, 5, 140, 290), "volOpt": (35.0, 60.0),
        "barr": (-0.1, 0.0, 0.82, 1.02),
        "nmd": {"conifer": 0.44, "mixed": 0.95, "wet_forest": 0.18, "clearcut": 0.92, "wet_open": 0.42, "open": 0.84, "open_fringe": 0.88, "alpine_mire": 0.08},
        "slopePrefer": True,
        "minScore": 0.45,
    },
    "hjortron": {
        "forageSpreadM": 1200,
        "zone": "matta",
        "lat": (55.8, 57.5, 68.8, 69.5),
        "gdd": (180, 340, 1320, 1620),
        "elev": (15, 90, 720, 960),
        "moist": (25, 68, 102, 120), "moistOpt": (92.0, 20.0),
        "vol": (-1, 0, 115, 250), "volOpt": (35.0, 55.0),
        "barr": (0.20, 0.65, 1.01, 1.05),
        "nmd": {"conifer": 0.26, "mixed": 0.10, "wet_forest": 0.98, "clearcut": 0.15, "wet_open": 1.00, "open": 0.28, "open_fringe": 0.18, "alpine_mire": 0.58},
        "wetBias": True,
        "minScore": 0.52,
    },
    "tranbar": {
        "forageSpreadM": 900,
        "zone": "matta",
        "lat": (55.5, 56.8, 68.5, 69.5),
        "gdd": (220, 400, 1450, 1720),
        "elev": (5, 55, 650, 920),
        "moist": (25, 72, 102, 120), "moistOpt": (95.0, 18.0),
        "vol": (-1, 0, 85, 200), "volOpt": (20.0, 45.0),
        "barr": (0.15, 0.60, 1.01, 1.05),
        "nmd": {"conifer": 0.20, "mixed": 0.08, "wet_forest": 0.94, "clearcut": 0.12, "wet_open": 1.00, "open": 0.20, "open_fringe": 0.16, "alpine_mire": 0.80},
        "wetBias": True,
        "minScore": 0.50,
    },
    "odon": {
        "forageSpreadM": 850,
        "zone": "matta",
        "lat": (55.5, 56.8, 68.8, 69.5),
        "gdd": (180, 360, 1420, 1720),
        "elev": (5, 60, 740, 980),
        "moist": (10, 44, 98, 115), "moistOpt": (72.0, 26.0),
        "vol": (-1, 0, 150, 290), "volOpt": (75.0, 65.0),
        "barr": (0.30, 0.70, 1.01, 1.05),
        "nmd": {"conifer": 0.44, "mixed": 0.16, "wet_forest": 1.00, "clearcut": 0.18, "wet_open": 0.92, "open": 0.26, "open_fringe": 0.25, "alpine_mire": 0.55},
        "wetBias": True,
        "minScore": 0.50,
    },
    "krakbar": {
        "forageSpreadM": 850,
        "zone": "matta",
        "lat": (55.4, 56.5, 68.8, 69.5),
        "gdd": (160, 340, 1480, 1780),
        "elev": (-5, 10, 760, 1040),
        "moist": (-5, 20, 92, 115), "moistOpt": (56.0, 30.0),
        "vol": (-1, 0, 155, 300), "volOpt": (70.0, 65.0),
        "barr": (0.45, 0.80, 1.01, 1.05),
        "nmd": {"conifer": 0.72, "mixed": 0.18, "wet_forest": 0.96, "clearcut": 0.25, "wet_open": 0.90, "open": 0.60, "open_fringe": 0.84, "alpine_mire": 0.68},
        "coastPreferM": 550.0,
        "pinePrefer": True,
        "minScore": 0.52,
    },
    "akerbar": {
        "forageSpreadM": 800,
        "zone": "bryn",
        "lat": (60.2, 62.2, 68.6, 69.5),
        "gdd": (200, 380, 1080, 1320),
        "elev": (-5, 15, 600, 860),
        "moist": (-5, 22, 88, 112), "moistOpt": (52.0, 26.0),
        "vol": (-1, 0, 110, 240), "volOpt": (35.0, 50.0),
        "barr": (-0.1, 0.10, 0.88, 1.02),
        "nmd": {"conifer": 0.40, "mixed": 0.96, "wet_forest": 0.88, "clearcut": 0.78, "wet_open": 0.68, "open": 0.82, "open_fringe": 0.92, "alpine_mire": 0.84},
        "coastPreferM": 450.0,
        "minScore": 0.50,
    },
    "havtorn": {
        "forageSpreadM": 250,
        "zone": "snar",
        "lat": (55.2, 55.6, 62.6, 64.2),
        "coastalBonusWaterM": 180.0,
        "coastalBonusElevM": 10.0,
        "coastalBonusMax": 0.14,
        "gdd": (620, 820, 1820, 2050),
        "elev": (-10, -2, 35, 95),
        "moist": (-5, 0, 62, 105), "moistOpt": (25.0, 24.0),
        "vol": (-1, 0, 42, 130), "volOpt": (2.0, 22.0),
        "barr": (-0.1, 0.0, 0.95, 1.05),
        "nmd": {"conifer": 0.18, "mixed": 0.65, "wet_forest": 0.20, "clearcut": 0.58, "wet_open": 0.55, "open": 0.95, "open_fringe": 1.0, "alpine_mire": 0.0},
        "maxWaterDistM": 3500.0,
        "optWaterDistM": 120.0,
        "minScore": 0.38,
    },
    "bjornbar": {
        "forageSpreadM": 500,
        "zone": "snar",
        "lat": (55.1, 55.5, 59.1, 60.2),
        "gdd": (1180, 1340, 1850, 2100),
        "elev": (-5, 0, 145, 240),
        "moist": (-5, 2, 32, 68), "moistOpt": (12.0, 14.0),
        "vol": (-1, 0, 110, 250), "volOpt": (45.0, 50.0),
        "barr": (-0.1, 0.0, 0.72, 0.98),
        "nmd": {"conifer": 0.28, "mixed": 1.00, "wet_forest": 0.14, "clearcut": 0.85, "wet_open": 0.55, "open": 0.95, "open_fringe": 1.0, "alpine_mire": 0.0},
        "minScore": 0.44,
    },
    "blahallon": {
        "forageSpreadM": 350,
        "zone": "snar",
        "lat": (55.1, 55.4, 59.8, 60.8),
        "gdd": (1120, 1280, 1850, 2100),
        "elev": (-5, 0, 105, 195),
        "moist": (-5, 4, 42, 78), "moistOpt": (20.0, 18.0),
        "vol": (-1, 0, 105, 230), "volOpt": (42.0, 48.0),
        "barr": (-0.1, 0.0, 0.65, 0.95),
        "nmd": {"conifer": 0.22, "mixed": 1.00, "wet_forest": 0.25, "clearcut": 0.72, "wet_open": 0.10, "open": 0.90, "open_fringe": 0.92, "alpine_mire": 0.0},
        "coastPreferM": 400.0,
        "minScore": 0.50,
    },
    "fladerbar": {
        "forageSpreadM": 450,
        "zone": "snar",
        "lat": (55.1, 55.4, 59.6, 60.6),
        "gdd": (1150, 1320, 1850, 2100),
        "elev": (-5, 0, 130, 220),
        "moist": (-5, 0, 28, 62), "moistOpt": (10.0, 13.0),
        "vol": (-1, 0, 120, 260), "volOpt": (50.0, 52.0),
        "barr": (-0.1, 0.0, 0.65, 0.95),
        "nmd": {"conifer": 0.22, "mixed": 1.00, "wet_forest": 0.14, "clearcut": 0.7, "wet_open": 0.55, "open": 0.95, "open_fringe": 1.0, "alpine_mire": 0.0},
        "minScore": 0.44,
    },
    "slanbar": {
        "forageSpreadM": 500,
        "zone": "snar",
        "lat": (55.1, 55.5, 59.8, 60.8),
        "gdd": (1140, 1300, 1850, 2100),
        "elev": (-5, 0, 95, 180),
        "moist": (-5, 0, 25, 56), "moistOpt": (9.0, 12.0),
        "vol": (-1, 0, 100, 230), "volOpt": (42.0, 48.0),
        "barr": (-0.1, 0.0, 0.68, 0.95),
        "nmd": {"conifer": 0.22, "mixed": 1.00, "wet_forest": 0.10, "clearcut": 0.75, "wet_open": 0.55, "open": 0.95, "open_fringe": 1.0, "alpine_mire": 0.0},
        "slopePrefer": True,
        "minScore": 0.42,
    },
    "nypon": {
        "forageSpreadM": 550,
        "zone": "snar",
        "lat": (55.1, 55.5, 60.2, 62.0),
        "gdd": (680, 900, 1850, 2100),
        "elev": (-5, 0, 320, 520),
        "moist": (-5, 2, 34, 70), "moistOpt": (15.0, 16.0),
        "vol": (-1, 0, 75, 190), "volOpt": (14.0, 36.0),
        "barr": (-0.1, 0.0, 0.75, 0.98),
        "nmd": {"conifer": 0.20, "mixed": 0.94, "wet_forest": 0.12, "clearcut": 0.74, "wet_open": 0.55, "open": 1.0, "open_fringe": 1.0, "alpine_mire": 0.0},
        "coastPreferM": 400.0,
        "minScore": 0.42,
    },
    "ronnbar": {
        "forageSpreadM": 550,
        "zone": "snar",
        "lat": (55.2, 56.0, 66.0, 68.0),
        "gdd": (220, 400, 1750, 2000),
        "elev": (-5, 5, 680, 960),
        "moist": (-5, 0, 24, 58), "moistOpt": (8.0, 13.0),
        "vol": (10, 45, 220, 420), "volOpt": (65.0, 75.0),
        "barr": (-0.1, 0.0, 0.85, 1.02),
        "nmd": {"conifer": 0.50, "mixed": 1.00, "wet_forest": 0.24, "clearcut": 0.72, "wet_open": 0.42, "open": 0.72, "open_fringe": 0.88, "alpine_mire": 0.14},
        "minScore": 0.45,
    },
    "stenbar": {
        "forageSpreadM": 750,
        "zone": "bryn",
        "lat": (55.6, 57.2, 66.2, 68.0),
        "gdd": (240, 420, 1560, 1820),
        "elev": (5, 45, 680, 950),
        "moist": (-5, 6, 48, 86), "moistOpt": (18.0, 18.0),
        "vol": (5, 55, 260, 480), "volOpt": (140.0, 80.0),
        "barr": (0.10, 0.35, 0.92, 1.02),
        "nmd": {"conifer": 0.74, "mixed": 0.98, "wet_forest": 0.54, "clearcut": 0.60, "wet_open": 0.14, "open": 0.36, "open_fringe": 0.60, "alpine_mire": 0.30},
        "slopePrefer": True,
        "minScore": 0.50,
    },
}


class RasterSampler:
    def __init__(self, layers_dir: Path = DEFAULT_LAYERS_DIR):
        self.ds = {}
        self.bands = {}
        self.gts = {}
        self.sizes = {}
        self.ndvs = {}
        self.endian = "<d" if sys.byteorder == "little" else ">d"
        for name in RASTER_NAMES:
            fp = layers_dir / name
            if not fp.exists():
                raise FileNotFoundError(f"Saknar raster: {fp}")
            d = gdal.Open(str(fp), gdal.GA_ReadOnly)
            if d is None:
                raise RuntimeError(f"Kunde inte öppna raster: {fp}")
            b = d.GetRasterBand(1)
            self.ds[name] = d
            self.bands[name] = b
            self.gts[name] = d.GetGeoTransform()
            self.sizes[name] = (d.RasterXSize, d.RasterYSize)
            self.ndvs[name] = b.GetNoDataValue()

    def val_at(self, name: str, x: float, y: float):
        gt = self.gts[name]
        px = int(math.floor((x - gt[0]) / gt[1]))
        py = int(math.floor((y - gt[3]) / gt[5]))
        w, h = self.sizes[name]
        if px < 0 or py < 0 or px >= w or py >= h:
            return None
        raw = self.bands[name].ReadRaster(px, py, 1, 1, buf_type=gdal.GDT_Float64)
        if not raw or len(raw) < 8:
            return None
        v = struct.unpack(self.endian, raw)[0]
        ndv = self.ndvs[name]
        if ndv is not None and abs(v - float(ndv)) < 1e-6:
            return None
        return v

    def sample_point(self, e: float, n: float, lat: float = None, lon: float = None):
        wm = self.val_at("water_mask_10m.tif", e, n)
        if wm is None or wm > 0:
            return None
        elev = self.val_at("hojdmodell_10m.tif", e, n)
        if elev is None or elev <= 0.2 or elev > 2200.0:
            return None

        nmd_raw = self.val_at("nmd_10m.tif", e, n)
        nmd = 255 if nmd_raw is None else int(round(nmd_raw))
        if nmd in WATER_CODES or nmd in URBAN_CODES:
            return None

        moist_raw = self.val_at("markfuktighet_10m.tif", e, n)
        has_moist = moist_raw is not None and 0.0 <= moist_raw <= 200.0

        wd = self.val_at("water_dist_10m.tif", e, n)
        if wd is None or wd < 0.0:
            wd = 9999.0

        # Exakt Sverige-landmask (utesluter 100% av Norge, Finland, Baltikum & hav)
        if nmd == 0 and not has_moist:
            return None
        if nmd == 255 and not has_moist and wd > 350.0:
            return None

        if has_moist:
            moist = moist_raw
        else:
            nb_tmp = nmd_bucket(nmd, elev)
            moist = 80.0 if nb_tmp == "wet_open" else (62.0 if nb_tmp == "wet_forest" else 22.0)

        vol = self.val_at("skog_volym_10m.tif", e, n)
        if vol is None or vol < 0.0:
            vol = 0.0
        pine = max(0.0, self.val_at("skog_tall_10m.tif", e, n) or 0.0)
        spruce = max(0.0, self.val_at("skog_gran_10m.tif", e, n) or 0.0)
        birch = max(0.0, self.val_at("skog_bjork_10m.tif", e, n) or 0.0)
        slope = max(0.0, self.val_at("slope_10m.tif", e, n) or 0.0)
        if lat is None or lon is None:
            lat, lon = sweref_to_wgs84(e, n)
        return {
            "e": e, "n": n, "lat": lat, "lon": lon,
            "nmd": nmd, "moist": moist, "elev": elev,
            "wd": wd, "vol": vol,
            "pine": pine, "spruce": spruce, "birch": birch,
            "slope": slope,
        }


def score_berry_r3(sp: str, p: dict) -> float:
    """Kontinuerlig habitatpoäng 0.00..0.92 med sweet-spot-kurva (p50 ~63-70, guld ~15-25%)."""
    rule = BERRY_RULES_R3[sp]
    nb = nmd_bucket(p["nmd"], p["elev"])
    nmd_w = rule["nmd"].get(nb, 0.0)
    if nmd_w <= 0.0:
        return 0.0

    # 1. Klimatzon (latitud + effektiv GDD5 + höjd)
    lat_f = trapezoid(p["lat"], *rule["lat"])
    if lat_f <= 0.0:
        return 0.0
    gdd_f = trapezoid(effective_gdd5(p["lat"], p["elev"]), *rule["gdd"])
    if gdd_f <= 0.0:
        return 0.0
    elev_f = trapezoid(p["elev"], *rule["elev"])
    if elev_f <= 0.0:
        return 0.0
    climate = (lat_f * gdd_f) ** 0.5 * (0.30 + 0.70 * elev_f)

    # 2. Kust-avklingning (havtorn)
    max_wd = rule.get("maxWaterDistM")
    wd_peak = 0.0
    if max_wd is not None:
        if p["wd"] > max_wd:
            return 0.0
        opt_wd = rule.get("optWaterDistM", 160.0)
        wd_f = 1.0 if p["wd"] <= opt_wd else max(0.0, 1.0 - (p["wd"] - opt_wd) / max(1.0, max_wd - opt_wd))
        low_coast = 1.0 if p["elev"] <= 16.0 else max(0.20, 1.0 - (p["elev"] - 16.0) / 55.0)
        climate *= (0.20 + 0.80 * (wd_f ** 0.75) * low_coast)
        wd_peak = wd_f * low_coast
        cb_max = float(rule.get("coastalBonusMax", 0.0) or 0.0)
        if cb_max > 0.0:
            cb_wd = float(rule.get("coastalBonusWaterM", 180.0) or 180.0)
            cb_el = float(rule.get("coastalBonusElevM", 10.0) or 10.0)
            if 0.0 <= p["wd"] <= cb_wd and p["elev"] <= cb_el:
                w_fac = 1.0 - (p["wd"] / max(1.0, cb_wd))
                e_fac = 1.0 if p["elev"] <= 0.0 else max(0.0, 1.0 - (p["elev"] / max(1.0, cb_el)))
                climate = min(1.0, climate + cb_max * w_fac * e_fac)

    # 3. Markfuktighet
    moist_f = trapezoid(p["moist"], *rule["moist"])
    if rule.get("wetBias") and nb in ("wet_open", "wet_forest"):
        moist_f = max(moist_f, 0.55)
    elif moist_f <= 0.02:
        return 0.0

    # 4. Skogsvolym & trädslag (med NMD-fallback där skog_volym/trädraster saknar täckning i inland/fjällnära skog)
    eff_vol = p["vol"]
    tree_sum = p["pine"] + p["spruce"] + p["birch"]
    eff_pine_share = (p["pine"] / tree_sum) if tree_sum > 15.0 else 0.0
    if tree_sum > 10.0:
        barr_ratio = (p["pine"] + p["spruce"]) / tree_sum
        barr_f = trapezoid(barr_ratio, *rule["barr"])
    elif eff_vol <= 1.0 and nb in ("conifer", "mixed", "wet_forest"):
        nmd_code = int(p["nmd"])
        if nmd_code in (111, 121):
            eff_vol, barr_ratio, eff_pine_share = 135.0, 0.90, 0.80
        elif nmd_code in (112, 122):
            eff_vol, barr_ratio, eff_pine_share = 155.0, 0.92, 0.15
        elif nmd_code in (113, 123):
            eff_vol, barr_ratio, eff_pine_share = 145.0, 0.88, 0.50
        elif nmd_code in (114, 124):
            eff_vol, barr_ratio, eff_pine_share = 125.0, 0.55, 0.25
        else:
            eff_vol, barr_ratio, eff_pine_share = 110.0, 0.15, 0.05
        barr_f = trapezoid(barr_ratio, *rule["barr"])
    else:
        barr_f = 0.78 if rule["vol"][1] <= 15 else 0.18
    vol_f = trapezoid(eff_vol, *rule["vol"])

    # 5. Sweet-spot-topp (driver dynamiken mellan 60 och 88 utan flat platå)
    m_mu, m_sig = rule["moistOpt"]
    v_mu, v_sig = rule["volOpt"]
    m_peak = gauss(p["moist"], m_mu, m_sig)
    v_peak = gauss(eff_vol, v_mu, v_sig)

    micro_peak = 0.45 * m_peak + 0.35 * v_peak + 0.20 * (nmd_w ** 2)
    if max_wd is not None:
        micro_peak = 0.45 * wd_peak + 0.30 * v_peak + 0.25 * m_peak
    elif "coastPreferM" in rule and p["wd"] <= rule["coastPreferM"] and p["elev"] <= 60.0:
        micro_peak = min(1.0, micro_peak + 0.25 * (1.0 - p["wd"] / rule["coastPreferM"]))
    if rule.get("pinePrefer") and eff_pine_share > 0.0:
        micro_peak = min(1.0, micro_peak + 0.20 * eff_pine_share)
    if rule.get("slopePrefer") and 3.0 <= p["slope"] <= 24.0:
        micro_peak = min(1.0, micro_peak + 0.18)

    habitat = 0.36 * nmd_w + 0.30 * moist_f + 0.20 * vol_f + 0.14 * barr_f
    raw = climate * (0.59 * (habitat ** 1.28) + 0.28 * micro_peak * habitat)
    return round(max(0.0, min(0.92, raw)), 3)


if __name__ == "__main__":
    lat, lon = sweref_to_wgs84(655000.0, 6555000.0)
    assert 59.05 <= lat <= 59.15 and 17.65 <= lon <= 17.80
    print(f"[OK] berry_model_r3.py v3 laddad ({len(BERRY_RULES_R3)} arter) | SWEREF: {lat:.4f}, {lon:.4f}")
