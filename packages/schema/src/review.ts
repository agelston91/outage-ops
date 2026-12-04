import { z } from "zod";
import { ID_PATTERN } from "./ids.ts";
import { HttpUrl, IncidentObject, IsoDateOrTime } from "./incident.ts";
import { OE417_ID_PATTERN } from "./official.ts";
import { CONFIDENCES, ExtractorSchema } from "./queue.ts";

/** Why a reviewer turns a candidate down (the desk's keys 1 to 6). source_gone: neither the article nor a copy can be read (T5.6). */
export const REJECT_REASONS = ["not_outage", "duplicate", "not_enough_info", "out_of_scope", "other", "source_gone"] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/**
 * What a reviewer did. T4.1 approves and rejects, T4.2 merges, T4.4 corrects and retracts published incidents, and
 * T5.4 links a DOE report to a published incident or dismisses the pair.
 */
export const REVIEW_DECISIONS = ["approve", "merge", "reject", "correct", "retract", "link", "dismiss"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/**
 * The incident a reviewer approves, as the desk sends it: an Incident without the fields the desk sets itself (id,
 * status, origin, added, updated and reviewed_by) or that belong to other paths (merged_into, retraction_reason,
 * cs1_row).
 */
export const IncidentInputSchema = IncidentObject.omit({
  id: true,
  status: true,
  origin: true,
  added: true,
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
    /** The queue item decided; absent for corrections and retractions of published incidents, and for DOE links. */
    qid: z.string().regex(/^q-[0-9a-f]{10}$/).optional(),
    decision: z.enum(REVIEW_DECISIONS),
    /** The incident written, merged into, corrected or retracted, or linked to a DOE report. */
    id: Id.optional(),
    /** The DOE report (T5.4) a link or dismiss line is about: required for those two, refused on the others. */
    event: z.string().regex(OE417_ID_PATTERN, "expected oe417-YYYYMMDD-xxxxxx").optional(),
    /** A reject's reason (one of REJECT_REASONS), or a retraction's own words. */
    reason: z.string().min(1).optional(),
    /** The time the card was selected and the tab visible, at most 600; a bulk reject logs each card's own. */
    seconds: z.number().nonnegative().max(600).optional(),
    /** How the item's first article reached intake. */
    via: z.enum(["gdelt", "rss", "tip", "lead"]).optional(),
    /** Every setup that read the item's stories, when intake recorded them. */
    extractors: z.array(ExtractorSchema).optional(),
    confidence: z.number().min(0).max(1).optional(),
    /** The geocode's confidence. */
    geocode: z.enum(CONFIDENCES).optional(),
    /** The item's articles, without quotes: T5.2 counts copy groups and registrable domains from them itself. */
    articles: z
      .array(
        z.strictObject({
          url: HttpUrl,
          title: z.string().min(1),
          published: IsoDateOrTime.optional(),
          via: z.enum(["gdelt", "rss", "tip", "lead"]),
        }),
      )
      .optional(),
    /** Published incidents (ids) and open queue items (qids), of any cause, within 50 km and 2 days at the decision. */
    near: z.array(z.union([Id, z.string().regex(/^q-[0-9a-f]{10}$/)])).optional(),
    flags: z.array(z.string()).optional(),
    /** The draft's fields the reviewer changed before approving (diffIncident), or a correction's fields. */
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
    const doe = l.decision === "link" || l.decision === "dismiss";
    if (doe) need("event");
    else if (l.event !== undefined) ctx.addIssue({ code: "custom", path: ["event"], message: `event is only for a link or dismiss, not a ${l.decision}` });
    if (doe && l.qid !== undefined) ctx.addIssue({ code: "custom", path: ["qid"], message: `a ${l.decision} names an incident and an event, not a queue item` });
    if (l.decision === "reject" && l.reason !== undefined && !(REJECT_REASONS as readonly string[]).includes(l.reason)) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: `a reject's reason is one of ${REJECT_REASONS.join(", ")}` });
    }
  });
export type ReviewLine = z.infer<typeof ReviewLineSchema>;
