// Reads news stories for the backfill agents and prints what matters to stdout only. Nothing is
// saved; article text is never stored.
//
//   node spikes/backfill/fetch-article.mjs <url> [--full]      one story: headline, publisher, dates,
//                                                              then the relevant paragraphs (--full: all)
//   node spikes/backfill/fetch-article.mjs --meta <url> [<url>…] one line per link: status, best
//                                                              publication date, date in the link, headline
//
// Exit codes (single story): 0 read; 2 HTTP error; 3 bot check or rate limit (don't retry that site
// another way); 4 no readable text (a script-only page or a paywall).
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const MAX_BYTES = 3_000_000;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…", eacute: "é" };
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
const clean = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function meta(html, names) {
  for (const name of names) {
    const re = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${name}["'][^>]*>`, "i");
    const tag = html.match(re)?.[0];
    const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
    if (content) return clean(content);
  }
  return undefined;
}

function jsonLd(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const stack = [JSON.parse(m[1].trim())];
      while (stack.length) {
        const x = stack.pop();
        if (Array.isArray(x)) stack.push(...x);
        else if (x && typeof x === "object") {
          out.push(x);
          if (x["@graph"]) stack.push(x["@graph"]);
        }
      }
    } catch {
      /* not JSON */
    }
  }
  return out;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** A date written into the link itself (/2021/03/09/, /2024/jul/28/, 2021-03-09), if any. */
function urlDate(u) {
  const m = u.match(/\/(20[12]\d)[/-](0[1-9]|1[0-2])[/-]([0-3]\d)(?:[/-]|$)/) ?? u.match(/[/_-](20[12]\d)-(0[1-9]|1[0-2])-([0-3]\d)[/_-]/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const n = u.match(/\/(20[12]\d)\/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/([0-3]?\d)\//i);
  if (n) return `${n[1]}-${String(MONTHS[n[2].toLowerCase()]).padStart(2, "0")}-${n[3].padStart(2, "0")}`;
  return undefined;
}

async function load(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en;q=0.9" },
    });
    const buf = Buffer.from(await res.arrayBuffer()).subarray(0, MAX_BYTES);
    return { res, html: buf.toString("utf8") };
  } catch (error) {
    return { error: error.name === "AbortError" ? "timed out" : error.message };
  } finally {
    clearTimeout(timer);
  }
}

const isBotCheck = (html) =>
  /cf-chl|challenge-platform|Just a moment\.\.\.|captcha|px-captcha|datadome|Are you a robot|unusual traffic/i.test(html.slice(0, 20000)) && html.length < 60000;

function parse(html, url, finalUrl) {
  const ld = jsonLd(html);
  const art = ld.find((x) => /Article|Posting|Report/i.test(String(x["@type"] ?? "")) && (x.headline || x.articleBody || x.datePublished));
  const title =
    meta(html, ["og:title", "twitter:title"]) ?? (art?.headline ? clean(String(art.headline)) : undefined) ?? clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const h1 = clean(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? "");
  const publisher =
    meta(html, ["og:site_name", "application-name"]) ?? (typeof art?.publisher === "object" ? art.publisher?.name : undefined) ?? new URL(finalUrl || url).hostname;
  // Most specific first: a generic "date" meta or <time> tag is sometimes the page's render date.
  const published =
    meta(html, ["article:published_time"]) ??
    (art?.datePublished ? String(art.datePublished) : undefined) ??
    meta(html, ["datePublished", "parsely-pub-date", "sailthru.date", "pubdate", "publish-date", "article.published", "DC.date.issued", "dcterms.created", "date"]) ??
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i)?.[1];
  const modified = meta(html, ["article:modified_time", "dateModified"]) ?? (art?.dateModified ? String(art.dateModified) : undefined);
  let paragraphs = [];
  if (art?.articleBody && String(art.articleBody).length > 300) {
    paragraphs = String(art.articleBody)
      .split(/\n+/)
      .flatMap((p) => (p.length > 700 ? p.split(/(?<=[.!?”"])\s+(?=[A-Z“"])/) : [p]))
      .map((p) => clean(p))
      .filter(Boolean);
  }
  if (paragraphs.length === 0) {
    const body = html.replace(/<(script|style|noscript|svg|nav|footer|header|aside|form)[\s\S]*?<\/\1>/gi, " ");
    const scope = body.match(/<article[\s\S]*<\/article>/i)?.[0] ?? body;
    paragraphs = [...scope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => clean(m[1])).filter((p) => p.length >= 30);
    if (paragraphs.length < 3 && scope !== body) {
      paragraphs = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => clean(m[1])).filter((p) => p.length >= 30);
    }
  }
  const BOILER = /cookie|subscribe|sign up for|newsletter|all rights reserved|copyright ©|advertis|download our app|follow us|click here|javascript/i;
  paragraphs = paragraphs.filter((p) => !BOILER.test(p) || p.length > 300);
  const seen = new Set();
  paragraphs = paragraphs.filter((p) => (seen.has(p) ? false : (seen.add(p), true)));
  return { title: title || h1, h1, publisher, published, modified, paragraphs };
}

const args = process.argv.slice(2);
const urls = args.filter((a) => /^https?:\/\//i.test(a));
const archived = (u) => /(^|\.)web\.archive\.org$/i.test(new URL(u).hostname);

if (args.includes("--meta")) {
  if (urls.length === 0) {
    console.error("usage: node spikes/backfill/fetch-article.mjs --meta <url> [<url>…]");
    process.exit(1);
  }
  for (const url of urls) {
    if (archived(url)) {
      console.log(`SKIPPED | | | web.archive.org | ${url}`);
      continue;
    }
    const { res, html, error } = await load(url);
    const ud = urlDate(url) ?? "";
    if (error) console.log(`ERROR ${error} | | ${ud} | | ${url}`);
    else if (res.status >= 400) console.log(`${res.status === 403 || res.status === 429 || res.status === 401 ? "BLOCKED" : "HTTP"} ${res.status} | | ${ud} | | ${url}`);
    else if (isBotCheck(html)) console.log(`BOT_CHECK | | ${ud} | | ${url}`);
    else {
      const p = parse(html, url, res.url);
      console.log(`OK | ${p.published ?? "(no date)"} | ${ud || urlDate(res.url) || ""} | ${p.title} | ${url}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  process.exit(0);
}

const full = args.includes("--full");
const url = urls[0];
if (!url) {
  console.error("usage: node spikes/backfill/fetch-article.mjs <url> [--full] | --meta <url>…");
  process.exit(1);
}
if (archived(url)) {
  console.log("SKIPPED: web.archive.org answers 429 to this machine; use another outlet's story.");
  process.exit(3);
}
const { res, html, error } = await load(url);
console.log(`URL: ${url}`);
if (error) {
  console.log(`ERROR: ${error}`);
  process.exit(2);
}
if (res.url && res.url !== url) console.log(`FINAL_URL: ${res.url}`);
console.log(`STATUS: ${res.status}`);
if (res.status === 429 || res.status === 403 || res.status === 401) {
  console.log("BLOCKED: the site refused this request (rate limit or access check). Don't retry it another way; use another outlet.");
  process.exit(3);
}
if (res.status >= 400) {
  console.log("HTTP_ERROR: try another outlet's story.");
  process.exit(2);
}
if (isBotCheck(html)) {
  console.log("BOT_CHECK: the site answered with a bot check. Don't get round it; use another outlet.");
  process.exit(3);
}
const p = parse(html, url, res.url);
console.log(`TITLE: ${p.title || "(none)"}`);
if (p.h1 && p.h1 !== p.title) console.log(`H1: ${p.h1}`);
console.log(`PUBLISHER: ${p.publisher}`);
console.log(`PUBLISHED: ${p.published ?? "(not found)"}`);
if (p.modified) console.log(`MODIFIED: ${p.modified}`);
const ud = urlDate(res.url || url);
if (ud) console.log(`DATE_IN_LINK: ${ud}`);
const textChars = p.paragraphs.join(" ").length;
console.log(`TEXT_CHARS: ${textChars}`);
if (/subscribe to (continue|read)|subscriber[- ]only|already a subscriber|to continue reading/i.test(html) && textChars < 1500) {
  console.log("PAYWALL: the story looks paywalled; use what is shown, or another outlet. Don't get round it.");
}
if (textChars < 200) {
  console.log("NO_TEXT: no readable story text (script-only page or paywall). Try another outlet.");
  process.exit(4);
}
const KEY =
  /power|outage|electric|without|customer|restor|substation|transformer|line|squirrel|bird|osprey|eagle|hawk|owl|goose|crow|snake|raccoon|possum|opossum|rat|mouse|mice|cat|monkey|baboon|iguana|lizard|beaver|bear|otter|jellyfish|animal|critter|wildlife|nest|hospital|school|traffic|signal|airport|train|rail|water|fire|blaze|killed|died|minutes|hours|a\.m\.|p\.m\.|morning|afternoon|evening|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday|yesterday/i;
const limit = full ? 16_000 : 5_500;
let used = 0;
console.log("--- PARAGRAPHS (index: text) ---");
p.paragraphs.forEach((para, i) => {
  if (used >= limit) return;
  if (full || i < 3 || KEY.test(para)) {
    const line = !full && para.length > 900 ? `${para.slice(0, 900)}…` : para;
    console.log(`[${i}] ${line}`);
    used += line.length;
  }
});
if (used >= limit) console.log("(cut at the output limit)");
