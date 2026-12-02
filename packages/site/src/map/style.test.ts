import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutRasterLayers } from "./style.ts";

test("raster sources and their layers are dropped; everything else is kept as it was", () => {
  const style = {
    version: 8,
    glyphs: "https://example.com/fonts/{fontstack}/{range}.pbf",
    sources: {
      ne2_shaded: { type: "raster", url: "https://example.com/ne2" },
      openmaptiles: { type: "vector", url: "https://example.com/planet" },
    },
    layers: [
      { id: "background", type: "background" },
      { id: "ne2-shaded", type: "raster", source: "ne2_shaded" },
      { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water" },
    ],
  };
  const trimmed = withoutRasterLayers(undefined, style);
  assert.deepEqual(Object.keys(trimmed.sources), ["openmaptiles"]);
  assert.deepEqual(trimmed.layers.map((l) => l.id), ["background", "water"]);
  assert.equal(trimmed.glyphs, style.glyphs);
  assert.equal(style.layers.length, 3, "the fetched style is left untouched");
  const vectorOnly = { sources: { v: { type: "vector" } }, layers: [{ id: "a", source: "v" }] };
  assert.equal(withoutRasterLayers(undefined, vectorOnly), vectorOnly, "nothing to drop: the same style back");
});
