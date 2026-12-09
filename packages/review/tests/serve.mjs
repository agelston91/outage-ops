// The desk for its browser tests: a fresh copy of the test data in .e2e/data (the real reference lists, the made-up
// queue and incidents of fixtures.mjs), served from the built page on 127.0.0.1:4331, offline (no basemap), reviewing
// as "Desk Test". It never touches data/.
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stableJson } from "../../pipeline/src/json.ts";
import { DOE, INCIDENTS, ITEMS, LEAD_STUB } from "./fixtures.mjs";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
export const E2E_DATA = at("../.e2e/data");
export const E2E_PORT = 4331;

rmSync(E2E_DATA, { recursive: true, force: true });
mkdirSync(join(E2E_DATA, "reference"), { recursive: true });
for (const name of ["agents", "targets", "countries", "regions", "oe417-types", "oe417-areas", "us-anchors"]) copyFileSync(at(`../../../data/reference/${name}.json`), join(E2E_DATA, "reference", `${name}.json`));
mkdirSync(join(E2E_DATA, "queue"));
for (const q of Object.values(ITEMS)) writeFileSync(join(E2E_DATA, "queue", `${q.qid}.json`), stableJson(q));
// An archive-only lead's stub, on this machine only, as L leaves it (T5.6). No lead line is waiting, so L itself is held
// without opening any copy: the browser tests never reach the network.
mkdirSync(join(E2E_DATA, "leads", "local"), { recursive: true });
writeFileSync(join(E2E_DATA, "leads", "local", `${LEAD_STUB.qid}.json`), stableJson(LEAD_STUB));
// T5.4: one DOE report, with its incident below, for the DOE view.
mkdirSync(join(E2E_DATA, "official", "oe417"), { recursive: true });
writeFileSync(join(E2E_DATA, "official", "oe417", "2026.json"), stableJson({ year: 2026, source: { file: "2026_Annual_Summary.xlsx", sha256: "0".repeat(64) }, events: [DOE.event, DOE.second] }));
for (const i of [...INCIDENTS, DOE.incident]) {
  const [y, m] = i.date.split("-");
  mkdirSync(join(E2E_DATA, "incidents", y, m), { recursive: true });
  writeFileSync(join(E2E_DATA, "incidents", y, m, `${i.id}.json`), stableJson(i));
}

const desk = spawn(process.execPath, [at("../server/index.ts"), "--data-dir", E2E_DATA, "--port", String(E2E_PORT)], {
  stdio: "inherit",
  env: { ...process.env, OO_DESK_MAP_STYLE: "offline", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Desk Test" },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => desk.kill(signal));
desk.on("exit", (code) => process.exit(code ?? 0));
