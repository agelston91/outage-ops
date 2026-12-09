// The desk's browser-test data: made-up queue items and incidents (test fixtures, not real outages), built in code so
// every qid matches its first link as intake makes them. serve.mjs writes them to .e2e/data before each run.
import { qidFor } from "../../pipeline/src/intake/queue.ts";

const SPRINGFIELD = { lat: 39.80172, lon: -89.64371 };
const SHELBYVILLE = { lat: 39.40643, lon: -88.79007 };
const OGDENVILLE = { lat: 40.1164, lon: -88.2434 };
const EXTRACTORS = [{ model: "claude-sonnet-5-5", effort: "low", prompt: "extract-v1", prompt_sha256: "0".repeat(64) }];

function item({ n, title, cause = "animal", agent = "squirrel", city, at, date = "2026-12-01", created, customers = 2000 }) {
  const canonical = `https://news${n}.example/story-${n}`;
  return {
    qid: qidFor(canonical),
    created,
    articles: [{ url: canonical, canonical, title, publisher: `news${n}.example`, published: `${date}T12:00:00Z`, via: "gdelt" }],
    extractors: EXTRACTORS,
    extraction: {
      is_power_outage: true,
      cause,
      agent,
      date,
      date_basis: "text",
      place: { city, region: "IL", country: "US" },
      customers,
      duration_min: null,
      targets: [],
      fire: false,
      confidence: 0.9,
      evidence: ["a short quote for the reviewer"],
    },
    geocode: { confidence: "high", geo: { ...at, precision: "city", source: "geonames" }, candidates: [] },
    possible_duplicates: [],
    flags: [],
  };
}

/** A card read by extract-v2 from Spanish stories: every headline and the quote with its English. */
function inSpanish() {
  const base = item({ n: 16, title: "Prueba: ardilla deja sin luz a Ogdenville", city: "Ogdenville", at: OGDENVILLE, created: "2026-12-01T19:00:00Z" });
  const second = "https://news17.example/story-17";
  const quote = "una ardilla dañó el transformador";
  return {
    ...base,
    articles: [
      { ...base.articles[0], title_en: "Test: squirrel leaves Ogdenville without power" },
      { url: second, canonical: second, title: "Prueba: otra ardilla en Ogdenville", title_en: "Test: another squirrel in Ogdenville", publisher: "news17.example", published: "2026-12-01T13:00:00Z", via: "gdelt" },
    ],
    extraction: { ...base.extraction, evidence: [quote], evidence_en: { [quote]: "a squirrel damaged the transformer" } },
  };
}

/** One queue item per test, so the tests don't depend on each other's decisions. */
export const ITEMS = {
  approve: item({ n: 1, title: "Test fixture: squirrel cuts power in Springfield", city: "Springfield", at: SPRINGFIELD, created: "2026-12-02T09:00:00Z" }),
  reject: item({ n: 2, title: "Test fixture: crow nest sparks outage in Shelbyville", agent: "bird", city: "Shelbyville", at: SHELBYVILLE, created: "2026-12-02T08:00:00Z" }),
  bulk1: item({ n: 3, title: "Test fixture: storm cuts power in Ogdenville", cause: "weather", agent: "wind", city: "Ogdenville", at: OGDENVILLE, created: "2026-12-02T07:00:00Z" }),
  bulk2: item({ n: 4, title: "Test fixture: more Ogdenville homes without power", cause: "weather", agent: "wind", city: "Ogdenville", at: OGDENVILLE, created: "2026-12-02T06:00:00Z" }),
  // Placed in the wrong town: the story is about North Haverbrook, the geocoder put it in Springfield.
  wrongTown: item({ n: 5, title: "Test fixture: storm leaves North Haverbrook dark", cause: "weather", agent: "wind", city: "Springfield", at: SPRINGFIELD, created: "2026-12-02T05:00:00Z" }),
  // Left undecided: the keys test opens and closes the form and the merge list on it.
  spare: item({ n: 7, title: "Test fixture: spare card for the keys test", agent: "raccoon", city: "Springfield", at: SPRINGFIELD, created: "2026-12-02T10:00:00Z" }),
  duplicate: item({ n: 6, title: "Test fixture: squirrel outage hits Springfield again", city: "Springfield", at: { lat: 39.81, lon: -89.65 }, created: "2026-12-02T04:00:00Z", customers: 3500 }),
  // Near the Shelbyville incident: M then R then 1 rejects the first, R then M then 1 merges the second.
  mergeThenReject: item({ n: 8, title: "Test fixture: owl blamed for Shelbyville outage", agent: "bird", city: "Shelbyville", at: SHELBYVILLE, created: "2026-12-02T03:00:00Z" }),
  rejectThenMerge: item({ n: 9, title: "Test fixture: hawk blamed for Shelbyville outage", agent: "bird", city: "Shelbyville", at: SHELBYVILLE, created: "2026-12-02T02:00:00Z" }),
  // The town misspelled, the pin right: fixed by typing, the pin kept.
  misspelled: item({ n: 10, title: "Test fixture: squirrel outage in Springfeld", city: "Springfeld", at: SPRINGFIELD, created: "2026-12-02T01:00:00Z" }),
  // Left undecided: the test of keys pressed as a card appears switches to it.
  spare2: item({ n: 11, title: "Test fixture: second spare card", agent: "raccoon", city: "Springfield", at: SPRINGFIELD, created: "2026-12-02T00:30:00Z" }),
  // Left undecided. The story is Windsor, Ontario, but the pin is in Illinois: it can't be kept across the border.
  border: item({ n: 12, title: "Test fixture: squirrel outage in Windsr", city: "Windsr", at: SPRINGFIELD, created: "2026-12-01T23:00:00Z" }),
  // Left undecided: the pin nudged by an arrow key, then the region changed.
  nudged: item({ n: 13, title: "Test fixture: squirrel outage in Springfield, the pin nudged", city: "Springfield", at: SPRINGFIELD, created: "2026-12-01T22:00:00Z" }),
  // Left undecided: approve clicked and refused, then a quick click elsewhere.
  clicked: item({ n: 14, title: "Test fixture: squirrel outage in Sprngfield, approved by click", city: "Sprngfield", at: SPRINGFIELD, created: "2026-12-01T21:00:00Z" }),
  // The place fixed and a point typed 600 m from the pin: a typed point is never a slip.
  typedNear: item({ n: 15, title: "Test fixture: squirrel outage just north of Springfield", city: "Springfield", at: SPRINGFIELD, created: "2026-12-01T20:00:00Z" }),
  // T4.1b: a card in another language, its headlines and quote with their English, near an incident with its own.
  spanish: inSpanish(),
};

const springfieldIncident = (id, over) => ({
  id,
  status: "published",
  date: "2026-11-30",
  date_precision: "day",
  title: "Test fixture: squirrel outage in Springfield",
  cause: "animal",
  agent: "squirrel",
  place: { city: "Springfield", region: "IL", country: "US" },
  geo: { ...SPRINGFIELD, precision: "city", source: "geonames" },
  customers: 1200,
  targets: [],
  fire: false,
  ...over,
});

/** A published incident the duplicate merges into, and an archive row beside it, which can't take a merge. */
export const INCIDENTS = [
  springfieldIncident("20261130-c00003", {
    title: "Prueba: ardilla en Ogdenville",
    title_en: "Test: squirrel in Ogdenville",
    place: { city: "Ogdenville", region: "IL", country: "US" },
    geo: { ...OGDENVILLE, precision: "city", source: "geonames" },
    sources: [{ url: "https://old.example/ogdenville", title: "Prueba: ardilla en Ogdenville" }],
    origin: "intake",
    reviewed_by: "Ann",
    added: "2026-11-30T12:00:00Z",
    updated: "2026-11-30T12:00:00Z",
  }),
  springfieldIncident("20261130-a00001", {
    sources: [
      {
        url: "https://old.example/springfield",
        title: "Test fixture: squirrel outage in Springfield",
        archive: { status: "Y", url: "https://web.archive.org/web/20261130000000/https://old.example/springfield", checked: "2026-11-30T12:00:00Z" },
      },
    ],
    origin: "intake",
    reviewed_by: "Ann",
    added: "2026-11-30T12:00:00Z",
    updated: "2026-11-30T12:00:00Z",
  }),
  // T4.4: one to correct and one to retract with P, eleven days before the cards, so no merge list shows them.
  ...["d00004:correct", "e00005:retract"].map((pair) => {
    const [hash, verb] = pair.split(":");
    return springfieldIncident(`20261120-${hash}`, {
      date: "2026-11-20",
      title: `Test fixture: published outage to ${verb} in Springfield`,
      sources: [{ url: `https://old.example/${verb}`, title: `Test fixture: published outage to ${verb} in Springfield` }],
      origin: "intake",
      reviewed_by: "Ann",
      added: "2026-11-20T12:00:00Z",
      updated: "2026-11-20T12:00:00Z",
    });
  }),
  springfieldIncident("cs1-0999", { sources: [{ url: "https://cs1.example/springfield", title: "Test fixture: archive row in Springfield" }], origin: "cs1", cs1_row: 1000 }),
  springfieldIncident("20261130-b00002", {
    title: "Test fixture: bird outage in Shelbyville",
    agent: "bird",
    place: { city: "Shelbyville", region: "IL", country: "US" },
    geo: { ...SHELBYVILLE, precision: "city", source: "geonames" },
    customers: 800,
    sources: [{ url: "https://old.example/shelbyville", title: "Test fixture: bird outage in Shelbyville" }],
    origin: "intake",
    reviewed_by: "Ann",
    added: "2026-11-30T12:00:00Z",
    updated: "2026-11-30T12:00:00Z",
  }),
];

/** An archive-only lead's stub, as the desk's L writes it (T5.6): the Eaton row's fields, unchecked, and its copy. */
export const LEAD_STUB = (() => {
  const url = "http://www.leads-test.example/news/2009/03/power-cut-blamed-on-an-animal";
  return {
    qid: qidFor(url),
    created: "2026-12-04T15:00:00Z",
    articles: [
      {
        url,
        canonical: url,
        title: "Power cut blamed on an animal",
        publisher: "leads-test.example",
        via: "lead",
        archive: { status: "Y", url: `https://web.archive.org/web/20090320000000/${url}`, checked: "2026-12-04T15:00:00Z" },
      },
    ],
    extraction: { is_power_outage: true, cause: "animal", agent: "raccoon", date: "2009-03-14", date_basis: "none", place: { city: "Springfield", region: "IL", country: "US" }, targets: [], fire: false, confidence: 0, evidence: [] },
    geocode: { confidence: "high", geo: { ...SPRINGFIELD, precision: "city", source: "geonames" }, candidates: [] },
    possible_duplicates: [],
    flags: ["lead:eaton", "lead_archive_only", "lead_unread", "title_from_link"],
  };
})();

/**
 * T5.4: a DOE report and the published incident it may be, in Maine, far from every card, so no other test's merge
 * list or search meets them. V opens them at the desk and Y links them.
 */
export const DOE = {
  incident: springfieldIncident("20261110-f00006", {
    date: "2026-11-10",
    title: "Test fixture: squirrel outage in Bangor",
    place: { city: "Bangor", region: "ME", country: "US" },
    geo: { lat: 44.80118, lon: -68.77781, precision: "city", source: "geonames" },
    sources: [{ url: "https://old.example/bangor", title: "Test fixture: squirrel outage in Bangor" }],
    origin: "intake",
    reviewed_by: "Ann",
    added: "2026-11-10T12:00:00Z",
    updated: "2026-11-10T12:00:00Z",
  }),
  event: {
    id: "oe417-20261110-0a0a0a",
    year: 2026,
    began: "2026-11-10",
    began_time: "08:50",
    area: "Maine: Penobscot County;",
    states: ["ME"],
    event_type: "Transmission Interruption",
    cause: "equipment",
    outage: true,
    demand_mw: null,
    customers: 52000,
  },
  /** A second report that day, so a held Y meets another card. */
  second: {
    id: "oe417-20261110-0b0b0b",
    year: 2026,
    began: "2026-11-10",
    began_time: "09:40",
    area: "Maine: Penobscot County;",
    states: ["ME"],
    event_type: "Transmission Interruption",
    cause: "equipment",
    outage: true,
    demand_mw: 40,
    customers: 51000,
  },
};
