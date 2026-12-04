import assert from "node:assert/strict";
import { test } from "node:test";
import { keyAction } from "../web/keys.ts";
import type { KeyPress } from "../web/keys.ts";
import { MIN_SHOWN_MS, clockSeconds, pauseClock, resumeClock, shownLongEnough, startClock, totalMs } from "../web/clock.ts";
import { nearNotes, placeNotes } from "../web/place.ts";
import { bulkTimes, nextAfter, pruneMarks, unmark } from "../web/marks.ts";

const press = (key: string, over: Partial<KeyPress> = {}): KeyPress => ({ key, repeat: false, ctrlKey: false, metaKey: false, altKey: false, target: { tagName: "BODY" }, ...over });

test("a held key acts once, except moving: holding A can't approve the cards behind this one", () => {
  let approved = 0;
  let moved = 0;
  const keys = { a: () => approved++, j: () => moved++, ArrowDown: () => moved++, "?": () => undefined };
  const act = (p: KeyPress) => {
    const action = keyAction(keys, p);
    if (typeof action === "function") action();
    return action;
  };
  act(press("a"));
  assert.equal(act(press("a", { repeat: true })), "swallow", "a repeat is swallowed, not passed to the page");
  act(press("A", { repeat: true }));
  assert.equal(approved, 1);
  act(press("j", { repeat: true }));
  act(press("ArrowDown", { repeat: true }));
  assert.equal(moved, 2);
  assert.equal(typeof keyAction(keys, press("A")), "function", "Caps Lock or Shift still reach the key");
  assert.equal(typeof keyAction(keys, press("?")), "function");
});

test("keys typed into a field, with Ctrl, Alt or the command key, or not the desk's are left alone", () => {
  const keys = { a: () => undefined };
  assert.equal(keyAction(keys, press("a", { ctrlKey: true })), undefined);
  assert.equal(keyAction(keys, press("a", { altKey: true })), undefined);
  assert.equal(keyAction(keys, press("a", { metaKey: true })), undefined);
  assert.equal(keyAction(keys, press("a", { target: { tagName: "INPUT" } })), undefined);
  assert.equal(keyAction(keys, press("a", { target: { tagName: "DIV", isContentEditable: true } })), undefined);
  assert.equal(keyAction(keys, press("b")), undefined);
  assert.equal(keyAction(keys, press("toString")), undefined, "only the map's own keys");
});

const marks = new Map([
  ["q-aaaaaaaaaa", { version: "1111111111111111", seconds: 10 }],
  ["q-bbbbbbbbbb", { version: "2222222222222222", seconds: 5 }],
]);

test("a bulk reject gives each card the time it was shown before it was marked, plus a share of choosing the reason", () => {
  assert.deepEqual(bulkTimes(marks, ["q-aaaaaaaaaa", "q-bbbbbbbbbb"], 2), [
    { qid: "q-aaaaaaaaaa", version: "1111111111111111", seconds: 11 },
    { qid: "q-bbbbbbbbbb", version: "2222222222222222", seconds: 6 },
  ]);
  assert.deepEqual(bulkTimes(marks, [], 2), []);
});

test("after a reload, a mark stays only on a card that is still there and unchanged since it was marked", () => {
  const listed = [
    { qid: "q-aaaaaaaaaa", version: "1111111111111111" },
    { qid: "q-bbbbbbbbbb", version: "9999999999999999" },
  ];
  const { still, changed } = pruneMarks(marks, listed);
  assert.deepEqual([...still.keys()], ["q-aaaaaaaaaa"]);
  assert.deepEqual(changed, ["q-bbbbbbbbbb"]);
  assert.deepEqual(pruneMarks(marks, []).changed, [], "a card that's gone was decided, not changed");
  assert.equal(pruneMarks(marks, [...listed.slice(0, 1), { qid: "q-bbbbbbbbbb", version: "2222222222222222" }]).still, marks, "unchanged marks keep the same map");
});

test("a bulk reject that takes the card on screen shows the next card that stays, else the nearest before it", () => {
  const list = ["q-1", "q-2", "q-3", "q-4", "q-5", "q-6"].map((qid) => ({ qid }));
  assert.equal(nextAfter(list, 2, ["q-1", "q-2", "q-3"]), "q-4");
  assert.equal(nextAfter(list, 3, ["q-1", "q-2", "q-3"]), "q-4", "the card on screen stays when it isn't rejected");
  assert.equal(nextAfter(list, 5, ["q-5", "q-6"]), "q-4");
  assert.equal(nextAfter(list, 0, list.map((q) => q.qid)), undefined);
});

test("a bulk reject unmarks only the cards it rejected: a card marked while it was saving stays marked", () => {
  const more = new Map([...marks, ["q-cccccccccc", { version: "3333333333333333", seconds: 1 }]]);
  assert.deepEqual([...unmark(more, ["q-aaaaaaaaaa", "q-bbbbbbbbbb"]).keys()], ["q-cccccccccc"]);
  assert.equal(unmark(marks, []), marks);
});

test("time on a card counts only while the tab is visible, from when the card was shown, up to 10 minutes", () => {
  let c = startClock("q-1:v1", 0, true);
  assert.equal(clockSeconds(c, "q-1:v1", 5000), 5);
  c = pauseClock(c, 5000);
  assert.equal(clockSeconds(c, "q-1:v1", 65_000), 5, "a hidden tab adds nothing");
  c = resumeClock(c, 65_000);
  assert.equal(clockSeconds(c, "q-1:v1", 67_000), 7);
  assert.equal(clockSeconds(c, "q-2:v1", 67_000), 0, "another card's clock isn't this card's");
  assert.equal(clockSeconds(startClock("q-3:v1", 0, true), "q-3:v1", 3_600_000), 600);
  assert.equal(clockSeconds(startClock("q-4:v1", 0, false), "q-4:v1", 9000), 0, "shown in a hidden tab: not seen yet");
  assert.equal(pauseClock(pauseClock(c, 70_000), 80_000).seenMs, pauseClock(c, 70_000).seenMs, "pausing twice counts once");
});

test("A and X act only on the card committed to the screen, once it has been in sight for 400 ms", () => {
  assert.equal(MIN_SHOWN_MS, 400);
  const shown = startClock("q-1:v1", 1000, true);
  assert.equal(shownLongEnough(shown, "q-1:v1", 1399), false, "a doubled key press lands on the card that slid in");
  assert.equal(shownLongEnough(shown, "q-1:v1", 1400), true);
  assert.equal(shownLongEnough(shown, "q-2:v1", 5000), false, "another card than the one the clock is on");
  assert.equal(shownLongEnough(shown, "q-1:v2", 5000), false, "the same card, changed since it was shown");
  assert.equal(shownLongEnough(startClock("q-1:v1", 1000, false), "q-1:v1", 9000), false, "time while the tab is hidden doesn't count");
});

test("a card's seconds add up over its visits, while A's and X's floor counts only this visit", () => {
  const first = startClock("q-1:v1", 0, true);
  const again = startClock("q-1:v1", 50_000, true, totalMs(first, 40_000));
  assert.equal(clockSeconds(again, "q-1:v1", 51_000), 41, "40 s on the first visit, 1 s now");
  assert.equal(shownLongEnough(again, "q-1:v1", 50_100), false, "back on it for 100 ms: a doubled key can't act on it yet");
  assert.equal(shownLongEnough(again, "q-1:v1", 50_400), true);
  assert.equal(totalMs(pauseClock(again, 52_000), 90_000), 42_000, "a hidden tab adds nothing");
  assert.equal(clockSeconds(startClock("q-1:v1", 0, true, 599_000), "q-1:v1", 5_000), 600, "still at most 10 minutes");
});

const place = (name: string, region: string, lat: number, lon: number) => ({ name, region, country: "US", lat, lon, geonames_id: 1, population: 100 });
const pin = (precision: "city" | "region" | "country") => ({ lat: 38.2542, lon: -85.7594, precision, source: "geonames" as const });

test("the map section names what the pin is, and lists the other places of that name with their points", () => {
  const ambiguous = placeNotes({ confidence: "medium", geo: pin("city"), candidates: [place("Red Hill", "SC", 33.8, -79.01), place("Red Hill", "SC", 34.02, -79.2)] });
  assert.match(ambiguous.pin, /^The pin is Red Hill, SC, US \(33\.8000, -79\.0100\), the most populous/);
  assert.deepEqual(ambiguous.others, { label: "Also with that name in the region", places: ["Red Hill, SC, US (34.0200, -79.2000)"] });
  const low = placeNotes({ confidence: "low", geo: pin("region"), candidates: [place("Pulaski", "TN", 35.2, -87.03), place("Pulaski", "VA", 37.05, -80.78)] });
  assert.match(low.pin, /whole region/);
  assert.deepEqual(low.others?.label, "Same name elsewhere, none of them the pin");
  assert.equal(low.others?.places.length, 2, "every candidate, since none is the pin");
  assert.match(placeNotes({ confidence: "low", geo: pin("country"), candidates: [] }).pin, /whole country.*capital/);
  assert.equal(placeNotes({ confidence: "low", geo: pin("country"), candidates: [] }).others, undefined);
  assert.match(placeNotes({ confidence: "high", geo: { ...pin("city"), source: "override" }, candidates: [] }).pin, /override/);
  assert.match(placeNotes({ confidence: "none", candidates: [place("Springfield", "IL", 39.8, -89.64)] }).pin, /^Not placed/);
});

test("the Check section names what is near the card that intake's duplicates don't already list", () => {
  assert.equal(nearNotes(["20261130-aaaaaa", "q-0123456789"], ["20261130-aaaaaa"]), "Near it, within 50 km and 2 days and of any cause: q-0123456789 (in the queue).");
  assert.equal(nearNotes(["20261130-aaaaaa", "q-0123456789"], []), "Near it, within 50 km and 2 days and of any cause: 20261130-aaaaaa (published), q-0123456789 (in the queue).");
  assert.equal(nearNotes(["20261130-aaaaaa"], ["20261130-aaaaaa"]), undefined);
  assert.equal(nearNotes(undefined, []), undefined);
});

test("a medium pin chosen from places in several regions names the country, not the region", () => {
  // No region given: the geocoder takes the most populous Springfield in the whole country.
  const springfields = placeNotes({ confidence: "medium", geo: pin("city"), candidates: [place("Springfield", "MO", 37.2153, -93.2982), place("Springfield", "MA", 42.1015, -72.5898)] });
  assert.match(springfields.pin, /, the most populous of the places with that name in the country\.$/);
  assert.equal(springfields.others?.label, "Also with that name in the country");
});

test("an unread lead's O opens its Wayback copy; any other card's, its first article; never a non-http link", async () => {
  const { openTarget, unread } = await import("../web/leads.ts");
  const card = (over: object) => ({
    qid: "q-0000000001",
    created: "2026-12-04T00:00:00Z",
    articles: [{ url: "http://news.example/a-story", canonical: "http://news.example/a-story", title: "A story", via: "lead" as const, archive: { status: "Y" as const, url: "https://web.archive.org/web/20090101000000/http://news.example/a-story" } }],
    extraction: { is_power_outage: true, cause: "animal" as const, date_basis: "none" as const, place: {}, targets: [], fire: false, confidence: 0, evidence: [] },
    geocode: { confidence: "none" as const, candidates: [] },
    possible_duplicates: [],
    flags: ["lead_unread"],
    ...over,
  });
  assert.equal(unread(card({})), true);
  assert.equal(openTarget(card({})), "https://web.archive.org/web/20090101000000/http://news.example/a-story");
  assert.equal(openTarget(card({ flags: [] })), "http://news.example/a-story");
  assert.equal(openTarget(card({ articles: [{ url: "javascript:alert(1)", canonical: "http://x.example/", title: "x", via: "rss" }], flags: [] })), undefined);
  assert.equal(openTarget(undefined), undefined);
});
