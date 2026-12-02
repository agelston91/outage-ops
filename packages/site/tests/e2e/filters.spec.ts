import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const CARD_URL = "./?cause=animal&agent=squirrel&from=2017-01-01&to=2017-12-31";
const lone = JSON.parse(readFileSync(new URL("../fixtures/data/incidents/2012/11/cs1-2271.json", import.meta.url), "utf8"));
const rows = (page: Page) => page.locator(".incident-table tbody tr");

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator("body")).toHaveAttribute("data-explorer", "ready", { timeout: 30_000 });
}

test("with nothing filtered the count line shows every outage", { tag: "@smoke" }, async ({ page, request }) => {
  const index = await (await request.get("data/index.json")).json();
  await open(page, "./");
  await expect(page.locator("#oo-count")).toHaveText(`${index.total.toLocaleString("en-GB")} outages`);
  await expect(page.locator("#oo-count-total")).toHaveText("");
});

test("the card's link shows the fixture's 2017 squirrels in the count, the panel, the list and the map", { tag: "@fixture" }, async ({ page }) => {
  await open(page, CARD_URL);
  await expect(page.locator("#oo-count")).toHaveText("4 outages");
  await expect(page.locator("#oo-count-total")).toHaveText(" of 15");
  await expect(page.getByRole("checkbox", { name: /Animals/ })).toBeChecked();
  await expect(page.locator("#oo-animal")).toHaveValue("preset:squirrel");
  await expect(page.locator("#oo-year")).toHaveValue("2017");
  await expect(page.locator('input[name="from"]')).toHaveValue("2017-01-01");
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).first()).toContainText("29 Jan 2017");
  await expect(rows(page).first()).toContainText("6,269");
  await expect(rows(page).nth(2)).toContainText("Not reported");
  await page.mouse.move(20, 20);
  await page.waitForFunction(() => window.__ooMap?.loaded === 4, undefined, { timeout: 30_000 });
});

test("on the archive, the card's link shows 2017's 247 squirrels", { tag: "@archive" }, async ({ page, request }) => {
  const year = await (await request.get("data/years/2017.geojson")).json();
  const squirrels = year.features.filter((f: { properties: { agent?: string } }) => f.properties.agent === "squirrel").length;
  // The migration report counts 247 squirrels in 2017, and none of them was merged away.
  expect(squirrels).toBe(247);
  await open(page, CARD_URL);
  await expect(page.locator("#oo-count")).toHaveText("247 outages");
  await expect(page.locator(".list-status")).toHaveText("Showing 1 to 100 of 247");
});

test("a filter changes the address, the count and the list; Clear filters undoes it", { tag: "@fixture" }, async ({ page }) => {
  await open(page, "./");
  await page.getByRole("checkbox", { name: /Weather/ }).check();
  await expect(page.locator("#oo-count")).toHaveText("1 outage");
  await expect(page).toHaveURL(/\?cause=weather$/);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Weather and falling trees: Wind");
  await expect(page.locator("[data-animal-picker]")).toBeHidden();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.locator("#oo-count")).toHaveText("15 outages");
  await expect(page).not.toHaveURL(/\?/);
});

test("search, country and region, customers and facilities narrow the list", { tag: "@fixture" }, async ({ page }) => {
  await open(page, "./");
  await page.getByLabel("Search titles and places").fill("bangor");
  await expect(page.locator("#oo-count")).toHaveText("1 outage");
  await expect(rows(page).first()).toContainText("Squirrel cuts power to 1,400 in downtown Bangor");
  await page.getByLabel("Search titles and places").fill("");
  await page.getByLabel("Country").selectOption("US");
  await expect(page.getByLabel("State or region")).toBeEnabled();
  await page.getByLabel("State or region").selectOption("WA");
  await expect(page.locator("#oo-count")).toHaveText("1 outage");
  await expect(page).toHaveURL(/country=US&region=WA/);
  await page.getByLabel("Country").selectOption("");
  await page.getByLabel("At least this many customers").fill("5000");
  await expect(page.locator("#oo-count")).toHaveText("5 outages");
  await page.getByLabel("At least this many customers").fill("");
  await page.getByRole("checkbox", { name: /Trains and stations/ }).check();
  await expect(page.locator("#oo-count")).toHaveText("1 outage");
});

test("Download CSV saves the incidents the filters leave", { tag: "@fixture" }, async ({ page }) => {
  await open(page, CARD_URL);
  // The click is the reader's first move, so it also starts the map: the download must survive that.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Download CSV/ }).click()]);
  expect(download.suggestedFilename()).toBe("outages-selection.csv");
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const lines = Buffer.concat(chunks).toString("utf8").trimEnd().split("\n");
  expect(lines[0]).toBe("id,date,title,cause,agent,place,lat,lon,customers,duration_min,targets,fire");
  expect(lines).toHaveLength(5);
  expect(lines.slice(1).every((l) => /,animal,squirrel,/.test(l))).toBe(true);
});

test("?focus=<id> flies to that incident and opens its popup", { tag: "@fixture" }, async ({ page }) => {
  await open(page, `./?focus=${lone.id}`);
  await expect(page.locator(".maplibregl-popup").getByRole("heading")).toHaveText(lone.title, { timeout: 30_000 });
  await expect(page.locator("#oo-count")).toHaveText("15 outages");
});

test("the list pages through the archive 100 at a time", { tag: "@archive" }, async ({ page }) => {
  await open(page, "./");
  await expect(rows(page)).toHaveCount(100);
  const total = (await page.locator("#oo-count").textContent())?.replace(/\D/g, "") ?? "";
  await expect(page.locator(".list-status")).toHaveText(`Showing 1 to 100 of ${Number(total).toLocaleString("en-GB")}`);
  await page.getByRole("button", { name: "Older" }).click();
  await expect(page.locator(".list-status")).toHaveText(`Showing 101 to 200 of ${Number(total).toLocaleString("en-GB")}`);
  await expect(page.getByRole("button", { name: "Newer" })).toBeEnabled();
});
