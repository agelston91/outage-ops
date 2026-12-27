import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import sax from "sax";
import type { Incident } from "@oo/schema";
import { atomFeed, entryId, feedEntries, xmlText } from "./feed.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fixtureDir = here("../../tests/fixtures/data/incidents/");
const fixtures: Incident[] = readdirSync(fixtureDir, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(fixtureDir, f), "utf8")) as Incident);
const byId = (id: string) => fixtures.find((i) => i.id === id) as Incident;
const labels = { agents: { squirrel: "Squirrel", balloon: "Balloon" }, targets: {}, countries: { US: "United States", GB: "United Kingdom" } };
const base = byId("20140505-80ca37");
const made = (id: string, updated: string | undefined, over: Partial<Incident> = {}): Incident => {
  const { updated: _u, added: _a, ...rest } = base;
  return { ...rest, id, ...(updated ? { updated } : {}), ...over } as Incident;
};

type Node = { name: string; attrs: Record<string, string>; children: Node[]; text: string };
/** Parses with sax, strict and with namespaces; throws on the first error. */
function parse(xml: string): Node {
  const parser = sax.parser(true, { xmlns: true });
  const stack: Node[] = [];
  let root: Node | undefined;
  parser.onerror = (e) => {
    throw e;
  };
  parser.onopentag = (tag) => {
    const t = tag as sax.QualifiedTag;
    const node: Node = { name: t.local, attrs: Object.fromEntries(Object.entries(t.attributes).map(([k, v]) => [k, v.value])), children: [], text: "" };
    if (t.uri !== "http://www.w3.org/2005/Atom") throw new Error(`${t.name} is not in the Atom namespace`);
    stack.at(-1)?.children.push(node);
    if (!root) root = node;
    else if (stack.length === 0) throw new Error("a second root element");
    stack.push(node);
  };
  parser.ontext = (s) => {
    const top = stack.at(-1);
    if (top) top.text += s;
  };
  parser.onclosetag = () => void stack.pop();
  parser.write(xml).close();
  if (!root) throw new Error("no root element");
  return root;
}
const kids = (n: Node, name: string) => n.children.filter((c) => c.name === name);
const one = (n: Node, name: string) => {
  const found = kids(n, name);
  assert.equal(found.length, 1, `one <${name}> in <${n.name}>`);
  return found[0] as Node;
};
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** What sax lets through: characters outside XML 1.0's Char, entity references it doesn't define, repeated attributes. */
function checkString(xml: string) {
  for (const ch of xml) {
    const cp = ch.codePointAt(0) as number;
    const ok = cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
    assert.ok(ok, `U+${cp.toString(16).toUpperCase().padStart(4, "0")} is not an XML 1.0 character`);
  }
  for (const m of xml.matchAll(/&([^;\s]*);?/g)) assert.match(m[0], /^&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);$/, `entity ${m[0]}`);
  for (const tag of xml.matchAll(/<[A-Za-z][^>]*>/g)) {
    const names = [...tag[0].matchAll(/\s([A-Za-z:_][\w:.-]*)=/g)].map((m) => m[1]);
    assert.equal(new Set(names).size, names.length, `repeated attribute in ${tag[0]}`);
  }
}

test("feedEntries: newest updated first (a bare date is 00:00 UTC), ties by id; merged ones and those without updated left out; a limit", () => {
  const list = [
    made("b", "2026-12-03T10:00:00Z"),
    made("a", "2026-12-03T10:00:00Z"),
    made("day", "2026-12-03"),
    made("old", "2026-11-30T23:59:59Z"),
    made("merged", "2026-12-04T00:00:00Z", { status: "merged", merged_into: "a" }),
    made("cs1-0001", undefined),
    made("gone", "2026-12-02T12:00:00Z", { status: "retracted", retraction_reason: "Not an outage." }),
  ];
  assert.deepEqual(feedEntries(list).map((i) => i.id), ["a", "b", "day", "gone", "old"]);
  assert.deepEqual(feedEntries(list, 2).map((i) => i.id), ["a", "b"]);
});

test("xmlText: escapes & < > \" ' and drops what XML 1.0 can't hold", () => {
  assert.equal(xmlText(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;");
  assert.equal(xmlText("a\u0001b￾c￿d\u0000e\tf\ng\rh"), "abcde\tf\ng\rh");
  assert.equal(xmlText("x\uD800y\uDC00z😀"), "xyz😀");
});

test("the feed parses strictly, holds only what XML allows, and has Atom's required parts", () => {
  const cyrillic = "Белка оставила город без света ⚡🐿️";
  const long = `${"Squirrel ".repeat(30)}ends here`.slice(0, 273);
  assert.equal(long.length, 273);
  const entries = feedEntries([
    ...fixtures,
    made("20261201-aaaaaa", "2026-12-04T08:00:00Z", { title: 'A & "B"', title_en: "In \u0001English￾" }),
    made("20261201-bbbbbb", "2026-12-04T07:00:00Z", { title: cyrillic }),
    made("20261201-cccccc", "2026-12-04T06:00:00Z", { title: long }),
  ]);
  const xml = atomFeed(entries, { site: "https://a.example/", base: "/x/", labels });
  checkString(xml);
  assert.ok(xml.indexOf("<feed") >= 0 && xml.indexOf("<feed") < 512);
  const feed = parse(xml);
  assert.equal(feed.name, "feed");
  for (const name of ["id", "title", "updated", "author"]) one(feed, name);
  // The site's name (the owner, 27 December 2026; docs/DESIGN.md, open decision 1).
  assert.equal(one(feed, "title").text, "Glonzo Tracker: new and changed outages");
  assert.equal(one(one(feed, "author"), "name").text, "Glonzo Tracker");
  assert.match(one(feed, "updated").text, RFC3339);
  assert.equal(one(feed, "updated").text, "2026-12-04T08:00:00Z");
  assert.equal(kids(feed, "link").filter((l) => l.attrs.rel === "self").length, 1);
  const ids = new Set<string>();
  const links: string[] = [];
  for (const e of kids(feed, "entry")) {
    const id = one(e, "id").text;
    assert.ok(!ids.has(id), `duplicate id ${id}`);
    ids.add(id);
    one(e, "title");
    assert.match(one(e, "updated").text, RFC3339);
    for (const p of kids(e, "published")) assert.match(p.text, RFC3339);
    assert.equal(kids(e, "link").filter((l) => l.attrs.rel === "alternate").length, 1);
    links.push(...kids(e, "link").map((l) => l.attrs.href as string));
    assert.deepEqual(Object.keys(one(e, "summary").attrs), ["type"]);
    assert.equal(one(e, "summary").attrs.type, "text");
  }
  links.push(...kids(feed, "link").map((l) => l.attrs.href as string));
  for (const l of links) assert.match(l, /^https:\/\//, `absolute: ${l}`);
  const titles = kids(feed, "entry").map((e) => one(e, "title").text);
  assert.ok(titles.includes('A & "B"'));
  assert.ok(titles.includes("<script>alert(1)</script>"));
  assert.ok(titles.includes(cyrillic));
  assert.ok(titles.includes(long));
  assert.ok(!xml.includes("<script>") && xml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(xml.includes("In English (machine translation): In English"));
  // Nothing of the record but its facts.
  assert.ok(!/reviewed_by|onerror|51\.50853|Test fixture, not a real outage/.test(xml));
});

test("an entry: its links, category, published from added, and the incident page's facts as its summary", () => {
  const xml = atomFeed(feedEntries(fixtures), { site: "https://a.example/", base: "/x/", labels });
  const entry = kids(parse(xml), "entry").find((e) => one(e, "id").text === entryId("20140505-80ca37")) as Node;
  assert.equal(one(entry, "published").text, "2026-12-02T09:15:00Z");
  assert.equal(one(entry, "updated").text, "2026-12-02T09:15:00Z");
  assert.deepEqual(
    kids(entry, "link").map((l) => [l.attrs.rel, l.attrs.href]),
    [
      ["alternate", "https://a.example/x/incident/20140505-80ca37/"],
      ["related", "https://example.com/fixture/hostile-title"],
    ],
  );
  assert.deepEqual(one(entry, "category").attrs, { term: "other", label: "Other known causes" });
  assert.equal(
    one(entry, "summary").text,
    'Date: 5 May 2014. Place: London, ENG, United Kingdom. Cause: Other known causes: Balloon. Customers: Not checked. Duration: Not checked. Source: Example "News" & Co. In English (machine translation): <i onclick=alert(4)>A balloon</i> & the lines',
  );
  // A bare `updated` date becomes midnight UTC; no `added`, no published.
  const bare = kids(parse(xml), "entry").find((e) => one(e, "id").text === entryId("20161217-6f5017")) as Node;
  assert.equal(one(bare, "updated").text, "2026-12-01T00:00:00Z");
  assert.equal(kids(bare, "published").length, 0);
});

test("a retraction reads 'Retracted: <headline>' with its reason, and links no source", () => {
  const xml = atomFeed(feedEntries(fixtures), { site: "https://a.example/", base: "/", labels });
  const entry = kids(parse(xml), "entry").find((e) => one(e, "id").text === entryId("20180303-4c7235")) as Node;
  assert.equal(one(entry, "title").text, "Retracted: Squirrel blamed for TV blackout");
  assert.equal(one(entry, "summary").text, "Retracted 3 December 2026: Not a power outage: the story was about a TV blackout.");
  // Its page, retracted.json and the Data page drop its sources; so does the feed.
  assert.equal(kids(entry, "link").filter((l) => l.attrs.rel === "related").length, 0);
  assert.deepEqual(kids(entry, "link").map((l) => l.attrs.rel), ["alternate"]);
  assert.ok(!xml.includes("retracted-story"));
});

test("a correction brings the incident back to the top under its id, its published unchanged, and adds no entry", () => {
  const x = made("20261201-111111", "2026-12-01T10:00:00Z", { added: "2026-12-01T10:00:00Z" });
  const y = made("20261202-222222", "2026-12-02T10:00:00Z", { added: "2026-12-02T10:00:00Z" });
  const opts = { site: "https://a.example/", base: "/", labels };
  const before = kids(parse(atomFeed(feedEntries([x, y]), opts)), "entry");
  assert.deepEqual(before.map((e) => one(e, "id").text), [entryId(y.id), entryId(x.id)]);
  const fixed = { ...x, date: "2015-01-02", title: "Fixed", updated: "2026-12-03T09:00:00Z" };
  const after = kids(parse(atomFeed(feedEntries([fixed, y]), opts)), "entry");
  assert.equal(after.length, before.length);
  const top = after[0] as Node;
  assert.equal(one(top, "id").text, entryId(x.id));
  assert.equal(one(top, "title").text, "Fixed");
  assert.equal(one(top, "updated").text, "2026-12-03T09:00:00Z");
  assert.equal(one(top, "published").text, one(before[1] as Node, "published").text);
  assert.match(one(top, "summary").text, /^Date: 2 January 2015\./);
});

test("ids are pinned and never follow SITE_URL; links do; two builds write the same bytes; no site gives root-relative links", () => {
  assert.equal(entryId("cs1-0001"), "tag:agelston91.github.io,2026-12:incident/cs1-0001");
  const entries = feedEntries(fixtures);
  const a = atomFeed(entries, { site: "https://a.example/", base: "/x/", labels });
  const b = atomFeed(entries, { site: "https://b.example/", base: "/", labels });
  const ids = (xml: string) => [...xml.matchAll(/<id>([^<]*)<\/id>/g)].map((m) => m[1]);
  assert.deepEqual(ids(a), ids(b));
  assert.notEqual(a, b);
  assert.ok(a.includes('href="https://a.example/x/incident/') && b.includes('href="https://b.example/incident/'));
  assert.equal(atomFeed(feedEntries([...fixtures].reverse()), { site: "https://a.example/", base: "/x/", labels }), a);
  const local = atomFeed(entries, { base: "/oo-test/", labels });
  assert.ok(local.includes('<link rel="self" type="application/atom+xml" href="/oo-test/feed.xml"/>'));
});
