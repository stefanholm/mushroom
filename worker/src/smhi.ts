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
      frames.push({
        key: `${prefix}/frames/rain/${daysSpan}d/${id}.png`,
        png,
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
