// Links inside the site. On a GitHub Pages project site everything lives under /<repo>/, so never write "/x/" by hand.

/** The site's base path, always with a trailing slash ("/" or "/outage-ops/"). */
export function basePath(): string {
  const base = import.meta.env?.BASE_URL ?? "/";
  return base.endsWith("/") ? base : `${base}/`;
}

/** href("scoreboard/") → "/scoreboard/", or "/outage-ops/scoreboard/" on a project site. */
export function href(path = "", base = basePath()): string {
  return `${base}${path.replace(/^\/+/, "")}`;
}
