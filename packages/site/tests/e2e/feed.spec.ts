import { expect, test } from "@playwright/test";
import sax from "sax";

// T5.1: the Atom feed and the monthly pages. Paths are relative so they resolve under the base URL.

/** The feed's entries' alternate links, after a strict parse (throws on the first error). */
function parseFeed(xml: string): { root: string; alternates: string[]; titles: string[] } {
  const parser = sax.parser(true, { xmlns: true });
  let root = "";
  let inEntry = false;
  let inTitle = false;
  const alternates: string[] = [];
  const titles: string[] = [];
  parser.onerror = (e) => {
    throw e;
  };
  parser.onopentag = (tag) => {
    const t = tag as sax.QualifiedTag;
    if (!root) root = t.local;
    if (t.local === "entry") inEntry = true;
    if (inEntry && t.local === "title") {
      inTitle = true;
      titles.push("");
    }
    if (inEntry && t.local === "link" && t.attributes.rel?.value === "alternate") alternates.push(t.attributes.href?.value ?? "");
  };
  parser.ontext = (s) => {
    if (inTitle) titles[titles.length - 1] += s;
  };
  parser.onclosetag = (name) => {
    if (name === "entry") inEntry = false;
    if (name === "title") inTitle = false;
  };
  parser.write(xml).close();
  return { root, alternates, titles };
}

test.describe("feed and monthly pages", { tag: "@smoke" }, () => {
  test("/feed.xml is served, parses, starts <feed within 512 bytes, and its first entry's link opens", async ({ request, baseURL }) => {
    const response = await request.get("feed.xml");
    expect(response.status()).toBe(200);
    const xml = await response.text();
    expect(xml.indexOf("<feed")).toBeGreaterThanOrEqual(0);
    expect(xml.indexOf("<feed")).toBeLessThan(512);
    const feed = parseFeed(xml);
    expect(feed.root).toBe("feed");
    expect(feed.alternates.length).toBeGreaterThan(0);
    // Only the link's path, against the server under test: with SITE_URL set, the link itself points at the live site.
    const first = new URL(new URL(feed.alternates[0] as string, baseURL).pathname, baseURL).href;
    expect((await request.get(first)).status()).toBe(200);
  });

  for (const path of ["./", "scoreboard/", "monthly/"]) {
    test(`${path} links the feed in its head`, async ({ request }) => {
      const html = await (await request.get(path)).text();
      const head = html.slice(0, html.indexOf("</head>"));
      expect(head).toMatch(/<link[^>]*rel="alternate"[^>]*type="application\/atom\+xml"[^>]*href="[^"]*feed\.xml"/);
    });
  }

  test("/monthly/ lists every month in stats.json, newest first", async ({ page, request }) => {
    const stats = (await (await request.get("data/stats.json")).json()) as { byMonth: { month: string }[] };
    await page.goto("monthly/");
    const listed = await page.locator("li[data-month]").evaluateAll((els) => els.map((e) => e.getAttribute("data-month")));
    expect(listed).toEqual(stats.byMonth.map((m) => m.month).reverse());
  });
});

test.describe("monthly pages on the test data", { tag: "@fixture" }, () => {
  test("/monthly/2017-01/ has its line, five outages and the coverage note", async ({ page }) => {
    await page.goto("monthly/2017-01/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("January 2017");
    await expect(page.getByTestId("month-line")).toHaveText("Jan '17: 5 outages; animals 5 (squirrels 4); 1 country");
    await expect(page.getByTestId("month-outages").locator("tbody tr")).toHaveCount(5);
    await expect(page.getByTestId("coverage-note")).toContainText("only animal outages and confirmed cyberattacks were collected");
    await expect(page.getByTestId("month-counts")).toBeVisible();
  });

  test("/monthly/2014-05/ shows the <script> headline as text", async ({ page }) => {
    const dialogs: string[] = [];
    page.on("dialog", (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.goto("monthly/2014-05/");
    await expect(page.getByRole("link", { name: "<script>alert(1)</script>" })).toBeVisible();
    await expect(page.getByTestId("month-counts")).toHaveCount(0);
    expect(dialogs).toEqual([]);
  });

  test("the feed holds the retraction", async ({ request }) => {
    const feed = parseFeed(await (await request.get("feed.xml")).text());
    expect(feed.titles).toContain("Retracted: Squirrel blamed for TV blackout");
    expect(feed.titles).toContain("<script>alert(1)</script>");
  });

  test("the scoreboard has the coverage note and links the monthly pages", async ({ page }) => {
    await page.goto("scoreboard/");
    await expect(page.getByTestId("coverage-note")).toContainText(/^Before \d{1,2} [A-Z][a-z]+ \d{4}, only animal outages/);
    await page.getByTestId("monthly-link").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Monthly reports");
  });
});
