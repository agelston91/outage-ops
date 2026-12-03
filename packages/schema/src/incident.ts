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
/** A date-time only, never a bare date: when a record was first published, for T5.1's feed. */
export const IsoDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, "expected an ISO 8601 date-time, not a bare date");
// Not z.url(): zod 4's URL check trims the value and hands the trimmed copy to the checks after it, so
// " https://…" would pass the http(s) test. URL.canParse checks the link as written.
export const HttpUrl = z
  .string()
  .refine((u) => URL.canParse(u), "Invalid url")
  .refine((u) => /^https?:\/\//.test(u), "expected an http(s) link");
const Id = z.string().regex(ID_PATTERN, "expected cs1-NNNN or YYYYMMDD-xxxxxx");

// The .describe() texts are the data dictionary on the site's Data page (npm run docs:schema).
export const ArchiveSchema = z.strictObject({
  status: z
    .enum(["Y", "B", "E", "N"])
    .describe("Wayback Machine status: Y saved, B the site blocks archiving, E excluded, N not yet saved."),
  url: HttpUrl.optional().describe("Link to the saved copy."),
  checked: IsoDateOrTime.optional().describe("When the status was last checked."),
});

/** A source needs a link or, for the few archive rows that lost theirs, at least a headline. */
export const SourceSchema = z
  .strictObject({
    url: HttpUrl.optional().describe("Link to the article, post or report. A few archive rows lost theirs and keep only a headline."),
    title: z.string().min(1).max(300).optional().describe("Headline as published."),
    publisher: z.string().min(1).optional().describe("Who published it: a news outlet, utility or agency, or the site's domain."),
    published: IsoDateOrTime.optional().describe("When it was published."),
    archive: ArchiveSchema.optional().describe("Its copy in the Wayback Machine. Absent: not checked."),
  })
  .refine((s) => s.url !== undefined || s.title !== undefined, "a source needs a url or a title");

export const PRECISIONS = ["point", "city", "region", "country"] as const;
export const GeoSchema = z
  .strictObject({
    lat: z.number().min(-90).max(90).describe("Latitude, WGS 84."),
    lon: z.number().min(-180).max(180).describe("Longitude, WGS 84."),
    precision: z
      .enum(PRECISIONS)
      .describe("How exact the point is: point (the spot), city (the town), region (only the region is known) or country."),
    source: z
      .enum(["geonames", "override", "manual"])
      .describe("Where the point came from: the GeoNames gazetteer, a reviewed correction, or placed by hand."),
    geonames_id: z.number().int().positive().optional().describe("The GeoNames place the point was taken from."),
  })
  .refine((g) => !(g.lat === 0 && g.lon === 0), "geo at 0,0 is not a place");

export const PlaceSchema = z.strictObject({
  city: z.string().min(1).optional().describe("Town or city, as written in the source."),
  region: z.string().min(1).optional().describe("State, province or region: a postal code (SC, ON) where one exists."),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/, "expected an ISO 3166-1 alpha-2 country code")
    .describe("ISO 3166-1 alpha-2 country code. The UK's nations are GB with ENG, SCT, WLS or NIR as the region."),
});

export const CandidateSchema = z.strictObject({
  name: z.string().min(1),
  region: z.string().min(1).optional(),
  country: z.string().regex(/^[A-Z]{2}$/),
  lat: z.number(),
  lon: z.number(),
  geonames_id: z.number().int().positive(),
  population: z.number().int().nonnegative(),
});

/** The incident fields without the cross-field rules; IncidentSchema adds them. Exported for the data dictionary. */
export const IncidentObject = z.strictObject({
  id: Id.describe("cs1-0001 to cs1-2578 for CyberSquirrel1 archive rows; the date and a hash of the first source for others (20151223-1aceba)."),
  status: z
    .enum(["published", "merged", "retracted"])
    .describe("published; merged into another record that holds the same outage; or retracted, with a reason."),
  merged_into: Id.optional().describe("For a merged record: the id of the record it was merged into."),
  retraction_reason: z.string().min(1).optional().describe("For a retracted record: why it was taken down."),
  date: IsoDate.describe("The local date where the outage began (YYYY-MM-DD)."),
  date_precision: z.enum(["day", "month", "year"]).describe("How much of the date is known."),
  title: z.string().min(1).max(300).describe("Headline as published (for archive rows, CyberSquirrel1's Article Title)."),
  title_en: z
    .string()
    .min(1)
    .max(300)
    .optional()
    .describe("The headline in English, when it isn't in English: a machine translation, which, like the headline, belongs to its publisher and is outside our licence."),
  cause: z.enum(CAUSES).describe("What kind of thing cut the power. Each agent belongs to exactly one cause."),
  agent: z
    .string()
    .min(1)
    .optional()
    .describe("What did it, within the cause: an animal for animal, otherwise wind, transformer, car, malware and so on."),
  species: z.string().min(1).optional().describe("More detail on the agent, such as the kind of bird."),
  place: PlaceSchema.describe("Where it happened."),
  geo: GeoSchema.optional().describe("Where it sits on the map. Every published incident has one."),
  customers: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .optional()
    .describe("Customers without power at the peak. null: looked for, not reported. Absent: not checked."),
  duration_min: z
    .number()
    .nonnegative()
    .nullable()
    .optional()
    .describe("How long the outage lasted, in minutes. null: looked for, not reported. Absent: not checked."),
  targets: z.array(z.string().min(1)).optional().describe("Facilities that lost power: school, hospital, traffic_signals and so on."),
  fire: z.boolean().optional().describe("True when a fire was reported."),
  deaths: z.number().int().nonnegative().optional().describe("People killed."),
  holiday: z.boolean().optional().describe("CyberSquirrel1's Holiday column: the outage fell on a US federal holiday."),
  notes: z.string().min(1).optional().describe("Short notes in our own words."),
  sources: z.array(SourceSchema).min(1, "an incident needs at least one source").describe("Where the outage was reported."),
  origin: z
    .enum(["cs1", "intake", "tip", "lead", "manual"])
    .describe("How it got here: the CyberSquirrel1 archive, news intake, a reader's tip, a lead, or added by hand."),
  cs1_row: z.number().int().positive().optional().describe("The row in CyberSquirrel1's spreadsheet."),
  reviewed_by: z.string().min(1).optional().describe("Who approved it."),
  added: IsoDateTime.optional().describe("When the record was first published on the site."),
  updated: IsoDateOrTime.optional().describe("When the record last changed."),
});

export const INCIDENT_FIELDS = Object.keys(IncidentObject.shape) as (keyof typeof IncidentObject.shape)[];

type IncidentShape = z.infer<typeof IncidentObject>;

function statusRules(i: IncidentShape, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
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
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    if (i.agent !== undefined) {
      const agent = ref.agents[i.agent];
      if (!agent) issue(["agent"], `unknown agent "${i.agent}" (add it to data/reference/agents.json)`);
      else if (agent.cause !== i.cause) issue(["agent"], `agent "${i.agent}" belongs to cause "${agent.cause}", not "${i.cause}"`);
    }
    i.targets?.forEach((t, k) => {
      if (!ref.targets[t]) issue(["targets", k], `unknown target "${t}" (add it to data/reference/targets.json)`);
    });
    if (!ref.countries[i.place.country]) issue(["place", "country"], `unknown country "${i.place.country}" (add it to data/reference/countries.json)`);
    // T5.4 links official US reports to incidents by state code.
    if (i.place.country === "US" && i.place.region !== undefined && !ref.regions.US?.codes[i.place.region]) {
      issue(["place", "region"], `"${i.place.region}" is not a US region: a state code in data/reference/regions.json, such as NE`);
    }
  });
}
