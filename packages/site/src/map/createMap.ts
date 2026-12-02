// A flat MapLibre map: no rotation or tilt, zoom buttons, the style's attribution.
import { Map as MapLibreMap, NavigationControl } from "maplibre-gl";
import { MAX_ZOOM } from "./layers.ts";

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
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  return map;
}

/** The zoom at which the whole world fits the container's width. */
export const worldZoom = (el: HTMLElement) => Math.max(0, Math.log2(Math.max(el.clientWidth, 1) / 512));
