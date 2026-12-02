// A flat MapLibre map: no rotation or tilt, zoom buttons, the style's attribution.
import { Map as MapLibreMap, NavigationControl } from "maplibre-gl";
import type { TransformStyleFunction } from "maplibre-gl";
import { MAX_ZOOM } from "./layers.ts";
import { withoutRasterLayers } from "./style.ts";

export function createMap(el: HTMLElement, opts: { styleUrl: string; center: [number, number]; zoom: number }): MapLibreMap {
  const map = new MapLibreMap({
    container: el,
    style: opts.styleUrl,
    center: opts.center,
    zoom: opts.zoom,
    maxZoom: MAX_ZOOM,
    // One world: a dot never appears twice at low zoom.
    renderWorldCopies: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: { compact: true },
    // Lighter drawing: no shaded-relief raster, no label fade frames, and at most twice as many pixels as the
    // screen's CSS size, which looks the same on a phone and halves the work on a 3x screen.
    transformStyle: withoutRasterLayers as unknown as TransformStyleFunction,
    fadeDuration: 0,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  return map;
}

/** The zoom at which the whole world fits the container's width. */
export const worldZoom = (el: HTMLElement) => Math.max(0, Math.log2(Math.max(el.clientWidth, 1) / 512));
