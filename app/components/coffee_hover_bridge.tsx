/**
 * Bridges block-level interactions from the coffee-portal (parent
 * window) into Mapbox effects on the corresponding polygon.
 *
 * Wire protocol — parent posts ONE of:
 *   { type: "coffee:hover-block", name: "A Block" | null }
 *     → Breathing-pulse highlight on the matching polygon. Null clears.
 *   { type: "coffee:zoom-block", name: "A Block" }
 *     → Fit the map to the polygon's geographic extents.
 *
 * Behaviour:
 *   - Hover: start an interval that toggles `feature-state.hover` between
 *     true and false every 600 ms. Combined with
 *     `fill-opacity-transition: { duration: 600 }` on the fill layer (see
 *     load_and_augment_style.ts), this produces a smooth in/out fade.
 *   - Zoom: derive bbox via getExtent(...), then map.fitBounds(...).
 */
import { useContext, useEffect } from "react";
import { useAtomValue } from "jotai";
import type { LngLatBoundsLike } from "mapbox-gl";
import { MapContext } from "app/context/map_context";
import { getExtent, isBBoxEmpty } from "app/lib/geometry";
import { UIDMap } from "app/lib/id_mapper";
import { FEATURES_SOURCE_NAME } from "app/lib/load_and_augment_style";
import { dataAtom } from "state/jotai";
import type { BBox } from "types";

const PULSE_INTERVAL_MS = 600; // matches fill-opacity-transition duration

export function CoffeeHoverBridge() {
  const pmap = useContext(MapContext);
  const data = useAtomValue(dataAtom);

  useEffect(() => {
    if (!pmap?.map) return;
    const map = pmap.map;

    // Single source of truth for the in-flight pulse; closed-over by
    // the message listener.
    let currentId: string | number | null = null;
    let pulseOn = false;
    let intervalId: number | null = null;

    function clearPulse() {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
      if (currentId !== null) {
        try {
          map.setFeatureState(
            { source: FEATURES_SOURCE_NAME, id: currentId },
            { hover: false },
          );
        } catch {
          // Source might have been swapped out by setStyle() — ignore.
        }
      }
      currentId = null;
      pulseOn = false;
    }

    function startPulse(id: string | number) {
      clearPulse();
      currentId = id;
      pulseOn = true;
      map.setFeatureState(
        { source: FEATURES_SOURCE_NAME, id },
        { hover: true },
      );
      intervalId = window.setInterval(() => {
        pulseOn = !pulseOn;
        if (currentId !== null) {
          map.setFeatureState(
            { source: FEATURES_SOURCE_NAME, id: currentId },
            { hover: pulseOn },
          );
        }
      }, PULSE_INTERVAL_MS);
    }

    function findFeatureByName(name: string) {
      return Array.from(data.featureMap.values()).find(
        (f) => f.feature.properties?.name === name,
      );
    }

    function onMessage(e: MessageEvent) {
      const msg = e.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "coffee:hover-block") {
        const name = typeof msg.name === "string" ? msg.name : null;
        if (!name) {
          clearPulse();
          return;
        }
        // Look up the feature by `properties.name`. The wrapped feature's
        // `id` is a UUID string, but Placemark assigns integer IDs to
        // features before feeding them to Mapbox (see
        // `app/lib/pmap/strip_features.ts`). Those integer IDs are what
        // `setFeatureState` keys on, so we have to translate via the
        // PMap's IDMap.
        const wf = findFeatureByName(name);
        if (!wf) {
          clearPulse();
          return;
        }
        const intId = UIDMap.getIntID(pmap!.idMap, wf.id);
        if (intId === undefined) {
          clearPulse();
          return;
        }
        startPulse(intId);
        return;
      }

      if (msg.type === "coffee:zoom-block") {
        const name = typeof msg.name === "string" ? msg.name : null;
        if (!name) return;
        const wf = findFeatureByName(name);
        if (!wf) return;
        // getExtent accepts IWrappedFeature[]. Wrap the single feature
        // in an array and pull the BBox out of the Maybe; fall back
        // silently if the feature has degenerate / no geometry.
        const extent = getExtent([wf]);
        extent.ifJust((box: BBox) => {
          // Slight zoom-in cap for tiny polygons, matches Placemark's
          // own useZoomTo behaviour for points.
          map.fitBounds(box as LngLatBoundsLike, {
            padding: 60,
            animate: true,
            duration: 600,
            maxZoom: isBBoxEmpty(box) ? 18 : 19,
          });
        });
        return;
      }
    }

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearPulse();
    };
  }, [pmap, data]);

  return null;
}
