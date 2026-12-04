import { z } from "zod";
import { IsoDateTime } from "./incident.ts";
import { ExtractorSchema } from "./queue.ts";

/**
 * One line of data/eval/scores.jsonl (T5.2): a whole run of `npm run eval:extract` on the default gold.csv. The
 * setup, the gold set's SHA-256 and the outage counts; never an answer or a quote. The auto-publish gate reads the
 * newest line for the current setup and gold set.
 */
export const ScoreLineSchema = z
  .strictObject({
    at: IsoDateTime,
    extractor: ExtractorSchema,
    gold_sha256: z.string().regex(/^[0-9a-f]{64}$/, "expected a SHA-256 in hex"),
    n: z.number().int().positive(),
    /** Outages called outages, non-outages called outages, outages missed, non-outages left out. */
    tp: z.number().int().nonnegative(),
    fp: z.number().int().nonnegative(),
    fn: z.number().int().nonnegative(),
    tn: z.number().int().nonnegative(),
  })
  .refine((l) => l.tp + l.fp + l.fn + l.tn === l.n, { message: "tp, fp, fn and tn add up to n", path: ["n"] });
export type ScoreLine = z.infer<typeof ScoreLineSchema>;
