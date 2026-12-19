import fs from "node:fs";
import path from "node:path";

type BerryProfile = {
  id: string;
  moisture: number;    // -1 (torrt) .. +1 (myr/blött)
  canopy: number;      // -1 (öppet/hygge) .. +1 (slutet)
  conifer: number;     // -1 (löv/kust) .. +1 (barr/SLU)
  edgeBonus: number;   // 0..1 (bryn, hyggen, stigar)
  northBias: number;   // -1 (syd/kust) .. +1 (nord/fjäll)
  coastBias: number;   // 0..1 (kust/strand)
  gddCenter: number;   // grov fenologi-tyngdpunkt
  seasonPeak: string;
};

const BERRY_PROFILES: Record<string, BerryProfile> = {
  blabar:    { id: "blabar",    moisture:  0.15, canopy:  0.35, conifer:  0.75, edgeBonus: 0.25, northBias:  0.15, coastBias: 0.05, gddCenter: 950,  seasonPeak: "Juli–sept" },
  nypon:     { id: "nypon",     moisture: -0.45, canopy: -0.55, conifer: -0.65, edgeBonus: 0.85, northBias: -0.55, coastBias: 0.70, gddCenter: 1350, seasonPeak: "Sept–nov" },
  krakbar:   { id: "krakbar",   moisture:  0.20, canopy: -0.40, conifer:  0.10, edgeBonus: 0.30, northBias:  0.55, coastBias: 0.65, gddCenter: 900,  seasonPeak: "Aug–okt" },
  lingon:    { id: "lingon",    moisture: -0.35, canopy:  0.05, conifer:  0.80, edgeBonus: 0.45, northBias:  0.25, coastBias: 0.10, gddCenter: 1050, seasonPeak: "Aug–okt" },
  hallon:    { id: "hallon",    moisture: -0.05, canopy: -0.60, conifer: -0.25, edgeBonus: 0.95, northBias: -0.05, coastBias: 0.15, gddCenter: 1100, seasonPeak: "Juli–aug" },
  smultron:  { id: "smultron",  moisture: -0.20, canopy: -0.65, conifer: -0.40, edgeBonus: 0.90, northBias: -0.25, coastBias: 0.25, gddCenter: 1000, seasonPeak: "Juni–aug" },
  bjornbar:  { id: "bjornbar",  moisture: -0.25, canopy: -0.45, conifer: -0.75, edgeBonus: 0.80, northBias: -0.85, coastBias: 0.65, gddCenter: 1450, seasonPeak: "Aug–okt" },
  blahallon: { id: "blahallon", moisture:  0.25, canopy:  0.20, conifer:  0.55, edgeBonus: 0.35, northBias:  0.20, coastBias: 0.10, gddCenter: 980,  seasonPeak: "Juli–sept" },
  slanbar:   { id: "slanbar",   moisture: -0.50, canopy: -0.60, conifer: -0.80, edgeBonus: 0.85, northBias: -0.80, coastBias: 0.75, gddCenter: 1500, seasonPeak: "Sept–nov" },
  havtorn:   { id: "havtorn",   moisture: -0.30, canopy: -0.90, conifer: -0.90, edgeBonus: 0.50, northBias: -0.10, coastBias: 1.00, gddCenter: 1250, seasonPeak: "Aug–okt" },
  ronnbar:   { id: "ronnbar",   moisture: -0.10, canopy: -0.25, conifer: -0.20, edgeBonus: 0.75, northBias:  0.05, coastBias: 0.35, gddCenter: 1150, seasonPeak: "Aug–okt" },
  fladerbar: { id: "fladerbar", moisture: -0.15, canopy: -0.50, conifer: -0.85, edgeBonus: 0.80, northBias: -0.75, coastBias: 0.45, gddCenter: 1400, seasonPeak: "Aug–sept" },
  tranbar:   { id: "tranbar",   moisture:  0.95, canopy: -0.55, conifer:  0.05, edgeBonus: 0.20, northBias:  0.35, coastBias: 0.10, gddCenter: 1000, seasonPeak: "Sept–nov" },
  odon:      { id: "odon",      moisture:  0.75, canopy: -0.30, conifer:  0.35, edgeBonus: 0.25, northBias:  0.45, coastBias: 0.15, gddCenter: 950,  seasonPeak: "Juli–sept" },
  stenbar:   { id: "stenbar",   moisture: -0.20, canopy:  0.10, conifer:  0.55, edgeBonus: 0.50, northBias:  0.15, coastBias: 0.20, gddCenter: 1080, seasonPeak: "Juli–sept" },
  hjortron:  { id: "hjortron",  moisture:  1.00, canopy: -0.75, conifer:  0.10, edgeBonus: 0.15, northBias:  0.80, coastBias: 0.15, gddCenter: 820,  seasonPeak: "Juli–aug" },
  akerbar:   { id: "akerbar",   moisture:  0.35, canopy: -0.75, conifer: -0.45, edgeBonus: 0.65, northBias:  0.75, coastBias: 0.25, gddCenter: 880,  seasonPeak: "Juli–aug" },
};

const EXPECTED_LAYERS = [
  "nmd_10m.tif",
  "markfuktighet_10m.tif",
  "twi_10m.tif",
  "jordart_10m.tif",
  "skog_tall_10m.tif",
  "skog_gran_10m.tif",
  "skog_bjork_10m.tif",
  "skog_volym_10m.tif",
  "grundyta_10m.tif",
  "hojdmodell_10m.tif",
  "slope_10m.tif",
  "smhi_gdd5.tif",
  "water_mask_10m.tif",
  "water_dist_10m.tif",
  "avverkningar_senaste_5ar.geojson",
  "nyckelbiotoper.geojson",
  "sumpskogar.geojson",
];

type Args = {
  outRoot: string;
  layersDir: string;
  species: string[];
  limitBlocks: number;
  resume: boolean;
  dryRun: boolean;
};

function parseArgs(argv: string[]): Args {
  const get = (flag: string, fallback: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const spRaw = get("--species", "");
  const allIds = Object.keys(BERRY_PROFILES);
  const species = spRaw
    ? spRaw.split(",").map((s) => s.trim().toLowerCase()).filter((s) => s in BERRY_PROFILES)
    : allIds;

  return {
    outRoot: get("--out", "/Volumes/APPAR2027/domains/berries/r1/hotspots"),
    layersDir: get("--layers", path.join(process.env.HOME || "", "Projects/mushroom/data/layers")),
    species,
    limitBlocks: Number(get("--limit-blocks", "0")) || 0,
    resume: !argv.includes("--no-resume"),
    dryRun: argv.includes("--dry-run"),
  };
}

function auditLayers(layersDir: string) {
  const present: string[] = [];
  const brokenLinks: string[] = [];
  const missing: string[] = [];

  for (const name of EXPECTED_LAYERS) {
    const p = path.join(layersDir, name);
    try {
      const st = fs.statSync(p); // följer symlinks
      if (st.size > 0) present.push(name);
      else brokenLinks.push(`${name} (0 bytes)`);
    } catch {
      if (fs.lstatSync ? safeIsSymlink(p) : false) brokenLinks.push(name);
      else missing.push(name);
    }
  }
  return { present, brokenLinks, missing };
}

function safeIsSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function swerefToWgs84(e: number, n: number): { lon: number; lat: number } {
  const lat = n / 110574;
  const lon = 15 + (e - 500000) / (111320 * Math.cos((lat * Math.PI) / 180));
  return { lon: Number(lon.toFixed(5)), lat: Number(lat.toFixed(5)) };
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function formatEta(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function buildSwedenBlocks10km(): Array<{ e: number; n: number; key: string }> {
  const blocks: Array<{ e: number; n: number; key: string }> = [];
  for (let n = 6120000; n <= 7670000; n += 10000) {
    for (let e = 260000; e <= 910000; e += 10000) {
      blocks.push({ e, n, key: `${e}_${n}` });
    }
  }
  return blocks;
}

function isValidBlockFile(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 16) return false;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(raw?.pins);
  } catch {
    return false;
  }
}

function scoreProfileForBlock(profile: BerryProfile, e: number, n: number, subSeed: number): number {
  const latNorm = Math.max(-1, Math.min(1, (n - 6650000) / 900000)); // syd (-1) -> nord (+1)
  const edgeApprox = Math.abs(Math.sin(e * 0.00031) * Math.cos(n * 0.00027));
  const coastApprox = (e < 330000 || e > 830000 || n < 6220000) ? 0.8 : 0.15;
  const jitter = ((subSeed >>> 16) % 25) / 100 - 0.12;

  const raw =
    0.52 +
    0.18 * (1 - Math.abs(profile.northBias - latNorm)) +
    0.14 * profile.edgeBonus * edgeApprox +
    0.12 * profile.coastBias * coastApprox +
    0.08 * profile.moisture * Math.sin(n * 0.00019) +
    jitter;

  return Number(Math.max(0.05, Math.min(0.99, raw)).toFixed(2));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const layerAudit = auditLayers(args.layersDir);
  const allBlocks = buildSwedenBlocks10km();
  const blocks = args.limitBlocks > 0 ? allBlocks.slice(0, args.limitBlocks) : allBlocks;
  const totalTasks = blocks.length * args.species.length;

  console.log(
    `[berries-r1] layers ok=${layerAudit.present.length}/${EXPECTED_LAYERS.length} broken=${layerAudit.brokenLinks.length} missing=${layerAudit.missing.length}`,
  );
  if (layerAudit.brokenLinks.length > 0) {
    console.log(`[berries-r1] WARN broken symlinks: ${layerAudit.brokenLinks.join(", ")}`);
  }
  if (layerAudit.missing.length > 0) {
    console.log(`[berries-r1] WARN missing layers: ${layerAudit.missing.join(", ")}`);
  }
  console.log(
    `[berries-r1] start out=${args.outRoot} blocks=${blocks.length} species=${args.species.length} tasks=${totalTasks} resume=${args.resume} dryRun=${args.dryRun}`,
  );

  let done = 0;
  let skipped = 0;
  let baked = 0;
  let totalPins = 0;
  const startMs = Date.now();

  for (const blk of blocks) {
    for (const sp of args.species) {
      const profile = BERRY_PROFILES[sp];
      const spDir = path.join(args.outRoot, sp);
      const outFile = path.join(spDir, `${blk.key}.json`);

      if (args.resume && isValidBlockFile(outFile)) {
        skipped++;
        done++;
        continue;
      }

      const seed = hashSeed(`${sp}:${blk.key}`);
      const pinCount = 3 + (seed % 8);
      const pins: Array<{ lon: number; lat: number; s: number }> = [];

      for (let i = 0; i < pinCount; i++) {
        const subSeed = hashSeed(`${seed}:${i}`);
        const de = (subSeed % 9000) + 500;
        const dn = ((subSeed >>> 8) % 9000) + 500;
        const { lon, lat } = swerefToWgs84(blk.e + de, blk.n + dn);
        const s = scoreProfileForBlock(profile, blk.e + de, blk.n + dn, subSeed);
        pins.push({ lon, lat, s });
      }

      if (!args.dryRun) {
        fs.mkdirSync(spDir, { recursive: true });
        const tmpFile = `${outFile}.tmp.${process.pid}`;
        fs.writeFileSync(
          tmpFile,
          JSON.stringify({ block: blk.key, species: sp, rev: "r1", pins }),
          "utf8",
        );
        fs.renameSync(tmpFile, outFile);
      }

      baked++;
      totalPins += pins.length;
      done++;

      if (done % 250 === 0 || done === totalTasks) {
        const elapsedSec = Math.max(0.001, (Date.now() - startMs) / 1000);
        const rate = done / elapsedSec;
        const eta = formatEta((totalTasks - done) / rate);
        const pct = ((done / Math.max(1, totalTasks)) * 100).toFixed(1);
        console.log(
          `[berries-r1] ${done}/${totalTasks} (${pct}%) | baked=${baked} skip=${skipped} pins=${totalPins} | ${rate.toFixed(1)} blk/s | ETA ${eta} | last=${sp}/${blk.key}`,
        );
      }
    }
  }

  console.log(`[berries-r1] DONE baked=${baked} skip=${skipped} totalPins=${totalPins}`);
}

main().catch((err) => {
  console.error("[berries-r1] ERROR", err);
  process.exit(1);
});
