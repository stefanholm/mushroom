import { PMTiles, type RangeResponse, type Source } from "pmtiles";
import type { Env } from "./cf-types.js";
import { SECURITY_HEADERS } from "./r2.js";

const PMTILES_KEY = "shared/basemap/v2/sweden_only.pmtiles";
const MASK_KEY = "shared/basemap/v2/sweden_mask.geojson";

class R2PMTilesSource implements Source {
  private env: Env;
  private key: string;
  constructor(env: Env, key: string) {
    this.env = env;
    this.key = key;
  }
  getKey(): string {
    return this.key;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const obj = await (this.env.TILES as any).get(this.key, {
      range: { offset, length },
    });
    if (!obj) throw new Error(`R2 object not found: ${this.key}`);
    const data = await obj.arrayBuffer();
    return {
      data,
      etag: obj.httpEtag ?? obj.etag,
    };
  }
}

export async function handleBasemapTile(
  env: Env,
  z: number,
  x: number,
  y: number,
): Promise<Response> {
  if (z < 0 || z > 14) {
    return new Response(null, { status: 204, headers: SECURITY_HEADERS });
  }
  const archive = new PMTiles(new R2PMTilesSource(env, PMTILES_KEY));
  const tile = await archive.getZxy(z, x, y);
  if (!tile || !tile.data || tile.data.byteLength === 0) {
    return new Response(null, {
      status: 204,
      headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=86400" },
    });
  }
  return new Response(tile.data, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "application/vnd.mapbox-vector-tile",
      "Cache-Control": "public, max-age=604800, immutable",
    },
  });
}

export async function handleBasemapMask(env: Env): Promise<Response> {
  const obj = await (env.TILES as any).get(MASK_KEY);
  if (!obj) {
    return new Response(JSON.stringify({ error: "mask not found" }), {
      status: 404,
      headers: { ...SECURITY_HEADERS, "Content-Type": "application/json" },
    });
  }
  return new Response(obj.body, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "application/geo+json",
      "Cache-Control": "public, max-age=604800, immutable",
    },
  });
}

export function handleBasemapStyle(origin: string, showTrails = false): Response {
  const style = {
    version: 8,
    name: "Svampradar Aged Field Atlas",
    glyphs: "https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf",
    sources: {
      protomaps: {
        type: "vector",
        tiles: [`${origin}/api/v1/basemap/tiles/{z}/{x}/{y}.mvt?v=2`],
        minzoom: 0,
        maxzoom: 14,
        attribution: "© OpenStreetMap contributors, Protomaps",
      },
      "sweden-mask": {
        type: "geojson",
        data: `${origin}/api/v1/basemap/mask.geojson?v=2`,
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#5E92B2" } },
      { id: "earth", type: "fill", source: "protomaps", "source-layer": "earth", paint: { "fill-color": "#CBBFA4" } },
      {
        id: "landuse-forest",
        type: "fill",
        source: "protomaps",
        "source-layer": "landuse",
        filter: ["in", ["get", "kind"], ["literal", ["forest", "wood", "nature_reserve", "national_park", "scrub"]]],
        paint: { "fill-color": "#98AA88", "fill-opacity": 0.94 },
      },
      {
        id: "landuse-park",
        type: "fill",
        source: "protomaps",
        "source-layer": "landuse",
        filter: ["in", ["get", "kind"], ["literal", ["park", "meadow", "grass", "wetland", "heath"]]],
        paint: { "fill-color": "#B2BC9B", "fill-opacity": 0.85 },
      },
      {
        id: "landuse-urban",
        type: "fill",
        source: "protomaps",
        "source-layer": "landuse",
        filter: ["in", ["get", "kind"], ["literal", ["residential", "industrial", "commercial"]]],
        paint: { "fill-color": "#BFB29A", "fill-opacity": 0.82 },
      },
      {
        id: "water",
        type: "fill",
        source: "protomaps",
        "source-layer": "water",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": "#6CA0BE" },
      },
      {
        id: "water-river",
        type: "line",
        source: "protomaps",
        "source-layer": "water",
        filter: ["==", ["geometry-type"], "LineString"],
        paint: { "line-color": "#5385A3", "line-width": 1.1, "line-opacity": 0.72 },
      },
      {
        id: "water-outline",
        type: "line",
        source: "protomaps",
        "source-layer": "water",
        filter: ["==", ["geometry-type"], "Polygon"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#5889A6", "line-width": 0.65, "line-opacity": 0.35 },
      },
      ...(showTrails
        ? [{
            id: "roads-minor",
            type: "line",
            source: "protomaps",
            "source-layer": "roads",
            minzoom: 10,
            filter: ["in", ["get", "kind"], ["literal", ["minor_road", "other"]]],
            paint: {
              "line-color": "#DED4BF",
              "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 14, 2.2],
            },
          }]
        : []),
      {
        id: "roads-major",
        type: "line",
        source: "protomaps",
        "source-layer": "roads",
        minzoom: 7,
        filter: ["in", ["get", "kind"], ["literal", ["major_road", "medium_road"]]],
        paint: {
          "line-color": "#C99D62",
          "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.9, 14, 3.0],
        },
      },
      {
        id: "roads-highway",
        type: "line",
        source: "protomaps",
        "source-layer": "roads",
        minzoom: 5,
        filter: ["==", ["get", "kind"], "highway"],
        paint: {
          "line-color": "#B3743B",
          "line-width": ["interpolate", ["linear"], ["zoom"], 5, 1.0, 14, 3.6],
        },
      },
      ...(showTrails
        ? [{
            id: "trails-overlay",
            type: "line",
            source: "protomaps",
            "source-layer": "roads",
            minzoom: 10,
            filter: ["in", ["get", "kind"], ["literal", ["path", "track"]]],
            paint: {
              "line-color": "#6E351B",
              "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.9, 13, 1.8, 15, 2.4],
              "line-dasharray": [3, 2],
              "line-opacity": 0.92,
            },
          }]
        : []),
      {
        id: "boundaries-region",
        type: "line",
        source: "protomaps",
        "source-layer": "boundaries",
        minzoom: 6,
        filter: ["==", ["get", "kind"], "region"],
        paint: {
          "line-color": "#543F2D",
          "line-width": 0.85,
          "line-dasharray": [4, 3],
          "line-opacity": 0.45,
        },
      },
      {
        id: "places-locality",
        type: "symbol",
        source: "protomaps",
        "source-layer": "places",
        minzoom: 5,
        filter: ["in", ["get", "kind"], ["literal", ["locality", "macrohood", "neighbourhood"]]],
        layout: {
          "text-field": ["coalesce", ["get", "name:sv"], ["get", "name"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 5, 10, 10, 13, 14, 15],
        },
        paint: {
          "text-color": "#2B1F15",
          "text-halo-color": "#DDD3BE",
          "text-halo-width": 1.6,
        },
      },
      {
        id: "sweden-mask-fill",
        type: "fill",
        source: "sweden-mask",
        paint: {
          "fill-color": "#9E9585",
          "fill-opacity": 1.0,
        },
      },
      {
        id: "boundaries-country",
        type: "line",
        source: "protomaps",
        "source-layer": "boundaries",
        minzoom: 3,
        filter: ["==", ["get", "kind"], "country"],
        paint: {
          "line-color": "#4A3928",
          "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.1, 8, 1.6, 12, 2.0],
          "line-opacity": 0.78,
        },
      },
      {
        id: "water-sea",
        type: "fill",
        source: "protomaps",
        "source-layer": "water",
        filter: [
          "all",
          ["==", ["geometry-type"], "Polygon"],
          [
            "any",
            ["in", ["get", "kind"], ["literal", ["ocean", "sea"]]],
            ["in", ["get", "kind_detail"], ["literal", ["ocean", "sea"]]],
          ],
        ],
        paint: {
          "fill-color": "#5E92B2",
          "fill-opacity": 1.0,
        },
      },
      {
        id: "water-sea-outline",
        type: "line",
        source: "protomaps",
        "source-layer": "water",
        filter: [
          "all",
          ["==", ["geometry-type"], "Polygon"],
          [
            "any",
            ["in", ["get", "kind"], ["literal", ["ocean", "sea"]]],
            ["in", ["get", "kind_detail"], ["literal", ["ocean", "sea"]]],
          ],
        ],
        paint: {
          "line-color": "#3D657E",
          "line-width": 0.8,
          "line-opacity": 0.55,
        },
      },
    ],
  };
  return Response.json(style, {
    headers: { ...SECURITY_HEADERS, "Cache-Control": "public, max-age=300" },
  });
}
