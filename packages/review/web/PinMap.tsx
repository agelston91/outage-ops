// Where the outage was: a MapLibre map with one draggable pin. A drag hands the new point up, where draggedTo makes it
// a manual point; the map changes nothing else (never the region). The style is OpenFreeMap's Positron, as on the
// site, or a plain background when the desk runs offline (the browser tests). Never snap the pin to a map feature:
// OpenStreetMap's data stays out of our files (AGENTS.md).
import { useEffect, useLayoutEffect, useRef } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Map as MapLibreMap, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import type { StyleSpecification } from "maplibre-gl";
import type { Geo } from "@oo/schema";

// MapLibre runs its worker from a file the build serves itself (CSP: worker-src 'self'), as the site does.
setWorkerUrl(workerUrl);

const OFFLINE_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#dfe5ea" } }] };
/** Where the pin starts when a card has no point yet: the middle of the US, zoomed out. */
const NOWHERE: [number, number] = [-98.5, 39.5];

type Props = { geo?: Geo; mapStyle: string; onDrag: (lat: number, lon: number) => void };

export function PinMap({ geo, mapStyle, onDrag }: Props) {
  const box = useRef<HTMLDivElement | null>(null);
  const pin = useRef<Marker | null>(null);
  const map = useRef<MapLibreMap | null>(null);
  const dragged = useRef(onDrag);
  useLayoutEffect(() => {
    dragged.current = onDrag;
  });

  useEffect(() => {
    if (!box.current) return;
    const at: [number, number] = geo ? [geo.lon, geo.lat] : NOWHERE;
    const m = new MapLibreMap({ container: box.current, style: mapStyle === "offline" ? OFFLINE_STYLE : mapStyle, center: at, zoom: geo ? 10 : 3, attributionControl: { compact: true } });
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    const marker = new Marker({ draggable: true, color: "#b3261e" }).setLngLat(at).addTo(m);
    marker.getElement().setAttribute("aria-label", "The outage's pin: drag it to where the outage was");
    marker.getElement().dataset.testid = "pin";
    marker.on("dragend", () => {
      // wrap(): a pin dropped across 180 from the map's centre comes back unwrapped (-185.2 for Auckland).
      const p = marker.getLngLat().wrap();
      dragged.current(p.lat, p.lng);
    });
    pin.current = marker;
    map.current = m;
    return () => {
      m.remove();
      pin.current = null;
      map.current = null;
    };
    // The map is made once per card (the form is keyed by card); a point typed in the form only moves the pin.
  }, [mapStyle]);

  useEffect(() => {
    if (!geo || !pin.current) return;
    pin.current.setLngLat([geo.lon, geo.lat]);
    // A typed or pasted point off the map is brought into view, so the reviewer sees where it is (a dragged pin
    // is always in view, so a drag never moves the map).
    const m = map.current;
    if (m && !m.getBounds().contains([geo.lon, geo.lat])) m.jumpTo({ center: [geo.lon, geo.lat], zoom: Math.max(m.getZoom(), 10) });
  }, [geo?.lat, geo?.lon]);

  return <div className="pin-map" ref={box} data-testid="pin-map" />;
}
