/** "Outage Ops" is a placeholder until the name and domain are decided (docs/DESIGN.md, open decision 1). */
export const SITE_NAME = "Outage Ops";

export const DEFAULT_DESCRIPTION =
  "A map of power outages and what caused them, from squirrels and storms to cars and cyberattacks.";

/** The project's repository, for tips and contact (PUBLIC_REPO_URL; the deploy workflow sets it). */
export const REPO_URL = (import.meta.env.PUBLIC_REPO_URL || "").replace(/\/+$/, "") || undefined;
