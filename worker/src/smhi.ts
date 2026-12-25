// SMHI-Cron i Workern: uppdelad morgon-batchning + rullande R2-lagring -> PNG-frames + weather/live.json.
// Alla appar läser färdigbakade filer från R2 (0 SMHI-anrop per användare).
// Rullande data i weather/staging/rain-batch-{0..4}.json rensar automatiskt dygn äldre än ROLLING_KEEP_DAYS.
import { encodePng } from "./png.js";
import { getR2Json, putR2Json, putR2Png, r2Prefix } from "./r2.js";
import { getLiveProfile } from "./live-profiles.js";
import type { Env } from "./cf-types.js";

const METOBS = "https://opendata-download-metobs.smhi.se/api/version/latest";
const BOUNDS = { minLon: 10.5, minLat: 55.0, maxLon: 24.5, maxLat: 69.5 };
const RW = 256, RH = 320;
const ALLOWED_DAYS = [14, 21, 28, 42] as const;
type RainSpan = (typeof ALLOWED_DAYS)[number];
// iOS använder de 3 senaste framesen; 4-5 frames per spann ger full animation och ryms inom 56 rullande dygn
const FRAMES_PER_DAYS: Record<RainSpan, number> = { 14: 5, 21: 5, 28: 5, 42: 4 };
const STEP_DAYS: Record<RainSpan, number> = { 14: 2, 21: 2, 28: 3, 42: 4 };
const SIGMA_M = 48000, DECAY_M = 75000, MAX_INTERP_M = 160000;
const MAX_DAILY_MM = 150;
// 42d + 3 steg × 4d = 54 dygn (+ 2 d marginal) -> äldre dygn slängs automatiskt vid varje uppdatering
const ROLLING_KEEP_DAYS = 56;
const RAIN_BATCH_COUNT = 5;
const MAX_TEMP_STATIONS = 36;

async function fetchJson(url: string, timeoutMs = 25000): Promise<unknown> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { "Accept-Encoding": "gzip" } });
    if (!r.ok) throw new Error(`SMHI ${r.status} ${url.slice(0, 90)}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

const dayOf = (x: string | Date) => (typeof x === "string" ? x : x.toISOString()).slice(0, 10);
const addDays = (day: string, k: number) => dayOf(new Date(new Date(day + "T12:00:00Z").getTime() + k * 86400000));

type Station = { id: string; lat: number; lon: number };
type StationPlan = {
  updatedAt: string;
  plannedDay: string;
  rainBatches: Station[][];
  tempStations: Station[];
};
type RainBatchStore = {
  updatedAt: string;
  fetchedDay: string;
  batchIndex: number;
  stations: Record<string, { lat: number; lon: number }>;
  days: Record<string, Record<string, number>>;
  fetchedOk: number;
  fetchedFail: number;
};
type TempPoint = {
  lat: number; lon: number; latest: number; mean7: number; mean21: number;
  min3: number; max3: number; min14: number; max14: number; thaw14: number; freeze14: number;
};
type TempBatchStore = {
  updatedAt: string;
  fetchedDay: string;
  points: TempPoint[];
};

const planKey = (prefix: string) => `${prefix}/weather/staging/plan.json`;
const rainBatchKey = (prefix: string, idx: number) => `${prefix}/weather/staging/rain-batch-${idx}.json`;
const tempBatchKey = (prefix: string) => `${prefix}/weather/staging/temp-batch.json`;

async function pickAllRainStations(): Promise<Station[]> {
  const j = (await fetchJson(`${METOBS}/parameter/5.json`, 35000)) as {
    station?: { key: unknown; summary?: string; active?: boolean }[];
  };
  const cell = 0.7;
  const byCell = new Map<string, Station>();
  for (const s of j.station ?? []) {
    const m = /Latitud:\s*(-?[\d.]+)\s+Longitud:\s*(-?[\d.]+)/.exec(s.summary ?? "");
    if (!m || s.active === false) continue;
    const lat = Number(m[1]), lon = Number(m[2]);
    if (lon < BOUNDS.minLon || lon > BOUNDS.maxLon || lat < BOUNDS.minLat || lat > BOUNDS.maxLat) continue;
    const k = `${Math.floor(lat / cell)}_${Math.floor(lon / cell)}`;
    if (!byCell.has(k)) byCell.set(k, { id: String(s.key), lat, lon });
  }
  return [...byCell.values()].sort((a, b) => a.lat - b.lat || a.lon - b.lon);
}

async function pickTempStations(): Promise<Station[]> {
  const j = (await fetchJson(`${METOBS}/parameter/2.json`, 35000)) as {
    station?: { key: unknown; summary?: string; active?: boolean }[];
  };
  const cell = 1.2;
  const byCell = new Map<string, Station>();
  for (const st of j.station ?? []) {
    const m = /Latitud:\s*(-?[\d.]+)\s+Longitud:\s*(-?[\d.]+)/.exec(st.summary ?? "");
    if (!m || st.active === false) continue;
    const lat = Number(m[1]), lon = Number(m[2]);
    if (lon < BOUNDS.minLon || lon > BOUNDS.maxLon || lat < BOUNDS.minLat || lat > BOUNDS.maxLat) continue;
    const k = `${Math.floor(lat / cell)}_${Math.floor(lon / cell)}`;
    if (!byCell.has(k)) byCell.set(k, { id: String(st.key), lat, lon });
  }
  const sorted = [...byCell.values()].sort((a, b) => a.lat - b.lat || a.lon - b.lon);
  if (sorted.length <= MAX_TEMP_STATIONS) return sorted;
  const step = sorted.length / MAX_TEMP_STATIONS;
  return Array.from({ length: MAX_TEMP_STATIONS }, (_, i) => sorted[Math.min(sorted.length - 1, Math.floor(i * step))]);
}

async function fetchRainStationDays(id: string): Promise<[string, number][]> {
  const j = (await fetchJson(`${METOBS}/parameter/5/station/${id}/period/latest-months/data.json`, 20000)) as {
    value?: { ref?: string; value?: string | number }[];
    values?: { ref?: string; value?: string | number }[];
  };
  const out: [string, number][] = [];
  for (const v of j.value ?? j.values ?? []) {
    if (!v.ref) continue;
    const mm = Number(v.value);
    if (Number.isFinite(mm) && mm >= 0 && mm <= MAX_DAILY_MM) out.push([dayOf(v.ref), mm]);
  }
  return out;
}

const SV_MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
function svShortDate(iso: string): string {
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  return m >= 1 && m <= 12 && d >= 1 ? `${d} ${SV_MONTHS[m - 1]}` : iso;
}

// IDW-splat till rutnät med riktig avståndsdämpning (minD2 -> ensamma stationer blir aldrig hårda 160 km-cirklar)
function splat(pts: { lat: number; lon: number; v: number }[], W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  const wsum = new Float32Array(W * H);
  const minD2Arr = new Float32Array(W * H).fill(1e18);
  const sig2 = 2 * SIGMA_M * SIGMA_M, dec2 = 2 * DECAY_M * DECAY_M;
  for (const p of pts) {
    const px = ((p.lon - BOUNDS.minLon) / (BOUNDS.maxLon - BOUNDS.minLon)) * W;
    const py = ((BOUNDS.maxLat - p.lat) / (BOUNDS.maxLat - BOUNDS.minLat)) * H;
    const mPerPxX = ((BOUNDS.maxLon - BOUNDS.minLon) * 111000 * Math.cos((p.lat * Math.PI) / 180)) / W;
    const mPerPxY = 111000 * ((BOUNDS.maxLat - BOUNDS.minLat) / H);
    const r = Math.ceil(Math.max(MAX_INTERP_M / mPerPxX, MAX_INTERP_M / mPerPxY));
    for (let yy = Math.max(0, Math.floor(py - r)); yy <= Math.min(H - 1, Math.ceil(py + r)); yy++) {
      for (let xx = Math.max(0, Math.floor(px - r)); xx <= Math.min(W - 1, Math.ceil(px + r)); xx++) {
        const dLon = (xx + 0.5 - px) * mPerPxX;
        const dLat = (yy + 0.5 - py) * mPerPxY;
        const d2 = dLon * dLon + dLat * dLat;
        if (d2 > MAX_INTERP_M * MAX_INTERP_M) continue;
        const k = yy * W + xx;
        if (d2 < minD2Arr[k]) minD2Arr[k] = d2;
        const w = Math.exp(-d2 / sig2);
        out[k] += w * p.v;
        wsum[k] += w;
      }
    }
  }
  for (let k = 0; k < W * H; k++) {
    if (wsum[k] > 1e-9) out[k] = (out[k] / wsum[k]) * Math.exp(-minD2Arr[k] / dec2);
  }
  return out;
}

function ramp(mmPerWeek: number): [number, number, number, number] {
  const stops: [number, number, number, number, number][] = [
    [0, 42, 132, 178, 0], [3, 42, 132, 178, 0], [10, 24, 96, 168, 107],
    [25, 18, 58, 138, 184], [50, 18, 58, 138, 224], [1e9, 18, 58, 138, 224],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [m0, r0, g0, b0, a0] = stops[i];
    const [m1, r1, g1, b1, a1] = stops[i + 1];
    if (mmPerWeek <= m1) {
      const t = m1 === m0 ? 0 : (mmPerWeek - m0) / (m1 - m0);
      return [r0 + (r1 - r0) * t, g0 + (g1 - g0) * t, b0 + (b1 - b0) * t, a0 + (a1 - a0) * t];
    }
  }
  return [18, 58, 138, 224];
}

function renderRain(field: Float32Array, spanDays: number, seed: number): Promise<Uint8Array> {
  const weeks = spanDays / 7;
  const rgba = new Uint8Array(RW * RH * 4);
  for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) {
    const k = y * RW + x;
    const [r, g, b, a] = ramp(field[k] / weeks);
    const fx = Math.min(x / RW, (RW - 1 - x) / RW) / 0.15;
    const fy = Math.min(y / RH, (RH - 1 - y) / RH) / 0.15;
    const feather = Math.min(1, Math.max(0, fx)) * Math.min(1, Math.max(0, fy));
    const alpha = a * feather;
    const o = k * 4;
    if (alpha <= 2) { rgba[o + 3] = 0; continue; }
    const d = (Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453) % 1 * 0.5;
    rgba[o] = Math.max(0, Math.min(255, Math.round(r + d)));
    rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g + d)));
    rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b + d)));
    rgba[o + 3] = Math.max(0, Math.min(255, Math.round(alpha + d)));
  }
  return encodePng(RW, RH, rgba);
}

// Steg 0: Bygg stationsplan (2 SMHI-anrop) — interleavad S<->N så varje batch täcker hela Sverige
async function buildStationPlan(env: Env, prefix: string, today: string): Promise<StationPlan> {
  const [rainStations, tempStations] = await Promise.all([pickAllRainStations(), pickTempStations()]);
  if (rainStations.length < 40) throw new Error(`SMHI: för få regnstationer (${rainStations.length})`);
  const rainBatches: Station[][] = Array.from({ length: RAIN_BATCH_COUNT }, () => []);
  for (let i = 0; i < rainStations.length; i++) {
    rainBatches[i % RAIN_BATCH_COUNT].push(rainStations[i]);
  }
  const plan: StationPlan = {
    updatedAt: new Date().toISOString(),
    plannedDay: today,
    rainBatches,
    tempStations,
  };
  await putR2Json(env, planKey(prefix), plan, "no-store");
  return plan;
}

async function loadOrBuildPlan(env: Env, prefix: string, today: string): Promise<StationPlan> {
  const existing = (await getR2Json(env, planKey(prefix), 0)) as StationPlan | null;
  if (existing && Array.isArray(existing.rainBatches) && existing.rainBatches.length === RAIN_BATCH_COUNT) {
    return existing;
  }
  return await buildStationPlan(env, prefix, today);
}

// Steg 1..5: Hämta 1 regnbatch (~35 stationer), slå ihop med befintlig R2-fil och släng dygn äldre än ROLLING_KEEP_DAYS
async function runRainBatch(env: Env, prefix: string, batchIndex: number, today: string): Promise<{ batch: number; ok: number; fail: number; days: number }> {
  const plan = await loadOrBuildPlan(env, prefix, today);
  const targets = plan.rainBatches[batchIndex] ?? [];
  const prev = (await getR2Json(env, rainBatchKey(prefix, batchIndex), 0)) as RainBatchStore | null;
  const days: Record<string, Record<string, number>> = {};
  if (prev?.days) {
    for (const [d, row] of Object.entries(prev.days)) days[d] = { ...row };
  }
  const stations: Record<string, { lat: number; lon: number }> = { ...(prev?.stations ?? {}) };

  let ok = 0, fail = 0;
  let sampleErr = "";
  const queue = [...targets];
  async function worker(): Promise<void> {
    while (queue.length > 0) {
      const st = queue.shift()!;
      try {
        const rows = await fetchRainStationDays(st.id);
        if (rows.length > 0) {
          stations[st.id] = { lat: st.lat, lon: st.lon };
          for (const [d, mm] of rows) (days[d] ??= {})[st.id] = mm;
          ok++;
        } else {
          fail++;
        }
      } catch (e) {
        fail++;
        if (!sampleErr) sampleErr = (e as Error).message;
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, () => worker()));
  if (fail > 0) console.warn(`[SMHI rain batch ${batchIndex}] ok=${ok} fail=${fail} sampleErr=${sampleErr}`);

  // Rensa automatiskt allt äldre än ROLLING_KEEP_DAYS och stationer som inte längre har några dygn
  const sortedDays = Object.keys(days).sort();
  const latest = sortedDays[sortedDays.length - 1];
  if (latest) {
    const cutoff = addDays(latest, -(ROLLING_KEEP_DAYS - 1));
    for (const d of sortedDays) if (d < cutoff) delete days[d];
    const activeIds = new Set<string>();
    for (const row of Object.values(days)) for (const id of Object.keys(row)) activeIds.add(id);
    for (const id of Object.keys(stations)) if (!activeIds.has(id)) delete stations[id];
  }

  const keptDays = Object.keys(days).length;
  // Skriv bara över om batchen har faktisk data (bevara annars gårdagens friska R2-batch)
  if (keptDays > 0 && (ok >= 5 || !prev)) {
    const store: RainBatchStore = {
      updatedAt: new Date().toISOString(),
      fetchedDay: today,
      batchIndex,
      stations,
      days,
      fetchedOk: ok,
      fetchedFail: fail,
    };
    await putR2Json(env, rainBatchKey(prefix, batchIndex), store, "no-store");
  }
  return { batch: batchIndex, ok, fail, days: keptDays };
}

// Steg 6: Hämta temperaturstationer (~36 anrop) -> staging/temp-batch.json
async function runTempBatch(env: Env, prefix: string, today: string): Promise<{ tempPoints: number; fail: number }> {
  const plan = await loadOrBuildPlan(env, prefix, today);
  const tPts: TempPoint[] = [];
  let fail = 0;
  let sampleErr = "";
  const tq = [...(plan.tempStations ?? [])];
  async function tWorker(): Promise<void> {
    while (tq.length > 0) {
      const st = tq.shift()!;
      try {
        const dj = (await fetchJson(`${METOBS}/parameter/2/station/${st.id}/period/latest-months/data.json`, 20000)) as {
          value?: { ref?: string; value?: string | number }[];
          values?: { ref?: string; value?: string | number }[];
        };
        const rows = (dj.value ?? dj.values ?? [])
          .map((v) => ({ ref: String(v.ref ?? ""), val: Number(v.value) }))
          .filter((v) => v.ref.length >= 10 && Number.isFinite(v.val))
          .sort((a, b) => a.ref.localeCompare(b.ref));
        if (rows.length < 3) continue;
        const l21 = rows.slice(-21), l14 = rows.slice(-14), l7 = rows.slice(-7), l3 = rows.slice(-3);
        tPts.push({
          lat: st.lat, lon: st.lon,
          latest: l3[l3.length - 1].val,
          mean7: l7.reduce((a, x) => a + x.val, 0) / l7.length,
          mean21: l21.reduce((a, x) => a + x.val, 0) / l21.length,
          min3: Math.min(...l3.map((x) => x.val)),
          max3: Math.max(...l3.map((x) => x.val)),
          min14: Math.min(...l14.map((x) => x.val)),
          max14: Math.max(...l14.map((x) => x.val)),
          thaw14: l14.filter((x) => x.val > 0.5).length / l14.length,
          freeze14: l14.filter((x) => x.val <= 0.0).length / l14.length,
        });
      } catch (e) {
        fail++;
        if (!sampleErr) sampleErr = (e as Error).message;
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, () => tWorker()));
  if (fail > 0) console.warn(`[SMHI temp batch] ok=${tPts.length} fail=${fail} sampleErr=${sampleErr}`);
  if (tPts.length >= 10) {
    const store: TempBatchStore = {
      updatedAt: new Date().toISOString(),
      fetchedDay: today,
      points: tPts,
    };
    await putR2Json(env, tempBatchKey(prefix), store, "no-store");
  }
  return { tempPoints: tPts.length, fail };
}

async function loadMergedRainStaging(env: Env, prefix: string): Promise<{
  days: Record<string, Record<string, number>>;
  stations: Record<string, { lat: number; lon: number }>;
  latest: string;
  batchCount: number;
}> {
  const batches = await Promise.all(
    Array.from({ length: RAIN_BATCH_COUNT }, (_, i) => getR2Json(env, rainBatchKey(prefix, i), 0) as Promise<RainBatchStore | null>),
  );
  const days: Record<string, Record<string, number>> = {};
  const stations: Record<string, { lat: number; lon: number }> = {};
  let batchCount = 0;
  for (const b of batches) {
    if (!b || !b.days) continue;
    batchCount++;
    for (const [id, st] of Object.entries(b.stations ?? {})) stations[id] = st;
    for (const [d, row] of Object.entries(b.days)) {
      const target = (days[d] ??= {});
      for (const [id, mm] of Object.entries(row)) target[id] = mm;
    }
  }
  const dayKeys = Object.keys(days).sort();
  const latest = dayKeys[dayKeys.length - 1];
  if (!latest) throw new Error("SMHI staging: inga regndygn i R2 ännu");
  const cutoff = addDays(latest, -(ROLLING_KEEP_DAYS - 1));
  for (const d of dayKeys) if (d < cutoff) delete days[d];
  return { days, stations, latest, batchCount };
}

function collectSpanPoints(
  days: Record<string, Record<string, number>>,
  stations: Record<string, { lat: number; lon: number }>,
  start: string,
  end: string,
  daysSpan: number,
): { lat: number; lon: number; v: number }[] {
  const pts: { lat: number; lon: number; v: number }[] = [];
  for (const [id, st] of Object.entries(stations)) {
    let sum = 0, present = 0;
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const v = days[d]?.[id];
      if (v !== undefined) { sum += v; present++; }
    }
    if (present / daysSpan >= 0.6) pts.push({ lat: st.lat, lon: st.lon, v: sum });
  }
  return pts;
}

function assertSwedenCoverage(pts: { lat: number; lon: number; v: number }[], label: string): void {
  let south = 0, mid = 0, north = 0;
  for (const p of pts) {
    if (p.lat < 59.5) south++;
    else if (p.lat <= 62.5) mid++;
    else north++;
  }
  if (pts.length < 30 || south < 6 || mid < 5 || north < 5) {
    throw new Error(`SMHI geografisk spärr (${label}): tot=${pts.length} S=${south} M=${mid} N=${north} — skriver ej över R2`);
  }
}

// Steg 7 & 8: Baka valda spann från R2-staging (0 SMHI-anrop), validera HELA spannen före första R2-skrivning
async function bakeSpansFromStaging(
  env: Env,
  prefix: string,
  spans: readonly RainSpan[],
  alsoWriteLive: boolean,
): Promise<{ spans: readonly RainSpan[]; frames: number; latest: string; stationsUsed: number }> {
  const { days, stations, latest, batchCount } = await loadMergedRainStaging(env, prefix);
  if (batchCount < 3) {
    throw new Error(`SMHI staging: bara ${batchCount}/${RAIN_BATCH_COUNT} batcher finns — avbryter bakning`);
  }

  type PreparedFrame = {
    key: string;
    png: Uint8Array;
    field64: Float32Array;
    meta: { id: string; startDate: string; endDate: string; daysAgoEnd: number; label: string; maxMm: number; url: string };
  };
  type PreparedSpan = {
    daysSpan: RainSpan;
    stationCount: number;
    frames: PreparedFrame[];
    lastGrid: Float32Array;
  };

  const prepared: PreparedSpan[] = [];
  for (const daysSpan of spans) {
    const nF = FRAMES_PER_DAYS[daysSpan];
    const step = STEP_DAYS[daysSpan];
    const frames: PreparedFrame[] = [];
    let lastGrid: Float32Array = new Float32Array(RW * RH);
    let lastPtsCount = 0;

    for (let fi = 0; fi < nF; fi++) {
      const end = addDays(latest, -(nF - 1 - fi) * step);
      const start = addDays(end, -(daysSpan - 1));
      const pts = collectSpanPoints(days, stations, start, end, daysSpan);
      assertSwedenCoverage(pts, `${daysSpan}d/${end}`);
      const grid = splat(pts, RW, RH);
      let frameMaxMm = 0;
      for (const v of grid) if (v > frameMaxMm) frameMaxMm = v;
      const id = `${end.replace(/-/g, "")}-${daysSpan}d-${(latest + pts.length).slice(-6)}`;
      const png = await renderRain(grid, daysSpan, fi);
      const field64 = buildRainNormField64(grid, daysSpan);
      frames.push({
        key: `${prefix}/frames/rain/${daysSpan}d/${id}.png`,
        png,
        field64,
        meta: {
          id, startDate: start, endDate: end,
          daysAgoEnd: Math.round((new Date(latest + "T12:00:00Z").getTime() - new Date(end + "T12:00:00Z").getTime()) / 86400000),
          label: `${svShortDate(start)}–${svShortDate(end)} (${daysSpan} d)`,
          maxMm: Number(frameMaxMm.toFixed(1)),
          url: `/api/v1/weather/rain-history/frame/${id}.png`,
        },
      });
      if (fi === nF - 1) {
        lastGrid = grid;
        lastPtsCount = pts.length;
      }
    }
    prepared.push({ daysSpan, stationCount: lastPtsCount, frames, lastGrid });
  }

  // Alla frames passerade geografisk spärr -> skriv atomiskt till R2
  let totalFrames = 0;
  let lastUsed = 0;
  for (const sp of prepared) {
    for (const f of sp.frames) await putR2Png(env, f.key, f.png);
    await putR2Json(env, `${prefix}/frames/rain/manifest-${sp.daysSpan}d.json`, {
      updatedAt: new Date().toISOString(),
      referenceTime: latest,
      requestedDays: sp.daysSpan,
      spanDays: sp.daysSpan,
      mode: "accumulated",
      stationCount: sp.stationCount,
      bounds: [BOUNDS.minLon, BOUNDS.minLat, BOUNDS.maxLon, BOUNDS.maxLat],
      width: RW,
      height: RH,
      attribution: "Nederbörd: SMHI öppna data (Metobs), CC BY 4.0 — © SMHI",
      frames: sp.frames.map((f) => f.meta),
    }, "public, max-age=600");
    await writeRainV1Manifest(env, prefix, sp, latest);
    totalFrames += sp.frames.length;
    lastUsed = sp.stationCount;
  }

  if (alsoWriteLive) {
    // Räkna ut senaste 14d/28d/42d-grid ur samma R2-staging (0 extra SMHI-anrop) + läs temp-batch
    const gridForSpan = (span: RainSpan): Float32Array => {
      const hit = prepared.find((p) => p.daysSpan === span);
      if (hit) return hit.lastGrid;
      const start = addDays(latest, -(span - 1));
      const pts = collectSpanPoints(days, stations, start, latest, span);
      assertSwedenCoverage(pts, `live-${span}d`);
      return splat(pts, RW, RH);
    };
    const g14 = gridForSpan(14);
    const g28 = gridForSpan(28);
    const g42 = gridForSpan(42);

    const tempStore = (await getR2Json(env, tempBatchKey(prefix), 0)) as TempBatchStore | null;
    const tPts = tempStore?.points ?? [];
    type TKey = "latest" | "mean7" | "mean21" | "min3" | "max3" | "min14" | "max14" | "thaw14" | "freeze14";
    const idwT = (lat: number, lon: number, key: TKey) => {
      const cosL = Math.cos((lat * Math.PI) / 180);
      let num = 0, den = 0;
      for (const p of tPts) {
        const d2 = (p.lat - lat) ** 2 + ((p.lon - lon) * cosL) ** 2;
        if (d2 < 1e-6) return p[key];
        const w = 1 / (d2 + 0.04);
        num += w * p[key]; den += w;
      }
      return den > 0 ? num / den : 0;
    };

    const live: LiveWeatherCell[] = [];
    for (let lat = BOUNDS.minLat + 0.25; lat < BOUNDS.maxLat; lat += 0.5) {
      for (let lon = BOUNDS.minLon + 0.25; lon < BOUNDS.maxLon; lon += 0.5) {
        const px = Math.floor(((lon - BOUNDS.minLon) / (BOUNDS.maxLon - BOUNDS.minLon)) * RW);
        const py = Math.floor(((BOUNDS.maxLat - lat) / (BOUNDS.maxLat - BOUNDS.minLat)) * RH);
        const idx = py * RW + px;
        const cell: LiveWeatherCell = {
          lat: Number(lat.toFixed(2)),
          lon: Number(lon.toFixed(2)),
          rain14: Number(g14[idx].toFixed(1)),
          rain28: Number(g28[idx].toFixed(1)),
          rain42: Number(g42[idx].toFixed(1)),
        };
        if (tPts.length >= 8) {
          cell.tempLatest = Number(idwT(cell.lat, cell.lon, "latest").toFixed(1));
          cell.tempMean7d = Number(idwT(cell.lat, cell.lon, "mean7").toFixed(1));
          cell.tempMean21d = Number(idwT(cell.lat, cell.lon, "mean21").toFixed(1));
          cell.tempMin3d = Number(idwT(cell.lat, cell.lon, "min3").toFixed(1));
          cell.tempMax3d = Number(idwT(cell.lat, cell.lon, "max3").toFixed(1));
          cell.tempMin14d = Number(idwT(cell.lat, cell.lon, "min14").toFixed(1));
          cell.tempMax14d = Number(idwT(cell.lat, cell.lon, "max14").toFixed(1));
          cell.thawFrac14d = Number(idwT(cell.lat, cell.lon, "thaw14").toFixed(2));
          cell.freezeFrac14d = Number(idwT(cell.lat, cell.lon, "freeze14").toFixed(2));
        }
        live.push(cell);
      }
    }
    await putR2Json(env, `${prefix}/weather/live.json`, {
      updatedAt: new Date().toISOString(),
      latest,
      stationCount: lastUsed,
      cells: live,
    }, "public, max-age=300");
  }

  return { spans, frames: totalFrames, latest, stationsUsed: lastUsed };
}

// Morgon-scheduler för cron "*/10 6-7 * * *" (UTC): 1 lätt steg per 10-minuterstick
export async function bakeWeatherBatchStep(env: Env, scheduledTimeMs = Date.now()): Promise<Record<string, unknown>> {
  const prefix = r2Prefix(env);
  const now = new Date(scheduledTimeMs);
  const today = dayOf(now);
  const utcH = now.getUTCHours();
  const utcM = now.getUTCMinutes();
  const slot = Math.floor(((utcH - 6) * 60 + utcM) / 10);

  if (slot === 0) {
    const plan = await buildStationPlan(env, prefix, today);
    return { step: "plan", today, rainBatches: plan.rainBatches.map((b) => b.length), tempStations: plan.tempStations.length };
  }
  if (slot >= 1 && slot <= RAIN_BATCH_COUNT) {
    const r = await runRainBatch(env, prefix, slot - 1, today);
    return { step: `rain-batch-${slot - 1}`, today, ...r };
  }
  if (slot === RAIN_BATCH_COUNT + 1) {
    const r = await runTempBatch(env, prefix, today);
    return { step: "temp-batch", today, ...r };
  }
  if (slot === RAIN_BATCH_COUNT + 2) {
    const r = await bakeSpansFromStaging(env, prefix, [14, 21], false);
    return { step: "bake-14-21", today, ...r };
  }
  if (slot === RAIN_BATCH_COUNT + 3) {
    const r = await bakeSpansFromStaging(env, prefix, [28, 42], true);
    return { step: "bake-28-42-live", today, ...r };
  }

  // Slots 9..11 (07:30..07:50 UTC): självläkande kontroll — kör bara om ett steg som saknas idag
  for (let i = 0; i < RAIN_BATCH_COUNT; i++) {
    const b = (await getR2Json(env, rainBatchKey(prefix, i), 0)) as RainBatchStore | null;
    if (!b || b.fetchedDay !== today) {
      const r = await runRainBatch(env, prefix, i, today);
      return { step: `retry-rain-batch-${i}`, today, ...r };
    }
  }
  const tb = (await getR2Json(env, tempBatchKey(prefix), 0)) as TempBatchStore | null;
  if (!tb || tb.fetchedDay !== today) {
    const r = await runTempBatch(env, prefix, today);
    return { step: "retry-temp-batch", today, ...r };
  }
  const m14 = (await getR2Json(env, `${prefix}/frames/rain/manifest-14d.json`, 0)) as { updatedAt?: string } | null;
  if (!m14?.updatedAt || m14.updatedAt.slice(0, 10) !== today) {
    const r = await bakeSpansFromStaging(env, prefix, [14, 21], false);
    return { step: "retry-bake-14-21", today, ...r };
  }
  const m28 = (await getR2Json(env, `${prefix}/frames/rain/manifest-28d.json`, 0)) as { updatedAt?: string } | null;
  if (!m28?.updatedAt || m28.updatedAt.slice(0, 10) !== today) {
    const r = await bakeSpansFromStaging(env, prefix, [28, 42], true);
    return { step: "retry-bake-28-42-live", today, ...r };
  }
  return { step: "noop-all-fresh", today, slot };
}

// Bakåtkompatibel wrapper om något anropar bakeWeatherCron direkt

function buildRainNormField64(grid: Float32Array, spanDays: number): Float32Array {
  const weeks = spanDays / 7;
  const W = CLOUD_GRID_W;
  const H = CLOUD_GRID_H;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(RH - 1, Math.floor(((y + 0.5) / H) * RH));
    const fy = Math.min(sy / RH, (RH - 1 - sy) / RH) / 0.15;
    const fyc = Math.min(1, Math.max(0, fy));
    for (let x = 0; x < W; x++) {
      const sx = Math.min(RW - 1, Math.floor(((x + 0.5) / W) * RW));
      const fx = Math.min(sx / RW, (RW - 1 - sx) / RW) / 0.15;
      const feather = Math.min(1, Math.max(0, fx)) * fyc;
      const a = ramp(grid[sy * RW + sx] / weeks)[3] * feather;
      out[y * W + x] = a <= 2 ? 0 : Math.min(1, a / 255);
    }
  }
  return gentleSmoothGrid(gentleSmoothGrid(out, W, H), W, H);
}

// Enhetlig R2 v1-manifest för ackumulerat regn (utan klocka, samma förbakade vektor-morph som live-clouds)
async function writeRainV1Manifest(
  env: Env,
  prefix: string,
  sp: {
    daysSpan: number;
    stationCount: number;
    frames: Array<{ field64?: Float32Array; meta: { id: string; label?: string; url: string } }>;
    meanMm?: number;
    maxMm?: number;
    sampleGrid?: { w: number; h: number; mm: number[] };
  },
  latest: string
): Promise<void> {
  const thresholds = [0.09, 0.18, 0.27, 0.37, 0.48, 0.59, 0.70, 0.82];
  const tailFields = sp.frames.slice(-3).map((f) => f.field64).filter((f): f is Float32Array => Boolean(f));
  const W = CLOUD_GRID_W;
  const H = CLOUD_GRID_H;
  const cellCount = W * H;
  const morphFrames: { t: number; b: number[][][][] }[] = [];

  if (tailFields.length > 0) {
    let maxDiff = 0;
    if (tailFields.length >= 2) {
      const first = tailFields[0];
      const last = tailFields[tailFields.length - 1];
      for (let i = 0; i < cellCount; i++) {
        const d = Math.abs(last[i] - first[i]);
        if (d > maxDiff) maxDiff = d;
      }
    }
    const segCount = Math.max(1, tailFields.length - 1);
    const totalSteps = tailFields.length >= 2 && maxDiff > 0.008 ? segCount * 6 + 1 : 1;
    const blended = new Float32Array(cellCount);
    for (let s = 0; s < totalSteps; s++) {
      if (totalSteps === 1) {
        blended.set(tailFields[tailFields.length - 1]);
      } else {
        const u = s / (totalSteps - 1);
        const scaled = u * segCount;
        const i0 = Math.min(segCount - 1, Math.max(0, Math.floor(scaled)));
        const i1 = Math.min(tailFields.length - 1, i0 + 1);
        const frac = scaled - i0;
        const inv = 1 - frac;
        const f0 = tailFields[i0];
        const f1 = tailFields[i1];
        for (let i = 0; i < cellCount; i++) blended[i] = f0[i] * inv + f1[i] * frac;
      }
      const bands = thresholds.map((thr) => extractSmoothCloudPolysAt(blended, W, H, thr));
      morphFrames.push({ t: s, b: bands });
    }
  }

  await putR2Json(
    env,
    `${prefix}/frames/rain/v1/manifest-${sp.daysSpan}d.json`,
    {
      version: 1.1,
      updatedAt: new Date().toISOString(),
      referenceTime: latest,
      spanDays: sp.daysSpan,
      mode: "accumulated",
      stationCount: sp.stationCount,
      bounds: [BOUNDS.minLon, BOUNDS.minLat, BOUNDS.maxLon, BOUNDS.maxLat],
      thresholds,
      attribution: "Nederbörd: SMHI öppna data (Metobs), CC BY 4.0 — © SMHI",
      summary: {
        label: `${sp.daysSpan} dygn`,
        meanMm: sp.meanMm ?? null,
        maxMm: sp.maxMm ?? null,
      },
      frames: sp.frames.map((f, i) => ({
        id: f.meta.id || `m${i}`,
        label: f.meta.label ?? `-${sp.daysSpan} d`,
        url: f.meta.url,
      })),
      morphFrames,
      sampleGrid: sp.sampleGrid ?? { w: 18, h: 24, mm: [] },
    },
    "public, max-age=600"
  );
}

export async function bakeWeatherCron(env: Env): Promise<{ rainSpans: number; rainFrames: number }> {
  const prefix = r2Prefix(env);
  const r1 = await bakeSpansFromStaging(env, prefix, [14, 21], false);
  const r2 = await bakeSpansFromStaging(env, prefix, [28, 42], true);
  return { rainSpans: ALLOWED_DAYS.length, rainFrames: r1.frames + r2.frames };
}

export type LiveSpeciesMeta = {
  id?: string;
  season?: [number, number] | number[];
  rainWindowDays?: number;
};

export type LiveWeatherCell = {
  lat: number;
  lon: number;
  rain14?: number;
  rain28?: number;
  rain42?: number;
  tempLatest?: number;
  tempMean7d?: number;
  tempMean21d?: number;
  tempMin3d?: number;
  tempMax3d?: number;
  tempMin14d?: number;
  tempMax14d?: number;
  thawFrac14d?: number;
  freezeFrac14d?: number;
};

export type WeatherSnapshot = {
  rain14: number | null;
  rain28: number | null;
  rain42: number | null;
  tempMean7d: number | null;
  tempMin3d: number | null;
  thawFrac14d: number | null;
};

type RecentSignalRow = {
  species: string;
  lat: number;
  lon: number;
  score: number;
  at: number;
};

type RecentArtportalenRow = {
  species: string;
  lat: number;
  lon: number;
  at: number;
  wx: WeatherSnapshot | null;
};

export type LiveContext = {
  asOf: Date;
  cells: LiveWeatherCell[];
  signalsBySpecies: Map<string, RecentSignalRow[]>;
  artBySpecies: Map<string, RecentArtportalenRow[]>;
};

const ART_FULL_DAYS = 7;
const ART_DECAY_DAYS = 21;   // klingar av till exakt 0 efter 21 dagar
const USER_FULL_DAYS = 3;
const USER_DECAY_DAYS = 14;  // klingar av till exakt 0 efter 14 dagar
const ART_BOOST_CAP = 0.10;
const USER_BOOST_CAP = 0.06;
const COMBINED_OBS_CAP = 0.12;

function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function approxDistKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const cosLat = Math.cos(((lat1 + lat2) * 0.5) * 0.0174532925);
  const dLatKm = (lat1 - lat2) * 111.2;
  const dLonKm = (lon1 - lon2) * 111.2 * cosLat;
  return Math.hypot(dLatKm, dLonKm);
}

function idwSnapshotFromCells(
  c0: LiveWeatherCell | null, d0: number,
  c1: LiveWeatherCell | null, d1: number,
  c2: LiveWeatherCell | null, d2: number,
  c3: LiveWeatherCell | null, d3: number,
): WeatherSnapshot | null {
  if (!c0 || d0 > 1.5) return null;
  const pick = (fn: (c: LiveWeatherCell) => number | undefined): number | null => {
    let wSum = 0, vSum = 0;
    const add = (cell: LiveWeatherCell | null, dist2: number, maxD2: number) => {
      if (!cell || dist2 > maxD2) return;
      const v = fn(cell);
      if (v === undefined || !Number.isFinite(v)) return;
      const w = 1 / (dist2 + 0.0025);
      vSum += w * v;
      wSum += w;
    };
    add(c0, d0, 1.5);
    add(c1, d1, 0.45);
    add(c2, d2, 0.45);
    add(c3, d3, 0.45);
    return wSum > 0 ? Math.round((vSum / wSum) * 100) / 100 : null;
  };
  return {
    rain14: pick((c) => c.rain14),
    rain28: pick((c) => c.rain28),
    rain42: pick((c) => c.rain42),
    tempMean7d: pick((c) => c.tempMean7d),
    tempMin3d: pick((c) => c.tempMin3d),
    thawFrac14d: pick((c) => c.thawFrac14d),
  };
}

export function sampleLiveWeather(cells: LiveWeatherCell[], lat: number, lon: number): WeatherSnapshot | null {
  if (!cells.length) return null;
  let c0: LiveWeatherCell | null = null, c1: LiveWeatherCell | null = null, c2: LiveWeatherCell | null = null, c3: LiveWeatherCell | null = null;
  let d0 = Infinity, d1 = Infinity, d2 = Infinity, d3 = Infinity;
  for (const c of cells) {
    const dLat = c.lat - lat;
    const dLon = (c.lon - lon) * 0.55;
    const d = dLat * dLat + dLon * dLon;
    if (d < d0) {
      d3 = d2; c3 = c2; d2 = d1; c2 = c1; d1 = d0; c1 = c0; d0 = d; c0 = c;
    } else if (d < d1) {
      d3 = d2; c3 = c2; d2 = d1; c2 = c1; d1 = d; c1 = c;
    } else if (d < d2) {
      d3 = d2; c3 = c2; d2 = d; c2 = c;
    } else if (d < d3) {
      d3 = d; c3 = c;
    }
  }
  return idwSnapshotFromCells(c0, d0, c1, d1, c2, d2, c3, d3);
}

export async function loadLiveWeatherCells(env: Env): Promise<LiveWeatherCell[]> {
  const live = (await getR2Json(env, `${r2Prefix(env)}/weather/live.json`, 5 * 60_000, 30_000)) as {
    cells?: LiveWeatherCell[];
  } | null;
  return live?.cells ?? [];
}

function approxSwedenElevationM(lat: number, lon: number): number {
  const ridgeLon = 12.2 + Math.max(0, lat - 61.0) * 0.82;
  const dRidge = (lon - ridgeLon) * Math.cos((lat * Math.PI) / 180);
  let elev = 0;
  if (lat >= 60.8) {
    const northBoost = Math.min(1.25, 0.72 + (lat - 60.8) * 0.075);
    const mtn = 980 * northBoost * Math.exp(-(dRidge * dRidge) / 1.35);
    const inland = dRidge > 0 ? Math.max(0, 410 - dRidge * 78) : 520;
    elev = Math.max(elev, mtn + inland * 0.45);
  }
  const dSmLat = lat - 57.45, dSmLon = (lon - 14.55) * 0.62;
  elev = Math.max(elev, 295 * Math.exp(-(dSmLat * dSmLat + dSmLon * dSmLon) / 0.72));
  const dBgLat = lat - 60.55, dBgLon = (lon - 14.55) * 0.58;
  elev = Math.max(elev, 285 * Math.exp(-(dBgLat * dBgLat + dBgLon * dBgLon) / 0.95));
  const eastCoastLon = lat < 59.5 ? 16.6 + (lat - 56.0) * 0.55 : 17.6 + Math.max(0, lat - 60.0) * 0.72;
  if (lon >= eastCoastLon - 0.8) {
    const cFrac = Math.min(1, Math.max(0, (lon - (eastCoastLon - 0.8)) / 1.1));
    elev *= 1 - 0.78 * cFrac;
  }
  if (lat <= 56.3) elev *= 0.35;
  return Math.max(0, Math.min(1350, elev));
}

function normalTempForDoy(lat: number, elevM: number, doy: number): number {
  const meanAnnual = 8.4 - (lat - 55.2) * 0.72 - elevM * 0.0055;
  const amp = 10.6 + (lat - 55.2) * 0.34;
  const phase = ((doy - 202) / 365) * 2 * Math.PI;
  return meanAnnual + amp * Math.cos(phase);
}

export async function buildOrLoadGdd5Grid(env: Env, isStatic = false): Promise<Record<string, unknown>> {
  const cells = await loadLiveWeatherCells(env);
  const now = new Date();
  const startUtc = Date.UTC(now.getUTCFullYear(), 0, 1);
  const doy = Math.floor((now.getTime() - startUtc) / 86_400_000) + 1;
  const W = 72, H = 90;
  const gdd5: number[] = new Array(W * H);
  const rateTenths: number[] = new Array(W * H);

  const CW = 18, CH = 24;
  const anomGrid = new Float32Array(CW * CH);
  const rateGrid = new Float32Array(CW * CH);
  let rateSum = 0, rateCnt = 0;

  for (let cy = 0; cy < CH; cy++) {
    const lat = BOUNDS.maxLat - ((cy + 0.5) / CH) * (BOUNDS.maxLat - BOUNDS.minLat);
    for (let cx = 0; cx < CW; cx++) {
      const lon = BOUNDS.minLon + ((cx + 0.5) / CW) * (BOUNDS.maxLon - BOUNDS.minLon);
      const elev = approxSwedenElevationM(lat, lon);
      const wx = cells.length ? sampleLiveWeather(cells, lat, lon) : null;
      const tNorm = normalTempForDoy(lat, elev, doy);
      const tObs = wx?.tempMean7d ?? tNorm;
      const anom = Math.max(-5.5, Math.min(5.5, tObs - tNorm));
      const dailyGdd = Math.max(0, tObs - 5.0);
      anomGrid[cy * CW + cx] = anom;
      rateGrid[cy * CW + cx] = dailyGdd;
      if (lat >= 55.5 && lat <= 67.5 && lon >= 11.5 && lon <= 22.5) {
        rateSum += dailyGdd;
        rateCnt++;
      }
    }
  }

  const sampleCoarse = (grid: Float32Array, u: number, v: number): number => {
    const fx = Math.max(0, Math.min(CW - 1, u * (CW - 1)));
    const fy = Math.max(0, Math.min(CH - 1, v * (CH - 1)));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(CW - 1, x0 + 1), y1 = Math.min(CH - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const v00 = grid[y0 * CW + x0], v10 = grid[y0 * CW + x1];
    const v01 = grid[y1 * CW + x0], v11 = grid[y1 * CW + x1];
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  };

  let gddSum = 0, gddCnt = 0;

  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    const lat = BOUNDS.maxLat - v * (BOUNDS.maxLat - BOUNDS.minLat);
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W;
      const lon = BOUNDS.minLon + u * (BOUNDS.maxLon - BOUNDS.minLon);
      const elev = approxSwedenElevationM(lat, lon);
      const coastBonus = lon > 16.0 && lat > 59.5 ? Math.min(75, Math.max(0, (lon - 16.0) * 18)) : 0;
      const annualSea = 1765 - Math.max(0, lat - 55.2) * 88.5 + coastBonus;
      const annualPot = Math.max(170, annualSea - 1.15 * elev);

      let val: number;
      const liveRate = isStatic ? 9.5 : sampleCoarse(rateGrid, u, v);
      const anom = isStatic ? 0 : sampleCoarse(anomGrid, u, v);
      if (isStatic) {
        val = annualPot;
      } else {
        const doyStart = 80 + Math.max(0, lat - 55.2) * 3.1 + elev * 0.024;
        const doyEnd = 306 - Math.max(0, lat - 55.2) * 2.15 - elev * 0.018;
        const tNormNow = normalTempForDoy(lat, elev, doy);
        const tEstNow = tNormNow + anom;
        const winterFloor = -Math.round(
          35 + Math.max(0, 5.0 - tEstNow) * 11.5 + Math.max(0, lat - 55.2) * 5.5 + elev * 0.07
        );
        if (doy <= doyStart) {
          const daysToSpring = doyStart - doy;
          const thawFrac = Math.min(1, daysToSpring / 42.0);
          val = Math.min(0, winterFloor * thawFrac + Math.max(0, tEstNow - 5.0) * 3.0);
        } else if (doy <= doyEnd) {
          const t = (doy - doyStart) / Math.max(15, doyEnd - doyStart);
          const prog = 0.5 - 0.5 * Math.cos(t * Math.PI);
          const anomShift = prog > 0.02 && prog < 0.99 ? anom * 13.5 : anom * 4.0;
          val = Math.max(0, annualPot * prog + anomShift);
        } else {
          const daysAfter = doy - doyEnd;
          const coldPerDay = 28.0 + Math.max(0, 5.0 - tEstNow) * 3.2;
          const cooled = annualPot - daysAfter * coldPerDay;
          val = Math.max(winterFloor, cooled);
        }
      }
      const idxCell = y * W + x;
      const rounded = Math.round(val);
      gdd5[idxCell] = rounded;
      rateTenths[idxCell] = Math.round(Math.min(18, Math.max(0, liveRate)) * 10);
      if (lat >= 55.5 && lat <= 67.5 && lon >= 11.5 && lon <= 22.5) {
        gddSum += rounded;
        gddCnt++;
      }
    }
  }

  const meanDailyRate = rateCnt > 0 ? Number((rateSum / rateCnt).toFixed(2)) : 0;
  const meanGdd5 = gddCnt > 0 ? Math.round(gddSum / gddCnt) : 0;
  const isWinterDormant = !isStatic && (meanDailyRate < 1.2 || meanGdd5 <= 0);

  return {
    version: 2,
    updatedAt: now.toISOString(),
    asOf: dayOf(now),
    mode: isStatic ? "habitat" : "live",
    w: W,
    h: H,
    bounds: [BOUNDS.minLon, BOUNDS.minLat, BOUNDS.maxLon, BOUNDS.maxLat],
    meanDailyRate,
    meanGdd5,
    refSeasonRate: 9.5,
    isWinterDormant,
    attribution: "Temperatur & GDD5: SMHI öppna data (Metobs), CC BY 4.0 — © SMHI",
    gdd5,
    rate: rateTenths,
  };
}

function rainForAnalogWindow(wx: WeatherSnapshot, winDays: number): number | null {
  if (winDays <= 14 && wx.rain14 !== null) return wx.rain14;
  if (winDays <= 21) {
    if (wx.rain14 !== null && wx.rain28 !== null) return (wx.rain14 + wx.rain28) * 0.5;
    if (wx.rain28 !== null) return wx.rain28 * 0.75;
  }
  if (winDays >= 42 && wx.rain42 !== null) return wx.rain42;
  return wx.rain28 ?? wx.rain14 ?? wx.rain42;
}

function weatherAnalogSimilarity(cand: WeatherSnapshot | null, find: WeatherSnapshot | null, winDays: number): number {
  if (!cand || !find) return 0;
  const rA = rainForAnalogWindow(cand, winDays);
  const rB = rainForAnalogWindow(find, winDays);
  const tA = cand.tempMean7d;
  const tB = find.tempMean7d;
  if (rA === null || rB === null) return 0;

  const rTol = Math.max(8, 0.28 * Math.max(rA, rB));
  const sRain = Math.max(0, 1 - Math.abs(rA - rB) / rTol);
  if (sRain <= 0) return 0;

  let sim = sRain;
  if (tA !== null && tB !== null) {
    const sTemp = Math.max(0, 1 - Math.abs(tA - tB) / 2.2);
    sim *= sTemp;
  }
  if (cand.tempMin3d !== null && find.tempMin3d !== null) {
    const sMin3 = Math.max(0, 1 - Math.abs(cand.tempMin3d - find.tempMin3d) / 3.0);
    sim *= 0.65 + 0.35 * sMin3;
  }
  if (cand.thawFrac14d !== null && find.thawFrac14d !== null) {
    const sThaw = Math.max(0, 1 - Math.abs(cand.thawFrac14d - find.thawFrac14d) / 0.25);
    sim *= 0.75 + 0.25 * sThaw;
  }
  if (sim < 0.45) return 0;
  return (sim - 0.45) / 0.55;
}

const MONTH_START_DOY = [0, 1, 32, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
const MONTH_END_DOY = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365];

function dayOfYearUTC(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.max(1, Math.min(365, Math.floor((d.getTime() - start) / 86_400_000)));
}

function monthEndDoy(m: number): number {
  const clamped = Math.max(1, Math.min(12, m));
  const lo = Math.floor(clamped), hi = Math.ceil(clamped);
  return MONTH_END_DOY[lo] + (MONTH_END_DOY[hi] - MONTH_END_DOY[lo]) * (clamped - lo);
}

function monthStartDoy(m: number): number {
  const clamped = Math.max(1, Math.min(12, m));
  const lo = Math.floor(clamped), hi = Math.ceil(clamped);
  return MONTH_START_DOY[lo] + (MONTH_START_DOY[hi] - MONTH_START_DOY[lo]) * (clamped - lo);
}

function seasonFactorForSpecies(
  lat: number,
  season: [number, number] | number[] | undefined,
  asOf: Date,
  speciesId?: string
): number {
  const id = speciesId ?? "";
  const prof = getLiveProfile(id, season);
  const effSeason = prof.liveSeason ?? season;
  if (!effSeason || effSeason.length < 2) return 1;
  const sM = Math.max(1, Math.min(12, Number(effSeason[0])));
  const eM = Math.max(1, Math.min(12, Number(effSeason[1])));
  const doy = dayOfYearUTC(asOf);
  const month = asOf.getUTCMonth() + 1;
  const isWinterMonth = month === 12 || month === 1 || month === 2;
  const wrapsYear = sM > eM; // judasöra [10,3], ostronmussling [10,2], vinterskivling [11,3]

  // 1. Äkta vintersvampar över årsskiftet (vinterskivling, ostronmussling, judasöra)
  if (wrapsYear) {
    const startDoy = monthStartDoy(sM);
    const endDoy = monthEndDoy(eM);
    const inSeason = doy >= startDoy || doy <= endDoy;
    if (!inSeason) {
      const dist = Math.min(startDoy - doy, doy - endDoy);
      if (dist > 8) return 0;
      return Math.max(0, 1 - dist / 8) * 0.45;
    }
    if (id === "judasora") {
      // Fläderbunden syd-/västkustart — tydlig nordgräns i vintertid
      if (isWinterMonth && lat >= 58.3) return 0;
      if (lat > 56.8) {
        return Math.max(0.42, 0.94 * (1 - (lat - 56.8) / 2.6));
      }
      return isWinterMonth ? 0.94 : 0.98;
    }
    if (id === "ostronmussling") {
      if (isWinterMonth && lat >= 59.6) return 0;
      if (isWinterMonth && lat > 57.6) {
        return Math.max(0.45, 0.95 * (1 - (lat - 57.6) / 3.4));
      }
      return isWinterMonth ? 0.95 : 0.98;
    }
    // Vinterskivling: spridd i södra/mellersta Sverige vid blidväder, selektivt i Svealand
    if (isWinterMonth) {
      if (lat >= 61.8) return 0;
      if (lat <= 58.2) return 0.96;
      return Math.max(0.35, 0.96 * (1 - (lat - 58.2) / 4.4));
    }
    return 0.97;
  }

  // 2. Frostvaxing (Botaniskas 4:e vintersvamp): frostutlöst tallskogsart som håller in i mild dec (och tidig jan i syd)
  if (id === "frostvaxing") {
    if (month === 1) {
      if (doy > 20 || lat >= 57.6) return 0;
      const janFade = Math.max(0, 1 - doy / 20);
      const latFade = Math.max(0, 1 - Math.max(0, lat - 55.4) / 2.4);
      return 0.78 * janFade * latFade;
    }
    if (month === 2) return 0;
    if (month === 12) {
      if (lat >= 60.8) return 0;
      const decFade = Math.max(0.90, 1 - (doy - 335) / 140);
      const latFade = lat <= 59.8 ? 0.98 : Math.max(0, 0.98 * (1 - (lat - 59.8) / 1.1));
      return decFade * latFade;
    }
  }

  // 3. Övriga arter (vår/sommar/höst): artspecifik latitudförskjutning
  // Vårarter (latShiftPerDeg < 0) vaknar SENARE norrut; höstarter (latShiftPerDeg > 0) pikar TIDIGARE norrut
  let startDoy = monthStartDoy(sM);
  let endDoy = monthEndDoy(eM);
  let effDoy = doy;
  if (prof.guild === "summer_thermo") {
    // Sommararter i norr komprimeras från båda håll: startar senare och slutar tidigare
    const dLat = lat - 59;
    startDoy += Math.max(-7, Math.min(18, dLat * 2.4));
    endDoy -= Math.max(-6, Math.min(16, dLat * 2.0));
  } else {
    const rawShift = (lat - 59) * prof.latShiftPerDeg;
    const latShiftDays = prof.latShiftPerDeg < 0
      ? Math.max(-22, Math.min(9, rawShift))
      : Math.max(-6, Math.min(14, rawShift));
    effDoy = doy + latShiftDays;
  }

  let f = 1;
  if (effDoy < startDoy) {
    const before = startDoy - effDoy;
    if (before > 8) return 0;
    f = Math.max(0, 1 - before / 8);
  } else if (effDoy > endDoy) {
    const after = effDoy - endDoy;
    if (after > 4) return 0;
    f = Math.max(0, 1 - after / 4) * 0.55;
  } else if (endDoy - effDoy < 18) {
    f = 0.45 + 0.55 * ((endDoy - effDoy) / 18);
  }

  // Hårt vinterlås dec–feb för icke-vintersvampar:
  // Endast köldtålig senhöst (eM >= 12, t.ex. trattkantarell) får begränsad mild tidig-dec-svans i söder.
  if (isWinterMonth) {
    if (eM >= 12 && month === 12 && doy <= 352) {
      if (lat >= 58.6) return 0;
      const decFade = Math.max(0.20, 1 - (doy - 335) / 22);
      const coldAtten = lat <= 56.5 ? 0.60 : Math.max(0, 0.60 * (1 - (lat - 56.5) / 2.2));
      f *= coldAtten * decFade;
    } else {
      return 0;
    }
  }
  return f;
}

function thermalFactorForCell(cell: LiveWeatherCell | null, spMeta?: LiveSpeciesMeta | null): number {
  if (!cell || cell.tempMean7d === undefined) return 1;
  const mean7 = cell.tempMean7d;
  const min3 = cell.tempMin3d ?? mean7;
  const max3 = cell.tempMax3d ?? mean7;
  const latest = cell.tempLatest ?? mean7;
  const thaw14 = cell.thawFrac14d ?? (mean7 >= 0 ? 0.75 : 0.25);
  const id = spMeta?.id ?? "";
  const season = spMeta?.season;
  const sM = season && season.length >= 2 ? Number(season[0]) : 7;
  const eM = season && season.length >= 2 ? Number(season[1]) : 10;
  const wrapsYear = sM > eM;

  // 1. Vinterskivling: tål djupfrysning (-7 °C) på lövved så länge senaste 14 d haft tydliga töperioder
  if (id === "vinterskivling") {
    if (mean7 < -3.8 || min3 < -8.0 || latest < -7.5 || thaw14 < 0.42) return 0;
    if (mean7 < 1.2) {
      const thawScore = Math.max(0, Math.min(1, (thaw14 - 0.42) / 0.35));
      return 0.77 + 0.07 * thawScore;
    }
    return mean7 > 13 ? 0.55 : 0.98;
  }

  // 2. Ostronmussling & Judasöra: vedlevande vinterarter som består genom måttliga nattfroster vid töperiod
  if (wrapsYear) {
    if (mean7 < -3.0 || min3 < -7.2 || latest < -6.8 || thaw14 < 0.45) return 0;
    if (mean7 < 2.8) {
      const thawScore = Math.max(0, Math.min(1, (thaw14 - 0.45) / 0.32));
      return 0.76 + 0.07 * thawScore;
    }
    return mean7 > 14 ? 0.62 : 0.97;
  }

  // 3. Frostvaxing (Botaniskas 4:e vintersvamp): frostutlöst i tallskog, består in i mild dec före djup tjäle
  if (id === "frostvaxing") {
    if (mean7 < -2.6 || min3 < -6.8 || latest < -6.6 || thaw14 < 0.48) return 0;
    if (mean7 < 3.0) {
      const thawScore = Math.max(0, Math.min(1, (thaw14 - 0.48) / 0.30));
      return 0.77 + 0.07 * thawScore;
    }
    return mean7 > 13 ? 0.55 : 0.97;
  }

  // 4. Artspecifik termisk modell för samtliga 57 vår-, sommar- och höstarter
  const prof = getLiveProfile(id, season);
  const mean21 = cell.tempMean21d ?? mean7;
  const min14 = cell.tempMin14d ?? min3;
  const max14 = cell.tempMax14d ?? max3;
  const freeze14 = cell.freezeFrac14d ?? (cell.thawFrac14d !== undefined ? Math.max(0, 1 - cell.thawFrac14d) : 0);

  // Hårda köld- och tjälegrindar (nollställer helt vid dödande frost eller frusen mark)
  if (min3 <= prof.tKill3d || mean7 <= prof.tMin || latest <= prof.tKill3d + 0.5) return 0;
  if (freeze14 > prof.maxFreeze14d && mean7 < prof.tOptLo) return 0;

  // Trapetsformad artspecifik temperaturkurva (kyla -> optimalt spann -> sommarvärmehämning)
  let tf = 1.0;
  if (mean7 < prof.tOptLo) {
    const frac = Math.max(0, Math.min(1, (mean7 - prof.tMin) / Math.max(1.0, prof.tOptLo - prof.tMin)));
    tf = 0.35 + 0.65 * frac;
  } else if (mean7 > prof.tOptHi) {
    const over = (mean7 - prof.tOptHi) / Math.max(2.0, prof.tMax - prof.tOptHi);
    if (over >= 1.4) tf = 0.12;
    else tf = Math.max(0.20, 1.0 - 0.72 * Math.min(1.25, over));
  }

  // Frostminne (14 d): frostkänsliga arter som nyligen frusit bort återhämtar sig inte på en enda mild dag
  if (prof.tKill14d !== undefined && min14 <= prof.tKill14d && mean7 < prof.tOptLo + 2.5) {
    tf *= 0.32;
  }

  // Extrem värmebölja (14 d max) dämpar vår- och senhöstarter
  if (max14 > prof.tMax + 3.0 && mean7 > prof.tOptHi) {
    tf *= 0.78;
  }

  // Biologisk svalkeflush (Karljohan, stensopp, blåmusseron, trattkantarell): svalare vecka efter varm period
  if (prof.coolFlushBonus && cell.tempMean21d !== undefined) {
    const drop = mean21 - mean7;
    if (drop >= 1.8 && mean7 >= prof.tOptLo - 1.0 && mean7 <= prof.tOptHi + 1.5) {
      const k = Math.min(1, (drop - 1.5) / 3.0);
      tf *= 1 + prof.coolFlushBonus * k;
    }
  }

  // Biologisk våruppvärmning (toppmurkla, vårmusseron): stigande vårvärme triggar fruktkroppar
  if (prof.warmUpBonus && cell.tempMean21d !== undefined) {
    const rise = mean7 - mean21;
    if (rise >= 1.5 && mean7 >= prof.tOptLo - 1.0 && mean7 <= prof.tOptHi + 0.5) {
      const k = Math.min(1, (rise - 1.0) / 3.5);
      tf *= 1 + prof.warmUpBonus * k;
    }
  }

  return Math.min(1.12, tf);
}

export async function loadLiveContext(env: Env, asOfDate?: string | null): Promise<LiveContext> {
  const asOf = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate)
    ? new Date(`${asOfDate}T12:00:00Z`)
    : new Date();

  const prefix = r2Prefix(env);
  const livePromise = getR2Json(env, `${prefix}/weather/live.json`, 5 * 60_000, 30_000) as Promise<{
    cells?: LiveWeatherCell[];
  } | null>;

  const artPromise = getR2Json(env, `${prefix}/activity/artportalen-recent.json`, 10 * 60_000, 60_000) as Promise<{
    records?: { species: string; lat: number; lon: number; at: number }[];
  } | null>;

  const asOfMs = asOf.getTime();
  const userCutoff = asOfMs - USER_DECAY_DAYS * 86_400_000;
  const artCutoff = asOfMs - ART_DECAY_DAYS * 86_400_000;
  const futureGuard = asOfMs + 86_400_000;
  const appId = env.APP_ID ?? "svampradar";
  const sigPromise = env.DB.prepare(
    "SELECT species, grid_lat AS lat, grid_lon AS lon, score, at FROM signals WHERE app_id = ? AND kind != 'nothing' AND at >= ? AND at <= ? ORDER BY at DESC LIMIT 400"
  ).bind(appId, userCutoff, futureGuard).all<RecentSignalRow>().catch(() => ({ results: [] as RecentSignalRow[] }));

  const [live, sigRes, artCache] = await Promise.all([livePromise, sigPromise, artPromise]);
  const cells = live?.cells ?? [];

  const signalsBySpecies = new Map<string, RecentSignalRow[]>();
  for (const row of sigRes?.results ?? []) {
    const arr = signalsBySpecies.get(row.species);
    if (arr) arr.push(row);
    else signalsBySpecies.set(row.species, [row]);
  }

  const artBySpecies = new Map<string, RecentArtportalenRow[]>();
  for (const rec of artCache?.records ?? []) {
    if (!rec.species || !Number.isFinite(rec.lat) || !Number.isFinite(rec.lon) || !Number.isFinite(rec.at)) continue;
    if (rec.at < artCutoff || rec.at > futureGuard) continue;
    const item: RecentArtportalenRow = {
      species: rec.species,
      lat: rec.lat,
      lon: rec.lon,
      at: rec.at,
      wx: sampleLiveWeather(cells, rec.lat, rec.lon),
    };
    const arr = artBySpecies.get(rec.species);
    if (arr) arr.push(item);
    else artBySpecies.set(rec.species, [item]);
  }

  return { asOf, cells, signalsBySpecies, artBySpecies };
}

function rainFactorForCell(cell: LiveWeatherCell | null, spMeta?: LiveSpeciesMeta | null): number {
  if (!cell) return 0.82;
  const prof = getLiveProfile(spMeta?.id, spMeta?.season);
  const mean7 = cell.tempMean7d ?? 12;
  const win = prof.rainWindowDays ?? spMeta?.rainWindowDays ?? 28;
  let mm = cell.rain28 ?? 0;
  let weeks = 4;
  if (win <= 14 && cell.rain14 !== undefined) { mm = cell.rain14; weeks = 2; }
  else if (win <= 21) {
    mm = cell.rain14 !== undefined && cell.rain28 !== undefined ? (cell.rain14 + cell.rain28) * 0.5 : (cell.rain28 ?? 0) * 0.75;
    weeks = 3;
  } else if (win >= 42 && cell.rain42 !== undefined) { mm = cell.rain42; weeks = 6; }

  const thaw = cell.thawFrac14d !== undefined ? Math.max(0, Math.min(1, cell.thawFrac14d)) : 1;
  // Temperatur- och substratkopplad avdunstning:
  // Kall höst/vinter avdunstar långsamt; sommarhetta på öppen sand/äng torkar ut snabbt medan död ved/mossa buffrar.
  let evapScale = 1.0;
  if (mean7 <= 6) {
    evapScale = 1.45;
  } else if (mean7 <= 11) {
    evapScale = 1.20;
  } else if (mean7 > 16) {
    evapScale = Math.max(0.50, 1.0 / (1.0 + (mean7 - 16.0) * 0.065 * prof.evapWeight));
  }
  const liquidMm = mm * (0.30 + 0.70 * thaw);
  const effPerWeek = (liquidMm / weeks) * evapScale;

  let rainF = 0.82;
  if (effPerWeek < prof.rainMinWk) {
    const frac = Math.max(0, effPerWeek / Math.max(1, prof.rainMinWk));
    rainF = 0.20 + frac * 0.30;
  } else if (effPerWeek <= prof.rainOptLoWk) {
    const frac = (effPerWeek - prof.rainMinWk) / Math.max(1, prof.rainOptLoWk - prof.rainMinWk);
    rainF = 0.50 + frac * 0.44;
  } else if (effPerWeek <= prof.rainOptHiWk) {
    const frac = (effPerWeek - prof.rainOptLoWk) / Math.max(1, prof.rainOptHiWk - prof.rainOptLoWk);
    rainF = 0.94 + frac * 0.10;
  } else {
    // Artspecifik överblötningskänslighet: torr tallhed (jättemusseron/sandsopp) tappar mycket,
    // fuktälskare (trattkantarell/svart trumpet/vedsvampar) tål regniga veckor.
    const excess = Math.min(1.0, (effPerWeek - prof.rainOptHiWk) / 30.0);
    const maxPenalty = 0.52 * (1.0 - prof.floodTolerance);
    rainF = Math.max(0.45, 1.04 - excess * maxPenalty);
  }

  // Vedlevande vintersvampar & frostvaxing i kall fuktig luft (<= 6 °C) torkar långsamt om mark/ved fått >= 5 mm tö/regn
  const season = spMeta?.season;
  const isWinterSp = (season && season.length >= 2 && Number(season[0]) > Number(season[1])) || spMeta?.id === "frostvaxing";
  if (mean7 <= 6) {
    if (isWinterSp && liquidMm >= 5) rainF = Math.max(0.84, rainF);
    rainF = Math.min(0.98, rainF);
  }
  return rainF;
}

export function computeLiveFactor(
  ctx: LiveContext,
  lat: number,
  lon: number,
  spMeta?: LiveSpeciesMeta | null
): number {
  const seasonF = seasonFactorForSpecies(lat, spMeta?.season, ctx.asOf, spMeta?.id);
  if (seasonF <= 0.01) return 0;

  // 4-cells IDW-interpolering över 0.5°-vädergrid (allokeringsfri) — tar bort skarpa Voronoi-kanter vid inzoomning
  let c0: LiveWeatherCell | null = null, c1: LiveWeatherCell | null = null, c2: LiveWeatherCell | null = null, c3: LiveWeatherCell | null = null;
  let d0 = Infinity, d1 = Infinity, d2 = Infinity, d3 = Infinity;
  for (const c of ctx.cells) {
    const dLat = c.lat - lat;
    const dLon = (c.lon - lon) * 0.55;
    const d = dLat * dLat + dLon * dLon;
    if (d < d0) {
      d3 = d2; c3 = c2; d2 = d1; c2 = c1; d1 = d0; c1 = c0; d0 = d; c0 = c;
    } else if (d < d1) {
      d3 = d2; c3 = c2; d2 = d1; c2 = c1; d1 = d; c1 = c;
    } else if (d < d2) {
      d3 = d2; c3 = c2; d2 = d; c2 = c;
    } else if (d < d3) {
      d3 = d; c3 = c;
    }
  }

  let weatherF = 0;
  if (c0) {
    const tf0 = thermalFactorForCell(c0, spMeta);
    let wSum = 0;
    let fSum = 0;
    const addCell = (cell: LiveWeatherCell | null, dist2: number, tfOverride?: number) => {
      if (!cell) return;
      const w = 1 / (dist2 + 0.0025);
      const tf = tfOverride !== undefined ? tfOverride : thermalFactorForCell(cell, spMeta);
      const rf = tf > 0.01 ? rainFactorForCell(cell, spMeta) : 0;
      fSum += w * tf * rf;
      wSum += w;
    };
    addCell(c0, d0, tf0);
    if (c1 && d1 <= 0.45) addCell(c1, d1);
    if (c2 && d2 <= 0.45) addCell(c2, d2);
    if (c3 && d3 <= 0.45) addCell(c3, d3);
    weatherF = wSum > 0 ? fSum / wSum : 0;
    if (tf0 <= 0.01 && weatherF < 0.25) return 0;
  } else {
    weatherF = thermalFactorForCell(null, spMeta) * 0.82;
  }

  if (weatherF <= 0.01) return 0;

  // Live-fyndsbump med avklingning till 0, mättnad och tre separata tak:
  // 1) Artportalen (lokalt 5-16 km + väder-analog 60-140 km vid lika live-väder): 0 efter 21 d, max +0.10
  // 2) Användarfynd (mer diffust 12-30 km, skyddar exakta ställen): 0 efter 14 d, max +0.06
  // 3) Gemensamt maxtak (Artportalen + användare): +0.12
  let artBoost = 0;
  let userBoost = 0;
  const spId = spMeta?.id;
  if (spId) {
    const asOfMs = ctx.asOf.getTime();
    const artRows = ctx.artBySpecies.get(spId);
    if (artRows?.length) {
      const prof = getLiveProfile(spId, spMeta?.season);
      const winDays = prof.rainWindowDays ?? spMeta?.rainWindowDays ?? 28;
      const candWx = idwSnapshotFromCells(c0, d0, c1, d1, c2, d2, c3, d3);
      let artWeightSum = 0;
      for (const a of artRows) {
        const ageDays = (asOfMs - a.at) / 86_400_000;
        if (ageDays < -1 || ageDays >= ART_DECAY_DAYS) continue;
        const timeW = ageDays <= ART_FULL_DAYS
          ? 1.0
          : Math.max(0, 1 - (ageDays - ART_FULL_DAYS) / (ART_DECAY_DAYS - ART_FULL_DAYS));
        if (timeW <= 0) continue;

        const distKm = approxDistKm(lat, lon, a.lat, a.lon);
        if (distKm > 140) continue;

        const localW = distKm <= 5
          ? 1.0
          : (distKm < 16 ? smoothstep01(1 - (distKm - 5) / 11) : 0);

        let analogW = 0;
        if (localW < 0.72 && candWx && a.wx) {
          const wxSim = weatherAnalogSimilarity(candWx, a.wx, winDays);
          if (wxSim > 0) {
            const regW = distKm <= 60 ? 1.0 : smoothstep01(1 - (distKm - 60) / 80);
            analogW = 0.72 * regW * wxSim;
          }
        }
        const spatialW = Math.max(localW, analogW);
        if (spatialW > 0) artWeightSum += timeW * spatialW;
      }
      if (artWeightSum > 0) {
        artBoost = ART_BOOST_CAP * (1 - Math.exp(-0.95 * artWeightSum));
      }
    }

    const sigs = ctx.signalsBySpecies.get(spId);
    if (sigs?.length) {
      let userWeightSum = 0;
      for (const s of sigs) {
        const ageDays = (asOfMs - s.at) / 86_400_000;
        if (ageDays < -1 || ageDays >= USER_DECAY_DAYS) continue;
        const timeW = ageDays <= USER_FULL_DAYS
          ? 1.0
          : Math.max(0, 1 - (ageDays - USER_FULL_DAYS) / (USER_DECAY_DAYS - USER_FULL_DAYS));
        if (timeW <= 0) continue;

        const distKm = approxDistKm(lat, lon, s.lat, s.lon);
        if (distKm >= 30) continue;
        const diffuseW = distKm <= 12 ? 1.0 : smoothstep01(1 - (distKm - 12) / 18);
        if (diffuseW > 0) userWeightSum += timeW * diffuseW;
      }
      if (userWeightSum > 0) {
        userBoost = USER_BOOST_CAP * (1 - Math.exp(-0.85 * userWeightSum));
      }
    }
  }

  const obsBoost = Math.min(COMBINED_OBS_CAP, artBoost + userBoost);
  const m = ctx.asOf.getUTCMonth() + 1;
  const winterCap = (m === 12 || m === 1 || m === 2) ? 0.88 : 1.12;
  const base = Math.min(winterCap, seasonF * weatherF);
  return Math.min(winterCap + (obsBoost > 0 ? Math.min(0.10, obsBoost) : 0), base + obsBoost);
}

export async function getLiveFactor(
  env: Env,
  lat: number,
  lon: number,
  spMeta?: LiveSpeciesMeta | null,
  asOfDate?: string | null
): Promise<number> {
  const ctx = await loadLiveContext(env, asOfDate);
  return computeLiveFactor(ctx, lat, lon, spMeta);
}


// === LIVE 6-TIMMARS MOLN + AKTUELLT VÄDER (SMHI METOBS -> R2 v4.1, mjuka detaljerade morph-kurvor) ===

const CLOUD_GRID_W = 64;
const CLOUD_GRID_H = 80;
const CLOUD_CLOCK_W = 16;
const CLOUD_CLOCK_H = 20;
const CLOUD_SIGMA_FINE_M = 36_000;
const CLOUD_SIGMA_WIDE_M = 70_000;
const CLOUD_MAX_INTERP_M = 200_000;
const CLOUD_THRESHOLD_PCT = 82;
const RAIN_CLOUD_THRESHOLD_MM = 0.2;
const RAIN_CLOUD_SCALE_MM = 2.0;
const CLOUD_SUBSTEPS_PER_HOUR = 8;
const CLOUD_STAGING_KEY = (prefix: string) => `${prefix}/weather/staging/clouds-6h.json`;
const RAIN_CLOUD_STAGING_KEY = (prefix: string) => `${prefix}/weather/staging/rain-clouds-6h.json`;
const CLOUD_MANIFEST_KEY = (prefix: string) => `${prefix}/frames/live-clouds/v4_1/manifest.json`;

type CloudStationSample = { id: string; lat: number; lon: number; pct: number };
type RainStationSample = { id: string; lat: number; lon: number; mm: number };
type CloudHourBucket = {
  id: string;
  timestampMs: number;
  validTime: string;
  pts: CloudStationSample[];
};
type RainHourBucket = {
  id: string;
  timestampMs: number;
  validTime: string;
  pts: RainStationSample[];
};
type CloudStagingStore = {
  updatedAt: string;
  buckets: CloudHourBucket[];
};
type RainStagingStore = {
  updatedAt: string;
  buckets: RainHourBucket[];
};
type CurrentWeatherCell = {
  lat: number;
  lon: number;
  cloudPct?: number;
  rainMm?: number;
  tempC?: number;
  windMs?: number;
  windDirDeg?: number;
};

function hourIdUtc(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.slice(0, 13).replace(/[-:]/g, "") + "00Z";
}

function compassSv(deg: number): string {
  const dirs = ["N", "NO", "O", "SO", "S", "SV", "V", "NV"];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

type MetobsAllStation = {
  key?: unknown;
  latitude?: number;
  longitude?: number;
  position?: { latitude?: number; longitude?: number }[];
  value?: { date?: number; value?: string | number }[];
};

async function fetchMetobsLatestHourAll(paramId: number): Promise<{
  updatedMs: number;
  points: { id: string; lat: number; lon: number; ts: number; val: number }[];
}> {
  const j = (await fetchJson(
    `${METOBS}/parameter/${paramId}/station-set/all/period/latest-hour/data.json`,
    22000,
  )) as { updated?: number; station?: MetobsAllStation[] };
  const updatedMs = typeof j.updated === "number" ? j.updated : Date.now();
  const points: { id: string; lat: number; lon: number; ts: number; val: number }[] = [];
  for (const st of j.station ?? []) {
    const lat = typeof st.latitude === "number" ? st.latitude : st.position?.[0]?.latitude;
    const lon = typeof st.longitude === "number" ? st.longitude : st.position?.[0]?.longitude;
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    if (lon < BOUNDS.minLon - 1.0 || lon > BOUNDS.maxLon + 1.0 || lat < BOUNDS.minLat - 0.8 || lat > BOUNDS.maxLat + 0.8) continue;
    const arr = Array.isArray(st.value) ? st.value : [];
    const last = arr[arr.length - 1];
    if (!last) continue;
    const val = Number(last.value);
    const ts = typeof last.date === "number" ? last.date : updatedMs;
    if (!Number.isFinite(val)) continue;
    points.push({ id: String(st.key ?? ""), lat, lon, ts, val });
  }
  return { updatedMs, points };
}

function splatDetailedCloudGrid(pts: { lat: number; lon: number; pct: number }[], W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  const n = pts.length;
  if (n === 0) return out;

  const pLat = new Float64Array(n);
  const pLon = new Float64Array(n);
  const pVal = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    pLat[i] = pts[i].lat;
    pLon[i] = pts[i].lon;
    pVal[i] = Math.max(0, Math.min(100, pts[i].pct)) / 100;
  }

  const invTwoFine = 1 / (2 * CLOUD_SIGMA_FINE_M * CLOUD_SIGMA_FINE_M);
  const invTwoWide = 1 / (2 * CLOUD_SIGMA_WIDE_M * CLOUD_SIGMA_WIDE_M);
  const maxD2 = CLOUD_MAX_INTERP_M * CLOUD_MAX_INTERP_M;
  const wideSq = CLOUD_SIGMA_WIDE_M * CLOUD_SIGMA_WIDE_M;
  const latSpan = BOUNDS.maxLat - BOUNDS.minLat;
  const lonSpan = BOUNDS.maxLon - BOUNDS.minLon;
  const maxDLat = CLOUD_MAX_INTERP_M / 111_320 + 0.05;

  for (let y = 0; y < H; y++) {
    const lat = BOUNDS.maxLat - ((y + 0.5) / H) * latSpan;
    const cosLat = Math.cos((lat * Math.PI) / 180);
    const maxDLon = maxDLat / Math.max(0.25, cosLat);
    const fy = Math.min(1, Math.min(y + 0.5, H - 0.5 - y) / 2.2);
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const lon = BOUNDS.minLon + ((x + 0.5) / W) * lonSpan;
      const fx = Math.min(1, Math.min(x + 0.5, W - 0.5 - x) / 2.2);
      let wFine = 0, vFine = 0;
      let wWide = 0, vWide = 0;
      let minD2 = Infinity;

      for (let i = 0; i < n; i++) {
        const dLat = lat - pLat[i];
        if (dLat > maxDLat || dLat < -maxDLat) continue;
        const dLon = lon - pLon[i];
        if (dLon > maxDLon || dLon < -maxDLon) continue;
        const dy = dLat * 111_320;
        const dx = dLon * 111_320 * cosLat;
        const d2 = dx * dx + dy * dy;
        if (d2 < minD2) minD2 = d2;
        if (d2 > maxD2) continue;
        const val = pVal[i];
        const wf = Math.exp(-d2 * invTwoFine);
        const ww = Math.exp(-d2 * invTwoWide);
        wFine += wf;
        vFine += wf * val;
        wWide += ww;
        vWide += ww * val;
      }

      if (wWide > 1e-6) {
        const wideAvg = vWide / wWide;
        const fineMix = Math.min(1, wFine / 0.35);
        const blended = wFine > 1e-6 ? fineMix * (vFine / wFine) + (1 - fineMix) * wideAvg : wideAvg;
        const distFade = minD2 < wideSq
          ? 1
          : Math.max(0, 1 - (Math.sqrt(minD2) - CLOUD_SIGMA_WIDE_M) / (CLOUD_MAX_INTERP_M - CLOUD_SIGMA_WIDE_M));
        out[row + x] = Math.max(0, Math.min(1, blended * distFade * fx * fy));
      }
    }
  }
  return out;
}

function gentleSmoothGrid(field: Float32Array, W: number, H: number): Float32Array {
  const tmp = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const xm1 = Math.max(0, x - 1), xp1 = Math.min(W - 1, x + 1);
      tmp[row + x] = (field[row + xm1] + 2 * field[row + x] + field[row + xp1]) * 0.25;
    }
  }
  for (let y = 0; y < H; y++) {
    const ym1 = Math.max(0, y - 1) * W, y0 = y * W, yp1 = Math.min(H - 1, y + 1) * W;
    for (let x = 0; x < W; x++) {
      field[y0 + x] = (tmp[ym1 + x] + 2 * tmp[y0 + x] + tmp[yp1 + x]) * 0.25;
    }
  }
  return field;
}

function downsampleClockGrid(field: Float32Array, W: number, H: number, gW: number, gH: number): number[] {
  const out = new Array<number>(gW * gH);
  for (let gy = 0; gy < gH; gy++) {
    const sy = Math.min(H - 1, Math.floor(((gy + 0.5) / gH) * H));
    for (let gx = 0; gx < gW; gx++) {
      const sx = Math.min(W - 1, Math.floor(((gx + 0.5) / gW) * W));
      out[gy * gW + gx] = Math.round(Math.max(0, Math.min(1, field[sy * W + sx])) * 100);
    }
  }
  return out;
}

function downsampleRainClockGrid(field: Float32Array, W: number, H: number, gW: number, gH: number): number[] {
  const out = new Array<number>(gW * gH);
  for (let gy = 0; gy < gH; gy++) {
    const sy = Math.min(H - 1, Math.floor(((gy + 0.5) / gH) * H));
    for (let gx = 0; gx < gW; gx++) {
      const sx = Math.min(W - 1, Math.floor(((gx + 0.5) / gW) * W));
      const mm = Math.max(0, Math.min(1, field[sy * W + sx])) * RAIN_CLOUD_SCALE_MM;
      out[gy * gW + gx] = Math.min(255, Math.round(mm * 10));
    }
  }
  return out;
}

type Pt2 = [number, number];

function signedArea(ring: Pt2[]): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p0 = ring[i], p1 = ring[(i + 1) % n];
    a += p0[0] * p1[1] - p1[0] * p0[1];
  }
  return a * 0.5;
}

function pointInRing(pt: Pt2, ring: Pt2[]): boolean {
  let inside = false;
  const x = pt[0], y = pt[1];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function chaikinClosed(ring: Pt2[], passes: number): Pt2[] {
  let cur = ring;
  for (let p = 0; p < passes; p++) {
    const n = cur.length;
    if (n < 3) break;
    const next: Pt2[] = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % n];
      next[i * 2] = [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25];
      next[i * 2 + 1] = [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75];
    }
    cur = next;
  }
  return cur;
}

function simplifyClosedRDP(ring: Pt2[], eps: number): Pt2[] {
  const n = ring.length;
  if (n <= 6) return ring;
  const eps2 = eps * eps;
  let farIdx = 1, maxD2 = -1;
  const p0 = ring[0];
  for (let i = 1; i < n; i++) {
    const dx = ring[i][0] - p0[0], dy = ring[i][1] - p0[1];
    const d2 = dx * dx + dy * dy;
    if (d2 > maxD2) { maxD2 = d2; farIdx = i; }
  }
  function rdp(pts: Pt2[]): Pt2[] {
    if (pts.length <= 2) return pts;
    const a = pts[0], b = pts[pts.length - 1];
    const vx = b[0] - a[0], vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    let bestI = 0, bestD2 = -1;
    for (let i = 1; i < pts.length - 1; i++) {
      const px = pts[i][0] - a[0], py = pts[i][1] - a[1];
      let d2: number;
      if (len2 < 1e-12) {
        d2 = px * px + py * py;
      } else {
        const t = Math.max(0, Math.min(1, (px * vx + py * vy) / len2));
        const dx = px - t * vx, dy = py - t * vy;
        d2 = dx * dx + dy * dy;
      }
      if (d2 > bestD2) { bestD2 = d2; bestI = i; }
    }
    if (bestD2 > eps2) {
      const left = rdp(pts.slice(0, bestI + 1));
      const right = rdp(pts.slice(bestI));
      return left.slice(0, -1).concat(right);
    }
    return [a, b];
  }
  const h1 = rdp(ring.slice(0, farIdx + 1));
  const h2 = rdp(ring.slice(farIdx).concat([ring[0]]));
  const merged = h1.slice(0, -1).concat(h2.slice(0, -1));
  return merged.length >= 4 ? merged : ring;
}

function extractSmoothCloudPolysAt(
  field: Float32Array,
  W: number,
  H: number,
  thr: number,
): number[][][] {
  const gw = W + 2;
  const gh = H + 2;
  const grid = new Float32Array(gw * gh);
  for (let y = 0; y < H; y++) {
    const dst = (y + 1) * gw + 1;
    const src = y * W;
    for (let x = 0; x < W; x++) {
      let v = field[src + x];
      if (Math.abs(v - thr) < 1e-4) v = thr + 2e-4;
      grid[dst + x] = v;
    }
  }

  const lonSpan = BOUNDS.maxLon - BOUNDS.minLon;
  const latSpan = BOUNDS.maxLat - BOUNDS.minLat;
  const toGeo = (gx: number, gy: number): Pt2 => [
    BOUNDS.minLon + ((gx - 0.5) / W) * lonSpan,
    BOUNDS.maxLat - ((gy - 0.5) / H) * latSpan,
  ];
  const ptKey = (p: Pt2) => `${Math.round(p[0] * 10000)},${Math.round(p[1] * 10000)}`;

  const adj = new Map<string, { to: Pt2; toKey: string; used: boolean }[]>();
  const addSeg = (a: Pt2, b: Pt2) => {
    const ka = ptKey(a), kb = ptKey(b);
    if (ka === kb) return;
    let list = adj.get(ka);
    if (!list) { list = []; adj.set(ka, list); }
    list.push({ to: b, toKey: kb, used: false });
  };

  for (let y = 0; y < gh - 1; y++) {
    const r0 = y * gw, r1 = (y + 1) * gw;
    for (let x = 0; x < gw - 1; x++) {
      const tl = grid[r0 + x];
      const tr = grid[r0 + x + 1];
      const br = grid[r1 + x + 1];
      const bl = grid[r1 + x];
      const code = (tl >= thr ? 8 : 0) | (tr >= thr ? 4 : 0) | (br >= thr ? 2 : 0) | (bl >= thr ? 1 : 0);
      if (code === 0 || code === 15) continue;

      const edgePt = (e: number): Pt2 => {
        switch (e) {
          case 0: return toGeo(x + (thr - tl) / (tr - tl), y);
          case 1: return toGeo(x + 1, y + (thr - tr) / (br - tr));
          case 2: return toGeo(x + (thr - bl) / (br - bl), y + 1);
          default: return toGeo(x, y + (thr - tl) / (bl - tl));
        }
      };

      const emit = (e0: number, e1: number) => addSeg(edgePt(e0), edgePt(e1));
      switch (code) {
        case 1: emit(2, 3); break;
        case 2: emit(1, 2); break;
        case 3: emit(1, 3); break;
        case 4: emit(0, 1); break;
        case 5:
          if ((tl + tr + br + bl) * 0.25 >= thr) { emit(0, 3); emit(2, 1); }
          else { emit(0, 1); emit(2, 3); }
          break;
        case 6: emit(0, 2); break;
        case 7: emit(0, 3); break;
        case 8: emit(3, 0); break;
        case 9: emit(2, 0); break;
        case 10:
          if ((tl + tr + br + bl) * 0.25 >= thr) { emit(3, 2); emit(1, 0); }
          else { emit(3, 0); emit(1, 2); }
          break;
        case 11: emit(1, 0); break;
        case 12: emit(3, 1); break;
        case 13: emit(2, 1); break;
        case 14: emit(3, 2); break;
      }
    }
  }

  const outers: { ring: Pt2[]; area: number; holes: Pt2[][] }[] = [];
  const holes: { ring: Pt2[]; area: number }[] = [];

  for (const [startKey, edges] of adj) {
    for (const first of edges) {
      if (first.used) continue;
      first.used = true;
      const ring: Pt2[] = [first.to];
      let curKey = first.toKey;
      let guard = 0;
      while (curKey !== startKey && guard < 4000) {
        guard++;
        const nextList = adj.get(curKey);
        if (!nextList) break;
        let picked = null;
        for (const cand of nextList) {
          if (!cand.used) { picked = cand; break; }
        }
        if (!picked) break;
        picked.used = true;
        ring.push(picked.to);
        curKey = picked.toKey;
      }
      if (curKey !== startKey || ring.length < 4) continue;
      const area = signedArea(ring);
      if (Math.abs(area) < 0.015) continue;

      const pre = simplifyClosedRDP(ring, 0.009);
      const smooth = chaikinClosed(pre, 2);
      const finalRing = simplifyClosedRDP(smooth, 0.0055);
      if (finalRing.length < 4) continue;

      if (area > 0) {
        outers.push({ ring: finalRing, area, holes: [] });
      } else {
        holes.push({ ring: finalRing, area: Math.abs(area) });
      }
    }
  }

  outers.sort((a, b) => a.area - b.area);
  for (const h of holes) {
    if (h.area < 0.04) continue;
    for (const o of outers) {
      if (o.area > h.area && pointInRing(h.ring[0], o.ring)) {
        o.holes.push(h.ring);
        break;
      }
    }
  }

  const packRing = (r: Pt2[]): number[] => {
    const flat = new Array<number>(r.length * 2);
    for (let i = 0; i < r.length; i++) {
      flat[i * 2] = Math.round(r[i][0] * 1000);
      flat[i * 2 + 1] = Math.round(r[i][1] * 1000);
    }
    return flat;
  };

  return outers.map((o) => {
    const rings: number[][] = [packRing(o.ring)];
    for (const h of o.holes) rings.push(packRing(h));
    return rings;
  });
}

function extractSmoothCloudPolys(
  field: Float32Array,
  W: number,
  H: number,
  thr: number,
): number[][][] {
  return extractSmoothCloudPolysAt(field, W, H, thr);
}

export async function bakeLiveCloudsStep(
  env: Env,
  scheduledTimeMs = Date.now(),
): Promise<{ frames: number; hours: number; stations: number; latestValidTime: string; backfilled: boolean }> {
  const prefix = r2Prefix(env);
  const [cloudNow, rainNow, tempRes, windSpdRes, windDirRes] = await Promise.allSettled([
    fetchMetobsLatestHourAll(16),
    fetchMetobsLatestHourAll(7),
    fetchMetobsLatestHourAll(1),
    fetchMetobsLatestHourAll(4),
    fetchMetobsLatestHourAll(3),
  ]);
  if (cloudNow.status !== "fulfilled" || cloudNow.value.points.length < 5) {
    throw new Error("SMHI moln (param 16) gav för få stationer");
  }

  const nowPts = cloudNow.value.points;
  const maxObsTs = nowPts.reduce((acc, p) => Math.max(acc, p.ts), cloudNow.value.updatedMs || scheduledTimeMs);
  const latestHourMs = Math.round(maxObsTs / 3_600_000) * 3_600_000;
  const minKeepMs = latestHourMs - 6 * 3_600_000;

  const [existing, existingRain] = await Promise.all([
    getR2Json(env, CLOUD_STAGING_KEY(prefix), 15_000, 10_000) as Promise<CloudStagingStore | null>,
    getR2Json(env, RAIN_CLOUD_STAGING_KEY(prefix), 15_000, 10_000) as Promise<RainStagingStore | null>,
  ]);
  const byHour = new Map<number, Map<string, CloudStationSample>>();
  if (existing && Array.isArray(existing.buckets)) {
    for (const b of existing.buckets) {
      if (typeof b.timestampMs !== "number" || b.timestampMs < minKeepMs || b.timestampMs > latestHourMs) continue;
      const m = new Map<string, CloudStationSample>();
      for (const p of b.pts ?? []) m.set(p.id, p);
      byHour.set(b.timestampMs, m);
    }
  }

  const latestMap = byHour.get(latestHourMs) ?? new Map<string, CloudStationSample>();
  for (const p of nowPts) {
    latestMap.set(p.id, { id: p.id, lat: p.lat, lon: p.lon, pct: Math.max(0, Math.min(100, p.val)) });
  }
  byHour.set(latestHourMs, latestMap);

  const rainNowPts = rainNow.status === "fulfilled" ? rainNow.value.points : [];
  const rainByHour = new Map<number, Map<string, RainStationSample>>();
  if (existingRain && Array.isArray(existingRain.buckets)) {
    for (const b of existingRain.buckets) {
      if (typeof b.timestampMs !== "number" || b.timestampMs < minKeepMs || b.timestampMs > latestHourMs) continue;
      const m = new Map<string, RainStationSample>();
      for (const p of b.pts ?? []) m.set(p.id, p);
      rainByHour.set(b.timestampMs, m);
    }
  }
  if (rainNowPts.length >= 4) {
    const latestRainMap = rainByHour.get(latestHourMs) ?? new Map<string, RainStationSample>();
    for (const p of rainNowPts) {
      latestRainMap.set(p.id, { id: p.id, lat: p.lat, lon: p.lon, mm: Math.max(0, p.val) });
    }
    rainByHour.set(latestHourMs, latestRainMap);
  }

  let backfilled = false;
  if (byHour.size < 5) {
    backfilled = true;
    const cellPick = new Map<string, { id: string; lat: number; lon: number }>();
    for (const p of nowPts) {
      const ck = `${Math.floor(p.lat / 1.8)}_${Math.floor(p.lon / 2.0)}`;
      if (!cellPick.has(ck)) cellPick.set(ck, { id: p.id, lat: p.lat, lon: p.lon });
    }
    const chosen = [...cellPick.values()].slice(0, 22);
    let idx = 0;
    const workers = Array.from({ length: 6 }, async () => {
      while (idx < chosen.length) {
        const st = chosen[idx++];
        try {
          const hist = (await fetchJson(
            `${METOBS}/parameter/16/station/${st.id}/period/latest-day/data.json`,
            12000,
          )) as { value?: { date?: number; value?: string | number }[] };
          for (const row of hist.value ?? []) {
            if (typeof row.date !== "number") continue;
            const hMs = Math.round(row.date / 3_600_000) * 3_600_000;
            if (hMs < minKeepMs || hMs > latestHourMs) continue;
            const pct = Number(row.value);
            if (!Number.isFinite(pct)) continue;
            let bm = byHour.get(hMs);
            if (!bm) {
              bm = new Map<string, CloudStationSample>();
              byHour.set(hMs, bm);
            }
            if (!bm.has(st.id)) {
              bm.set(st.id, { id: st.id, lat: st.lat, lon: st.lon, pct: Math.max(0, Math.min(100, pct)) });
            }
          }
        } catch {
          // hoppa över enskild station som timar ut
        }
      }
    });
    await Promise.all(workers);
  }

  if (rainByHour.size < 5 && rainNowPts.length >= 5) {
    const rCellPick = new Map<string, { id: string; lat: number; lon: number }>();
    for (const p of rainNowPts) {
      const ck = `${Math.floor(p.lat / 1.8)}_${Math.floor(p.lon / 2.0)}`;
      if (!rCellPick.has(ck)) rCellPick.set(ck, { id: p.id, lat: p.lat, lon: p.lon });
    }
    const rChosen = [...rCellPick.values()].slice(0, 22);
    let rIdx = 0;
    const rWorkers = Array.from({ length: 6 }, async () => {
      while (rIdx < rChosen.length) {
        const st = rChosen[rIdx++];
        try {
          const hist = (await fetchJson(
            `${METOBS}/parameter/7/station/${st.id}/period/latest-day/data.json`,
            12000,
          )) as { value?: { date?: number; value?: string | number }[] };
          for (const row of hist.value ?? []) {
            if (typeof row.date !== "number") continue;
            const hMs = Math.round(row.date / 3_600_000) * 3_600_000;
            if (hMs < minKeepMs || hMs > latestHourMs) continue;
            const mm = Number(row.value);
            if (!Number.isFinite(mm)) continue;
            let bm = rainByHour.get(hMs);
            if (!bm) {
              bm = new Map<string, RainStationSample>();
              rainByHour.set(hMs, bm);
            }
            if (!bm.has(st.id)) {
              bm.set(st.id, { id: st.id, lat: st.lat, lon: st.lon, mm: Math.max(0, mm) });
            }
          }
        } catch {
          // hoppa över enskild station som timar ut
        }
      }
    });
    await Promise.all(rWorkers);
  }

  const sortedHours = [...byHour.keys()]
    .filter((ms) => ms >= minKeepMs && ms <= latestHourMs)
    .sort((a, b) => a - b)
    .slice(-7);

  const buckets: CloudHourBucket[] = [];
  const rainBuckets: RainHourBucket[] = [];
  const hourlyFields: Float32Array[] = [];
  const hourlyRainFields: Float32Array[] = [];
  const hourlyTs: number[] = [];
  const clockFrames: { timestampMs: number; meanCloudPct: number; meanRainMm: number; grid: number[]; rainGrid: number[] }[] = [];

  for (const hMs of sortedHours) {
    const pts = [...(byHour.get(hMs)?.values() ?? [])];
    if (pts.length < 4) continue;
    const id = hourIdUtc(hMs);
    const validTime = new Date(hMs).toISOString();
    buckets.push({ id, timestampMs: hMs, validTime, pts });

    const field = gentleSmoothGrid(splatDetailedCloudGrid(pts, CLOUD_GRID_W, CLOUD_GRID_H), CLOUD_GRID_W, CLOUD_GRID_H);
    hourlyFields.push(field);
    hourlyTs.push(hMs);

    const rainPtsH = [...(rainByHour.get(hMs)?.values() ?? [])];
    if (rainPtsH.length >= 4) {
      rainBuckets.push({ id, timestampMs: hMs, validTime, pts: rainPtsH });
    }
    const rainField = rainPtsH.length >= 4
      ? gentleSmoothGrid(
          splatDetailedCloudGrid(
            rainPtsH.map((p) => ({ lat: p.lat, lon: p.lon, pct: Math.max(0, Math.min(100, (p.mm / RAIN_CLOUD_SCALE_MM) * 100)) })),
            CLOUD_GRID_W,
            CLOUD_GRID_H,
          ),
          CLOUD_GRID_W,
          CLOUD_GRID_H,
        )
      : new Float32Array(CLOUD_GRID_W * CLOUD_GRID_H);
    hourlyRainFields.push(rainField);

    const meanPct = Math.round(pts.reduce((sum, p) => sum + p.pct, 0) / pts.length);
    const meanRainMm = rainPtsH.length
      ? Number((rainPtsH.reduce((sum, p) => sum + p.mm, 0) / rainPtsH.length).toFixed(2))
      : 0;
    clockFrames.push({
      timestampMs: hMs,
      meanCloudPct: meanPct,
      meanRainMm,
      grid: downsampleClockGrid(field, CLOUD_GRID_W, CLOUD_GRID_H, CLOUD_CLOCK_W, CLOUD_CLOCK_H),
      rainGrid: downsampleRainClockGrid(rainField, CLOUD_GRID_W, CLOUD_GRID_H, CLOUD_CLOCK_W, CLOUD_CLOCK_H),
    });
  }

  if (hourlyFields.length === 0) {
    throw new Error("Kunde inte baka några moln-frames");
  }

  const cellCount = CLOUD_GRID_W * CLOUD_GRID_H;
  const blended = new Float32Array(cellCount);
  const blendedRain = new Float32Array(cellCount);
  const thr = CLOUD_THRESHOLD_PCT / 100;
  const rainThr = RAIN_CLOUD_THRESHOLD_MM / RAIN_CLOUD_SCALE_MM;
  const totalSteps = hourlyFields.length === 1 ? 1 : (hourlyFields.length - 1) * CLOUD_SUBSTEPS_PER_HOUR + 1;
  const morphFrames: { t: number; p: number[][][]; r: number[][][] }[] = [];

  for (let step = 0; step < totalSteps; step++) {
    let tsMs: number;
    if (hourlyFields.length === 1) {
      blended.set(hourlyFields[0]);
      blendedRain.set(hourlyRainFields[0]);
      tsMs = hourlyTs[0];
    } else {
      const seg = Math.min(hourlyFields.length - 2, Math.floor(step / CLOUD_SUBSTEPS_PER_HOUR));
      const rem = step - seg * CLOUD_SUBSTEPS_PER_HOUR;
      const frac = step === totalSteps - 1 ? 1 : rem / CLOUD_SUBSTEPS_PER_HOUR;
      const inv = 1 - frac;
      const f0 = hourlyFields[seg];
      const f1 = hourlyFields[seg + 1];
      const r0 = hourlyRainFields[seg];
      const r1 = hourlyRainFields[seg + 1];
      for (let i = 0; i < cellCount; i++) {
        blended[i] = f0[i] * inv + f1[i] * frac;
        blendedRain[i] = r0[i] * inv + r1[i] * frac;
      }
      tsMs = Math.round(hourlyTs[seg] + (hourlyTs[seg + 1] - hourlyTs[seg]) * frac);
    }
    morphFrames.push({
      t: tsMs,
      p: extractSmoothCloudPolys(blended, CLOUD_GRID_W, CLOUD_GRID_H, thr),
      r: extractSmoothCloudPolys(blendedRain, CLOUD_GRID_W, CLOUD_GRID_H, rainThr),
    });
  }

  const cellMap = new Map<string, { lat: number; lon: number; cSum: number; cN: number; rSum: number; rN: number; tSum: number; tN: number; wSum: number; wN: number; sinD: number; cosD: number; dN: number }>();
  const touchCell = (lat: number, lon: number) => {
    const cLat = Math.round(lat / 1.5) * 1.5;
    const cLon = Math.round(lon / 1.8) * 1.8;
    const k = `${cLat.toFixed(1)}_${cLon.toFixed(1)}`;
    let c = cellMap.get(k);
    if (!c) {
      c = { lat: Number(cLat.toFixed(2)), lon: Number(cLon.toFixed(2)), cSum: 0, cN: 0, rSum: 0, rN: 0, tSum: 0, tN: 0, wSum: 0, wN: 0, sinD: 0, cosD: 0, dN: 0 };
      cellMap.set(k, c);
    }
    return c;
  };
  for (const p of nowPts) {
    const c = touchCell(p.lat, p.lon);
    c.cSum += Math.max(0, Math.min(100, p.val));
    c.cN += 1;
  }
  for (const p of rainNowPts) {
    const c = touchCell(p.lat, p.lon);
    c.rSum += Math.max(0, p.val);
    c.rN += 1;
  }
  const tempPts = tempRes.status === "fulfilled" ? tempRes.value.points : [];
  for (const p of tempPts) {
    const c = touchCell(p.lat, p.lon);
    c.tSum += p.val;
    c.tN += 1;
  }
  const windSpdPts = windSpdRes.status === "fulfilled" ? windSpdRes.value.points : [];
  for (const p of windSpdPts) {
    const c = touchCell(p.lat, p.lon);
    c.wSum += p.val;
    c.wN += 1;
  }
  const windDirPts = windDirRes.status === "fulfilled" ? windDirRes.value.points : [];
  for (const p of windDirPts) {
    const c = touchCell(p.lat, p.lon);
    const rad = (p.val * Math.PI) / 180;
    c.sinD += Math.sin(rad);
    c.cosD += Math.cos(rad);
    c.dN += 1;
  }

  const cells: CurrentWeatherCell[] = [];
  for (const c of cellMap.values()) {
    const entry: CurrentWeatherCell = { lat: c.lat, lon: c.lon };
    if (c.cN > 0) entry.cloudPct = Math.round(c.cSum / c.cN);
    if (c.rN > 0) entry.rainMm = Number((c.rSum / c.rN).toFixed(2));
    if (c.tN > 0) entry.tempC = Number((c.tSum / c.tN).toFixed(1));
    if (c.wN > 0) entry.windMs = Number((c.wSum / c.wN).toFixed(1));
    if (c.dN > 0) entry.windDirDeg = Math.round((((Math.atan2(c.sinD, c.cosD) * 180) / Math.PI) + 360) % 360);
    cells.push(entry);
  }

  const meanCloudPct = Math.round(nowPts.reduce((sum, p) => sum + Math.max(0, Math.min(100, p.val)), 0) / nowPts.length);
  const meanRainMm = rainNowPts.length ? Number((rainNowPts.reduce((sum, p) => sum + Math.max(0, p.val), 0) / rainNowPts.length).toFixed(2)) : null;
  const meanTempC = tempPts.length ? Number((tempPts.reduce((sum, p) => sum + p.val, 0) / tempPts.length).toFixed(1)) : null;
  const meanWindMs = windSpdPts.length ? Number((windSpdPts.reduce((sum, p) => sum + p.val, 0) / windSpdPts.length).toFixed(1)) : null;
  let meanWindDeg: number | null = null;
  if (windDirPts.length) {
    let sD = 0, cD = 0;
    for (const p of windDirPts) {
      const r = (p.val * Math.PI) / 180;
      sD += Math.sin(r);
      cD += Math.cos(r);
    }
    meanWindDeg = Math.round((((Math.atan2(sD, cD) * 180) / Math.PI) + 360) % 360);
  }

  const nowIso = new Date().toISOString();
  await putR2Json(env, CLOUD_STAGING_KEY(prefix), { updatedAt: nowIso, buckets }, "public, max-age=300");
  if (rainBuckets.length > 0) {
    await putR2Json(env, RAIN_CLOUD_STAGING_KEY(prefix), { updatedAt: nowIso, buckets: rainBuckets }, "public, max-age=300");
  }
  await putR2Json(
    env,
    CLOUD_MANIFEST_KEY(prefix),
    {
      version: 4.2,
      updatedAt: nowIso,
      bounds: [BOUNDS.minLon, BOUNDS.minLat, BOUNDS.maxLon, BOUNDS.maxLat],
      cloudThresholdPct: CLOUD_THRESHOLD_PCT,
      rainThresholdMm: RAIN_CLOUD_THRESHOLD_MM,
      stationCount: nowPts.length,
      attribution: "SMHI Open Data (CC-BY 4.0)",
      current: {
        observedAt: new Date(latestHourMs).toISOString(),
        meanCloudPct,
        meanRainMm,
        meanTempC,
        meanWindMs,
        windDirDeg: meanWindDeg,
        windDirText: meanWindDeg !== null ? compassSv(meanWindDeg) : null,
        cells,
      },
      clockGridW: CLOUD_CLOCK_W,
      clockGridH: CLOUD_CLOCK_H,
      clockFrames,
      morphFrames,
    },
    "public, max-age=300",
  );

  return {
    frames: morphFrames.length,
    hours: hourlyFields.length,
    stations: nowPts.length,
    latestValidTime: new Date(latestHourMs).toISOString(),
    backfilled,
  };
}
