// The regions a pass of grid.yml left with no file, for the next pass to try on new runners. Grids #4 and #5
// (27 December 2026) had 9 of 42 region jobs refused by Geofabrik, about 1 in 5, and a new runner fixed it each time.
// Imports nothing but Node's own modules: the job that runs it installs nothing.
import { appendFileSync, readFileSync } from "node:fs";
import { isMainModule } from "../main.ts";

/** The passes over the regions grid.yml makes (region, region-2 to region-4) before the run gives up. */
export const PASSES = 4;
/** A region's id in config/grid.json: it goes into the job matrix, a file's name and a notice. */
const REGION_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The plan's regions, from its job's output: a JSON array of distinct ids. */
function plannedRegions(planned: string): string[] {
  let ids: unknown;
  try {
    ids = JSON.parse(planned);
  } catch {
    ids = undefined;
  }
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string" && REGION_ID.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error("the plan's regions aren't a list of distinct region ids");
  }
  return ids as string[];
}

/** The run's artifacts, from the left step: a "name<TAB>created_at" line for each one that hasn't expired. */
function parseFiles(text: string): { name: string; made: number }[] {
  return text.split(/\r?\n/).filter((line) => line !== "").map((line) => {
    const tab = line.lastIndexOf("\t");
    const at = line.slice(tab + 1);
    const made = tab > 0 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(at) ? Date.parse(at) : Number.NaN;
    if (Number.isNaN(made)) throw new Error("a line of the run's artifacts can't be read");
    return { name: line.slice(0, tab), made };
  });
}

/**
 * The plan's regions with no `grid-region-<id>` artifact made since the plan, in the plan's order. A run's list keeps
 * its earlier attempts' artifacts: after "Re-run failed jobs" the plan is the same, so the regions built from it count;
 * after "Re-run all jobs" there is a new plan, perhaps of a newer day, and the older regions don't. The names come
 * from jobs that run npm code, so they are only compared: every id here is the plan's.
 */
export function leftRegions(planned: string, artifacts: string): string[] {
  const ids = plannedRegions(planned);
  const files = parseFiles(artifacts);
  const plans = files.filter((f) => f.name === "grid-plan").map((f) => f.made);
  if (plans.length === 0) throw new Error("the run's artifacts have no grid-plan");
  const plan = Math.max(...plans);
  const built = new Set(files.filter((f) => f.made >= plan).map((f) => f.name));
  return ids.filter((id) => !built.has(`grid-region-${id}`));
}

/** The annotation after pass `pass`, one that another pass follows: which regions the next one tries, or that all are there. */
export function report(pass: number, left: string[], total: number): string {
  if (!Number.isInteger(pass) || pass < 1 || pass >= PASSES) throw new Error(`--pass must be 1 to ${PASSES - 1}`);
  if (left.length === 0) return `::notice title=Grid::All ${total} regions have their files after pass ${pass} of ${PASSES}.`;
  const again = left.length === 1 ? "tries it again, on a new runner" : "tries them again, each on a new runner";
  return `::warning title=Grid::Pass ${pass} of ${PASSES} left ${left.length} of ${total} regions with no file: ${left.join(", ")}. Pass ${pass + 1} ${again}.`;
}

if (isMainModule(import.meta.url)) {
  const arg = (name: string) => {
    const value = process.argv[process.argv.indexOf(name) + 1];
    if (!process.argv.includes(name) || !value) throw new Error(`${name} needs a value`);
    return value;
  };
  const planned = process.env.REGIONS ?? "";
  const left = leftRegions(planned, readFileSync(arg("--built"), "utf8"));
  const line = report(Number(arg("--pass")), left, plannedRegions(planned).length);
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error("GITHUB_OUTPUT isn't set: grid.yml runs this");
  appendFileSync(output, `regions=${JSON.stringify(left)}\n`);
  console.log(line);
}
