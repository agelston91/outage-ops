// The power-grid layer (docs/PLAN.md T5.5). The @fixture tests run offline, on tests/fixtures/grid/ (CI's grid job's
// output from the hand-made region.osm, in Kansas) and the background-only test style. The @smoke test needs a deployed
// site with a grid: the fixture build serves the file without .gz.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mode } from "./env.ts";

const GRID = ["grid-lines", "grid-cables", "grid-sites"];
const INCIDENT = ["incident-clusters", "incident-cluster-counts", "incident-points", "incident-acorns"];
const fixture = JSON.parse(readFileSync(new URL("../fixtures/grid/manifest.json", import.meta.url), "utf8")) as { file: string };
const CREDIT = /© OpenStreetMap contributors \(ODbL\), power grid as of \d{1,2} [A-Z][a-z]+ \d{4}/;

async function mapReady(page: Page, url = "./") {
  await page.goto(url);
  await expect(page.locator("body")).toHaveAttribute("data-explorer", "ready", { timeout: 30_000 });
  await page.mouse.move(20, 20);
  await expect(page.locator("#oo-map")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
}

/** Moves the map over the fixture's lines in Kansas and waits for it to draw. */
async function overKansas(page: Page) {
  await page.evaluate(async () => {
    const map = window.__ooMap?.map;
    if (!map) throw new Error("no test hook");
    map.jumpTo({ center: [-97.6, 38.42], zoom: 10 });
    await new Promise((resolve) => map.once("idle", resolve));
  });
}

const rendered = (page: Page) =>
  page.evaluate((layers) => {
    const map = window.__ooMap?.map;
    if (!map) throw new Error("no test hook");
    const present = layers.filter((id) => map.getLayer(id));
    return present.length ? map.queryRenderedFeatures({ layers: present }).map((f) => String(f.properties.kind)) : [];
  }, GRID);

test("the grid is off on load, and nothing of it (script or file) is fetched until it's turned on", { tag: "@fixture" }, async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await mapReady(page);
  const box = page.getByRole("checkbox", { name: "Power grid (US and Canada)" });
  await expect(box).not.toBeChecked();
  await expect(page.getByRole("group", { name: "Layers" })).toBeVisible();
  await page.waitForTimeout(500);
  expect(asked.filter((p) => /grid|pmtiles/i.test(p))).toEqual([]);
  await box.check();
  await expect.poll(() => asked.some((p) => p.endsWith(`/grid/${fixture.file}`)), { timeout: 15_000 }).toBe(true);
  // The grid's own script came with the toggle, not with the page: a static import would have loaded it already.
  expect(asked.some((p) => p.endsWith(".js") && /grid/i.test(p.split("/").pop() ?? ""))).toBe(true);
});

test("on, a fixture line draws below every incident layer, with the credit in the key and the attribution; off, none of it draws", { tag: "@fixture" }, async ({ page }) => {
  await mapReady(page);
  await page.getByRole("checkbox", { name: "Power grid (US and Canada)" }).check();
  await expect(page).toHaveURL(/[?&]layers=grid$/);
  await page.waitForFunction(() => Boolean(window.__ooMap?.map.getLayer("grid-lines")));
  await overKansas(page);
  // At zoom 10 every kind in the fixture draws: the 345 kV line, the minor line, the cable, the substation and the plant.
  await expect
    .poll(async () => [...new Set(await rendered(page))].sort(), { timeout: 15_000 })
    .toEqual(["cable", "line", "minor_line", "plant", "substation"]);
  const order = await page.evaluate(() => window.__ooMap?.map.getStyle().layers.map((l) => l.id) ?? []);
  for (const g of GRID) for (const i of INCIDENT) expect(order.indexOf(g), `${g} before ${i}`).toBeLessThan(order.indexOf(i));
  const key = page.getByTestId("grid-credit");
  await expect(key).toBeVisible();
  await expect(key).toContainText(CREDIT);
  await expect(key.getByRole("link", { name: "© OpenStreetMap contributors" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
  await expect(key.getByRole("link", { name: "fix the map on OpenStreetMap" })).toBeVisible();
  await expect(page.locator(".maplibregl-ctrl-attrib-inner")).toContainText(CREDIT);

  await page.getByRole("checkbox", { name: "Power grid (US and Canada)" }).uncheck();
  await expect(page).not.toHaveURL(/layers=/);
  await expect(key).toBeHidden();
  await expect.poll(() => rendered(page), { timeout: 15_000 }).toEqual([]);
  expect(await page.evaluate(() => window.__ooMap?.map.getLayoutProperty("grid-lines", "visibility"))).toBe("none");
  // The attribution drops the credit: with the offline style nothing is left, and MapLibre hides it whole (keeping the
  // old text); with a basemap it shows the basemap's credit alone.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const attrib = document.querySelector(".maplibregl-ctrl-attrib");
        return attrib?.classList.contains("maplibregl-attrib-empty") || !attrib?.textContent?.includes("power grid");
      }),
    )
    .toBe(true);

  await page.getByRole("checkbox", { name: "Power grid (US and Canada)" }).check();
  await expect.poll(() => rendered(page), { timeout: 15_000 }).toContain("line");
  await expect(page.locator(".maplibregl-ctrl-attrib-inner")).toContainText(CREDIT);
});

test("when the grid's file can't be read, the key says so, and turning it off and on tries again", { tag: "@fixture" }, async ({ page }) => {
  await page.route(`**/grid/${fixture.file}`, (route) => route.abort());
  await mapReady(page);
  const box = page.getByRole("checkbox", { name: "Power grid (US and Canada)" });
  await box.check();
  await expect(page.getByText("The power grid couldn't load.")).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => Boolean(window.__ooMap?.map.getSource("grid")))).toBe(false);
  await page.unroute(`**/grid/${fixture.file}`);
  await box.uncheck();
  await expect(page.getByText("The power grid couldn't load.")).toBeHidden();
  await box.check();
  await page.waitForFunction(() => Boolean(window.__ooMap?.map.getLayer("grid-lines")));
  await overKansas(page);
  await expect.poll(() => rendered(page), { timeout: 15_000 }).toContain("line");
  await expect(page.getByText("The power grid couldn't load.")).toBeHidden();
});

test("?layers=grid&cause=animal starts with the grid on and the same count line, and a filter change keeps layers=grid", { tag: "@fixture" }, async ({ page }) => {
  await page.goto("./?cause=animal");
  await expect(page.locator("body")).toHaveAttribute("data-explorer", "ready", { timeout: 30_000 });
  const count = await page.locator(".count-line").textContent();
  await mapReady(page, "./?layers=grid&cause=animal");
  await expect(page.locator(".count-line")).toHaveText(count ?? "");
  await expect(page.getByRole("checkbox", { name: "Power grid (US and Canada)" })).toBeChecked();
  await page.waitForFunction(() => Boolean(window.__ooMap?.map.getLayer("grid-lines")));
  await overKansas(page);
  await expect.poll(() => rendered(page), { timeout: 15_000 }).toContain("line");
  await page.getByRole("checkbox", { name: /Weather/ }).check();
  await expect(page).toHaveURL(/cause=animal&cause=weather&layers=grid$/);
  await page.getByRole("button", { name: /Clear/ }).click();
  await expect(page).toHaveURL(/\?layers=grid$/);
  await expect(page.getByRole("checkbox", { name: "Power grid (US and Canada)" })).toBeChecked();
});

test("the Data page's Power grid section names OpenStreetMap and the ODbL, and links the release", { tag: "@fixture" }, async ({ page }) => {
  await page.goto("data/");
  const section = page.getByTestId("power-grid");
  await expect(section.getByRole("heading", { name: "Power grid" })).toBeVisible();
  await expect(section).toContainText("Contains information from OpenStreetMap, which is made available here under the Open Database License (ODbL).");
  const date = /^power-(\d{4}-\d{2}-\d{2})\.pmtiles$/.exec(fixture.file)?.[1];
  await expect(section.getByRole("link", { name: `grid-${date}` })).toHaveAttribute("href", new RegExp(`/releases/tag/grid-${date}$`));
  await expect(section).toContainText("No outage was placed or described from the grid");
});

test("the deployed grid file answers a range request with its own bytes, not gzip-encoded", { tag: "@smoke" }, async ({ request }) => {
  test.skip(mode !== "deployed", "only a deployed site serves grid/<file>.gz untouched (the preview server gzip-encodes .gz)");
  const res = await request.get("grid/manifest.json");
  test.skip(res.status() === 404, "this deploy has no grid");
  const manifest = (await res.json()) as { file: string; bytes: number };
  const tiles = await request.get(`grid/${manifest.file}.gz`, {
    headers: { Range: "bytes=0-16383", "Accept-Encoding": "gzip, deflate, br, zstd" },
  });
  expect(tiles.status()).toBe(206);
  expect(tiles.headers()["content-encoding"]).toBeUndefined();
  expect(tiles.headers()["content-range"]).toBe(`bytes 0-16383/${manifest.bytes}`);
  const body = await tiles.body();
  expect(body.subarray(0, 7).toString("latin1")).toBe("PMTiles");
  expect(body[7]).toBe(3);
});
