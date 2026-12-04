// config/intake.json: where intake looks for news and how it behaves. Checked on load.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const httpUrl = z.string().refine((s) => /^https?:\/\//i.test(s) && URL.canParse(s), "must be an http(s) link");
const name = z.string().regex(/^[a-z0-9-]+$/, "lower-case letters, digits and hyphens");

export const IntakeConfigSchema = z.strictObject({
  /** The public site, for the User-Agent ("OutageOps/0.1 (+<site URL>/about/)"). */
  siteUrl: httpUrl,
  /** How far each scheduled run reaches back past the previous one; runs are idempotent, so overlap is safe. */
  windowOverlapHours: z.number().min(0).max(24),
  gdelt: z.strictObject({
    /** GDELT asks for at most one request every 5 seconds. */
    minIntervalSeconds: z.number().min(5),
    /** First wait after a 429 or a dropped connection; it doubles for each of four more tries. */
    retryAfterSeconds: z.number().min(1),
    queries: z.array(z.strictObject({ name, query: z.string().min(3) })).min(1),
  }),
  /** RSS or Atom feeds, such as Google Alerts' "Deliver to: RSS feed" links. */
  feeds: z.array(z.strictObject({ name, url: httpUrl })),
  /** How articles are read (T3.4): the model and effort T3.3 chose, and how many stories one run may read. */
  extraction: z.strictObject({
    model: z.string().regex(/^claude-[a-z0-9-]+$/, "a Claude model id"),
    effort: z.enum(["low", "medium", "high"]),
    /** Story groups read per run at most; the rest are left unread (not marked seen) and counted in the run line. */
    maxArticlesPerRun: z.number().int().min(1).max(1000),
    /**
     * Tokens (input, cached or not, plus output) this month's runs may spend, counted from data/runs/<YYYY-MM>.jsonl
     * (T3.6). Once reached, a run reads no more stories, leaves them unseen and says why.
     */
    monthlyTokenBudget: z.number().int().min(0),
  }),
  /**
   * The owner's bar for the auto-publish gate (T5.2, `npm run gate:auto`): the eval's outage precision, the days
   * between the first and last eligible decisions, how many there are and the share approved unchanged. Left out,
   * GATE_DEFAULTS apply.
   */
  gate: z
    .strictObject({
      minDays: z.number().int().min(1),
      minEligible: z.number().int().min(1),
      minRate: z.number().gt(0).max(1),
      minEvalPrecision: z.number().gt(0).max(1),
    })
    .optional(),
});
export type IntakeConfig = z.infer<typeof IntakeConfigSchema>;
export type GateBar = NonNullable<IntakeConfig["gate"]>;
/** T5.2's card: four weeks, 100 eligible decisions, 95% unchanged and an eval precision of 0.95. */
export const GATE_DEFAULTS: GateBar = { minDays: 28, minEligible: 100, minRate: 0.95, minEvalPrecision: 0.95 };

export const CONFIG_PATH = fileURLToPath(new URL("../../../../config/intake.json", import.meta.url));

export function loadIntakeConfig(path = CONFIG_PATH): IntakeConfig {
  const parsed = IntakeConfigSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) {
    throw new Error(`${path}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}
