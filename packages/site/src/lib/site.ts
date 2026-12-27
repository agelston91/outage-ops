/**
 * The site's name, chosen by the owner on 27 December 2026 (docs/DESIGN.md, open decision 1). The domain is still the
 * GitHub Pages address; the repository and the package names keep "outage-ops".
 */
export const SITE_NAME = "Glonzo Tracker";

export const DEFAULT_DESCRIPTION =
  "A map of power outages and what caused them, from squirrels and storms to cars and cyberattacks.";

/** The project's repository, for tips and contact. The deploy workflow sets PUBLIC_REPO_URL to the repository it runs in. */
export const REPO_URL = (import.meta.env?.PUBLIC_REPO_URL || "https://github.com/agelston91/outage-ops").replace(/\/+$/, "");
