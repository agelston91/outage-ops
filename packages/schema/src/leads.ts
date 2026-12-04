import { z } from "zod";
import { IsoDateOrTime } from "./incident.ts";

/** A lead's state after a check or a decision (docs/PLAN.md T5.6). */
export const LEAD_STATUSES = ["intake", "archived", "released", "dead", "retry"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/**
 * One line of data/leads/<source>.jsonl, appended by intake runs and the desk: a lead's key, its status and when, a
 * Wayback copy's timestamp and a reason. Nothing of the lead's row (its cause, description, counts, category, date
 * or place) and no link: the key is a hash of it. Readers sort the lines by `at`, take each key's last line and count
 * its retries.
 */
export const LeadLineSchema = z
  .strictObject({
    at: IsoDateOrTime,
    key: z.string().regex(/^[0-9a-f]{16}$/, "a lead's key is 16 hex digits"),
    status: z.enum(LEAD_STATUSES),
    /** The Wayback copy's timestamp (YYYYMMDDhhmmss): an archived or released lead's, and only theirs. */
    timestamp: z.string().regex(/^\d{14}$/).optional(),
    reason: z.string().min(1).max(300).optional(),
  })
  .superRefine((l, ctx) => {
    const needs = l.status === "archived" || l.status === "released";
    if (needs && l.timestamp === undefined) ctx.addIssue({ code: "custom", path: ["timestamp"], message: `an ${l.status} line needs its copy's timestamp` });
    if (!needs && l.timestamp !== undefined) ctx.addIssue({ code: "custom", path: ["timestamp"], message: `a ${l.status} line has no copy's timestamp` });
  });
export type LeadLine = z.infer<typeof LeadLineSchema>;
