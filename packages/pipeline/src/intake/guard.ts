// T4.4b: intake fetches only from the public internet. A story's link is chosen by a reader (a tip) or a third party
// (GDELT, a feed), so a fetch must never reach the runner's or a reviewer's own network: loopback, private, link-local
// (cloud metadata), CGNAT, multicast or unspecified addresses. Each fetch resolves the host itself and connects to the
// very address it checked (Node's `lookup` hook, so there is no second lookup a rebinding DNS server could answer
// differently), follows redirects by hand, checking every hop the same way, and stops after MAX_HOPS.
import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";

/** Redirects followed at most. */
export const MAX_HOPS = 5;

/** A fetch refused because its host is, or resolves to, an address that isn't public. Never retried. */
export class BlockedAddress extends Error {
  override name = "BlockedAddress";
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network", unspecified
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // old site-local
  ["ff00::", 8], // multicast
  ["64:ff9b::", 96], // NAT64 can reach any IPv4 address
  ["64:ff9b:1::", 48], // local-use NAT64
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

/** Whether an IP address is on the public internet. An IPv4 address written as IPv6 (::ffff:a.b.c.d) is judged as IPv4. */
export function isPublicAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPublicAddress(mapped[1] as string);
  const family = isIP(ip);
  if (family === 0) return false;
  return !blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** How a host is resolved, and which addresses are allowed: the real ones by default; tests pass their own. */
export type GuardOptions = {
  resolve?: (host: string) => Promise<LookupAddress[]>;
  allowed?: (address: string) => boolean;
  /**
   * Whether to follow a redirect to this address; when not, the redirect itself is the answer, with `url` set to its
   * target (T5.6's leads stop before the Wayback Machine, which their scheduled checks never open).
   */
  follow?: (url: URL) => boolean;
};

/** Node's `lookup` hook: resolves the host and refuses it if any of its addresses isn't allowed. */
function guardedLookup(opts: Required<GuardOptions>): LookupFunction {
  return (hostname, options, callback) => {
    opts.resolve(hostname).then(
      (found) => {
        const family = typeof options === "object" ? options.family : options;
        const addresses = family === 4 || family === 6 ? found.filter((a) => a.family === family) : found;
        const bad = addresses.find((a) => !opts.allowed(a.address));
        if (addresses.length === 0) return callback(Object.assign(new Error(`${hostname}: no address`), { code: "ENOTFOUND" }), "", 4);
        if (bad) return callback(new BlockedAddress(`${hostname} resolves to ${bad.address}, which isn't a public address`), "", 4);
        if (typeof options === "object" && options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
        const first = addresses[0] as LookupAddress;
        callback(null, first.address, first.family);
      },
      (error: Error) => callback(error as NodeJS.ErrnoException, "", 4),
    );
  };
}

/** One request, without following redirects, as a fetch Response with its body decompressed. */
function requestOnce(url: URL, init: RequestInit, lookup: LookupFunction): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    headers["accept-encoding"] ??= "gzip, deflate, br";
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(url, { method: init.method ?? "GET", headers, lookup, ...(init.signal ? { signal: init.signal } : {}) }, (res) => {
      const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
      const decoder = encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip() : encoding === "deflate" ? zlib.createInflate() : encoding === "br" ? zlib.createBrotliDecompress() : undefined;
      const body: Readable = decoder ? res.pipe(decoder) : res;
      if (decoder) res.on("error", (e) => decoder.destroy(e));
      const out = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value]) out.append(key, v);
      }
      if (decoder) {
        out.delete("content-encoding");
        out.delete("content-length");
      }
      const status = res.statusCode ?? 502;
      const empty = status === 204 || status === 205 || status === 304 || (init.method ?? "GET") === "HEAD";
      resolve(new Response(empty ? null : (Readable.toWeb(body) as ReadableStream), { status: status < 200 || status > 599 ? 502 : status, statusText: res.statusMessage ?? "", headers: out }));
    });
    req.on("error", reject);
    req.end();
  });
}

/**
 * A fetch for pages chosen by others (makeHttp's `fetchImpl`): http and https only, every hop's host checked before
 * connecting, redirects followed by hand (a 303 becomes a GET), at most MAX_HOPS of them. A refused host throws
 * BlockedAddress.
 */
export function makeGuardedFetch(opts: GuardOptions = {}): (url: string, init?: RequestInit) => Promise<Response> {
  const settings: Required<GuardOptions> = {
    resolve: opts.resolve ?? ((host) => dnsLookup(host, { all: true, verbatim: true })),
    allowed: opts.allowed ?? isPublicAddress,
    follow: opts.follow ?? (() => true),
  };
  const lookup = guardedLookup(settings);
  return async (url, init = {}) => {
    let at = new URL(url);
    let request = init;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      if (at.protocol !== "http:" && at.protocol !== "https:") throw new BlockedAddress(`${at.protocol} links aren't fetched`);
      const host = at.hostname.replace(/^\[|\]$/g, "");
      // An address written in the link never goes through lookup: check it here.
      if (isIP(host) !== 0 && !settings.allowed(host)) throw new BlockedAddress(`${host} isn't a public address`);
      const res = await requestOnce(at, request, lookup);
      const location = res.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(res.status) || !location) {
        // Where the redirects ended, as fetch's own Response says (T5.6's leads read it).
        Object.defineProperty(res, "url", { value: at.href, enumerable: true });
        return res;
      }
      await res.body?.cancel();
      at = new URL(location, at);
      if (!settings.follow(at)) {
        const stopped = new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
        Object.defineProperty(stopped, "url", { value: at.href, enumerable: true });
        return stopped;
      }
      if (res.status === 303) request = { ...request, method: "GET" };
    }
    throw new Error(`${new URL(url).hostname}: more than ${MAX_HOPS} redirects`);
  };
}
