// Domänspecifik live-vädermodell för Bärradar (helt isolerad från Svampradar).
// Använder delad SMHI weather/live.json (LiveContext.cells) men med bärens egen biologi:
// latitud-skiftat mognadsfönster, 30-60 d fuktbalans och art-specifik frost-switch.
import type { LiveContext } from "./smhi.js";

type FrostMode = "sensitive" | "hardy" | "beneficial";

interface BerryPhenoProfile {
  // Dag på året (DOY) vid 56°N (Skåne): [start, peakStart, peakEnd, end]
  doySouth: [number, number, number, number];
  // Hur många dagar senare mognaden sker per breddgrad norrut
  daysPerDegLat: number;
  // Optimal 42-dagars nederbörd (mm) under kartsättning/svällning
  optRain42Mm: number;
  frost: FrostMode;
}

const BERRY_PHENO: Record<string, BerryPhenoProfile> = {
  smultron:  { doySouth: [152, 168, 200, 222], daysPerDegLat: 3.0, optRain42Mm: 85,  frost: "sensitive" },
  hjortron:  { doySouth: [182, 196, 222, 240], daysPerDegLat: 2.2, optRain42Mm: 105, frost: "sensitive" },
  akerbar:   { doySouth: [182, 198, 225, 245], daysPerDegLat: 2.0, optRain42Mm: 95,  frost: "sensitive" },
  blabar:    { doySouth: [180, 198, 242, 272], daysPerDegLat: 2.8, optRain42Mm: 95,  frost: "sensitive" },
  hallon:    { doySouth: [182, 198, 232, 258], daysPerDegLat: 2.8, optRain42Mm: 90,  frost: "sensitive" },
  stenbar:   { doySouth: [185, 200, 235, 260], daysPerDegLat: 2.5, optRain42Mm: 85,  frost: "hardy" },
  odon:      { doySouth: [192, 210, 248, 278], daysPerDegLat: 2.5, optRain42Mm: 100, frost: "hardy" },
  bjornbar:  { doySouth: [200, 220, 262, 290], daysPerDegLat: 2.6, optRain42Mm: 85,  frost: "sensitive" },
  blahallon: { doySouth: [195, 215, 258, 285], daysPerDegLat: 2.6, optRain42Mm: 85,  frost: "sensitive" },
  krakbar:   { doySouth: [200, 220, 275, 315], daysPerDegLat: 2.2, optRain42Mm: 80,  frost: "hardy" },
  lingon:    { doySouth: [215, 235, 282, 315], daysPerDegLat: 2.4, optRain42Mm: 80,  frost: "hardy" },
  fladerbar: { doySouth: [220, 238, 272, 298], daysPerDegLat: 2.5, optRain42Mm: 85,  frost: "sensitive" },
  ronnbar:   { doySouth: [220, 242, 295, 330], daysPerDegLat: 2.3, optRain42Mm: 80,  frost: "beneficial" },
  havtorn:   { doySouth: [232, 250, 292, 325], daysPerDegLat: 2.0, optRain42Mm: 75,  frost: "hardy" },
  nypon:     { doySouth: [232, 252, 305, 345], daysPerDegLat: 2.2, optRain42Mm: 75,  frost: "beneficial" },
  tranbar:   { doySouth: [242, 262, 312, 345], daysPerDegLat: 2.0, optRain42Mm: 105, frost: "beneficial" },
  slanbar:   { doySouth: [255, 278, 325, 355], daysPerDegLat: 2.0, optRain42Mm: 75,  frost: "beneficial" },
};

function dayOfYearUtc(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor((d.getTime() - start) / 86_400_000) + 1;
}

function trap(v: number, a: number, b: number, c: number, d: number): number {
  if (v <= a || v >= d) return 0;
  if (v >= b && v <= c) return 1;
  return v < b ? (v - a) / Math.max(1e-6, b - a) : (d - v) / Math.max(1e-6, d - c);
}

function nearestWeather(ctx: LiveContext | null, lat: number, lon: number): Record<string, number> | null {
  const cells = ctx?.cells;
  if (!cells || cells.length === 0) return null;
  let best: Record<string, number> | null = null;
  let bestD2 = Infinity;
  for (const raw of cells) {
    const c = raw as unknown as Record<string, number>;
    const dLat = (c.lat ?? 0) - lat;
    const dLon = ((c.lon ?? 0) - lon) * 0.55;
    const d2 = dLat * dLat + dLon * dLon;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = c;
    }
  }
  return bestD2 <= 4.0 ? best : null;
}

export function computeBerryLiveFactor(
  ctx: LiveContext | null,
  lat: number,
  lon: number,
  species: string,
): number {
  const prof = BERRY_PHENO[species];
  if (!prof) return 1.0;

  const asOf = ctx?.asOf ?? new Date();
  const doy = dayOfYearUtc(asOf);
  const shift = Math.max(0, lat - 56.0) * prof.daysPerDegLat;
  const [a, b, c, d] = prof.doySouth;

  // 1. Säsong & mognad (latitud-skiftat fönster; mjukt golv 0.18 utanför säsong)
  const season01 = trap(doy, a + shift, b + shift, c + shift, d + shift);
  const seasonFactor = 0.18 + 0.82 * season01;

  const w = nearestWeather(ctx, lat, lon);
  if (!w) return Number(seasonFactor.toFixed(3));

  // 2. 30-60 dagars regn-/fuktbalans (rain42 prioriteras, fallback rain28 * 1.45)
  const rain42 = typeof w.rain42 === "number"
    ? w.rain42
    : (typeof w.rain28 === "number" ? w.rain28 * 1.45 : prof.optRain42Mm);
  const ratio = rain42 / Math.max(20, prof.optRain42Mm);
  let rainFactor = 1.0;
  if (ratio < 0.45) rainFactor = 0.78 + (ratio / 0.45) * 0.14;        // Torka dämpar
  else if (ratio <= 1.35) rainFactor = 0.92 + ((ratio - 0.45) / 0.90) * 0.14; // Optimal svällning
  else rainFactor = Math.max(0.92, 1.06 - (ratio - 1.35) * 0.08);    // Måttlig dämpning vid överskott

  // 3. Art-specifik frost-switch (senaste 14 dygnens minimitemperatur)
  const min14 = typeof w.min14 === "number" ? w.min14 : (typeof w.min3 === "number" ? w.min3 : 4.0);
  let frostFactor = 1.0;
  if (prof.frost === "beneficial") {
    // Slånbär, rönnbär, tranbär, nypon blir sötare efter första frosten på hösten
    if (doy >= 245 && min14 <= 0.5) frostFactor = 1.08;
  } else if (prof.frost === "sensitive") {
    if (min14 <= -3.5) frostFactor = 0.55;
    else if (min14 <= -1.0) frostFactor = 0.78;
  } else {
    if (min14 <= -6.0) frostFactor = 0.78;
  }

  return Number(Math.max(0.15, Math.min(1.15, seasonFactor * rainFactor * frostFactor)).toFixed(3));
}
