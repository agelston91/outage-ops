import assert from "node:assert/strict";
import { test } from "node:test";
import { CAUSE_COLOURS } from "../lib/causes.ts";
import { GRID_COLOURS, GRID_SOURCE, POSITRON, contrast, gridAttribution, gridBeforeLayer, gridLayers } from "./grid-style.ts";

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

const INCIDENTS = [
  { id: "incident-clusters", type: "circle", source: "incidents" },
  { id: "incident-cluster-counts", type: "symbol", source: "incidents" },
  { id: "incident-points", type: "circle", source: "incidents" },
  { id: "incident-acorns", type: "symbol", source: "incidents" },
];

test("the grid goes below the basemap's first label: OpenFreeMap Positron's waterway_line_label", () => {
  // A trimmed copy of Positron's layer order on 4 December 2026 (55 layers; the first symbol is the 37th).
  const positron = [
    { id: "background", type: "background" },
    { id: "park", type: "fill", source: "openmaptiles" },
    { id: "water", type: "fill", source: "openmaptiles" },
    { id: "boundary_3", type: "line", source: "openmaptiles" },
    { id: "boundary_2", type: "line", source: "openmaptiles" },
    { id: "boundary_disputed", type: "line", source: "openmaptiles" },
    { id: "waterway_line_label", type: "symbol", source: "openmaptiles" },
    { id: "water_name_point_label", type: "symbol", source: "openmaptiles" },
    { id: "water_name_line_label", type: "symbol", source: "openmaptiles" },
  ];
  assert.equal(gridBeforeLayer([...positron, ...INCIDENTS]), "waterway_line_label");
});

test("in a style without labels the grid goes below the incident clusters", () => {
  assert.equal(gridBeforeLayer([{ id: "background", type: "background" }, ...INCIDENTS]), "incident-clusters");
});

test("symbol layers of the incidents and the grid itself are never taken for the basemap's labels", () => {
  const ours = [
    { id: "background", type: "background" },
    { id: "grid-sites", type: "symbol", source: GRID_SOURCE },
    ...INCIDENTS,
  ];
  assert.equal(gridBeforeLayer(ours), "incident-clusters");
});
