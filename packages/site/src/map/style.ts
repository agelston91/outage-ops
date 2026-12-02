// Trims the base map style before MapLibre builds it (MapOptions.transformStyle). No MapLibre import, so it can be
// unit-tested.

type StyleLike = {
  sources: Record<string, { type: string }>;
  layers: ({ id: string; source?: string } & Record<string, unknown>)[];
};

/**
 * Drops raster sources and their layers: Positron's shaded relief is the most expensive thing on the map to draw,
 * above all where WebGL runs in software, and adds little behind data dots.
 */
export function withoutRasterLayers<S extends StyleLike>(_previous: S | undefined, next: S): S {
  const raster = new Set(
    Object.entries(next.sources)
      .filter(([, source]) => source.type === "raster" || source.type === "raster-dem")
      .map(([id]) => id),
  );
  if (raster.size === 0) return next;
  return {
    ...next,
    sources: Object.fromEntries(Object.entries(next.sources).filter(([id]) => !raster.has(id))),
    layers: next.layers.filter((layer) => !(layer.source && raster.has(layer.source))),
  };
}
