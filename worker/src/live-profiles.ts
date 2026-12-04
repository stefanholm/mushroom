// Artspecifika Live-fenologiprofiler för samtliga 61 svamparter (endast static=0 / Live-läge).
// Habitat (static=1) och förbakade R2-tiles påverkas aldrig av denna fil.

export type LiveGuild =
  | "spring_melt"
  | "summer_thermo"
  | "autumn_tender"
  | "autumn_hardy"
  | "late_cold"
  | "frost_winter";

export interface LiveSpeciesProfile {
  guild: LiveGuild;
  // Temperaturkurva (°C, SMHI dygnsmedel / 7-dagarsmedel)
  tMin: number;          // Under detta -> hård avstängning (0)
  tOptLo: number;        // Start optimalt fruktifikationsspann
  tOptHi: number;        // Slut optimalt fruktifikationsspann
  tMax: number;          // Värmehämning över denna gräns
  tKill3d: number;       // Hård frostdöd om 3d-min <= tKill3d
  tKill14d?: number;     // Frostminne: sänker frostkänsliga arter om hård frost skedde senaste 14 d
  maxFreeze14d: number;  // Max tillåten andel dygn <= 0 °C senaste 14 d vid låg temp
  // Biologiska utlösare
  coolFlushBonus?: number; // +boost när 7d-temp faller >= 2 °C under 21d-medel (t.ex. Karljohan)
  warmUpBonus?: number;    // +boost på våren när 7d-temp stiger >= 1.5 °C över 21d-medel (murklor)
  // Regn, avdunstning & överblötning (substatspecifikt)
  rainWindowDays: 14 | 21 | 28 | 42;
  rainMinWk: number;       // mm/vecka (effektivt) under vilket torka slår hårt
  rainOptLoWk: number;     // mm/vecka start optimalt
  rainOptHiWk: number;     // mm/vecka slut optimalt
  floodTolerance: number;  // 0.20 (torr tallhed) .. 0.95 (blöt mossig granskog/ved)
  evapWeight: number;      // 0.55 (död ved/djup mossa) .. 1.35 (öppen äng/tunn sandmark)
  // Latitudförskjutning av säsong (dagar per breddgrad norr om 59°N)
  // Negativ = våren kommer SENARE i norr; positiv = hösten kommer TIDIGARE i norr
  latShiftPerDeg: number;
  // Valfri Live-säsongsjustering baserad på Artportalen (påverkar ej Habitat static=1)
  liveSeason?: [number, number];
}

const GUILD_DEFAULTS: Record<LiveGuild, LiveSpeciesProfile> = {
  spring_melt: {
    guild: "spring_melt",
    tMin: 2.5, tOptLo: 7.5, tOptHi: 15.5, tMax: 21.0,
    tKill3d: -1.5, maxFreeze14d: 0.45, warmUpBonus: 0.12,
    rainWindowDays: 14, rainMinWk: 4, rainOptLoWk: 10, rainOptHiWk: 30,
    floodTolerance: 0.55, evapWeight: 1.15, latShiftPerDeg: -2.8,
  },
  summer_thermo: {
    guild: "summer_thermo",
    tMin: 7.5, tOptLo: 13.5, tOptHi: 22.0, tMax: 27.5,
    tKill3d: 1.0, tKill14d: 0.0, maxFreeze14d: 0.02,
    rainWindowDays: 21, rainMinWk: 6, rainOptLoWk: 14, rainOptHiWk: 36,
    floodTolerance: 0.65, evapWeight: 1.00, latShiftPerDeg: 1.0,
  },
  autumn_tender: {
    guild: "autumn_tender",
    tMin: 4.0, tOptLo: 9.5, tOptHi: 18.0, tMax: 24.0,
    tKill3d: -0.5, tKill14d: -2.0, maxFreeze14d: 0.08,
    rainWindowDays: 21, rainMinWk: 5, rainOptLoWk: 13, rainOptHiWk: 34,
    floodTolerance: 0.60, evapWeight: 1.05, latShiftPerDeg: 2.2,
  },
  autumn_hardy: {
    guild: "autumn_hardy",
    tMin: 2.5, tOptLo: 7.5, tOptHi: 16.5, tMax: 23.0,
    tKill3d: -1.5, maxFreeze14d: 0.18,
    rainWindowDays: 28, rainMinWk: 4.5, rainOptLoWk: 12, rainOptHiWk: 34,
    floodTolerance: 0.60, evapWeight: 1.00, latShiftPerDeg: 2.2,
  },
  late_cold: {
    guild: "late_cold",
    tMin: 1.0, tOptLo: 4.5, tOptHi: 13.0, tMax: 19.0,
    tKill3d: -2.2, maxFreeze14d: 0.48,
    rainWindowDays: 28, rainMinWk: 4.0, rainOptLoWk: 11, rainOptHiWk: 38,
    floodTolerance: 0.85, evapWeight: 0.78, latShiftPerDeg: 2.4,
  },
  frost_winter: {
    guild: "frost_winter",
    tMin: -2.2, tOptLo: 1.5, tOptHi: 8.5, tMax: 14.0,
    tKill3d: -3.5, maxFreeze14d: 0.75,
    rainWindowDays: 42, rainMinWk: 2.0, rainOptLoWk: 8, rainOptHiWk: 42,
    floodTolerance: 0.92, evapWeight: 0.60, latShiftPerDeg: 0.0,
  },
};

function p(guild: LiveGuild, overrides: Partial<LiveSpeciesProfile> = {}): LiveSpeciesProfile {
  return { ...GUILD_DEFAULTS[guild], ...overrides };
}

export const LIVE_SPECIES_PROFILES: Record<string, LiveSpeciesProfile> = {
  // === 1. VÅRARTER (4) — vaknar söder -> norr vid snösmältning & markuppvärmning ===
  "toppmurkla": p("spring_melt", { tOptLo: 7.0, tOptHi: 15.0, floodTolerance: 0.65, evapWeight: 1.10 }),
  "rund-toppmurkla": p("spring_melt", { tOptLo: 8.0, tOptHi: 16.0, tKill3d: -1.0, floodTolerance: 0.55, evapWeight: 1.15 }),
  "varskivling": p("spring_melt", { tOptLo: 7.0, tOptHi: 16.0, tKill3d: -1.0, warmUpBonus: 0.10, floodTolerance: 0.50, evapWeight: 1.25 }),
  "varmusseron": p("spring_melt", { tMin: 4.0, tOptLo: 9.0, tOptHi: 17.0, tMax: 22.0, tKill3d: -1.0, warmUpBonus: 0.10, floodTolerance: 0.40, evapWeight: 1.30 }),

  // === 2. SOMMARVÄRMEARTER (7) — trivs i sommarvärme, torkkänsliga på tunn mark ===
  "svavelticka": p("summer_thermo", { tMin: 5.0, tOptLo: 12.5, tOptHi: 22.0, tKill3d: 0.0, maxFreeze14d: 0.15, rainWindowDays: 21, floodTolerance: 0.80, evapWeight: 0.60, liveSeason: [5, 10] }),
  "rod-svavelticka": p("summer_thermo", { tOptLo: 14.0, tOptHi: 23.0, tKill3d: 1.5, rainWindowDays: 21, floodTolerance: 0.75, evapWeight: 0.65 }),
  "blek-ostronmussling": p("summer_thermo", { tMin: 4.5, tOptLo: 11.5, tOptHi: 22.0, tKill3d: -0.5, maxFreeze14d: 0.22, rainWindowDays: 14, floodTolerance: 0.85, evapWeight: 0.65, liveSeason: [6, 10] }),
  "finluden-stensopp": p("summer_thermo", { tOptLo: 14.0, tOptHi: 22.0, tKill3d: 1.5, coolFlushBonus: 0.08, rainWindowDays: 14, floodTolerance: 0.45, evapWeight: 1.20 }),
  "blek-kantarell": p("summer_thermo", { tOptLo: 13.0, tOptHi: 21.0, rainWindowDays: 21, floodTolerance: 0.70, evapWeight: 0.95 }),
  "mandelriska": p("summer_thermo", { tOptLo: 14.0, tOptHi: 21.0, tKill3d: 1.5, rainWindowDays: 21, floodTolerance: 0.65, evapWeight: 1.00 }),
  "sommartryffel": p("summer_thermo", { tMin: 5.0, tOptLo: 11.0, tOptHi: 21.0, tKill3d: -1.0, tKill14d: -3.5, rainWindowDays: 42, floodTolerance: 0.35, evapWeight: 0.75 }),

  // === 3. KLASSISK HÖST — FROSTKÄNSLIGA (15) — snabba skurar, svalkeflush, dör vid nattfrost ===
  "karljohan": p("autumn_tender", { tOptLo: 9.0, tOptHi: 17.0, coolFlushBonus: 0.14, rainWindowDays: 21, floodTolerance: 0.75, evapWeight: 1.00, liveSeason: [7, 10] }),
  "stolt-fjallskivling": p("autumn_tender", { tOptLo: 10.0, tOptHi: 18.0, rainWindowDays: 14, rainOptHiWk: 28, floodTolerance: 0.25, evapWeight: 1.30 }),
  "mandelkremla": p("autumn_tender", { tOptLo: 10.0, tOptHi: 18.0, tKill3d: 0.0, rainWindowDays: 21, floodTolerance: 0.65, evapWeight: 1.05 }),
  "gronkremla": p("autumn_tender", { tOptLo: 11.0, tOptHi: 19.0, tKill3d: 0.5, rainWindowDays: 21, floodTolerance: 0.65, evapWeight: 1.05 }),
  "sillkremla": p("autumn_tender", { tOptLo: 9.0, tOptHi: 17.0, rainWindowDays: 21, floodTolerance: 0.65, evapWeight: 1.00 }),
  "snobolischampinjon": p("autumn_tender", { tOptLo: 10.0, tOptHi: 19.0, coolFlushBonus: 0.08, rainWindowDays: 14, floodTolerance: 0.45, evapWeight: 1.35 }),
  "jatteroksvamp": p("autumn_tender", { tOptLo: 11.0, tOptHi: 19.0, rainWindowDays: 21, floodTolerance: 0.50, evapWeight: 1.25, liveSeason: [7, 10] }),
  "fjallig-blacksvamp": p("autumn_tender", { tMin: 2.5, tOptLo: 7.0, tOptHi: 16.0, tKill3d: -1.0, coolFlushBonus: 0.08, rainWindowDays: 14, floodTolerance: 0.75, evapWeight: 1.20 }),
  "rodnande-blacksvamp": p("autumn_tender", { tOptLo: 11.0, tOptHi: 19.0, tKill3d: 0.0, rainWindowDays: 21, floodTolerance: 0.65, evapWeight: 1.00 }),
  "blodsopp": p("autumn_tender", { tOptLo: 11.0, tOptHi: 19.0, tKill3d: 0.0, coolFlushBonus: 0.08, rainWindowDays: 21, floodTolerance: 0.65, evapWeight: 1.00 }),
  "blasopp": p("autumn_tender", { tOptLo: 11.0, tOptHi: 19.0, tKill3d: 0.5, rainWindowDays: 21, rainOptHiWk: 28, floodTolerance: 0.30, evapWeight: 1.20 }),
  "gulsopp": p("autumn_tender", { tOptLo: 11.0, tOptHi: 19.0, tKill3d: 0.0, rainWindowDays: 21, floodTolerance: 0.60, evapWeight: 1.05 }),
  "korallticka": p("autumn_tender", { tMin: 2.0, tOptLo: 9.0, tOptHi: 17.0, tKill3d: -1.5, maxFreeze14d: 0.42, rainWindowDays: 28, floodTolerance: 0.75, evapWeight: 0.70, liveSeason: [8, 11] }),
  "kruskantarell": p("autumn_tender", { tOptLo: 9.0, tOptHi: 16.0, rainWindowDays: 28, floodTolerance: 0.85, evapWeight: 0.85 }),
  "grynsopp": p("autumn_tender", { tOptLo: 10.0, tOptHi: 18.0, rainWindowDays: 21, rainOptHiWk: 30, floodTolerance: 0.40, evapWeight: 1.15 }),

  // === 4. KLASSISK HÖST — ROBUSTA BARR-/TALL- & LÖVARTER (20) ===
  "kantarell": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 18.0, rainWindowDays: 28, floodTolerance: 0.70, evapWeight: 0.95 }),
  "brunsopp": p("autumn_hardy", { tMin: 2.0, tOptLo: 7.0, tOptHi: 16.0, tKill3d: -2.0, rainWindowDays: 28, floodTolerance: 0.65, evapWeight: 0.90 }),
  "sandsopp": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 17.0, rainWindowDays: 21, rainOptHiWk: 28, floodTolerance: 0.30, evapWeight: 1.15 }),
  "smorsopp": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 17.0, rainWindowDays: 21, rainOptHiWk: 28, floodTolerance: 0.35, evapWeight: 1.15 }),
  "larksopp": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 17.0, rainWindowDays: 21, floodTolerance: 0.65, evapWeight: 1.00 }),
  "bjorksopp": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 17.0, rainWindowDays: 21, floodTolerance: 0.70, evapWeight: 1.00 }),
  "aspsopp": p("autumn_hardy", { tOptLo: 9.0, tOptHi: 17.0, tKill3d: -1.0, rainWindowDays: 21, floodTolerance: 0.55, evapWeight: 1.05 }),
  "tegelsopp": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 17.0, rainWindowDays: 21, floodTolerance: 0.55, evapWeight: 1.05 }),
  "tallskrubb": p("autumn_hardy", { tOptLo: 9.0, tOptHi: 17.0, tKill3d: -1.0, rainWindowDays: 21, rainOptHiWk: 28, floodTolerance: 0.30, evapWeight: 1.15 }),
  "rodbrun-stensopp": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 16.0, coolFlushBonus: 0.12, rainWindowDays: 21, rainOptHiWk: 30, floodTolerance: 0.40, evapWeight: 1.10 }),
  "jattemusseron": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 15.0, coolFlushBonus: 0.08, rainWindowDays: 21, rainOptHiWk: 26, floodTolerance: 0.20, evapWeight: 1.20 }),
  "tallblodriska": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 16.0, tKill3d: -2.0, rainWindowDays: 21, rainOptHiWk: 28, floodTolerance: 0.35, evapWeight: 1.10 }),
  "blodriska": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 16.0, rainWindowDays: 21, rainOptHiWk: 30, floodTolerance: 0.40, evapWeight: 1.10 }),
  "granblodriska": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 16.0, rainWindowDays: 28, floodTolerance: 0.80, evapWeight: 0.90 }),
  "zonerad-granblodriska": p("autumn_hardy", { tMin: 2.0, tOptLo: 6.0, tOptHi: 15.0, tKill3d: -2.0, rainWindowDays: 28, floodTolerance: 0.80, evapWeight: 0.90 }),
  "rimskivling": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 15.0, rainWindowDays: 28, floodTolerance: 0.75, evapWeight: 0.90 }),
  "farticka": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 15.0, rainWindowDays: 28, floodTolerance: 0.55, evapWeight: 0.95 }),
  "brodticka": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 15.0, rainWindowDays: 28, floodTolerance: 0.50, evapWeight: 0.95 }),
  "blomkalssvamp": p("autumn_hardy", { tOptLo: 8.0, tOptHi: 16.0, rainWindowDays: 28, floodTolerance: 0.45, evapWeight: 0.70 }),
  "citronslemskivling": p("autumn_hardy", { tMin: 2.0, tOptLo: 6.0, tOptHi: 15.0, tKill3d: -2.0, rainWindowDays: 28, floodTolerance: 0.80, evapWeight: 0.90 }),

  // === 5. SENHÖST & KYLAÄLSKARE (11) — hämmas av varm sept, älskar svalt regn & lätt frost ===
  "trattkantarell": p("late_cold", { tMin: 1.5, tOptLo: 4.0, tOptHi: 12.0, tMax: 18.0, tKill3d: -2.0, coolFlushBonus: 0.10, rainWindowDays: 42, floodTolerance: 0.92, evapWeight: 0.70 }),
  "rodgul-trumpetsvamp": p("late_cold", { tMin: 2.0, tOptLo: 5.0, tOptHi: 13.0, tMax: 19.0, tKill3d: -1.5, coolFlushBonus: 0.08, rainWindowDays: 42, floodTolerance: 0.90, evapWeight: 0.75 }),
  "svart-trumpetsvamp": p("late_cold", { tMin: 3.0, tOptLo: 6.0, tOptHi: 15.0, tMax: 20.0, tKill3d: -1.0, coolFlushBonus: 0.08, rainWindowDays: 42, floodTolerance: 0.95, evapWeight: 0.75 }),
  "blek-taggsvamp": p("late_cold", { tMin: 2.0, tOptLo: 5.0, tOptHi: 14.0, tMax: 20.0, tKill3d: -2.0, rainWindowDays: 28, floodTolerance: 0.80, evapWeight: 0.80 }),
  "rodgul-taggsvamp": p("late_cold", { tMin: 2.0, tOptLo: 5.0, tOptHi: 14.0, tMax: 20.0, tKill3d: -2.0, rainWindowDays: 28, floodTolerance: 0.85, evapWeight: 0.78 }),
  "bla-taggsvamp": p("late_cold", { tMin: 2.0, tOptLo: 5.0, tOptHi: 14.0, tMax: 20.0, tKill3d: -2.0, rainWindowDays: 28, floodTolerance: 0.75, evapWeight: 0.80 }),
  "blamusseron": p("late_cold", { tMin: 1.0, tOptLo: 4.0, tOptHi: 12.0, tMax: 17.0, tKill3d: -2.5, coolFlushBonus: 0.12, rainWindowDays: 28, floodTolerance: 0.75, evapWeight: 0.85 }),
  "streckmusseron": p("late_cold", { tMin: 0.5, tOptLo: 3.0, tOptHi: 11.0, tMax: 17.0, tKill3d: -3.0, coolFlushBonus: 0.10, rainWindowDays: 28, floodTolerance: 0.60, evapWeight: 0.85 }),
  "sotvaxing": p("late_cold", { tMin: 1.0, tOptLo: 4.0, tOptHi: 12.0, tMax: 17.0, tKill3d: -2.5, rainWindowDays: 28, floodTolerance: 0.80, evapWeight: 0.80 }),
  "rokslojskivling": p("late_cold", { tMin: 0.5, tOptLo: 3.0, tOptHi: 12.0, tMax: 18.0, tKill3d: -3.0, rainWindowDays: 28, floodTolerance: 0.90, evapWeight: 0.60 }),
  "honungsskivling": p("late_cold", { tMin: 2.0, tOptLo: 5.0, tOptHi: 14.0, tMax: 19.0, tKill3d: -2.0, coolFlushBonus: 0.10, rainWindowDays: 28, floodTolerance: 0.88, evapWeight: 0.65 }),

  // === 6. VINTER & FROSTUTLÖSTA (4) — behåller verifierad Botaniska-vinterkalibrering ===
  "vinterskivling": p("frost_winter", { rainWindowDays: 42, floodTolerance: 0.92, evapWeight: 0.55 }),
  "ostronmussling": p("frost_winter", { rainWindowDays: 42, floodTolerance: 0.92, evapWeight: 0.58, liveSeason: [9, 3] }),
  "judasora": p("frost_winter", { rainWindowDays: 42, floodTolerance: 0.95, evapWeight: 0.60 }),
  "frostvaxing": p("frost_winter", { rainWindowDays: 28, rainOptHiWk: 30, floodTolerance: 0.35, evapWeight: 0.85 }),

  // Alias om klient/katalog använder äldre ID
  "goliatmusseron": p("autumn_hardy", { tOptLo: 7.0, tOptHi: 15.0, coolFlushBonus: 0.08, rainWindowDays: 21, rainOptHiWk: 26, floodTolerance: 0.20, evapWeight: 1.20 }),
};

export function getLiveProfile(id?: string | null, season?: [number, number] | number[]): LiveSpeciesProfile {
  if (id && LIVE_SPECIES_PROFILES[id]) return LIVE_SPECIES_PROFILES[id];
  if (season && season.length >= 2) {
    const s = Number(season[0]), e = Number(season[1]);
    if (s > e) return GUILD_DEFAULTS.frost_winter;
    if (e <= 6) return GUILD_DEFAULTS.spring_melt;
    if (s <= 6 && e <= 9) return GUILD_DEFAULTS.summer_thermo;
    if (e >= 11) return GUILD_DEFAULTS.late_cold;
  }
  return GUILD_DEFAULTS.autumn_hardy;
}
