// The desk in a browser: T4.1's keys, and T4.2's Done when (a card in the wrong town fixed by dragging its pin and
// approved; a duplicate merged in two keystrokes). Each test decides its own fixture card (tests/fixtures.mjs), and
// reads what the desk wrote from .e2e/data.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const DATA = fileURLToPath(new URL("../.e2e/data/", import.meta.url));
const reviewLines = () =>
  readdirSync(join(DATA, "reviews"))
    .flatMap((f) => readFileSync(join(DATA, "reviews", f), "utf8").trim().split("\n"))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
const incidentFiles = (month: string) => readdirSync(join(DATA, "incidents", "2026", month)).map((f) => JSON.parse(readFileSync(join(DATA, "incidents", "2026", month, f), "utf8")) as Record<string, unknown>);

/** Shows the card with this headline and waits until it has been on screen long enough for A. */
async function show(page: Page, title: string) {
  await page.getByRole("button", { name: title }).click();
  await expect(page.locator("#card-title")).toHaveText(title);
  await page.waitForTimeout(500);
}
const status = (page: Page) => page.getByRole("status");

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/409|400/.test(m.text())) errors.push(m.text());
  });
  await page.goto("/");
  // The desk's first listing after it starts can take seconds on a busy machine (it reads every file once).
  await expect(page.locator(".who")).toContainText("in news and tips", { timeout: 20_000 });
});
test.afterEach(() => {
  expect(errors, "no errors on the page (a CSP refusal would show here)").toEqual([]);
});

test("A approves the card as it stands, and the queue moves on", async ({ page }) => {
  const title = "Test fixture: squirrel cuts power in Springfield";
  await show(page, title);
  await page.keyboard.press("a");
  await expect(status(page)).toContainText("Approved as 20261201-");
  await expect(page.getByRole("button", { name: title })).toHaveCount(0);
  const line = reviewLines().find((l) => l.decision === "approve" && (l.articles as { title: string }[])[0]?.title === title);
  expect(line?.changed).toEqual([]);
  expect(line?.reviewer).toBe("Desk Test");
});

test("R then 1 rejects a card, and X X then R and 4 rejects two at once", async ({ page }) => {
  await show(page, "Test fixture: crow nest sparks outage in Shelbyville");
  await page.keyboard.press("r");
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toContainText("Reject this card");
  await page.keyboard.press("1");
  await expect(status(page)).toContainText("Rejected: not an outage report.");
  await show(page, "Test fixture: storm cuts power in Ogdenville");
  await page.keyboard.press("x");
  await expect(page.locator("#card-title")).toHaveText("Test fixture: more Ogdenville homes without power");
  await page.waitForTimeout(450);
  await page.keyboard.press("x");
  await expect(page.locator(".who")).toContainText("2 marked");
  await page.keyboard.press("r");
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toContainText("Reject the 2 marked cards");
  await page.keyboard.press("4");
  await expect(status(page)).toContainText("Rejected 2 cards: out of scope.");
  const rejects = reviewLines().filter((l) => l.decision === "reject");
  expect(rejects.map((l) => l.reason).sort()).toEqual(["not_outage", "out_of_scope", "out_of_scope"]);
});

test("Done when: a card in the wrong town is fixed by typing the town, dragging its pin, and approving", async ({ page }) => {
  const title = "Test fixture: storm leaves North Haverbrook dark";
  await show(page, title);
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await expect(form).toBeVisible();
  await form.getByLabel("Town or city").fill("North Haverbrook");
  // Drag the pin 120 px to the right and 60 px down: tens of kilometres at the map's zoom.
  const pin = page.getByTestId("pin");
  await expect(pin).toBeVisible();
  const box = await pin.boundingBox();
  if (!box) throw new Error("no pin");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height + 30, { steps: 5 });
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height + 56, { steps: 5 });
  await page.mouse.up();
  await expect(form.getByText("point, manual")).toBeVisible();
  await form.getByLabel("Town or city").press("Control+Enter");
  await expect(status(page)).toContainText("Approved as 20261201-");
  const incident = incidentFiles("12").find((i) => i.title === title) as { place: { city: string; region: string }; geo: { precision: string; source: string; lon: number } };
  expect(incident.place).toEqual({ city: "North Haverbrook", region: "IL", country: "US" });
  expect(incident.geo.precision).toBe("point");
  expect(incident.geo.source).toBe("manual");
  expect(incident.geo.lon).toBeGreaterThan(-89.64371);
  const line = reviewLines().find((l) => l.decision === "approve" && (l.articles as { title: string }[])[0]?.title === title);
  expect(line?.changed).toContain("place");
});

test("Done when: a duplicate is merged in two keystrokes, M then 1, into the published incident near it", async ({ page }) => {
  await show(page, "Test fixture: squirrel outage hits Springfield again");
  await page.keyboard.press("m");
  const list = page.getByRole("dialog", { name: "Merge into a published incident" });
  await expect(list.locator("ol li").first()).toContainText("20261130-a00001");
  await expect(list).toContainText("cs1-0999");
  await expect(list.locator("ol")).not.toContainText("cs1-0999");
  await page.keyboard.press("1");
  await expect(status(page)).toContainText("Merged into 20261130-a00001.");
  const merged = incidentFiles("11").find((i) => i.id === "20261130-a00001") as { sources: { url: string; archive?: { status: string } }[]; customers: number; updated: string; added: string };
  expect(merged.sources.map((s) => s.url)).toEqual(["https://old.example/springfield", "https://news6.example/story-6"]);
  expect(merged.sources[0]?.archive?.status).toBe("Y");
  expect(merged.customers).toBe(3500);
  expect(merged.added).toBe("2026-11-30T12:00:00Z");
  expect(merged.updated > merged.added).toBe(true);
  expect(reviewLines().some((l) => l.decision === "merge" && l.id === "20261130-a00001")).toBe(true);
});

test("Esc leaves the form and the merge list without deciding anything, and ? lists E and M", async ({ page }) => {
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keys" })).toContainText("edit the card, then approve it");
  await expect(page.getByRole("dialog", { name: "Keys" })).toContainText("merge the card into a published incident");
  await page.keyboard.press("Escape");
  const before = page.locator("#card-title");
  const title = await before.textContent();
  await page.waitForTimeout(450);
  await page.keyboard.press("e");
  await expect(page.getByRole("form", { name: "Edit, then approve" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("form", { name: "Edit, then approve" })).toHaveCount(0);
  await page.keyboard.press("m");
  await expect(page.getByRole("dialog", { name: "Merge into a published incident" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Merge into a published incident" })).toHaveCount(0);
  await expect(before).toHaveText(title ?? "");
});

test("in the form a plain Enter approves nothing, Esc works wherever the focus is, and the card has the focus again after", async ({ page }) => {
  const title = (await page.locator("#card-title").textContent()) ?? "";
  await page.waitForTimeout(450);
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await expect(form).toBeVisible();
  await form.getByLabel("Town or city").fill("Capital City");
  await form.getByLabel("Town or city").press("Enter");
  await form.getByLabel("Headline", { exact: true }).press("Enter");
  await page.waitForTimeout(300);
  await expect(form).toBeVisible();
  await expect(status(page)).not.toContainText("Approved");
  await expect(page.getByRole("button", { name: title })).toHaveCount(1);
  // A click on the form's heading takes the focus out of the form's fields, onto the card.
  await form.getByRole("heading", { name: "Edit, then approve" }).click();
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  await expect(page.locator("article.card")).toBeFocused();
  await expect(page.locator("#card-title")).toHaveText(title);
});

test("a typed point that doesn't parse stops the approve with a reason, and a pasted lat, lon pair fills both fields", async ({ page }) => {
  await page.waitForTimeout(450);
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await form.getByLabel("Longitude").fill("-89,9");
  await form.getByLabel("Longitude").press("Control+Enter");
  await expect(form.getByRole("alert")).toContainText("latitude and longitude: two numbers");
  await expect(form).toBeVisible();
  await form.getByLabel("Latitude").fill("40.1, -89.9");
  await expect(form.getByLabel("Latitude")).toHaveValue("40.1");
  await expect(form.getByLabel("Longitude")).toHaveValue("-89.9");
  await expect(form.getByText("point, manual")).toBeVisible();
  // About 40 km from the card's town, off the map at its zoom: the map follows the point.
  await expect
    .poll(async () => {
      const [m, p] = [await form.getByTestId("pin-map").boundingBox(), await page.getByTestId("pin").boundingBox()];
      return Boolean(m && p && p.x >= m.x && p.x + p.width <= m.x + m.width && p.y >= m.y && p.y + p.height <= m.y + m.height);
    })
    .toBe(true);
  // A count that isn't a number shows no number in its box.
  await form.getByRole("radio", { name: "not reported" }).first().check();
  await expect(form.getByLabel("Customers: the number")).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
});

test("in the merge list R switches to the reasons, and in the reasons M switches to the merge list: the digit goes where the reviewer chose", async ({ page }) => {
  const shelbyville = () => (incidentFiles("11").find((i) => i.id === "20261130-b00002") as { sources: { url: string }[] }).sources.map((s) => s.url);
  const owl = "Test fixture: owl blamed for Shelbyville outage";
  await show(page, owl);
  await page.keyboard.press("m");
  const list = page.getByRole("dialog", { name: "Merge into a published incident" });
  await expect(list.locator("ol li").first()).toContainText("20261130-b00002");
  await page.keyboard.press("r");
  await expect(list).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toContainText("Reject this card");
  await page.keyboard.press("1");
  await expect(status(page)).toContainText("Rejected: not an outage report.");
  expect(shelbyville(), "nothing merged").toEqual(["https://old.example/shelbyville"]);
  const hawk = "Test fixture: hawk blamed for Shelbyville outage";
  await show(page, hawk);
  await page.keyboard.press("r");
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toBeVisible();
  await page.keyboard.press("m");
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toHaveCount(0);
  await expect(list.locator("ol li").first()).toContainText("20261130-b00002");
  await page.keyboard.press("1");
  await expect(status(page)).toContainText("Merged into 20261130-b00002.");
  expect(shelbyville()).toEqual(["https://old.example/shelbyville", "https://news9.example/story-9"]);
  expect(reviewLines().some((l) => l.decision === "reject" && (l.articles as { title: string }[])[0]?.title === hawk), "and nothing rejected").toBe(false);
});

test("a town fixed without moving the pin is asked about, only the warning's button keeps the pin, and a doubled E types nothing", async ({ page }) => {
  const title = "Test fixture: squirrel outage in Springfeld";
  await show(page, title);
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await expect(form).toBeVisible();
  // The form itself takes the focus, not the headline, so a second E has nowhere to type.
  await expect(form).toBeFocused();
  await page.keyboard.press("e");
  await expect(form.getByLabel("Headline", { exact: true })).toHaveValue(title);
  await form.getByLabel("Town or city").fill("Springfield");
  // A double click, then a retried Ctrl+Enter: neither keeps the pin, since the warning may be off screen.
  await form.getByRole("button", { name: "Approve with these changes" }).dblclick();
  await expect(form.getByRole("alert")).toContainText("changed but the pin is still at the old place");
  await expect(form.getByText("Not approved: the reasons are at the top of the form.")).toBeVisible();
  await form.getByLabel("Town or city").press("Control+Enter");
  await page.waitForTimeout(300);
  await expect(form.getByRole("alert")).toContainText("changed but the pin is still at the old place");
  await expect(status(page)).not.toContainText("Approved");
  await form.getByRole("button", { name: "Keep the pin where it is" }).click();
  await expect(form.getByText("The pin stays where it is. Ctrl+Enter approves.")).toBeVisible();
  await form.getByLabel("Town or city").press("Control+Enter");
  await expect(status(page)).toContainText("Approved as 20261201-");
  const incident = incidentFiles("12").find((i) => i.title === title) as { place: { city: string }; geo: { precision: string; source: string; lat: number } };
  expect(incident.place.city).toBe("Springfield");
  expect(incident.geo).toMatchObject({ precision: "city", source: "geonames", lat: 39.80172 });
});

test("M and R wait, as A and X do, until a card has been on screen for a moment", async ({ page }) => {
  await show(page, "Test fixture: spare card for the keys test");
  // Each key right after a card appears: a click, then the key.
  await page.getByRole("button", { name: "Test fixture: second spare card" }).click();
  await page.keyboard.press("m");
  await expect(status(page)).toContainText("only just appeared: read it, then press M again");
  await expect(page.getByRole("dialog", { name: "Merge into a published incident" })).toHaveCount(0);
  await page.getByRole("button", { name: "Test fixture: spare card for the keys test" }).click();
  await page.keyboard.press("r");
  await expect(status(page)).toContainText("only just appeared: read it, then press R again");
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toHaveCount(0);
  await page.waitForTimeout(450);
  await page.keyboard.press("r");
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a desk on a copy of the data says so, in the page and in its tab's title", async ({ page }) => {
  await expect(page.getByRole("note").filter({ hasText: "A copy of the data" })).toContainText(".e2e");
  await expect(page).toHaveTitle("Review desk: a copy of the data");
});

test("a tab whose desk has stopped, with another desk on its port, is told to reload, and its keys rest", async ({ page }) => {
  // Another desk now answers on this port: every call from this tab comes back stale.
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "This tab was opened on a desk that has since stopped, and another desk holds its port now: reload the page.", stale: true }) }),
  );
  const decisions: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") decisions.push(r.url());
  });
  await page.keyboard.press("f");
  await expect(page.getByRole("alert").filter({ hasText: "Reload the page (F5)" })).toBeVisible();
  await page.waitForTimeout(450);
  for (const key of ["a", "r", "1", "x", "m", "e"]) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  expect(decisions, "no decision is sent from a stale tab").toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the pin isn't kept across a country change: the warning's button goes, and the approve stays refused", async ({ page }) => {
  await show(page, "Test fixture: squirrel outage in Windsr");
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await form.getByLabel("Town or city").fill("Windsor");
  await form.getByLabel("Town or city").press("Control+Enter");
  const keep = form.getByRole("button", { name: "Keep the pin where it is" });
  await expect(keep).toBeVisible();
  // The story is Windsor, Ontario: the pin, still in Illinois, would be published in Canada.
  await form.getByLabel("Country").selectOption("CA");
  await expect(keep).toHaveCount(0);
  await form.getByLabel("Town or city").press("Control+Enter");
  await expect(form.getByRole("alert")).toContainText("the country changed but the pin is still at the old place");
  await expect(keep).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(status(page)).not.toContainText("Approved");
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
});

test("a pin nudged by an arrow key is still at the old place: a changed region is refused until the pin moves or is kept", async ({ page }) => {
  await show(page, "Test fixture: squirrel outage in Springfield, the pin nudged");
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  // MapLibre moves a focused pin a pixel for each arrow key, about 60 m at the map's zoom: a manual point.
  await page.getByTestId("pin").focus();
  await page.keyboard.press("ArrowDown");
  await expect(form.getByText("point, manual")).toBeVisible();
  await form.getByLabel("Region").selectOption("MO");
  await form.getByLabel("Town or city").press("Control+Enter");
  await expect(form.getByRole("alert")).toContainText("the town or region changed but the pin is still at the old place");
  await expect(form.getByRole("button", { name: "Keep the pin where it is" })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(status(page)).not.toContainText("Approved");
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
});

test("a refused click on approve leaves the button where it was, and a click in the half second after it does nothing", async ({ page }) => {
  await show(page, "Test fixture: squirrel outage in Sprngfield, approved by click");
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await form.getByLabel("Town or city").fill("Springfield");
  const approve = form.getByRole("button", { name: "Approve with these changes" });
  await approve.scrollIntoViewIfNeeded();
  const before = await approve.boundingBox();
  await approve.click();
  await expect(form.getByRole("alert")).toContainText("still at the old place");
  await expect(form.getByText("Not approved: the reasons are at the top of the form.")).toBeVisible();
  const after = await approve.boundingBox();
  expect(Math.abs((after?.y ?? -100) - (before?.y ?? 0)), "the form didn't scroll under the pointer").toBeLessThan(4);
  // Two clicks in one task, so the second is surely within the half second: the fire box stays unticked.
  await page.waitForTimeout(600);
  const fire = form.getByLabel("A fire was reported");
  await form.evaluate((f) => {
    const button = [...f.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Approve with these changes");
    const box = [...f.querySelectorAll("label")].find((l) => l.textContent?.includes("A fire was reported"))?.querySelector("input");
    button?.click();
    box?.click();
  });
  await expect(fire).not.toBeChecked();
  await page.waitForTimeout(600);
  await fire.check();
  await expect(fire).toBeChecked();
  await fire.uncheck();
  await expect(status(page)).not.toContainText("Approved");
  await page.keyboard.press("Escape");
});

test("E on a card scrolled down brings the form into view, and the form, not a field, takes the focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await show(page, "Test fixture: second spare card");
  const card = page.locator("article.card");
  expect(await card.evaluate((el) => el.scrollHeight > el.clientHeight), "the card is longer than its pane").toBe(true);
  await card.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await expect(form.getByRole("heading", { name: "Edit, then approve" })).toBeInViewport();
  await expect(form).toBeFocused();
  await page.keyboard.press("e");
  await expect(form.getByLabel("Headline", { exact: true })).toHaveValue("Test fixture: second spare card");
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  await expect(card).toBeFocused();
});

test("a point typed 600 m from the pin places it, though a drag that short would count as a slip", async ({ page }) => {
  const title = "Test fixture: squirrel outage just north of Springfield";
  await show(page, title);
  await page.keyboard.press("e");
  const form = page.getByRole("form", { name: "Edit, then approve" });
  await form.getByLabel("Town or city").fill("Sherman");
  await form.getByLabel("Latitude").fill("39.80712, -89.64371");
  await expect(form.getByText("point, manual")).toBeVisible();
  await form.getByLabel("Town or city").press("Control+Enter");
  await expect(status(page)).toContainText("Approved as 20261201-");
  const incident = incidentFiles("12").find((i) => i.title === title) as { place: { city: string }; geo: Record<string, unknown> };
  expect(incident.place.city).toBe("Sherman");
  expect(incident.geo).toEqual({ lat: 39.80712, lon: -89.64371, precision: "point", source: "manual" });
});

test("a card in another language shows its English, labelled, in the list row, the heading, the headlines, the quotes and M's list; T opens the translator", async ({ page, context }) => {
  // Nothing leaves the machine: the translator's address answers from here.
  await context.route("https://translate.google.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>translator stub</p>" }));
  const english = "Test: squirrel leaves Ogdenville without power";
  const original = "Prueba: ardilla deja sin luz a Ogdenville";
  const row = page.getByRole("button", { name: english });
  await expect(row).toContainText("machine-translated");
  await expect(row.locator(".row-title")).toHaveAttribute("title", original);
  await row.click();
  const heading = page.locator("#card-title");
  await expect(heading).toContainText(english);
  await expect(heading.locator(".badge.mt")).toHaveText("machine-translated");
  await expect(heading.locator(".original")).toHaveText(original);
  await page.waitForTimeout(500);
  const card = page.locator("article.card");
  await expect(card.locator(".articles li").nth(1)).toContainText("Test: another squirrel in Ogdenville");
  await expect(card.locator(".articles li").nth(1).locator(".original")).toHaveText("Prueba: otra ardilla en Ogdenville");
  await expect(card.locator(".evidence li")).toContainText("a squirrel damaged the transformer");
  await expect(card.locator(".evidence li .badge.mt")).toHaveText("machine-translated");

  // T: the first article whose headline has English, through Google Translate's site proxy, in a new tab.
  const popup = page.waitForEvent("popup");
  await page.keyboard.press("t");
  const tab = await popup;
  await tab.waitForLoadState();
  expect(tab.url()).toBe(`https://translate.google.com/translate?sl=auto&tl=en&u=${encodeURIComponent("https://news16.example/story-16")}`);
  await tab.close();

  await page.keyboard.press("m");
  const list = page.getByRole("dialog", { name: "Merge into a published incident" });
  await expect(list.locator("ol li").first()).toContainText("Test: squirrel in Ogdenville");
  await expect(list.locator("ol li").first().locator(".badge.mt")).toHaveText("machine-translated");
  await page.keyboard.press("Escape");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keys" })).toContainText("Can't read a card? J skips it; it stays in the queue.");
});

test("Done when: P finds a published incident by its headline, corrects its customers, and retracts another with a reason (T4.4)", async ({ page }) => {
  await page.waitForTimeout(450);
  await page.keyboard.press("p");
  const panel = page.getByRole("region", { name: "Correct or retract a published incident" });
  const search = panel.getByLabel("Id or headline words");
  await expect(search).toBeFocused();
  // A first search answered late doesn't replace the next one's results (CI on 99e3832, 27 December 2026: slow answers).
  let slowSearch = true;
  await page.route("**/api/incidents/search?*", async (route) => {
    if (slowSearch) {
      slowSearch = false;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    await route.continue();
  });
  await search.fill("outage to retract");
  await search.press("Enter");
  await search.fill("outage to correct");
  await search.press("Enter");
  const hits = panel.locator("ol.hits");
  await expect(hits).toContainText("published outage to correct");
  await page.waitForTimeout(1800);
  await expect(hits).toContainText("published outage to correct");
  await expect(hits).not.toContainText("published outage to retract");
  await page.unroute("**/api/incidents/search?*");
  // An incident opened, then another before the first's answer came: the first's late answer doesn't replace it.
  await search.fill("published outage");
  await search.press("Enter");
  await expect(hits).toContainText("published outage to retract");
  await page.route("**/api/incidents/20261120-e00005", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await panel.getByRole("button", { name: /published outage to retract/ }).click();
  await panel.getByRole("button", { name: /published outage to correct/ }).click();
  await expect(panel).toContainText("20261120-d00004");
  await page.waitForTimeout(1700);
  await expect(panel).toContainText("20261120-d00004");
  await expect(panel).not.toContainText("20261120-e00005");
  await page.unroute("**/api/incidents/20261120-e00005");
  await panel.getByRole("button", { name: "Correct", exact: true }).click();
  const form = page.getByRole("form", { name: "Correct, then save" });
  await form.getByLabel("Customers: the number").fill("1500");
  // The correction's reload of the incident, answered late, lands after Esc and the next search: it mustn't take the
  // page back to the corrected incident (CI's failure on 99e3832: the hit to retract never appeared).
  await page.route("**/api/incidents/20261120-d00004", async (route) => {
    if (route.request().method() === "GET") await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await page.keyboard.press("Control+Enter");
  await expect(status(page)).toContainText("Corrected 20261120-d00004: customers.");
  const corrected = incidentFiles("11").find((i) => i.id === "20261120-d00004") as { customers: number; added: string; updated: string };
  expect(corrected.customers).toBe(1500);
  expect(corrected.added).toBe("2026-11-20T12:00:00Z");
  expect(corrected.updated > corrected.added).toBe(true);
  expect(reviewLines().find((l) => l.decision === "correct" && l.id === "20261120-d00004")?.changed).toEqual(["customers"]);

  // Esc goes back to the search; the second incident is retracted with a reason.
  await page.keyboard.press("Escape");
  await search.fill("outage to retract");
  await search.press("Enter");
  await expect(hits).toContainText("published outage to retract");
  await page.waitForTimeout(2200);
  await expect(hits).toContainText("published outage to retract");
  await page.unroute("**/api/incidents/20261120-d00004");
  await panel.getByRole("button", { name: /published outage to retract/ }).click();
  await panel.getByRole("button", { name: "Retract", exact: true }).click();
  const retract = page.getByRole("form", { name: "Retract" });
  await expect(retract.getByRole("button", { name: "Retract it" })).toBeDisabled();
  await retract.getByLabel("Why, as the Data page will say it").fill("Not an outage report: a test fixture.");
  await retract.getByRole("button", { name: "Retract it" }).click();
  await expect(status(page)).toContainText("Retracted 20261120-e00005");
  const retracted = incidentFiles("11").find((i) => i.id === "20261120-e00005") as { status: string; retraction_reason: string };
  expect([retracted.status, retracted.retraction_reason]).toEqual(["retracted", "Not an outage report: a test fixture."]);
  expect(reviewLines().some((l) => l.decision === "retract" && l.id === "20261120-e00005" && l.reason === "Not an outage report: a test fixture.")).toBe(true);
  await expect(panel).toContainText("Only a published incident is corrected or retracted.");

  // An archive row says how it changes; Esc twice is the queue again.
  await page.keyboard.press("Escape");
  await search.fill("cs1-0999");
  await search.press("Enter");
  await panel.getByRole("button", { name: /cs1-0999/ }).click();
  await expect(panel).toContainText("An archive row: npm run migrate:cs1 rebuilds it");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.locator("#card-title")).toBeVisible();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keys" })).toContainText("correct or retract a published incident");
});

test("an unread lead (T5.6): its note and heading, A refused, O opens the copy, R then 6 rejects it as source_gone; L says why it's held; the header counts open work", async ({ page, context }) => {
  await expect(page.locator(".who")).toContainText(/\d+ open in all lists/);
  await page.keyboard.press("f");
  await expect(page.locator(".who")).toContainText("in leads");
  await show(page, "Power cut blamed on an animal");
  await expect(page.getByRole("note").filter({ hasText: "Not read by the model: check every field against the copy" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "From the lead, unchecked" })).toBeVisible();
  await page.keyboard.press("a");
  await expect(status(page)).toContainText("A lead nobody has read: open its copy (O), press E, type the article's headline");
  // The copy is answered by a stub: a browser test never reaches web.archive.org.
  await context.route("https://web.archive.org/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>copy stub</p>" }));
  const opened = page.waitForEvent("popup");
  await page.keyboard.press("o");
  const copy = await opened;
  expect(copy.url()).toBe("https://web.archive.org/web/20090320000000/http://www.leads-test.example/news/2009/03/power-cut-blamed-on-an-animal");
  await copy.close();
  await page.keyboard.press("l");
  await expect(status(page)).toContainText("no archive-only lead is waiting");
  await page.keyboard.press("r");
  await expect(page.getByRole("dialog", { name: "Reject with a reason" })).toContainText("the source is gone");
  await page.keyboard.press("6");
  await expect(status(page)).toContainText("Rejected: the source is gone");
  const line = reviewLines().find((l) => l.reason === "source_gone");
  expect(line?.flags).toEqual(["lead:eaton", "lead_archive_only", "lead_unread", "title_from_link"]);
  expect("near" in (line ?? {}) || "geocode" in (line ?? {})).toBe(false);
});

test("DOE reports (T5.4): V opens the view; a held Y links once; Y waits 400 ms on a new card; N dismisses; F lists the linked pair, N unlinks it; O opens the source; the header counts the open work", async ({ page, context }) => {
  const work = async () => Number(/(\d+) open in all lists/.exec((await page.locator(".who").textContent()) ?? "")?.[1]);
  // The queue card's clock rests while the DOE view is open: 2 s there don't reach the approve's seconds.
  const approving = (await page.locator("#card-title").textContent()) ?? "";
  await page.keyboard.press("v");
  await expect(page.getByTestId("doe-card")).toBeVisible();
  await page.waitForTimeout(2000);
  await page.keyboard.press("v");
  await expect(page.locator("#card-title")).toHaveText(approving);
  await page.waitForTimeout(500);
  // The header's count comes from its own request after the status line, so wait for it to count the approve: read
  // straight after "Approved as", it could still be one too many (CI #132).
  await expect(page.locator(".who")).toContainText(/\d+ open in all lists/);
  const start = await work();
  await page.keyboard.press("a");
  await expect(status(page)).toContainText("Approved as");
  const approved = reviewLines().filter((l) => l.decision === "approve").at(-1);
  expect(approved?.seconds).toBeLessThan(2);
  await expect.poll(work).toBe(start - 1);
  const before = start - 1;
  await page.keyboard.press("v");
  const card = page.getByTestId("doe-card");
  await expect(card).toContainText("Transmission Interruption");
  await expect(card).toContainText("Maine: Penobscot County;");
  await expect(card).toContainText("52,000 customers, everyone affected during the event (DOE's figure)");
  await expect(card).toContainText("Test fixture: squirrel outage in Bangor");
  // O opens the incident's first source (answered by a stub: the tests never reach the network).
  await context.route("https://old.example/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>source stub</p>" }));
  const opened = page.waitForEvent("popup");
  await page.keyboard.press("o");
  const source = await opened;
  expect(source.url()).toBe("https://old.example/bangor");
  await source.close();
  // A held Y: the first press links, the repeats act on nothing, so the second card isn't linked behind it.
  await page.waitForTimeout(500);
  await page.keyboard.down("y");
  await page.keyboard.down("y");
  await page.keyboard.down("y");
  await page.keyboard.up("y");
  await expect(status(page)).toContainText("Linked oe417-20261110-0a0a0a to 20261110-f00006.");
  await expect(card).toContainText("51,000 customers");
  // A Y the moment the second card is on screen does nothing: it must have been seen for 400 ms first.
  await page.keyboard.press("y");
  await page.waitForTimeout(300);
  expect(reviewLines().filter((l) => l.decision === "link")).toHaveLength(1);
  await expect.poll(work).toBe(before - 1);
  await page.waitForTimeout(500);
  // A slow answer, and F pressed while it's on its way: F waits, so the list under the heading is the one decided in.
  await page.route("**/api/official/decide", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.keyboard.press("n");
  await page.keyboard.press("f");
  await expect(status(page)).toContainText("Dismissed oe417-20261110-0b0b0b and 20261110-f00006.");
  await page.unroute("**/api/official/decide");
  await expect(page.locator(".official .list .meta")).toContainText("Candidates: 0");
  await expect(page.locator(".empty")).toContainText("No DOE candidates to decide");
  await expect.poll(work).toBe(before - 2);
  // F: the linked pair; N unlinks it.
  await page.keyboard.press("f");
  await expect(page.getByTestId("doe-card")).toContainText("Linked");
  await page.waitForTimeout(500);
  await page.keyboard.press("n");
  await expect(status(page)).toContainText("Unlinked oe417-20261110-0a0a0a from 20261110-f00006.");
  const lines = reviewLines().filter((l) => l.decision === "link" || l.decision === "dismiss");
  expect(lines.map((l) => [l.decision, l.event, l.id, l.reviewer])).toEqual([
    ["link", "oe417-20261110-0a0a0a", "20261110-f00006", "Desk Test"],
    ["dismiss", "oe417-20261110-0b0b0b", "20261110-f00006", "Desk Test"],
    ["dismiss", "oe417-20261110-0a0a0a", "20261110-f00006", "Desk Test"],
  ]);
  for (const l of lines) expect(typeof l.seconds).toBe("number");
  await page.keyboard.press("v");
  await expect(page.locator(".who")).toContainText("in news and tips");
});
