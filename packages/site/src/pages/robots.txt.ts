// /robots.txt. Built rather than kept in public/ because the sitemap's address depends on SITE_URL.
import type { APIRoute } from "astro";
import { href } from "../lib/url.ts";

export const GET: APIRoute = ({ site }) => {
  const lines = ["User-agent: *", "Allow: /"];
  if (site) lines.push(`Sitemap: ${new URL(href("sitemap-index.xml"), site).href}`);
  return new Response(`${lines.join("\n")}\n`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
