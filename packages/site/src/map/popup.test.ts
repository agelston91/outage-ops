import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncidentProps } from "@oo/pipeline/build/types";
import { escapeHtml } from "./escape.ts";
import { clusterListHtml, formatDuration, popupHtml } from "./popup.ts";

const bangor: IncidentProps = {
  id: "cs1-0018",
  date: "2019-01-16",
  cause: "animal",
  agent: "squirrel",
  title: "Squirrel cuts power to 1,400 in downtown Bangor",
  place: "Bangor, ME, US",
  country: "US",
  region: "ME",
  customers: 1400,
  duration_min: 60,
  targets: [],
  fire: false,
  precision: "city",
};
const labels = {
  agents: { squirrel: "Squirrel", unidentified: "Unidentified animal" },
  targets: { traffic_signals: "Traffic signals", school: "School" },
};
const without = (p: IncidentProps, key: "customers" | "duration_min"): IncidentProps => {
  const { [key]: _dropped, ...rest } = p;
  return rest;
};

test("escapeHtml changes only <, >, & and quotes", () => {
  assert.equal(escapeHtml(`<a href="x" title='y'>&</a>`), "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  const intact = "ЗВИЧАЙНА БІЛКА 🐿️⚡ Ñandú, 東京 — 50%";
  assert.equal(escapeHtml(intact), intact);
});

test("a hostile title is shown as text, never as markup", () => {
  const html = popupHtml({ ...bangor, title: "<img src=x onerror=alert(1)>" });
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!html.includes("<img"));
  const place = popupHtml({ ...bangor, place: `"><script>alert(1)</script>` });
  assert.ok(!place.includes("<script") && place.includes("&lt;script&gt;"));
});

test("a Cyrillic and emoji title stays intact", () => {
  const title = "ЗВИЧАЙНА БІЛКА ЗАЛИШИЛА БЕЗ ЕЛЕКТРИКИ ЦІЛЕ МІСТО 🐿️⚡";
  assert.ok(popupHtml({ ...bangor, title }).includes(title));
});

test("customers: the number, 'Not reported' when null, no line when absent", () => {
  assert.match(popupHtml(bangor), /<dt>Customers<\/dt><dd>1,400<\/dd>/);
  assert.match(popupHtml({ ...bangor, customers: null }), /<dt>Customers<\/dt><dd>Not reported<\/dd>/);
  assert.ok(!popupHtml(without(bangor, "customers")).includes("Customers"));
});

test("duration: in words, 'Not reported' when null, no line when absent", () => {
  assert.match(popupHtml(bangor), /<dt>Duration<\/dt><dd>1 hour<\/dd>/);
  assert.match(popupHtml({ ...bangor, duration_min: null }), /<dt>Duration<\/dt><dd>Not reported<\/dd>/);
  assert.ok(!popupHtml(without(bangor, "duration_min")).includes("Duration"));
  assert.deepEqual(
    [0.4, 1, 45, 60, 90, 120, 629, 1440, 3000].map(formatDuration),
    ["under a minute", "1 minute", "45 minutes", "1 hour", "1 hour 30 minutes", "2 hours", "10 hours 29 minutes", "1 day", "2 days 2 hours"],
  );
});

test("cause and agent, and facilities, by their labels", () => {
  const html = popupHtml({ ...bangor, targets: ["traffic_signals", "school"] }, { labels });
  assert.match(html, /<dt>Cause<\/dt><dd>Animals: Squirrel<\/dd>/);
  assert.match(html, /<dt>Facilities<\/dt><dd>Traffic signals, School<\/dd>/);
  assert.ok(!popupHtml(bangor).includes("Facilities"), "no facilities line when none were hit");
  assert.match(popupHtml({ ...bangor, agent: "mountain_lion" }), /Animals: Mountain lion/, "an agent without a label reads from its key");
  const { agent: _agent, ...noAgent } = bangor;
  assert.match(popupHtml({ ...noAgent, cause: "unknown" }), /<dd>Cause not reported<\/dd>/);
});

test("title, date and place, and a link to the incident page under the site's base", () => {
  const html = popupHtml(bangor, { base: "/outage-ops/" });
  assert.match(html, /<h2[^>]*>Squirrel cuts power to 1,400 in downtown Bangor<\/h2>/);
  assert.match(html, /<time datetime="2019-01-16">16 January 2019<\/time>/);
  assert.ok(html.includes("Bangor, ME, US"));
  assert.ok(html.includes(`href="/outage-ops/incident/cs1-0018/"`));
  assert.ok(popupHtml(bangor).includes(`href="/incident/cs1-0018/"`));
});

test("outages sharing one spot list newest first, escaped, at most ten", () => {
  const items = Array.from({ length: 12 }, (_, k) => ({
    ...bangor,
    id: `cs1-00${String(k + 10)}`,
    date: `2019-01-${String(k + 10)}`,
    title: k === 11 ? "<b>Newest</b>" : `Outage ${k}`,
  }));
  const html = clusterListHtml(items, { base: "/" });
  assert.match(html, /<h2[^>]*>12 outages placed here<\/h2>/);
  assert.match(html, /<\/time>, Bangor, ME, US<\/li>/, "each with its own place");
  assert.ok(html.indexOf("&lt;b&gt;Newest&lt;/b&gt;") < html.indexOf("Outage 10"), "newest first");
  assert.ok(!html.includes("<b>"));
  assert.equal((html.match(/<li>/g) ?? []).length, 10);
  assert.match(html, /And 2 more in the list below the map/);
  assert.ok(html.includes(`href="/incident/cs1-0021/"`));
});

test("region and country precision say the location is approximate", () => {
  assert.ok(!/approximate/i.test(popupHtml(bangor)));
  assert.match(popupHtml({ ...bangor, precision: "region" }), /Approximate location/);
  assert.match(popupHtml({ ...bangor, precision: "country" }), /Approximate location/);
});
