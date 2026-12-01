import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * True when the module at `url` (pass import.meta.url) is the script Node was started with.
 * Node resolves symlinks and junctions in the entry module's URL but not in process.argv[1],
 * so compare real paths; Windows paths compare without case.
 */
export function isMainModule(url: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  let main: string;
  try {
    main = realpathSync(entry);
  } catch {
    return false;
  }
  const self = fileURLToPath(url);
  return process.platform === "win32" ? main.toLowerCase() === self.toLowerCase() : main === self;
}
