import { INCIDENT_FIELDS } from "@oo/schema";
import { expect, test } from "@playwright/test";

const PAGES = ["./", "scoreboard/", "data/", "about/", "methodology/", "incident/cs1-0001/"];

test.describe("data, methodology and about", { tag: "@smoke" }, () => {
  test("every download link on the Data page returns 200", async ({ page, request }) => {
    await page.goto("data/");
    const links = page.locator("a[data-download]");
    await expect(links).toHaveCount(2);
    for (const href of await links.evaluateAll((els) => els.map((a) => (a as HTMLAnchorElement).href))) {
      const response = await request.get(href);
      expect(response.status(), href).toBe(200);
      expect((await response.body()).length, href).toBeGreaterThan(100);
    }
  });

  test("the data dictionary lists every Incident field", async ({ page }) => {
    await page.goto("data/");
    const dictionary = page.locator(".dictionary table");
    await expect(dictionary).toBeVisible();
    const fields = await dictionary.locator("tbody tr td:first-child code").allTextContents();
    for (const field of INCIDENT_FIELDS) expect(fields, field).toContain(field);
    expect(fields).toContain("sources[].archive.status");
    await expect(page.locator("#licence")).toBeVisible();
    await expect(page.locator(".data-page")).toContainText("This data by Space Rogue and Cyber Squirrel 1 is licensed under CC BY-NC-SA 4.0");
  });

  test("About credits Space Rogue and the BruCON talk, and links the archive.org item", async ({ page }) => {
    await page.goto("about/");
    const main = page.getByRole("main");
    await expect(main).toContainText("Space Rogue");
    await expect(main).toContainText("Jericho");
    await expect(main).toContainText("Josh Corman");
    await expect(main).toContainText("Cyberwar: Not what we were expecting");
    await expect(main).toContainText("Mathew Harper");
    await expect(main.locator('a[href="https://archive.org/details/cybersquirrel1"]').first()).toBeVisible();
    // Markdown sets typographic apostrophes.
    await expect(main).toContainText(/isn[’']t endorsed by its authors/);
  });

  test("the methodology explains the changes to the archive and credits CS1's handbook", async ({ page }) => {
    await page.goto("methodology/");
    await expect(page.locator("#archive")).toHaveText("Changes to the CyberSquirrel1 archive");
    await expect(page.getByRole("main")).toContainText(/adapted from CyberSquirrel1[’']s data handbook/);
  });

  for (const path of PAGES) {
    test(`the licence and the credit are one click from ${path}`, async ({ page }) => {
      await page.goto(path);
      const footer = page.getByRole("contentinfo");
      await expect(footer.getByRole("link", { name: "CC BY-NC-SA 4.0" })).toBeVisible();
      await footer.getByRole("link", { name: "Licence and downloads" }).click();
      await expect(page).toHaveURL(/\/data\/#licence$/);
      await expect(page.locator("#licence")).toBeVisible();
    });
  }
});

test("retracted ids are listed on the Data page with the reason, and in data/retracted.json", { tag: "@fixture" }, async ({ page, request }) => {
  await page.goto("data/");
  await expect(page.getByTestId("retracted")).toContainText("20180303-4c7235");
  await expect(page.getByTestId("retracted")).toContainText("the story was about a TV blackout");
  const listed = (await (await request.get("data/retracted.json")).json()) as { id: string; retraction_reason: string }[];
  expect(listed.map((r) => r.id)).toContain("20180303-4c7235");
});
