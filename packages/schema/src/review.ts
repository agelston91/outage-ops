import { z } from "zod";
import { ID_PATTERN } from "./ids.ts";
import { IncidentObject, IsoDateOrTime } from "./incident.ts";
import { CONFIDENCES } from "./queue.ts";

/** Why a reviewer turns a candidate down (the desk's keys 1 to 5). */
export const REJECT_REASONS = ["not_outage", "duplicate", "not_enough_info", "out_of_scope", "other"] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/** What a reviewer did. T4.1 approves and rejects, T4.2 merges, T4.4 corrects and retracts published incidents. */
export const REVIEW_DECISIONS = ["approve", "merge", "reject", "correct", "retract"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/**
 * The incident a reviewer approves, as the desk sends it: an Incident without the fields the desk sets itself (id,
 * status, origin, updated and reviewed_by) or that belong to other paths (merged_into, retraction_reason, cs1_row).
 */
export const IncidentInputSchema = IncidentObject.omit({
  id: true,
  status: true,
  origin: true,
  updated: true,
  reviewed_by: true,
  merged_into: true,
  retraction_reason: true,
  cs1_row: true,
});
export type IncidentInput = z.infer<typeof IncidentInputSchema>;

const Id = z.string().regex(ID_PATTERN, "expected cs1-NNNN or YYYYMMDD-xxxxxx");

/**
 * One line of data/reviews/<YYYY-MM>.jsonl: one review decision, for T5.2's auto-publish gate ("at least 95% of
 * high-confidence items approved unchanged" over four weeks). Public in the repo like data/rejected, never shown on
 * the site, and never holding evidence quotes.
 */
export const ReviewLineSchema = z
  .strictObject({
    at: IsoDateOrTime,
    reviewer: z.string().min(1),
    /** The queue item decided; absent for corrections and retractions of published incidents. */
    qid: z.string().regex(/^q-[0-9a-f]{10}$/).optional(),
    decision: z.enum(REVIEW_DECISIONS),
    /** The incident written, merged into, corrected or retracted. */
    id: Id.optional(),
    /** A reject's reason (one of REJECT_REASONS), or a retraction's own words. */
    reason: z.string().min(1).optional(),
    /** From the card being shown to the decision; a bulk reject shares its time among its cards. */
    seconds: z.number().nonnegative().optional(),
    /** How the item's first article reached intake. */
    via: z.enum(["gdelt", "rss", "tip", "lead"]).optional(),
    /** The model and prompt that read the item, when intake recorded them. */
    extractor: z.strictObject({ model: z.string().min(1), prompt: z.string().min(1) }).optional(),
    confidence: z.number().min(0).max(1).optional(),
    /** The geocode's confidence. */
    geocode: z.enum(CONFIDENCES).optional(),
    /** Distinct sites among the item's articles. */
    domains: z.number().int().nonnegative().optional(),
    possible_duplicates: z.number().int().nonnegative().optional(),
    flags: z.array(z.string()).optional(),
    /** The extracted fields the reviewer changed before approving (or, for a correction, the fields corrected). */
    changed: z.array(z.string().min(1)).optional(),
  })
  .superRefine((l, ctx) => {
    const need = (field: keyof typeof l) => {
      if (l[field] === undefined) ctx.addIssue({ code: "custom", path: [field], message: `${field} is required for a ${l.decision}` });
    };
    if (l.decision === "approve" || l.decision === "merge" || l.decision === "reject") need("qid");
    if (l.decision !== "reject") need("id");
    if (l.decision === "reject" || l.decision === "retract") need("reason");
    if (l.decision === "approve" || l.decision === "correct") need("changed");
    if (l.decision === "reject" && l.reason !== undefined && !(REJECT_REASONS as readonly string[]).includes(l.reason)) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: `a reject's reason is one of ${REJECT_REASONS.join(", ")}` });
    }
  });
export type ReviewLine = z.infer<typeof ReviewLineSchema>;
