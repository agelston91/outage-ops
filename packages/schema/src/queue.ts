import { z } from "zod";
import { CAUSES } from "./causes.ts";
import { CandidateSchema, GeoSchema, HttpUrl, IsoDate, IsoDateOrTime } from "./incident.ts";

/** What Claude reads out of an article. Evidence quotes are for the reviewer only and are never published. */
export const ExtractionSchema = z
  .object({
    is_power_outage: z.boolean(),
    cause: z.enum(CAUSES),
    agent: z.string().min(1).optional(),
    date: IsoDate.optional(),
    date_basis: z.enum(["text", "published", "none"]),
    place: z
      .object({
        city: z.string().min(1).optional(),
        region: z.string().min(1).optional(),
        country: z.string().min(1).optional(),
      })
      .strict(),
    customers: z.number().int().nonnegative().nullable().optional(),
    duration_min: z.number().nonnegative().nullable().optional(),
    targets: z.array(z.string().min(1)),
    fire: z.boolean(),
    deaths: z.number().int().nonnegative().optional(),
    confidence: z.number().min(0).max(1),
    evidence: z.array(z.string().min(1).max(300)).max(3),
  })
  .strict();
export type Extraction = z.infer<typeof ExtractionSchema>;

export const CONFIDENCES = ["high", "medium", "low", "none"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const QueueItemSchema = z
  .object({
    qid: z.string().min(1),
    created: IsoDateOrTime,
    articles: z
      .array(
        z
          .object({
            url: HttpUrl,
            canonical: HttpUrl,
            title: z.string().min(1),
            publisher: z.string().min(1).optional(),
            published: IsoDateOrTime.optional(),
            via: z.enum(["gdelt", "rss", "tip", "lead"]),
          })
          .strict(),
      )
      .min(1),
    extraction: ExtractionSchema,
    geocode: z
      .object({
        confidence: z.enum(CONFIDENCES),
        geo: GeoSchema.optional(),
        candidates: z.array(CandidateSchema),
      })
      .strict(),
    possible_duplicates: z.array(z.string()),
    flags: z.array(z.string()),
  })
  .strict();
export type QueueItem = z.infer<typeof QueueItemSchema>;
