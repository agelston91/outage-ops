// T4.4b: intake fetches only from the public internet, redirects included.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { fetchArticleText } from "../src/intake/fetch-text.ts";
import { BlockedAddress, MAX_HOPS, isPublicAddress, makeGuardedFetch } from "../src/intake/guard.ts";
import { makeHttp } from "../src/intake/http.ts";

test("isPublicAddress refuses loopback, private, link-local, CGNAT, multicast and unspecified addresses, IPv4 written as IPv6 too", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "fec0::1", "64:ff9b:1::a00:1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "[::1]", "not an ip"]) {
    assert.equal(isPublicAddress(a), false, a);
  }
  for (const a of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) assert.equal(isPublicAddress(a), true, a);
});

const story = `<html><body><article><h1>Squirrel cuts power</h1>${"<p>A squirrel got into a substation and thousands of customers lost power for an hour on Tuesday.</p>".repeat(6)}</article></body></html>`;

/** A local server whose paths answer as `routes` says; it stands in for public sites when the test allows its address. */
async function server(routes: Record<string, (port: number) => { status: number; headers?: Record<string, string>; body?: string | Buffer }>) {
  const srv = createServer((req, res) => {
    const port = (srv.address() as AddressInfo).port;
    const route = routes[req.url ?? ""]?.(port) ?? { status: 404 };
    res.writeHead(route.status, route.headers ?? {});
    res.end(route.body ?? "");
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return { port: (srv.address() as AddressInfo).port, close: () => new Promise<void>((resolve) => srv.close(() => resolve())) };
}
/** Names as a hostile DNS server would answer them. */
const names: Record<string, string> = { "public.test": "127.0.0.1", "127.0.0.1.nip.io": "127.0.0.1", "internal.test": "10.0.0.1" };
const resolve = async (host: string) => {
  const address = names[host];
  if (!address) throw Object.assign(new Error(`${host}: not found`), { code: "ENOTFOUND" });
  return [{ address, family: 4 }];
};

test("a page on a public address reads, gzipped and through a redirect; a link to loopback, or a name that resolves there, is refused", async () => {
  const site = await server({
    "/story": () => ({ status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" }, body: gzipSync(story) }),
    "/moved": (port) => ({ status: 301, headers: { location: `http://public.test:${port}/story` } }),
  });
  try {
    // For this test only, the local server counts as public, and only when reached as public.test.
    const asPublic = makeGuardedFetch({ resolve, allowed: (a) => a === "127.0.0.1" });
    const res = await asPublic(`http://public.test:${site.port}/moved`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Squirrel cuts power/);

    // The real rules: loopback is never fetched, written as an address or behind a name.
    const guarded = makeGuardedFetch({ resolve });
    await assert.rejects(guarded(`http://127.0.0.1:${site.port}/story`), BlockedAddress);
    await assert.rejects(guarded(`http://127.0.0.1.nip.io:${site.port}/story`), BlockedAddress);
    await assert.rejects(guarded("file:///etc/passwd"), BlockedAddress);
  } finally {
    await site.close();
  }
});

test("each redirect hop is checked: to a metadata address, to a name on a private network, and past five hops", async () => {
  const site = await server({
    "/to-metadata": () => ({ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }),
    "/to-internal": () => ({ status: 307, headers: { location: "http://internal.test/admin" } }),
    "/to-ten": () => ({ status: 302, headers: { location: "http://10.0.0.1/" } }),
    "/loop": (port) => ({ status: 302, headers: { location: `http://public.test:${port}/loop` } }),
  });
  try {
    const asPublic = makeGuardedFetch({ resolve, allowed: (a) => a === "127.0.0.1" || isPublicAddress(a) });
    await assert.rejects(asPublic(`http://public.test:${site.port}/to-metadata`), BlockedAddress);
    await assert.rejects(asPublic(`http://public.test:${site.port}/to-internal`), BlockedAddress);
    await assert.rejects(asPublic(`http://public.test:${site.port}/to-ten`), BlockedAddress);
    await assert.rejects(asPublic(`http://public.test:${site.port}/loop`), new RegExp(`more than ${MAX_HOPS} redirects`));
  } finally {
    await site.close();
  }
});

test("fetchArticleText reads a refused link as no text, at once: a refused address is never retried", async () => {
  const site = await server({ "/story": () => ({ status: 200, headers: { "content-type": "text/html" }, body: story }) });
  try {
    let waited = 0;
    const http = makeHttp({ userAgent: "OutageOps/test", retries: 3, sleep: async (ms) => void (waited += ms), fetchImpl: makeGuardedFetch({ resolve }) });
    assert.equal(await fetchArticleText(`http://127.0.0.1.nip.io:${site.port}/story`, http), undefined);
    assert.equal(waited, 0);
  } finally {
    await site.close();
  }
});
