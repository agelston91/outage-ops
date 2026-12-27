import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

/** The real config's handle: the archive build links the account exactly when it is set. */
const handle = (JSON.parse(readFileSync(new URL("../../../../config/posting.json", import.meta.url), "utf8")) as { handle: string }).handle;

// T5.1b: the About and Data pages link the site's Bluesky account once config/posting.json has its handle. The test
// build's tests/fixtures/posting.json has one; the real config has none until the account exists.
for (const path of ["about/", "data/"]) {
  test(`${path} links the account when the handle is set, without rel="me"`, { tag: "@fixture" }, async ({ page }) => {
    await page.goto(path);
    const link = page.getByRole("link", { name: "@glonzo-test.bsky.social" });
    await expect(link).toHaveAttribute("href", "https://bsky.app/profile/glonzo-test.bsky.social");
    await expect(link).not.toHaveAttribute("rel", /\bme\b/);
  });

  test(`${path} links the account exactly when config/posting.json has a handle`, { tag: "@archive" }, async ({ page }) => {
    await page.goto(path);
    const links = page.locator('a[href^="https://bsky.app/"]');
    if (handle === "") await expect(links).toHaveCount(0);
    else await expect(links).toHaveAttribute("href", `https://bsky.app/profile/${handle}`);
  });
}
