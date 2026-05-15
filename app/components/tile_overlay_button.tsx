/**
 * Mapbox-style tile-overlay toggle button. Anchored to the bottom-left
 * of the map by piggy-backing on Mapbox's own controls container
 * (`.mapboxgl-ctrl-bottom-left`), which already houses the
 * NavigationControl. Stacking with the zoom +/– / compass is therefore
 * automatic — no absolute-positioning math needed.
 *
 * Hidden when no estate is loaded yet, or when the loaded estate has no
 * overlays defined.
 */
import { useAtom, useAtomValue } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ESTATES } from "app/components/estate_selector";
import { layerConfigAtom, loadedEstateIdAtom } from "state/jotai";
import type { ILayerConfig, LayerConfigMap } from "types";

export function TileOverlayButton() {
  const loadedEstateId = useAtomValue(loadedEstateIdAtom);
  const [layerConfigs, setLayerConfigs] = useAtom(layerConfigAtom);
  // Mapbox builds its controls container lazily on map init. We poll the
  // DOM after mount to find it, then portal into it.
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const find = () => {
      if (cancelled) return;
      // Each placemark map has its own bottom-left container. Take the
      // first; there's only one map per iframe.
      const el = document.querySelector(".mapboxgl-ctrl-bottom-left");
      if (el) setPortalTarget(el as HTMLElement);
      else setTimeout(find, 100);
    };
    find();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadedEstate = loadedEstateId
    ? ESTATES.find((e) => e.id === loadedEstateId) ?? null
    : null;
  // Take the first overlay only — could be expanded into a popover that
  // lists every overlay for the estate if we ever ship more than one.
  const overlay = loadedEstate?.overlays?.[0] ?? null;
  const overlayLayerId = overlay
    ? `coffee-overlay-${loadedEstate!.id}-${overlay.id}`
    : null;
  const isOn = overlayLayerId ? layerConfigs.has(overlayLayerId) : false;

  const toggle = useCallback(() => {
    if (!overlay || !overlayLayerId || !loadedEstate) return;
    if (layerConfigs.has(overlayLayerId)) {
      const next: LayerConfigMap = new Map(layerConfigs);
      next.delete(overlayLayerId);
      setLayerConfigs(next);
      return;
    }
    const fullUrl = `${window.location.origin}${overlay.urlTemplate}`;
    const cfg: ILayerConfig = {
      id: overlayLayerId,
      at: "a1",
      name: overlay.name,
      type: "XYZ",
      url: fullUrl,
      token: "",
      opacity: 1,
      tms: false,
      visibility: true,
      labelVisibility: true,
    };
    // INSERTION ORDER NOTE: loadAndAugmentStyle reverses layerConfigs
    // and addMapboxStyle REPLACES the in-progress style. So for our
    // XYZ overlay to survive, the basemap must come FIRST in the
    // reversed iteration — which means inserting the overlay at the
    // beginning of the Map.
    const next: LayerConfigMap = new Map();
    next.set(overlayLayerId, cfg);
    for (const [k, v] of layerConfigs) {
      if (k !== overlayLayerId) next.set(k, v);
    }
    setLayerConfigs(next);
  }, [overlay, overlayLayerId, loadedEstate, layerConfigs, setLayerConfigs]);

  if (!overlay || !portalTarget) return null;

  // Render as a `.mapboxgl-ctrl mapboxgl-ctrl-group` (same chrome as
  // NavigationControl) so the visual rhythm matches the rest of the
  // controls stack exactly.
  return createPortal(
    <div className="mapboxgl-ctrl mapboxgl-ctrl-group">
      <button
        type="button"
        onClick={toggle}
        aria-label="Toggle imagery overlay"
        aria-pressed={isOn}
        title={isOn ? `Hide ${overlay.name}` : `Show ${overlay.name}`}
        // NOTE: inline styles, not Tailwind classes. Mapbox's CSS
        // (`.mapboxgl-ctrl-group button { display:block; background:
        // transparent; ... }`) has the same selector specificity as a
        // Tailwind utility but loads after it, so Tailwind classes get
        // overridden. Inline `style` beats both.
        //
        // Avoiding `mapboxgl-ctrl-icon` here is also deliberate: that
        // class assumes the icon is painted via `background-image` (no
        // DOM child), so it misaligns / bleeds through when we render
        // an inline SVG child instead.
        style={{
          width: 29,
          height: 29,
          padding: 0,
          border: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          backgroundColor: isOn ? "#10b981" : "#ffffff", // emerald-500 / white
          color: isOn ? "#ffffff" : "#374151",           // white / gray-700
        }}
      >
        <DroneIcon />
      </button>
    </div>,
    portalTarget,
  );
}

/**
 * Top-down quadcopter glyph. Inline so we don't add an icon dependency
 * just for this one shape. Four rotors + a body, X-frame arms.
 */
function DroneIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="5.5" y1="5.5" x2="18.5" y2="18.5" />
      <line x1="18.5" y1="5.5" x2="5.5" y2="18.5" />
      <circle cx="5.5" cy="5.5" r="2.5" />
      <circle cx="18.5" cy="5.5" r="2.5" />
      <circle cx="5.5" cy="18.5" r="2.5" />
      <circle cx="18.5" cy="18.5" r="2.5" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}
