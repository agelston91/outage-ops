// The home page map: draws the incidents it is given, opens popups, and flies to one on request.
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Popup, setWorkerUrl } from "maplibre-gl";
import type { GeoJSONSource, MapLayerMouseEvent, Map as MapLibreMap } from "maplibre-gl";
import type { IncidentProps } from "@oo/pipeline/build/types";
import { href } from "../lib/url.ts";
import type { MapConfig } from "./config.ts";
import { createMap, worldZoom } from "./createMap.ts";
import type { IncidentCollection } from "./data.ts";
import { ACORN_ICON, INCIDENT_LAYERS, LAYERS, SOURCE_ID, addIncidentLayers, addSvgIcon, setIncidents, styleFont } from "./layers.ts";
import { clusterListHtml, popupHtml } from "./popup.ts";

export type MapHandle = {
  map: MapLibreMap;
  /** Every published incident the page loaded. */
  all: IncidentCollection;
  /** How many points the map holds now (fewer when filtered). */
  loaded: number;
  /** Replaces the points, so cluster counts follow the filters. */
  show(visible: IncidentCollection): Promise<void>;
  /** Opens the popup of one incident, filtered out or not. */
  openPopup(id: string): boolean;
  /** Flies to an incident and opens its popup (?focus=<id>). */
  focus(id: string): boolean;
  /** Opens the map's popup at a point with this HTML (escaped by its maker): DOE's badges (T5.4). */
  popupAt(lngLat: [number, number], html: string): void;
};

// MapLibre 6 loads its worker from a file beside its own module; after bundling that file has to be named.
setWorkerUrl(workerUrl);

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export async function startMap(
  el: HTMLElement,
  config: MapConfig,
  data: { all: IncidentCollection; visible: IncidentCollection },
): Promise<MapHandle> {
  // MapLibre needs an empty container: take out the "Loading the map" line.
  el.replaceChildren();
  const map = createMap(el, { styleUrl: config.styleUrl, center: [-20, 30], zoom: worldZoom(el) });
  // The points need the style (for its fonts), not the basemap tiles, so don't wait for the full "load".
  await new Promise<void>((resolve) => (map.isStyleLoaded() ? resolve() : map.once("style.load", () => resolve())));
  await addSvgIcon(map, ACORN_ICON, href("icons/acorn.svg"), 24);
  addIncidentLayers(map, data.visible, { font: styleFont(map) });

  // Popups read the incident as built, by id: query results from the map's tiles can drop null values, and
  // "not reported" (null) must never turn into "not checked" (absent).
  const byId = new Map(data.all.features.map((f) => [f.properties.id, f]));
  const ctx = { labels: config.labels };
  const popup = new Popup({ maxWidth: "340px", focusAfterOpen: true, className: "oo-map-popup" });

  const handle: MapHandle = {
    map,
    all: data.all,
    loaded: data.visible.features.length,
    async show(visible) {
      handle.loaded = visible.features.length;
      await setIncidents(map, visible);
    },
    popupAt(lngLat, html) {
      popup.setLngLat(lngLat).setHTML(html).addTo(map);
    },
    openPopup(id) {
      const feature = byId.get(id);
      if (!feature) return false;
      popup.setLngLat(feature.geometry.coordinates).setHTML(popupHtml(feature.properties, ctx)).addTo(map);
      return true;
    },
    focus(id) {
      const feature = byId.get(id);
      if (!feature) return false;
      const zoom = Math.max(map.getZoom(), 9);
      if (reducedMotion()) map.jumpTo({ center: feature.geometry.coordinates, zoom });
      else map.flyTo({ center: feature.geometry.coordinates, zoom, duration: 1500 });
      map.once("moveend", () => handle.openPopup(id));
      return true;
    },
  };

  const onIncident = (e: MapLayerMouseEvent) => {
    const id = e.features?.[0]?.properties?.id;
    if (typeof id === "string") handle.openPopup(id);
  };
  for (const layer of INCIDENT_LAYERS) {
    map.on("click", layer, onIncident);
    map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  }

  map.on("click", LAYERS.clusters, async (e) => {
    const feature = e.features?.[0];
    if (!feature || feature.geometry.type !== "Point") return;
    const clusterId = Number(feature.properties.cluster_id);
    const source = map.getSource(SOURCE_ID) as GeoJSONSource;
    const zoom = await source.getClusterExpansionZoom(clusterId);
    const center = feature.geometry.coordinates as [number, number];
    if (zoom <= map.getMaxZoom()) {
      map.easeTo({ center, zoom, duration: reducedMotion() ? 0 : 500 });
      return;
    }
    // These outages share one spot and never split: list them.
    const leaves = await source.getClusterLeaves(clusterId, Number(feature.properties.point_count), 0);
    const items = leaves
      .map((leaf) => byId.get(String(leaf.properties?.id))?.properties)
      .filter((p): p is IncidentProps => p !== undefined);
    popup.setLngLat(center).setHTML(clusterListHtml(items, ctx)).addTo(map);
  });
  map.on("mouseenter", LAYERS.clusters, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", LAYERS.clusters, () => (map.getCanvas().style.cursor = ""));

  if (import.meta.env.DEV || import.meta.env.PUBLIC_OO_TEST === "true") window.__ooMap = handle;
  el.dataset.ready = "true";
  return handle;
}
