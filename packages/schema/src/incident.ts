import { z } from "zod";
import { CAUSES } from "./causes.ts";
import { ID_PATTERN } from "./ids.ts";
import type { Reference } from "./reference.ts";

const isRealDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected a YYYY-MM-DD date")
  .refine(isRealDate, "not a real calendar date");
export const IsoDateOrTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/, "expected an ISO 8601 date or date-time");
export const HttpUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//.test(u), "expected an http(s) link");
const Id = z.string().regex(ID_PATTERN, "expected cs1-NNNN or YYYYMMDD-xxxxxx");

export const ArchiveSchema = z
  .object({
    status: z.enum(["Y", "B", "E", "N"]),
    url: HttpUrl.optional(),
    checked: IsoDateOrTime.optional(),
  })
  .strict();

/** A source needs a link or, for the few archive rows that lost theirs, at least a headline. */
export const SourceSchema = z
  .object({
    url: HttpUrl.optional(),
    title: z.string().min(1).max(300).optional(),
    publisher: z.string().min(1).optional(),
    published: IsoDateOrTime.optional(),
    archive: ArchiveSchema.optional(),
  })
  .strict()
  .refine((s) => s.url !== undefined || s.title !== undefined, { message: "a source needs a url or a title" });

export const PRECISIONS = ["point", "city", "region", "country"] as const;
export const GeoSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    precision: z.enum(PRECISIONS),
    source: z.enum(["geonames", "override", "manual"]),
    geonames_id: z.number().int().positive().optional(),
  })
  .strict()
  .refine((g) => !(g.lat === 0 && g.lon === 0), { message: "geo at 0,0 is not a place" });

export const PlaceSchema = z
  .object({
    city: z.string().min(1).optional(),
    region: z.string().min(1).optional(),
    country: z.string().regex(/^[A-Z]{2}$/, "expected an ISO 3166-1 alpha-2 country code"),
  })
  .strict();

export const CandidateSchema = z
  .object({
    name: z.string().min(1),
    region: z.string().min(1).optional(),
    country: z.string().regex(/^[A-Z]{2}$/),
    lat: z.number(),
    lon: z.number(),
    geonames_id: z.number().int().positive(),
    population: z.number().int().nonnegative(),
  })
  .strict();

const IncidentObject = z
  .object({
    id: Id,
    status: z.enum(["published", "merged", "retracted"]),
    merged_into: Id.optional(),
    retraction_reason: z.string().min(1).optional(),
    date: IsoDate,
    date_precision: z.enum(["day", "month", "year"]),
    title: z.string().min(1).max(300),
    title_en: z.string().min(1).max(300).optional(),
    cause: z.enum(CAUSES),
    agent: z.string().min(1).optional(),
    species: z.string().min(1).optional(),
    place: PlaceSchema,
    geo: GeoSchema.optional(),
    customers: z.number().int().nonnegative().nullable().optional(),
    duration_min: z.number().nonnegative().nullable().optional(),
    targets: z.array(z.string().min(1)).optional(),
    fire: z.boolean().optional(),
    deaths: z.number().int().nonnegative().optional(),
    /** CS1's Holiday column: the outage fell on a holiday. */
    holiday: z.boolean().optional(),
    notes: z.string().min(1).optional(),
    sources: z.array(SourceSchema).min(1, "an incident needs at least one source"),
    origin: z.enum(["cs1", "intake", "tip", "lead", "manual"]),
    cs1_row: z.number().int().positive().optional(),
    reviewed_by: z.string().min(1).optional(),
    updated: IsoDateOrTime.optional(),
  })
  .strict();

type IncidentShape = z.infer<typeof IncidentObject>;

function statusRules(i: IncidentShape, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (i.status === "merged" && !i.merged_into) issue("merged_into", "merged_into is required when status is merged");
  if (i.status !== "merged" && i.merged_into) issue("merged_into", "merged_into is only allowed when status is merged");
  if (i.merged_into === i.id) issue("merged_into", "an incident cannot be merged into itself");
  if (i.status === "retracted" && !i.retraction_reason) issue("retraction_reason", "retraction_reason is required when status is retracted");
  if (i.status !== "retracted" && i.retraction_reason) issue("retraction_reason", "retraction_reason is only allowed when status is retracted");
}

/** Structure and status rules only. Use makeIncidentSchema(reference) to also check agents, targets and countries. */
export const IncidentSchema = IncidentObject.superRefine(statusRules);
export type Incident = z.infer<typeof IncidentSchema>;
export type IncidentDraft = Omit<Incident, "geo">;
export type Geo = z.infer<typeof GeoSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type Place = z.infer<typeof PlaceSchema>;
export type Candidate = z.infer<typeof CandidateSchema>;
export type Precision = (typeof PRECISIONS)[number];

export function makeIncidentSchema(ref: Reference) {
  return IncidentObject.superRefine((i, ctx) => {
    statusRules(i, ctx);
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (i.agent !== undefined) {
      const agent = ref.agents[i.agent];
      if (!agent) issue(["agent"], `unknown agent "${i.agent}" (add it to data/reference/agents.json)`);
      else if (agent.cause !== i.cause) issue(["agent"], `agent "${i.agent}" belongs to cause "${agent.cause}", not "${i.cause}"`);
    }
    i.targets?.forEach((t, k) => {
      if (!ref.targets[t]) issue(["targets", k], `unknown target "${t}" (add it to data/reference/targets.json)`);
    });
    if (!ref.countries[i.place.country]) issue(["place", "country"], `unknown country "${i.place.country}" (add it to data/reference/countries.json)`);
  });
}
