import { z } from "zod";
import { CAUSES } from "./causes.ts";
import { CandidateSchema, GeoSchema, HttpUrl, IsoDate, IsoDateOrTime } from "./incident.ts";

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
});
export type Extraction = z.infer<typeof ExtractionSchema>;

export const CONFIDENCES = ["high", "medium", "low", "none"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const QueueItemSchema = z.strictObject({
  qid: z.string().min(1),
  created: IsoDateOrTime,
  articles: z
    .array(
      z.strictObject({
        url: HttpUrl,
        canonical: HttpUrl,
        title: z.string().min(1),
        publisher: z.string().min(1).optional(),
        published: IsoDateOrTime.optional(),
        via: z.enum(["gdelt", "rss", "tip", "lead"]),
      }),
    )
    .min(1),
  /**
   * The model and prompt that read the item (written by intake since T4.1; the backfill's items have none), so a
   * reviewer's decisions can be counted for one model and prompt at a time.
   */
  extractor: z.strictObject({ model: z.string().min(1), prompt: z.string().min(1) }).optional(),
  extraction: ExtractionSchema,
  geocode: z.strictObject({
    confidence: z.enum(CONFIDENCES),
    geo: GeoSchema.optional(),
    candidates: z.array(CandidateSchema),
  }),
  possible_duplicates: z.array(z.string()),
  flags: z.array(z.string()),
});
export type QueueItem = z.infer<typeof QueueItemSchema>;
