import { z } from "zod";
import { CAUSES } from "./causes.ts";
import { ArchiveSchema, CandidateSchema, GeoSchema, HttpUrl, IsoDate, IsoDateOrTime } from "./incident.ts";

/**
 * One setup that read stories for a queue item: the model that answered (a fallback included), the effort, and the
 * prompt by name and by the SHA-256 of the system prompt as sent, so a prompt edited in place, or a changed agent
 * list, shows. T5.2 counts only items read entirely by the current setup.
 */
export const ExtractorSchema = z.strictObject({
  model: z.string().min(1),
  effort: z.string().min(1),
  prompt: z.string().min(1),
  prompt_sha256: z.string().regex(/^[0-9a-f]{64}$/, "expected a SHA-256 in hex"),
});
export type Extractor = z.infer<typeof ExtractorSchema>;

/** What Claude reads out of an article. Evidence quotes are for the reviewer only and are never published. */
export const ExtractionSchema = z.strictObject({
  is_power_outage: z.boolean(),
  cause: z.enum(CAUSES),
  agent: z.string().min(1).optional(),
  date: IsoDate.optional(),
  date_basis: z.enum(["text", "published", "none"]),
  place: z.strictObject({
    city: z.string().min(1).optional(),
    region: z.string().min(1).optional(),
    country: z.string().min(1).optional(),
  }),
  customers: z.number().int().nonnegative().nullable().optional(),
  duration_min: z.number().nonnegative().nullable().optional(),
  targets: z.array(z.string().min(1)),
  fire: z.boolean(),
  deaths: z.number().int().nonnegative().optional(),
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.string().min(1).max(300)).max(3),
  /**
   * Each quote's English (T4.1b), keyed by the quote so it survives merges: null when the quote is English, and no key
   * when it hasn't been checked. Under 15 words, as the quotes are (QueueItemSchema checks both), and, like them, for
   * the reviewer only, never published.
   */
  evidence_en: z.record(z.string(), z.string().min(1).max(300).nullable()).optional(),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

/** Evidence quotes, and their English, are under 15 words (docs/PLAN.md, global constraints). */
export const MAX_QUOTE_WORDS = 14;
const wordCount = (s: string) => s.trim().split(/\s+/).length;

export const CONFIDENCES = ["high", "medium", "low", "none"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const QueueItemSchema = z
  .strictObject({
    qid: z.string().min(1),
    created: IsoDateOrTime,
    articles: z
      .array(
        z.strictObject({
          url: HttpUrl,
          canonical: HttpUrl,
          title: z.string().min(1),
          /**
           * The headline's English (T4.1b): machine-translated, null when the headline is English, absent when it hasn't
           * been checked. Like the headline, the publisher's, outside our licence.
           */
          title_en: z.string().min(1).max(300).nullable().optional(),
          publisher: z.string().min(1).optional(),
          published: IsoDateOrTime.optional(),
          via: z.enum(["gdelt", "rss", "tip", "lead"]),
          /**
           * A Wayback copy already known for the article (T5.6's archive-only leads): draftIncident and merges copy it
           * into the source, so T4.3 never asks Save Page Now for a page that is gone.
           */
          archive: ArchiveSchema.optional(),
        }),
      )
      .min(1),
    /**
     * Every setup that read one of the item's stories, once each, written by intake. The backfill's leads have none, so an
     * item where intake's story joined a lead lists only intake's setups: its articles' via says which were leads.
     */
    extractors: z.array(ExtractorSchema).optional(),
    extraction: ExtractionSchema,
    geocode: z.strictObject({
      confidence: z.enum(CONFIDENCES),
      geo: GeoSchema.optional(),
      candidates: z.array(CandidateSchema),
    }),
    possible_duplicates: z.array(z.string()),
    flags: z.array(z.string()),
  })
  .superRefine((q, ctx) => {
    const quotes = new Set(q.extraction.evidence);
    for (const [quote, en] of Object.entries(q.extraction.evidence_en ?? {})) {
      const path = ["extraction", "evidence_en", quote];
      if (!quotes.has(quote)) ctx.addIssue({ code: "custom", path, message: "a key that isn't one of the evidence quotes" });
      else if (en !== null && wordCount(en) > MAX_QUOTE_WORDS) ctx.addIssue({ code: "custom", path, message: "an English quote of 15 words or more" });
    }
  });
export type QueueItem = z.infer<typeof QueueItemSchema>;
