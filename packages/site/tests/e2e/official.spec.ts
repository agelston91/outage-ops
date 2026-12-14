// DOE's reports (docs/PLAN.md T5.4): the map layer, off by default, and the /official/ pages. The @fixture tests run
// offline on tests/fixtures/data/official/ (four 2019 events) and the background-only test style.
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const BOX = "DOE reports (US)";

async function mapReady(page: Page, url = "./") {
  await page.goto(url);
  await expect(page.locator("body")).toHaveAttribute("data-explorer", "ready", { timeout: 30_000 });
  await page.mouse.move(20, 20);
  await expect(page.locator("#oo-map")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
}

/** The badges drawn over the US, as "<code> <count>". */
const badges = (page: Page) =>
  page.evaluate(async () => {
    const map = window.__ooMap?.map;
    if (!map) throw new Error("no test hook");
    map.jumpTo({ center: [-90, 39], zoom: 3 });
    await new Promise((resolve) => map.once("idle", resolve));
    if (!map.getLayer("oe417-badges") || map.getLayoutProperty("oe417-badges", "visibility") === "none") return [];
    return map
      .queryRenderedFeatures({ layers: ["oe417-badges"] })
      .map((f) => String(f.properties.label))
      .sort();
  });

test("the Layers box keeps its two toggles apart", { tag: "@fixture" }, async ({ page }) => {
  await mapReady(page);
  const doe = await page.locator("label.map-layer", { hasText: BOX }).boundingBox();
  const grid = await page.locator("label.map-layer", { hasText: "Power grid" }).boundingBox();
  if (!doe || !grid) throw new Error("both toggles should show");
  const wrapped = grid.y >= doe.y + doe.height;
  expect(wrapped || grid.x - (doe.x + doe.width) >= 12, `${JSON.stringify(doe)} ${JSON.stringify(grid)}`).toBe(true);
});

test("the layer is off on load and loads nothing until it's turned on; on, its badges draw, the address says so, and the count and list stay as they were", { tag: "@fixture" }, async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await mapReady(page);
  const box = page.getByRole("checkbox", { name: BOX });
  await expect(box).not.toBeChecked();
  const count = await page.locator("#oo-count").textContent();
  const rows = await page.locator("#incident-list tbody tr").count();
  await page.waitForTimeout(300);
  expect(asked.filter((p) => p.endsWith("/oe417.json"))).toEqual([]);
  await box.check();
  await expect(page).toHaveURL(/[?&]layers=official$/);
  await expect.poll(() => badges(page), { timeout: 15_000 }).toEqual(["KS 1", "ME 1", "MO 1", "TX 1"]);
  await expect(page.getByTestId("official-key")).toContainText("US only. Placed at the state, not where the outage was.");
  await expect(page.locator("#oo-count")).toHaveText(count ?? "");
  await expect(page.locator("#incident-list tbody tr")).toHaveCount(rows);
  // A date filter narrows the badges; Clear filters keeps the layer on.
  await page.locator('input[name="from"]').fill("2019-01-15");
  await expect.poll(() => badges(page), { timeout: 10_000 }).toEqual(["ME 1", "TX 1"]);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(box).toBeChecked();
  await expect(page).toHaveURL(/\?layers=official$/);
  await expect.poll(() => badges(page), { timeout: 10_000 }).toEqual(["KS 1", "ME 1", "MO 1", "TX 1"]);
  // Off, nothing draws.
  await box.uncheck();
  await expect.poll(() => badges(page), { timeout: 10_000 }).toEqual([]);
});

test("/?layers=official opens with the layer on; a badge's popup lists its reports; a country other than the US says why there are none", { tag: "@fixture" }, async ({ page }) => {
  await mapReady(page, "./?layers=official");
  await expect(page.getByRole("checkbox", { name: BOX })).toBeChecked();
  await expect.poll(() => badges(page), { timeout: 15_000 }).toContain("ME 1");
  // Close in on Maine's badge, away from the Bangor dot: a click where a news dot is over a badge stays the dot's.
  await page.evaluate(async () => {
    const map = window.__ooMap?.map;
    if (!map) throw new Error("no test hook");
    const near = map.queryRenderedFeatures({ layers: ["oe417-badges"] }).find((x) => x.properties.code === "ME");
    if (!near || near.geometry.type !== "Point") throw new Error("no ME badge");
    map.jumpTo({ center: near.geometry.coordinates as [number, number], zoom: 9 });
    await new Promise((resolve) => map.once("idle", resolve));
    const f = map.queryRenderedFeatures({ layers: ["oe417-badges"] }).find((x) => x.properties.code === "ME");
    if (!f || f.geometry.type !== "Point") throw new Error("no ME badge at zoom 9");
    const point = map.project(f.geometry.coordinates as [number, number]);
    map.fire("click", { lngLat: map.unproject(point), point, features: [f] } as never);
  });
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText("ME: 1 DOE report");
  await expect(popup).toContainText("Transmission Interruption");
  await expect(popup.getByRole("link", { name: "cs1-0018" })).toHaveAttribute("href", /incident\/cs1-0018\/$/);
  await page.getByLabel("Country").selectOption("GB");
  await expect(page.locator("#oo-official-note")).toContainText("only the United States and its territories");
  await expect.poll(() => badges(page), { timeout: 10_000 }).toEqual([]);
});

test("/official/ lists the year and the CSV with DOE's credit; /official/2019/ lists every fixture row, its markup as text", { tag: "@fixture" }, async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await page.goto("official/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("DOE reports");
  await expect(page.getByTestId("official-credit")).toContainText("Source: U.S. Department of Energy (CESER), Electric Emergency Incident and Disturbance Report, Form DOE-417 (formerly OE-417), annual summaries 2019, doe417.pnnl.gov, retrieved 4 December 2026. Public domain. Not endorsed by DOE; the links to news reports are ours.");
  await expect(page.locator("tr[data-year='2019'] td").first()).toHaveText("4");
  await page.getByRole("link", { name: "2019" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("DOE reports, 2019");
  await expect(page.getByTestId("official-rows").locator("tbody tr")).toHaveCount(4);
  await expect(page.getByTestId("official-rows")).toContainText("Texas: <script>alert(1)</script> County;");
  await expect(page.locator("tr[id^='oe417-20190116-']").getByRole("link", { name: "cs1-0018" })).toBeVisible();
  expect(dialogs).toEqual([]);
  const csv = await page.request.get("data/official/oe417.csv");
  expect(csv.status()).toBe(200);
  expect((await csv.text()).split("\n")[0]).toBe("id,year,began,began_time,restored,restored_time,area,states,nerc,alert,event_type,cause,outage,demand_mw,customers,incidents,demand_as_written,customers_as_written");
});

test("cs1-0018's page shows its DOE report, from a link line naming the merged cs1-0020; the Data page links the reports", { tag: "@fixture" }, async ({ page }) => {
  await page.goto("incident/cs1-0018/");
  const section = page.getByTestId("doe-report");
  await expect(section).toContainText("Transmission Interruption");
  await expect(section).toContainText("52,000 customers");
  await expect(section).toContainText("Maine: Penobscot County;");
  await expect(section.getByRole("link")).toHaveAttribute("href", /official\/2019\/#oe417-20190116-[0-9a-f]{6}$/);
  await page.goto("incident/cs1-0001/");
  await expect(page.getByTestId("doe-report")).toHaveCount(0);
  await page.goto("data/");
  await expect(page.getByTestId("doe-reports").getByRole("link", { name: "oe417.csv" })).toBeVisible();
  await expect(page.getByTestId("doe-reports")).toContainText("Not endorsed by DOE");
});
