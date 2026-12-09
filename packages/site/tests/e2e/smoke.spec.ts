import { expect, test } from "@playwright/test";

// Paths are relative (no leading slash) so they resolve under the base URL, as on a GitHub Pages project site.
const PAGES = ["./", "scoreboard/", "data/", "about/", "methodology/"];

const CREDIT =
  "Archive data: CyberSquirrel1 by Space Rogue, CC BY-NC-SA 4.0 (changes made). " +
  "Map © OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors. Places: GeoNames (CC BY 4.0). " +
  "News search: GDELT Project. Official reports: U.S. Department of Energy, Form DOE-417 summaries (public domain).";

const CREDIT_LINKS: [name: string, url: string][] = [
  ["CyberSquirrel1", "https://archive.org/details/cybersquirrel1"],
  ["Space Rogue", "https://www.spacerogue.net/"],
  ["CC BY-NC-SA 4.0", "https://creativecommons.org/licenses/by-nc-sa/4.0/"],
  ["OpenFreeMap", "https://openfreemap.org/"],
  ["OpenMapTiles", "https://openmaptiles.org/"],
  ["OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"],
  ["GeoNames", "https://www.geonames.org/"],
  ["CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"],
  ["GDELT Project", "https://www.gdeltproject.org/"],
  ["U.S. Department of Energy, Form DOE-417 summaries", "https://doe417.pnnl.gov/"],
];

test.describe("site shell", { tag: "@smoke" }, () => {
  test("home returns 200", async ({ page }) => {
    const response = await page.goto("./");
    expect(response?.status()).toBe(200);
  });

  test("the navigation has Map, Scoreboard, Data and About", async ({ page }) => {
    await page.goto("./");
    const nav = page.getByRole("navigation", { name: "Main" });
    for (const name of ["Map", "Scoreboard", "Data", "About"]) {
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await expect(nav.getByRole("link", { name: "Map", exact: true })).toHaveAttribute("aria-current", "page");
  });

  test("the footer carries the credit word for word, each name linked to its source", async ({ page }) => {
    await page.goto("./");
    const footer = page.getByRole("contentinfo");
    await expect(footer).toContainText("CyberSquirrel1");
    await expect(footer).toContainText("CC BY-NC-SA 4.0");
    await expect(footer.getByTestId("credit")).toHaveText(CREDIT);
    for (const [name, url] of CREDIT_LINKS) {
      await expect(footer.getByRole("link", { name, exact: true })).toHaveAttribute("href", url);
    }
    await expect(footer).toContainText(/Updated \d{1,2} [A-Z][a-z]+ \d{4}/);
  });

  test("/nope shows the 404 page", async ({ page }) => {
    const response = await page.goto("nope");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await expect(page.getByRole("contentinfo")).toContainText("CyberSquirrel1");
  });

  for (const path of [...PAGES, "nope"]) {
    test(`${path} has one h1 and a skip link to the main content`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator("h1")).toHaveCount(1);
      const skip = page.getByRole("link", { name: "Skip to content" });
      await expect(skip).toHaveAttribute("href", "#main");
      await expect(page.locator("main#main")).toHaveCount(1);
      await page.keyboard.press("Tab");
      await expect(skip).toBeFocused();
      await expect(skip).toBeVisible();
    });
  }
});
