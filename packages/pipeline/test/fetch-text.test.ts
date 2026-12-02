import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_DEPTH, MAX_HTML_BYTES, fetchArticleText, nestingDepth } from "../src/intake/fetch-text.ts";
import type { HttpGet } from "../src/intake/types.ts";

const story = [
  "A squirrel climbed into equipment at the Elm Street substation on Tuesday morning and cut power to about 3,000 customers in Topeka.",
  "Evergy crews restored service to most homes within two hours, the utility said, and the last customers were back on by noon.",
  "The outage closed two schools for the morning and left traffic signals dark along Wanamaker Road while crews worked.",
].map((p) => `<p>${p}</p>`);
const page = (body: string, head = "") =>
  `<!doctype html><html><head><title>Squirrel cuts power</title>${head}</head><body><nav><a href="/">Home</a> <a href="/sports">Sports</a></nav>${body}<footer>Copyright Example News</footer></body></html>`;
const html = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, ...init });
const fixed = (res: Response | (() => Promise<Response>)): HttpGet => async () => (typeof res === "function" ? res() : res);

test("fetchArticleText returns the story's readable text, without the page's navigation or footer", async () => {
  const seen: { url?: string; init?: RequestInit } = {};
  const http: HttpGet = async (url, init) => {
    seen.url = url;
    seen.init = init;
    return html(page(`<article><h1>Squirrel cuts power</h1>${story.join("")}</article>`));
  };
  const text = await fetchArticleText("https://news.example/squirrel", http);
  assert.ok(text, "expected text");
  assert.match(text, /about 3,000 customers in Topeka/);
  assert.match(text, /traffic signals dark/);
  assert.doesNotMatch(text, /Sports|Copyright/);
  assert.equal(seen.url, "https://news.example/squirrel");
  assert.ok(seen.init?.signal instanceof AbortSignal, "the request carries a timeout signal");
});

test("fetchArticleText gives up when the page takes longer than its timeout", async () => {
  const hanging: HttpGet = (_url, init) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
  const started = Date.now();
  assert.equal(await fetchArticleText("https://slow.example/story", hanging, { timeoutMs: 50 }), undefined);
  assert.ok(Date.now() - started < 2_000);
});

test("fetchArticleText returns undefined for an error status or a failed request", async () => {
  for (const status of [403, 404, 451, 500]) {
    assert.equal(await fetchArticleText("https://news.example/x", fixed(html("<p>gone</p>", { status }))), undefined, `status ${status}`);
  }
  const failing: HttpGet = async () => {
    throw new Error("fetch failed (ECONNRESET)");
  };
  assert.equal(await fetchArticleText("https://news.example/x", failing), undefined);
});

test("fetchArticleText refuses a page over 2 MB, whether or not it says so in Content-Length", async () => {
  const big = page(`<article>${story.join("")}<p>${"x".repeat(MAX_HTML_BYTES)}</p></article>`);
  const declared = html("<p>small</p>", { headers: { "content-type": "text/html", "content-length": String(MAX_HTML_BYTES + 1) } });
  assert.equal(await fetchArticleText("https://news.example/x", fixed(declared)), undefined);
  assert.equal(await fetchArticleText("https://news.example/x", fixed(html(big))), undefined);
});

test("fetchArticleText skips anything that isn't an HTML page", async () => {
  const pdf = new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
  assert.equal(await fetchArticleText("https://utility.example/report.pdf", fixed(pdf)), undefined);
});

test("fetchArticleText treats a page marked as subscriber-only as a paywall", async () => {
  const marked = `<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":"False","hasPart":{"@type":"WebPageElement","isAccessibleForFree":false,"cssSelector":".paywalled"}}</script>`;
  const res = html(page(`<article>${story.join("")}</article>`, marked));
  assert.equal(await fetchArticleText("https://paper.example/story", fixed(res)), undefined);
});

test("fetchArticleText returns undefined when the page has almost no text, like a cookie wall", async () => {
  const wall = html(page(`<div><p>We value your privacy. Accept cookies to continue.</p><button>Accept</button></div>`));
  assert.equal(await fetchArticleText("https://news.example/x", fixed(wall)), undefined);
});

test("fetchArticleText decodes a page in the charset it declares", async () => {
  const latin1 = page(`<article>${story.join("")}<p>Le café du coin est resté ouvert à Trois-Rivières pendant toute la panne de courant.</p></article>`);
  const bytes = Uint8Array.from(latin1, (ch) => ch.charCodeAt(0));
  const res = new Response(bytes, { headers: { "content-type": "text/html; charset=ISO-8859-1" } });
  const text = await fetchArticleText("https://journal.example/panne", fixed(res));
  assert.match(text ?? "", /café du coin est resté ouvert à Trois-Rivières/);
});

test("a page nested thousands of elements deep is read as no text, quickly, rather than overflowing the parser", async () => {
  const deep = page(`${"<div>".repeat(5000)}<p>${story.join("")}</p>${"</div>".repeat(5000)}`);
  assert.ok(nestingDepth(deep) > MAX_DEPTH);
  const started = Date.now();
  assert.equal(await fetchArticleText("https://odd.example/deep", fixed(html(deep))), undefined);
  assert.ok(Date.now() - started < 2_000);
  const normal = page(`<article><h1>Squirrel cuts power</h1>${story.join("")}</article><img src="x.png"><br><script>var s = "<div><div><div>";</script>`);
  assert.ok(nestingDepth(normal) < 10, `depth ${nestingDepth(normal)}`);
});
