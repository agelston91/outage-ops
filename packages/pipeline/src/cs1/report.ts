import type { Reference } from "@oo/schema";
import type { DuplicateGroup, SharedGroup } from "./dedupe.ts";
import type { MigrationSummary, Placed } from "./migrate.ts";

export type ReportInput = {
  summary: MigrationSummary;
  placed: Placed[];
  merges: DuplicateGroup[];
  sharedLinks: SharedGroup[];
  repeats: SharedGroup[];
  ref: Reference;
  gazetteerVersion?: string;
};

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const where = (p: Placed) => [p.incident.place.city, p.incident.place.region, p.incident.place.country].filter(Boolean).join(", ");
const pct = (n: number, of: number) => (of === 0 ? "0%" : `${((100 * n) / of).toFixed(1)}%`);
const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
/** A field's value as the report shows it: absent and null kept apart, lists joined. */
const shown = (v: unknown): string => {
  if (v === undefined) return "(none)";
  if (v === null) return "null";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "(none)";
  return String(v);
};

function countTable(title: string, counts: Map<string, number>, sortByCount = true): string[] {
  const rows = [...counts].sort((a, b) => (sortByCount ? b[1] - a[1] : 0) || a[0].localeCompare(b[0]));
  return [`### ${title}`, "", "| | Incidents |", "| --- | ---: |", ...rows.map(([k, n]) => `| ${cell(k)} | ${n} |`), ""];
}

/** The migration report: deterministic, so a re-run only changes it when the data changes. */
export function renderReport(input: ReportInput): string {
  const { summary: s, placed, merges, ref } = input;
  const published = placed.filter((p) => p.incident.status === "published");
  const byId = new Map(placed.map((p) => [p.incident.id, p.incident]));
  /** A group whose kept row a line retracted or merged: its duplicates went with it. */
  const keptNote = (keep: string) => {
    const k = byId.get(keep);
    if (k?.status === "retracted") return " (that row retracted, and its duplicates with it)";
    if (k?.status === "merged") return ` (that row merged into ${k.merged_into}, and its duplicates with it)`;
    return "";
  };
  const out: string[] = [
    "# CS1 archive migration report",
    "",
    "Written by `npm run migrate:cs1` from `data/raw/cs1/CyberSquirrel-map_data.csv`, with coordinates from GeoNames" +
      (input.gazetteerVersion ? ` (cities500.zip sha256 \`${input.gazetteerVersion}\`)` : "") +
      " and the reviewed lines in `data/overrides/geocode.csv` and `data/overrides/corrections.csv`. Don't edit it by hand: fix the cause and re-run.",
    "",
    "## Summary",
    "",
    "| | |",
    "| --- | ---: |",
    `| Archive rows | ${s.rows} |`,
    `| Published incidents | ${s.published} |`,
    `| Merged into another row | ${s.merged} |`,
    // Retracted rows (T4.4): a line's, or a duplicate's whose row was retracted. Shown once there are any.
    ...(s.retracted ? [`| Retracted | ${s.retracted} |`] : []),
    `| Placed at a city | ${s.byPrecision.city} (${pct(s.byPrecision.city, s.published)} of published) |`,
    `| Placed at a region only | ${s.byPrecision.region} |`,
    `| Placed at a country only | ${s.byPrecision.country} |`,
    `| Not placed | ${s.unplaced} |`,
    `| Placed by a line in data/overrides/geocode.csv | ${published.filter((p) => p.incident.geo?.source === "override").length} |`,
    `| Corrected from their sources (data/overrides/corrections.csv) | ${placed.filter((p) => p.corrected.length > 0).length} |`,
    `| Archive problems noted | ${s.issues} |`,
    "",
    "## Duplicates",
    "",
    "### Merged automatically (same link, date, animal and city)",
    "",
    ...(merges.length ? merges.map((g) => `- ${g.merge.join(", ")} → ${g.keep}${keptNote(g.keep)}`) : ["None."]),
    "",
    `### Links cited by more than one row (${input.sharedLinks.length}), for a person to check`,
    "",
    ...input.sharedLinks.map((g) => `- ${g.ids.join(", ")}: ${g.label}`),
    "",
    `### Same date, city and animal on more than one row (${input.repeats.length}), for a person to check`,
    "",
    ...input.repeats.map((g) => `- ${g.ids.join(", ")}: ${cell(g.label)}`),
    "",
  ];

  const fixes = placed.filter((p) => p.fix);
  out.push("## Misfiled regions, resolved by trying other readings", "");
  out.push(...(fixes.length ? fixes.map((p) => `- ${p.incident.id} ${cell(p.incident.place.city ?? "(no city)")}: ${p.fix}`) : ["None."]), "");

  const corrected = placed.filter((p) => p.corrected.length > 0);
  out.push(
    `## Corrected from their sources (${corrected.length})`,
    "",
    "Each change is a line in `data/overrides/corrections.csv`, made after checking the row against its source; the incident's notes say what changed.",
    "",
    ...(corrected.length
      ? corrected.map((p) => {
          const changes = p.corrected.map((c) => `${c.field} ${cell(shown(c.from))} → ${cell(shown(c.to))}`).join("; ");
          const sources = [...new Set(p.corrected.map((c) => c.source).filter(Boolean))];
          return `- ${p.incident.id}: ${changes}${sources.length ? ` (${sources.join(", ")})` : ""}`;
        })
      : ["None."]),
    "",
  );

  const byPlace = (list: Placed[]) => {
    const groups = new Map<string, Placed[]>();
    for (const p of list) {
      const key = [p.incident.place.city ?? "", p.incident.place.region ?? "", p.incident.place.country].join("|");
      groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    return [...groups].sort((a, b) => a[0].localeCompare(b[0]));
  };
  const low = byPlace(published.filter((p) => p.result.confidence === "low"));
  out.push(
    `## Places to check: low confidence (${low.length} places)`,
    "",
    "Each was placed at its region or country. Look the place up, then add its line below to `data/overrides/geocode.csv` with lat, lon and precision filled in, and re-run.",
    "",
    "| Incidents | Place | Placed at | Why |",
    "| --- | --- | --- | --- |",
    ...low.map(([, ps]) => {
      const p = ps[0] as Placed;
      const at = p.result.geo ? `${p.result.geo.precision} (${p.result.geo.lat}, ${p.result.geo.lon})` : "-";
      return `| ${ps.map((x) => x.incident.id).join(", ")} | ${cell(where(p))} | ${at} | ${cell(p.result.reason)} |`;
    }),
    "",
    "```csv",
    ...low.map(([key]) => {
      const [city = "", region = "", country = ""] = key.split("|");
      return `${csvCell(city)},${csvCell(region)},${country},,,city,`;
    }),
    "```",
    "",
  );

  const medium = byPlace(published.filter((p) => p.result.confidence === "medium"));
  out.push(
    `## Places to check: several matches (${medium.length} places)`,
    "",
    "The most populous match was used. If it is the wrong one, add an overrides line for the right one.",
    "",
    "| Incidents | Place | Chosen | Other matches |",
    "| --- | --- | --- | --- |",
    ...medium.map(([, ps]) => {
      const p = ps[0] as Placed;
      const [chosen, ...others] = p.result.candidates;
      const name = (c: typeof chosen) => (c ? `${c.name}, ${c.region ?? c.country} (pop. ${c.population})` : "-");
      return `| ${ps.map((x) => x.incident.id).join(", ")} | ${cell(where(p))} | ${cell(name(chosen))} | ${cell(others.map(name).join("; "))} |`;
    }),
    "",
  );

  const issues = placed.flatMap((p) => p.issues.map((i) => ({ i, p })));
  out.push(
    `## Problems in the archive (${issues.length})`,
    "",
    "| Row | Field | Problem | Title | Place |",
    "| ---: | --- | --- | --- | --- |",
    ...issues.map(({ i, p }) => `| ${i.row} | ${i.field} | ${cell(i.message)} | ${cell(p.title)} | ${cell(where(p))} |`),
    "",
    "## Counts (published incidents)",
    "",
  );
  const tally = (keyOf: (p: Placed) => string) => {
    const m = new Map<string, number>();
    for (const p of published) m.set(keyOf(p), (m.get(keyOf(p)) ?? 0) + 1);
    return m;
  };
  out.push(...countTable("By animal", tally((p) => ref.agents[p.incident.agent ?? ""]?.label ?? p.incident.agent ?? "-")));
  out.push(...countTable("By country", tally((p) => ref.countries[p.incident.place.country]?.name ?? p.incident.place.country)));
  out.push(...countTable("By year", tally((p) => p.incident.date.slice(0, 4)), false));
  out.push(...countTable("By precision", tally((p) => p.incident.geo?.precision ?? "not placed")));
  return `${out.join("\n").trimEnd()}\n`;
}
