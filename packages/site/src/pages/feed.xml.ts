// /feed.xml (T5.1): the latest 100 new or changed outages, as Atom. Links are absolute when SITE_URL is set.
import type { APIRoute } from "astro";
import { allIncidents, referenceLabels } from "../lib/data.ts";
import { atomFeed, feedEntries } from "../lib/feed.ts";
import { basePath } from "../lib/url.ts";

export const GET: APIRoute = ({ site }) => {
  const xml = atomFeed(feedEntries(allIncidents()), { ...(site ? { site: site.href } : {}), base: basePath(), labels: referenceLabels() });
  return new Response(xml, { headers: { "Content-Type": "application/atom+xml; charset=utf-8" } });
};
