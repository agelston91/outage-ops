import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Incident } from "@oo/schema";
import { incidentView, inWords, sourceView } from "./incident.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (rel: string) => JSON.parse(readFileSync(here(`../../../../data/incidents/${rel}`), "utf8")) as Incident;
const reference = (name: string) => JSON.parse(readFileSync(here(`../../../../data/reference/${name}.json`), "utf8"));
const pick = (defs: Record<string, { label?: string; name?: string }>) =>
  Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, v.label ?? v.name ?? k]));
const labels = { agents: pick(reference("agents")), targets: pick(reference("targets")), countries: pick(reference("countries")) };

test("customers and duration in words: the number, 'Not reported' for null, 'Not checked' when absent", () => {
  assert.equal(inWords(1400, String), "1400");
  assert.equal(inWords(null, String), "Not reported");
  assert.equal(inWords(undefined, String), "Not checked");
  const bangor = incidentView(read("2019/01/cs1-0018.json"), labels);
  assert.equal(bangor.customersText, "1,400 customers");
  assert.equal(bangor.durationText, "1 hour");
  const norfolk = incidentView(read("2019/01/cs1-0017.json"), labels);
  assert.equal(norfolk.customersText, "Not reported");
  const knoxville = incidentView(read("2018/05/cs1-0166.json"), labels);
  assert.equal(knoxville.customersText, "Not checked");
  assert.equal(knoxville.durationText, "Not checked");
});

test("an archive row reads as a page: date, place with its precision, cause and agent, notes, the CS1 row", () => {
  const view = incidentView(read("2019/01/cs1-0018.json"), labels, "/oo/");
  assert.equal(view.title, "Squirrel cuts power to 1,400 in downtown Bangor");
  assert.equal(view.dateText, "16 January 2019");
  assert.equal(view.placeText, "Bangor, Maine, United States");
  assert.equal(view.precisionText, "Placed at the town, coordinates from GeoNames");
  assert.equal(view.causeText, "Animals: Squirrel");
  assert.equal(view.notes, "transformer explosion");
  assert.equal(view.cs1Row, 18);
  assert.equal(view.mapHref, "/oo/?focus=cs1-0018");
  assert.equal(view.description, "Power outage on 16 January 2019 in Bangor, Maine, United States. Cause: Animals: Squirrel.");
});

test("sources: Wayback status in words, a link to the snapshot only when saved, and a headline without a link", () => {
  const saved = sourceView({ url: "https://example.com/a", archive: { status: "Y" } });
  assert.deepEqual(saved.wayback, { label: "Saved", href: "https://web.archive.org/web/https://example.com/a" });
  assert.equal(saved.text, "example.com");
  assert.deepEqual(sourceView({ url: "https://example.com/a", archive: { status: "B" } }).wayback, { label: "Site blocks archiving" });
  assert.deepEqual(sourceView({ url: "https://example.com/a", archive: { status: "E" } }).wayback, { label: "Excluded" });
  assert.deepEqual(sourceView({ url: "https://example.com/a", archive: { status: "N" } }).wayback, { label: "Not yet saved" });
  assert.deepEqual(sourceView({ url: "https://example.com/a" }).wayback, { label: "Not checked" });
  const headlineOnly = incidentView(read("2014/09/cs1-1786.json"), labels).sources[0];
  assert.ok(headlineOnly && headlineOnly.href === undefined && headlineOnly.text.length > 0);
});

test("a confirmed cyberattack shows its official sources with their snapshots", () => {
  const view = incidentView(read("2016/12/20161217-6f5017.json"), labels);
  assert.equal(view.causeText, "Confirmed cyberattacks: Malware");
  assert.equal(view.dateText, "17 December 2016");
  assert.equal(view.placeText, "Kyiv, Ukraine");
  assert.equal(view.durationText, "1 hour");
  assert.equal(view.customersText, "Not reported");
  const eset = view.sources[0];
  assert.equal(eset?.text, "Industroyer: Biggest threat to industrial control systems since Stuxnet");
  assert.equal(eset?.publisher, "ESET");
  assert.equal(eset?.published, "12 June 2017");
  assert.match(eset?.wayback.href ?? "", /^https:\/\/web\.archive\.org\/web\/\d{14}\//);
});
