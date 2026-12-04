/** "Outage Ops" is a placeholder until the name and domain are decided (docs/DESIGN.md, open decision 1). */
export const SITE_NAME = "Outage Ops";

export const DEFAULT_DESCRIPTION =
  "A map of power outages and what caused them, from squirrels and storms to cars and cyberattacks.";

/** The project's repository, for tips and contact. The deploy workflow sets PUBLIC_REPO_URL to the repository it runs in. */
export const REPO_URL = (import.meta.env?.PUBLIC_REPO_URL || "https://github.com/agelston91/outage-ops").replace(/\/+$/, "");
