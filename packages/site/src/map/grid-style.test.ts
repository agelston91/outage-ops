import assert from "node:assert/strict";
import { test } from "node:test";
import { CAUSE_COLOURS } from "../lib/causes.ts";
import { GRID_COLOURS, GRID_SOURCE, POSITRON, contrast, gridAttribution, gridLayers } from "./grid-style.ts";

/** Every colour written in the layers' paint, plus the squares' fill (drawn into their icon). */
const paintColours = () => {
  const found = new Set<string>([GRID_COLOURS.site]);
  const visit = (v: unknown): void => {
    if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) found.add(v.toLowerCase());
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === "object") Object.values(v).forEach(visit);
  };
  for (const layer of gridLayers()) visit("paint" in layer ? layer.paint : undefined);
  return [...found];
};

test("no grid colour is a cause colour, and each has at least 3:1 contrast against Positron's land and water", () => {
  const colours = paintColours();
  assert.ok(colours.length >= 3);
  const causes = new Set(Object.values(CAUSE_COLOURS).map((c) => c.toLowerCase()));
  for (const colour of colours) {
    assert.equal(causes.has(colour), false, `${colour} is a cause colour`);
    assert.ok(contrast(colour, POSITRON.land) >= 3, `${colour} on land: ${contrast(colour, POSITRON.land).toFixed(2)}`);
    assert.ok(contrast(colour, POSITRON.water) >= 3, `${colour} on water: ${contrast(colour, POSITRON.water).toFixed(2)}`);
  }
});

test("the layers read only the grid source, label nothing and draw squares, not circles", () => {
  const layers = gridLayers();
  assert.deepEqual(layers.map((l) => l.type), ["line", "line", "symbol"]);
  for (const layer of layers) {
    assert.equal("source" in layer && layer.source, GRID_SOURCE);
    assert.equal(JSON.stringify(layer).includes("text-field"), false);
  }
  assert.ok(JSON.stringify(layers[1]).includes("line-dasharray"), "cables are dashed");
});

test("gridAttribution links OpenStreetMap's copyright page, says ODbL, dates the grid and escapes markup", () => {
  const credit = gridAttribution("2026-12-01");
  assert.match(credit, /href="https:\/\/www\.openstreetmap\.org\/copyright"/);
  assert.match(credit, /ODbL/);
  assert.match(credit, /power grid as of 1 December 2026$/);
  assert.equal(gridAttribution("<script>alert(1)</script>").includes("<script>"), false);
  assert.match(gridAttribution('"><img src=x>'), /&quot;&gt;&lt;img src=x&gt;$/);
});
