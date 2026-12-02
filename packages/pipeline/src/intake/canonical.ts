// The link used to recognise an article again, however it was found.

const TRACKING = /^(utm_.+|fbclid|gclid|ocid)$/i;
const GOOGLE = /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/i;

function parse(raw: string): URL {
  const fail = () => new Error(`not an http(s) link: "${raw}"`);
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw fail();
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw fail();
  return url;
}

/** The target of a Google redirect (google.com/url?…&url=<target>, as Google Alerts links are), as written; anything else unchanged. */
export function unwrapRedirect(raw: string): string {
  try {
    const url = new URL(raw.trim());
    if (GOOGLE.test(url.hostname) && url.pathname === "/url") {
      const target = url.searchParams.get("url") ?? url.searchParams.get("q");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
  } catch {
    // not a link: canonicalUrl says so
  }
  return raw.trim();
}

const isTracking = (pair: string) => {
  const key = pair.split("=", 1)[0] ?? "";
  try {
    return TRACKING.test(decodeURIComponent(key.replace(/\+/g, " ")));
  } catch {
    return TRACKING.test(key);
  }
};

/**
 * Unwraps a Google redirect, lower-cases scheme and host (URL does), and drops the fragment, utm_*, fbclid, gclid,
 * ocid and a trailing slash. Every other query pair is kept byte for byte, so a link gets the same canonical with
 * or without tracking parameters (URLSearchParams would re-encode the rest: "/" as %2F, "?amp" as "?amp=").
 */
export function canonicalUrl(raw: string): string {
  const url = parse(unwrapRedirect(raw));
  const query = url.search
    .slice(1)
    .split("&")
    .filter((pair) => pair !== "" && !isTracking(pair))
    .join("&");
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}${query ? `?${query}` : ""}`;
}

/** The host name of a link, lower-cased and without "www.". */
export const domainOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/**
 * A link as the URL standard writes it: line breaks and tabs dropped, other control characters and spaces
 * percent-encoded. Safe to print, in a terminal or in a GitHub Actions log, where a line starting "::" is a command.
 * Throws on anything that isn't a URL.
 */
export const cleanLink = (raw: string) => new URL(raw.trim()).href;
