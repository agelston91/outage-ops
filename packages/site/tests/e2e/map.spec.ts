import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/** A fixture incident: cs1-2271, in Suonenjoki, Finland, alone on the map once zoomed in a little. */
const lone = JSON.parse(readFileSync(new URL("../fixtures/data/incidents/2012/11/cs1-2271.json", import.meta.url), "utf8"));

async function mapReady(page: Page) {
  await page.goto("./");
  // The map starts when a reader moves the pointer, touches, scrolls or types: do what a reader does.
  await page.mouse.move(20, 20);
  await expect(page.locator("#oo-map")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
}

test("the map waits for a reader before it starts, then starts on the first move", { tag: "@fixture" }, async ({ page }) => {
  await page.goto("./");
  await expect(page.locator("body")).toHaveAttribute("data-explorer", "ready");
  await page.waitForTimeout(1000);
  await expect(page.locator("#oo-map .map-loading")).toHaveText("Loading the map…");
  await expect(page.locator("#oo-map canvas")).toHaveCount(0);
  await page.mouse.move(40, 40);
  await expect(page.locator("#oo-map canvas")).toBeVisible({ timeout: 30_000 });
});

test("with nobody touching anything, the map still starts after a few seconds", { tag: "@fixture" }, async ({ page }) => {
  await page.goto("./");
  await expect(page.locator("#oo-map")).toHaveAttribute("data-ready", "true", { timeout: 40_000 });
});

test("the map canvas appears", { tag: "@smoke" }, async ({ page }) => {
  await mapReady(page);
  await expect(page.locator("#oo-map canvas")).toBeVisible();
  await expect(page.getByRole("list", { name: "Map key" })).toContainText("Approximate location");
});

test("the test build loads every published fixture incident, the merged Bangor row once", { tag: "@fixture" }, async ({ page, request }) => {
  const index = await (await request.get("data/index.json")).json();
  await mapReady(page);
  await page.waitForFunction((total) => window.__ooMap?.loaded === total, index.total);
  const ids = await page.evaluate(() => window.__ooMap?.all.features.map((f) => f.properties.id) ?? []);
  expect(ids).toHaveLength(index.total);
  expect(ids).toContain("cs1-0018");
  expect(ids).not.toContain("cs1-0020");
});

test("clicking a known incident's point opens a popup with its title", { tag: "@fixture" }, async ({ page }) => {
  await mapReady(page);
  const [lon, lat] = [lone.geo.lon as number, lone.geo.lat as number];
  const point = await page.evaluate(
    async ([x, y]) => {
      const map = window.__ooMap?.map;
      if (!map) throw new Error("no test hook");
      map.jumpTo({ center: [x, y], zoom: 6 });
      await new Promise((resolve) => map.once("idle", resolve));
      return map.project([x, y]);
    },
    [lon, lat],
  );
  const box = await page.locator("#oo-map canvas").boundingBox();
  if (!box) throw new Error("no map canvas");
  await page.mouse.click(box.x + point.x, box.y + point.y);
  const popup = page.locator(".maplibregl-popup");
  await expect(popup.getByRole("heading")).toHaveText(lone.title);
  await expect(popup.getByRole("link", { name: "Details and sources" })).toHaveAttribute("href", /\/incident\/cs1-2271\/$/);
});

test("the real build keeps the test hook out", { tag: "@archive" }, async ({ page }) => {
  await mapReady(page);
  expect(await page.evaluate(() => typeof window.__ooMap)).toBe("undefined");
});
