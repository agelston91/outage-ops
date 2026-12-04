import { z } from "zod";
import { IsoDateTime } from "./incident.ts";
import { ExtractorSchema } from "./queue.ts";

/**
 * One line of data/eval/scores.jsonl (T5.2): a whole run of `npm run eval:extract` on the default gold.csv. The
 * setup, the gold set's SHA-256, how many articles got a valid reading, and the outage counts; never an answer or
 * a quote. The auto-publish gate reads the newest line for the current setup and gold set, and only one where every
 * article got a valid reading (a failed reading counts as no outage, so it can only raise precision).
 */
export const ScoreLineSchema = z
  .strictObject({
    at: IsoDateTime,
    extractor: ExtractorSchema,
    gold_sha256: z.string().regex(/^[0-9a-f]{64}$/, "expected a SHA-256 in hex"),
    n: z.number().int().positive(),
    /** Articles with a valid reading; eval:extract records a run only when this is n. */
    valid: z.number().int().nonnegative(),
    /** Outages called outages, non-outages called outages, outages missed, non-outages left out. */
    tp: z.number().int().nonnegative(),
    fp: z.number().int().nonnegative(),
    fn: z.number().int().nonnegative(),
    tn: z.number().int().nonnegative(),
  })
  .refine((l) => l.tp + l.fp + l.fn + l.tn === l.n, { message: "tp, fp, fn and tn add up to n", path: ["n"] })
  .refine((l) => l.valid <= l.n, { message: "valid is at most n", path: ["valid"] });
export type ScoreLine = z.infer<typeof ScoreLineSchema>;
