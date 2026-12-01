import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CAUSES } from "./causes.ts";

const Alias = z
  .string()
  .min(1)
  .refine((s) => s === s.toLowerCase().trim(), "aliases are lower-case and trimmed");
const Key = z.string().regex(/^[a-z][a-z_]*$/, "keys are lower_snake_case");
const Country = z.string().regex(/^[A-Z]{2}$/, "country keys are ISO 3166-1 alpha-2");

const AgentDef = z
  .object({
    label: z.string().min(1),
    cause: z.enum(CAUSES),
    aliases: z.array(Alias),
    /** Words that name this agent and are also its species ("eagle" → bird, species Eagle). */
    species_aliases: z.array(Alias).optional(),
  })
  .strict();
const TargetDef = z.object({ label: z.string().min(1), aliases: z.array(Alias) }).strict();
const CountryDef = z
  .object({
    name: z.string().min(1),
    aliases: z.array(Alias),
    /** Names that, written as a country, mean this country and one of its regions ("scotland" → GB, SCT). */
    region_names: z.record(Alias, z.string()).optional(),
  })
  .strict();
const RegionDef = z
  .object({
    /** Postal or common abbreviation → GeoNames admin1 code. */
    codes: z.record(z.string(), z.string()),
    /** Misspelt or old abbreviations → the right key in codes. */
    aliases: z.record(z.string(), z.string()).optional(),
    /** Region values that are really another country (Guam → GU). */
    territories: z.record(z.string(), z.string()).optional(),
    /** Ambiguous values: readings to try, in order, as [country, region]. */
    suspect: z.record(z.string(), z.array(z.tuple([Country, z.string()]))).optional(),
  })
  .strict();

export const ReferenceSchema = z
  .object({
    agents: z.record(Key, AgentDef),
    targets: z.record(Key, TargetDef),
    countries: z.record(Country, CountryDef),
    regions: z.record(Country, RegionDef),
  })
  .strict();

export type Reference = z.infer<typeof ReferenceSchema>;
export type AgentDef = z.infer<typeof AgentDef>;
export type RegionDef = z.infer<typeof RegionDef>;

/** Reads and checks data/reference/{agents,targets,countries,regions}.json. */
export function loadReference(dir: string): Reference {
  const read = (name: string): unknown => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
  return ReferenceSchema.parse({
    agents: read("agents"),
    targets: read("targets"),
    countries: read("countries"),
    regions: read("regions"),
  });
}
