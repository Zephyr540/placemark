/**
 * Top-toolbar dropdown for picking one of the estate KMLs that ships
 * with the project and loading it into Placemark Play.
 *
 * To add a new estate:
 *   1. Drop the KML into `public/estates/` (see that folder's README).
 *   2. Add a row to the ESTATES array below.
 *
 * No backend involvement — files are served as static assets.
 */
import turfArea from "@turf/area";
import { useImportFile } from "app/hooks/use_import";
import { useZoomTo } from "app/hooks/use_zoom_to";
import { detectType } from "app/lib/convert";
import { usePersistence } from "app/lib/persistence/context";
import { useSetAtom } from "jotai";
import { useAtomCallback } from "jotai/utils";
import { useCallback, useState } from "react";
import toast from "react-hot-toast";
import { dataAtom, loadedEstateIdAtom } from "state/jotai";
import type { IWrappedFeature } from "types";
import { SYMBOLIZATION_NONE } from "types";

// Conversion factor: 1 m² = 0.0002471053815 acres.
const M2_TO_ACRES = 0.0002471053815;

/**
 * Wire-protocol shape of the `coffee:blocks` message we post to the
 * parent window (coffee-portal). Mirrored in coffee-portal/src/lib so
 * both ends agree.
 */
type CoffeeBlocksMessage = {
  type: "coffee:blocks";
  estateId: string;
  blocks: Array<{
    name: string;
    variety: string;
    totalAreaAcres: number;
    youngAreaAcres: number;
    oldAreaAcres: number;
    fill?: string;
  }>;
};

export type EstateOverlay = {
  id: string; // stable key, e.g. "rgb"
  name: string; // shown to the user
  // Mapbox-style XYZ url *template* relative to the iframe origin.
  // Use `{z}/{x}/{y}` placeholders. Path resolved against window.location.origin.
  urlTemplate: string;
  // Inclusive max zoom of the tile pyramid (mapbox will overscale past this).
  maxZoom?: number;
};

export type Estate = {
  id: string;
  name: string;
  file: string; // path under /estates/, e.g. "/estates/sannajignekhan/blocks.kmz"
  overlays?: readonly EstateOverlay[];
};

/**
 * Curated 19-colour categorical palette. Chosen for:
 *   - high saturation so colours pop on green/brown satellite imagery
 *   - good pairwise contrast (no two colours blend visually)
 *   - sourced from ColorBrewer Set1 / Set2 / Dark2 / Paired
 * If you grow past 19 unique block names the assignment will wrap around.
 */
const BLOCK_PALETTE = [
  "#e41a1c", // red
  "#377eb8", // blue
  "#4daf4a", // green
  "#984ea3", // purple
  "#ff7f00", // orange
  "#ffff33", // yellow
  "#a65628", // brown
  "#f781bf", // pink
  "#66c2a5", // teal
  "#fc8d62", // salmon
  "#8da0cb", // periwinkle
  "#e78ac3", // light magenta
  "#a6d854", // lime
  "#ffd92f", // gold
  "#e5c494", // tan
  "#1b9e77", // emerald
  "#d95f02", // rust
  "#7570b3", // muted indigo
  "#e7298a", // hot pink
] as const;

const BLOCK_FILL_OPACITY = 0.25;

/**
 * Each estate has its own folder under `public/estates/<id>/`:
 *
 *   estates/<id>/blocks.kmz       — boundary + block polygons
 *   estates/<id>/geotiffs/        — pre-tiled GeoTIFF overlays
 *
 * Add a new estate by creating its folder, dropping `blocks.kmz`, and
 * adding a row below. The `file` path must match the folder layout.
 */
export const ESTATES: readonly Estate[] = [
  {
    id: "sannajignekhan",
    name: "Sannajignekhan Estate",
    file: "/estates/sannajignekhan/blocks.kmz",
    overlays: [
      {
        id: "rgb",
        name: "Aerial RGB (10 cm)",
        urlTemplate: "/estates/sannajignekhan/geotiffs/rgb/{z}/{x}/{y}.png",
        maxZoom: 21,
      },
    ],
  },
  {
    id: "thotlukhan",
    name: "Thotlukhan Estate",
    file: "/estates/thotlukhan/blocks.kmz",
  },
];

export function EstateSelector() {
  const doImportFile = useImportFile();
  const zoomTo = useZoomTo();
  const rep = usePersistence();
  const [, updateMeta] = rep.useMetadata();
  const getData = useAtomCallback(
    useCallback((get) => get(dataAtom), []),
  );
  const [selected, setSelected] = useState<string>(ESTATES[0].id);
  const [loading, setLoading] = useState(false);

  // After a successful import, record which estate is on the map.
  // The floating TileOverlayButton reads this to know which overlay to
  // toggle (and hides itself when nothing is loaded).
  const setLoadedEstateId = useSetAtom(loadedEstateIdAtom);

  const handleLoad = async () => {
    const estate = ESTATES.find((e) => e.id === selected);
    if (!estate) return;

    setLoading(true);
    try {
      const res = await fetch(estate.file);
      if (!res.ok) {
        toast.error(`Failed to fetch ${estate.name} (HTTP ${res.status}).`);
        return;
      }
      // Vite's dev server falls back to index.html with HTTP 200 when a
      // static file doesn't exist. We must read the bytes once and inspect
      // the leading bytes BEFORE handing them to Placemark — KMZ is a ZIP
      // (magic bytes "PK"), KML/XML starts with "<", Vite's fallback starts
      // with the html document.
      const buffer = await res.arrayBuffer();
      const head = new TextDecoder()
        .decode(new Uint8Array(buffer, 0, Math.min(200, buffer.byteLength)))
        .toLowerCase();
      if (head.includes("<!doctype html") || head.startsWith("<html")) {
        toast.error(
          `${estate.name}: blocks.kmz not yet provided. Drop it at placemark-play/public${estate.file}.`,
        );
        return;
      }
      const filename = estate.file.split("/").pop() || `${estate.id}.kmz`;
      const isKmz = filename.toLowerCase().endsWith(".kmz");
      const file = new File([buffer], filename, {
        type: isKmz
          ? "application/vnd.google-earth.kmz"
          : "application/vnd.google-earth.kml+xml",
      });
      const optionsResult = await detectType(file);
      const options = optionsResult.unsafeCoerce();

      // Snapshot existing feature IDs so we can zoom only to the freshly
      // imported ones. useImportFile's bimap wraps the right side in a
      // Promise that resolves AFTER transact() commits the features to
      // dataAtom — we have to await that inner Promise, otherwise we read
      // featureMap before the new entries land.
      const before = new Set(getData().featureMap.keys());
      const result = await doImportFile(file, options, () => {});

      if (result.isLeft()) {
        const err = result.extract();
        // eslint-disable-next-line no-console
        console.error("Estate import error", err);
        toast.error(`${estate.name}: failed to import (${String(err)}).`);
        return;
      }

      // The right side is a Promise that resolves after transact() commits
      // the features into dataAtom. Await it so featureMap is settled.
      try {
        await result.extract();
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("Estate import inner-promise error", e);
        toast.error(
          `${estate.name}: failed to import (${e instanceof Error ? e.message : String(e)}).`,
        );
        return;
      }

      const after = getData();
      const newFeatures = Array.from(after.featureMap.values()).filter(
        (f) => !before.has(f.id),
      );
      if (newFeatures.length > 0) {
        // Build a categorical symbolization keyed on `name`. Each unique
        // polygon name gets one colour from BLOCK_PALETTE. `simplestyle:
        // false` makes Mapbox ignore the per-feature `fill` colours that
        // togeojson extracted from the KML — so our palette wins instead
        // of the random colours the user put in the source file.
        const polygonNames: string[] = [];
        const seen = new Set<string>();
        for (const wf of newFeatures) {
          const g = wf.feature.geometry;
          if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
          const name = wf.feature.properties?.name;
          if (typeof name !== "string" || seen.has(name)) continue;
          seen.add(name);
          polygonNames.push(name);
        }
        const stops = polygonNames.map((name, i) => ({
          input: name,
          output: BLOCK_PALETTE[i % BLOCK_PALETTE.length],
        }));

        await updateMeta({
          // Render the `name` property as on-map labels.
          label: "name",
          // `simplestyle: true` makes the KML's own per-feature `fill` and
          // `fill-opacity` win (those are baked permanently into the KMZ
          // by `public/estates/bake_colors.py`). The categorical palette
          // below is kept as a fallback for any future estate KML that
          // doesn't carry baked colours yet.
          symbolization:
            stops.length > 0
              ? {
                  type: "categorical",
                  simplestyle: true,
                  property: "name",
                  stops,
                  defaultColor: "#888888",
                  defaultOpacity: BLOCK_FILL_OPACITY,
                }
              : SYMBOLIZATION_NONE,
        });
        zoomTo(newFeatures);
      }
      // Remember which estate is on the map so the Imagery toggle below
      // knows what overlay to mount. We do this only after the import
      // actually committed.
      setLoadedEstateId(estate.id);

      // Tell the parent coffee-portal what blocks we just loaded.
      // Polygon area is computed via turf (geodesic, m² → acres). KML
      // ExtendedData gives us variety + youngAcres (defaults baked by
      // bake_colors.py). oldAcres is derived as (total - young) so the
      // sum is always consistent with the geometry.
      emitBlocksToParent(estate.id, newFeatures);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      toast.error(
        `${estate?.name}: ${err instanceof Error ? err.message : "import failed"}`,
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <select
        value={selected}
        onChange={(e) => setSelected(e.target.value)}
        aria-label="Estate"
        className="h-8 text-xs px-2 rounded
          bg-gray-800 text-gray-100 border border-gray-700
          hover:border-gray-500 focus:outline-none focus:ring-1 focus:ring-purple-500"
      >
        {ESTATES.map((e) => (
          <option key={e.id} value={e.id}>
            {e.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={handleLoad}
        disabled={loading}
        aria-label="Load estate"
        className="h-8 px-2 text-xs rounded
          bg-purple-700 hover:bg-purple-600 text-white
          disabled:opacity-50 disabled:cursor-not-allowed
          border border-purple-800"
      >
        {loading ? "Loading…" : "Load"}
      </button>
    </div>
  );
}

/**
 * Compute per-block summary data from the freshly-imported features and
 * post it to the parent coffee-portal window. Only polygon features
 * are considered (each block is one polygon).
 *
 * Areas:
 *   total = geodesic area of the polygon (turf, in m² → acres)
 *   young = ExtendedData `youngAcres`, clamped to total
 *   old   = total - young
 */
function emitBlocksToParent(
  estateId: string,
  features: IWrappedFeature[],
): void {
  const blocks: CoffeeBlocksMessage["blocks"] = [];
  for (const wf of features) {
    const g = wf.feature.geometry;
    if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
    const props = (wf.feature.properties ?? {}) as Record<string, unknown>;
    const name = typeof props.name === "string" ? props.name : "";
    if (!name) continue;

    const totalAreaAcres =
      // turf.area is geodesic on WGS84 inputs → m²; convert to acres.
      turfArea(wf.feature as GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>) *
      M2_TO_ACRES;
    const youngAcresRaw = Number(
      props.youngAcres ?? props.young ?? 0,
    );
    const youngAreaAcres = clamp(
      Number.isFinite(youngAcresRaw) ? youngAcresRaw : 0,
      0,
      totalAreaAcres,
    );
    const oldAreaAcres = Math.max(0, totalAreaAcres - youngAreaAcres);
    const variety =
      typeof props.variety === "string" && props.variety
        ? props.variety
        : "Arabica";
    const fill = typeof props.fill === "string" ? props.fill : undefined;

    blocks.push({
      name,
      variety,
      totalAreaAcres,
      youngAreaAcres,
      oldAreaAcres,
      fill,
    });
  }

  // Sort alphabetically so the panel UI is deterministic across loads.
  blocks.sort((a, b) => a.name.localeCompare(b.name));

  const msg: CoffeeBlocksMessage = {
    type: "coffee:blocks",
    estateId,
    blocks,
  };
  // `*` target: we don't know which origin the coffee-portal is on
  // (5173 in dev, will vary in prod). The payload contains no secrets
  // — block names and acreages are not sensitive.
  window.parent.postMessage(msg, "*");
}

function clamp(n: number, lo: number, hi: number): number {
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}
