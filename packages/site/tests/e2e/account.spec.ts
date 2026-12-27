import { expect, test } from "@playwright/test";

// T5.1b: the About and Data pages link the site's Bluesky account once config/posting.json has its handle. The test
// build's tests/fixtures/posting.json has one; the real config has none until the account exists.
for (const path of ["about/", "data/"]) {
  test(`${path} links the account when the handle is set, without rel="me"`, { tag: "@fixture" }, async ({ page }) => {
    await page.goto(path);
    const link = page.getByRole("link", { name: "@glonzo-test.bsky.social" });
    await expect(link).toHaveAttribute("href", "https://bsky.app/profile/glonzo-test.bsky.social");
    await expect(link).not.toHaveAttribute("rel", /\bme\b/);
  });

  test(`${path} has no account link while the handle is empty`, { tag: "@archive" }, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('a[href^="https://bsky.app/"]')).toHaveCount(0);
  });
}
