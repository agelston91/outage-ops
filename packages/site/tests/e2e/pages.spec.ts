import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const CYBER = ["20151223-bc680d", "20151223-1aceba", "20161217-6f5017"];
const agents = JSON.parse(readFileSync(new URL("../../../../data/reference/agents.json", import.meta.url), "utf8")) as Record<
  string,
  { cause: string }
>;

test.describe("incident pages", { tag: "@smoke" }, () => {
  test("/incident/cs1-0001/ shows the archive's first row, with customers and duration in words", async ({ page }) => {
    const response = await page.goto("incident/cs1-0001/");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Squirrelly situation");
    const facts = page.locator("dl.facts");
    await expect(facts).toContainText("17 November 2020");
    await expect(facts).toContainText("Columbia, South Carolina, United States");
    await expect(facts).toContainText("Animals: Squirrel");
    await expect(facts).toContainText("1,800 customers");
    await expect(facts).toContainText("Not checked");
    await expect(page.getByRole("link", { name: "Show on map" })).toHaveAttribute("href", /\?focus=cs1-0001$/);
    await expect(page.locator("ol.sources li")).toHaveCount(1);
    // The archive workflow checks this source (T4.3), so the live page may show any result; the test data's exact
    // label is checked below, in a test that runs only on it.
    await expect(page.locator("ol.sources")).toContainText(/Wayback Machine: (Saved|Site blocks archiving|Excluded|Not yet saved|Not checked)/);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Squirrelly situation/);
    await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", /17 November 2020/);
  });

  test("/incident/cs1-0020/ points to cs1-0018, the row it duplicated", async ({ page, request }) => {
    const html = await (await request.get("incident/cs1-0020/")).text();
    expect(html).toMatch(/http-equiv="refresh" content="0; url=[^"]*\/incident\/cs1-0018\/"/);
    expect(html).toMatch(/href="[^"]*\/incident\/cs1-0018\/"/);
    await page.goto("incident/cs1-0020/");
    await expect(page).toHaveURL(/\/incident\/cs1-0018\/$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Squirrel cuts power to 1,400 in downtown Bangor");
  });
});

test.describe("scoreboard", { tag: "@smoke" }, () => {
  test("the total and the Human row match stats.json", async ({ page, request }) => {
    const stats = await (await request.get("data/stats.json")).json();
    await page.goto("scoreboard/");
    await expect(page.getByTestId("scoreboard-total")).toHaveText(stats.total.toLocaleString("en-GB"));
    await expect(page.getByTestId("human-row")).toContainText("Human (confirmed cyberattacks)");
    await expect(page.getByTestId("human-row").locator("td")).toHaveText(stats.byCause.cyber.toLocaleString("en-GB"));
    const animalOps = page.locator(".ops-table tbody").first().locator("tr");
    const animals = stats.byAgent.filter((a: { agent: string }) => agents[a.agent]?.cause === "animal").slice(0, 10);
    await expect(animalOps).toHaveCount(animals.length);
    await expect(animalOps.first()).toContainText(animals[0].label);
    await expect(page.locator('tr[data-cause="animal"] td').first()).toHaveText(stats.byCause.animal.toLocaleString("en-GB"));
    await expect(page.getByRole("img", { name: /Outages per year, by cause/ })).toBeVisible();
    await expect(page.locator(".figures")).toContainText(stats.deaths.toLocaleString("en-GB"));
  });
});

test("the footer says when news intake last ran, from the test data's run log", { tag: "@fixture" }, async ({ page }) => {
  await page.goto("./");
  const line = page.getByRole("contentinfo").getByTestId("last-intake-run");
  await expect(line).toHaveText("Last intake run: 1 December 2026, 05:23 UTC.");
  await expect(line.locator("time")).toHaveAttribute("datetime", "2026-12-01T05:23:07Z");
});

test("a headline that is markup shows as text and runs nothing", { tag: "@fixture" }, async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await page.goto("incident/20140505-80ca37/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("<script>alert(1)</script>");
  await expect(page.locator("dl.facts")).toContainText("<img src=x onerror=alert(2)> Test fixture");
  await expect(page.locator("ol.sources")).toContainText("<b onmouseover=alert(3)>A balloon in the lines</b>");
  await expect(page.locator("ol.sources")).toContainText('Example "News" & Co');
  // Its English (T4.1b), labelled as a machine translation, and text too.
  await expect(page.locator("p.lede[lang=en]")).toHaveText("In English (machine translation): <i onclick=alert(4)>A balloon</i> & the lines");
  await expect(page.locator('main img[src="x"], main b[onmouseover], main i[onclick], main script')).toHaveCount(0);
  await expect(page).toHaveTitle("<script>alert(1)</script> | Glonzo Tracker");
  await page.goto(`./?q=${encodeURIComponent("<script>")}`);
  await expect(page.locator(".incident-table tbody")).toContainText("<script>alert(1)</script>");
  await page.waitForTimeout(500);
  expect(dialogs).toEqual([]);
});

test("a source CyberSquirrel1 never saved shows its code: Not yet saved", { tag: "@fixture" }, async ({ page }) => {
  await page.goto("incident/cs1-0001/");
  await expect(page.getByText("In English (machine translation)")).toHaveCount(0);
  await expect(page.locator("ol.sources")).toContainText("Wayback Machine: Not yet saved");
});

test("a retracted incident says why, and is gone from the map", { tag: "@fixture" }, async ({ page, request }) => {
  await page.goto("incident/20180303-4c7235/");
  await expect(page.getByTestId("retraction")).toContainText("Not a power outage: the story was about a TV blackout.");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  const csv = await (await request.get("data/outages.csv")).text();
  expect(csv).not.toContain("20180303-4c7235");
});

test("the three confirmed cyberattacks render with their sources", { tag: "@archive" }, async ({ page }) => {
  for (const id of CYBER) {
    await page.goto(`incident/${id}/`);
    await expect(page.locator("dl.facts")).toContainText("Confirmed cyberattacks");
    await expect(page.locator("dl.facts")).toContainText("Ukraine");
    const sources = page.locator("ol.sources li");
    expect(await sources.count()).toBeGreaterThanOrEqual(3);
    await expect(sources.first().getByRole("link").first()).toHaveAttribute("href", /^https?:\/\//);
    await expect(page.locator("ol.sources")).toContainText("Wayback Machine: Saved");
  }
  await page.goto("scoreboard/");
  await expect(page.getByTestId("human-row").locator("td")).toHaveText("3");
});
