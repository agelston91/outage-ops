// Reads one article with the model: whether it reports a power outage and, if so, its cause, place, date and size
// (docs/PLAN.md T3.4). The prompt and model are the ones T3.3's spike chose (spikes/extraction/REPORT.md, "For
// T3.4"); the code rules below are the ones it listed: empty strings dropped before the answer is checked, a missing
// date filled from the publication date, fetched text that isn't the story read as no text, and agents kept to
// data/reference/agents.json.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { CAUSES, ExtractionSchema, MAX_QUOTE_WORDS } from "@oo/schema";
import type { Extraction, Extractor, Reference } from "@oo/schema";
import { z } from "zod";
import type { IntakeConfig } from "./config.ts";
import { LlmError, NO_USAGE, addUsage } from "./llm.ts";
import type { LlmClient, LlmUsage } from "./llm.ts";
import { withoutOutlet } from "./precluster.ts";

/** The model reads at most this much of an article. */
export const TEXT_LIMIT = 12_000;
export const DEFAULT_MODEL = "claude-sonnet-5-5";
/** The prompt's name, recorded on every queue item with the model (T4.1), so reviews count per prompt. */
export const PROMPT_VERSION = "extract-v2";
export const PROMPT_FILE = fileURLToPath(new URL(`./prompts/${PROMPT_VERSION}.md`, import.meta.url));
/**
 * What the model answers (extract-v2, T4.1b): the extraction, with the headline's English (null when the headline is
 * English), the English of the copy group's other headlines it was given, one each, and every quote paired with its
 * English, so a quote and its English can't come apart. extractIncident splits it into the stored extraction and the
 * articles' title_en; nothing about the English fails a reading.
 */
export const ReadingSchema = ExtractionSchema.omit({ evidence: true, evidence_en: true }).extend({
  title_en: z.string().nullable(),
  titles_en: z.array(z.strictObject({ title: z.string(), en: z.string().nullable() })),
  evidence: z.array(z.strictObject({ quote: z.string(), en: z.string().nullable() })).max(3),
});
export type Reading = z.infer<typeof ReadingSchema>;
/** The answer's shape, as structured outputs take it. */
export const EXTRACTION_JSON_SCHEMA: object = zodOutputFormat(ReadingSchema).schema;

export type ExtractInput = {
  url: string;
  title: string;
  text?: string;
  published?: string;
  domain?: string;
  /** The copy group's other distinct headlines, read in the same call so each gets its own English. */
  otherTitles?: readonly string[];
};
export type ExtractOptions = {
  model?: string;
  /** The IANA time zone of a place, for the local publication date; UTC when unknown. */
  timeZoneOf?: (place: Extraction["place"]) => string | undefined;
};
export type ExtractResult = {
  extraction: Extraction;
  /** The headline's English: null when it is English; undefined when the answer gave none (translation_dropped). */
  titleEn: string | null | undefined;
  /** The other headlines' English, by headline as given: one the answer left out isn't here (translation_dropped). */
  titlesEn: Map<string, string | null>;
  /** For the reviewer: what was changed or doubted (agent_unlisted:swan, text_not_story, …). */
  flags: string[];
  usage: LlmUsage;
  attempts: number;
  /** The model that answered. */
  model: string;
  /** Whether the model read the article's text, or only its headline. */
  hadText: boolean;
};

/**
 * No valid reading of the article. `fatal` means no other article will fare better (a bad key, no access);
 * `declined` means the model refused the article itself. `usage` is what the failed tries still cost.
 */
export class ExtractionError extends Error {
  override name = "ExtractionError";
  readonly url: string;
  readonly usage: LlmUsage;
  readonly fatal: boolean;
  readonly declined: boolean;
  constructor(url: string, detail: string, opts: { usage?: LlmUsage; fatal?: boolean; declined?: boolean; cause?: unknown } = {}) {
    super(`${url}: ${detail}`, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.url = url;
    this.usage = opts.usage ?? NO_USAGE;
    this.fatal = opts.fatal ?? false;
    this.declined = opts.declined ?? false;
  }
}

let promptTemplate: string | undefined;
const prompts = new WeakMap<Reference, string>();
/**
 * The system prompt (prompts/extract-v1.md, or another template) with its lists filled in from the reference data:
 * the same bytes for every article, so the API can cache it.
 */
export function systemPrompt(ref: Reference, template?: string): string {
  const cached = template === undefined ? prompts.get(ref) : undefined;
  if (cached) return cached;
  promptTemplate ??= readFileSync(PROMPT_FILE, "utf8");
  const byCause = new Map<string, string[]>();
  for (const [key, def] of Object.entries(ref.agents)) {
    const words = def.aliases.filter((w) => w !== key);
    byCause.set(def.cause, [...(byCause.get(def.cause) ?? []), words.length ? `${key} (${words.join(", ")})` : key]);
  }
  const agents = [...byCause.entries()].map(([cause, keys]) => `  - ${cause}: ${keys.join("; ")}`).join("\n");
  const filled = (template ?? promptTemplate)
    .replaceAll("{{causes}}", CAUSES.join(", "))
    .replaceAll("{{targets}}", Object.keys(ref.targets).join(", "))
    .replaceAll("{{agents_detail}}", agents)
    .trim();
  if (template === undefined) prompts.set(ref, filled);
  return filled;
}

const promptHashes = new WeakMap<Reference, string>();
/**
 * The SHA-256 of the system prompt as sent, recorded with every reading: a prompt edited in place keeps its name,
 * and a changed agent or target list changes the prompt too.
 */
export function promptSha256(ref: Reference): string {
  let hash = promptHashes.get(ref);
  if (hash === undefined) {
    hash = createHash("sha256").update(systemPrompt(ref)).digest("hex");
    promptHashes.set(ref, hash);
  }
  return hash;
}

/**
 * The setup intake reads with now (T5.2): the config's model and effort, the prompt's version and the SHA-256 of the
 * prompt as filled from the reference lists. A reading counts toward the auto-publish gate only when its setup is
 * this one: a new model, effort or prompt, or a changed cause, agent or target list, starts the count again.
 */
export function currentExtractor(config: IntakeConfig, ref: Reference): Extractor {
  return { model: config.extraction.model, effort: config.extraction.effort, prompt: PROMPT_VERSION, prompt_sha256: promptSha256(ref) };
}

/**
 * What the model is given: when and where the article ran, its headline, the copy group's other headlines (for their
 * English), and its text when there is one.
 */
export function userMessage(a: { title: string; published?: string; domain: string; otherTitles?: readonly string[] }, text: string | undefined): string {
  const lines = [`Published: ${a.published ?? "not known"}`, `Outlet: ${a.domain}`, `Headline: ${a.title}`];
  if (a.otherTitles?.length) lines.push("Other headlines for this story:", ...a.otherTitles.map((t) => `- ${t}`));
  lines.push("");
  if (text === undefined) lines.push("Only the headline is available.");
  else lines.push("Article text:", text.slice(0, TEXT_LIMIT));
  return lines.join("\n");
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "unknown";
  }
};

// The text check. A page's readable text is sometimes not the story: a menu, or a list of other videos. A story
// repeats its headline's distinctive words, so text that shares none of them is read as no text. Function words,
// page furniture, the outlet's own name and the outage words every candidate's headline has prove nothing.
const STOP = new Set(
  (
    "the and for with from that this these those have has had into over after before about amid more than are was were will been " +
    "being their they them its his her our out off not but who what when where why how new says said say all any can could would " +
    "should may might also just like then there here only some such very your you per via inc ltd llc corp com org net " +
    "los las del por para con una uno unos unas que sus tras ante sobre entre desde hasta como más " +
    "les des une aux est dans pour avec par sur sous plus " +
    "der die das und mit von den dem ein eine auf für ist sich bei nach zum zur aus " +
    "dos das nos nas com uma pelo pela " +
    "della dei degli per una con nel nella"
  ).split(" "),
);
const FURNITURE = new Set("video videos watch live news national local update updates updated breaking photos photo gallery latest today blog opinion podcast".split(" "));
const OUTAGE = new Set(
  (
    "power outage outages blackout blackouts electricity electric without lights light lose lost " +
    "luz apagon apagones corte cortes energia electrica electricidad " +
    "panne pannes courant electricite coupure " +
    "strom stromausfall apagao"
  ).split(" "),
);
/** Scripts written without spaces between words: compared two characters at a time. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** Fewer distinctive words than this ("National - Carroll Broadcasting Inc.") can't tell a story from a menu. */
const MIN_WORDS_TO_JUDGE = 4;

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
function tokens(s: string): string[] {
  const out: string[] = [];
  for (const w of fold(s).split(/[^\p{L}\p{N}]+/u)) {
    if (!w) continue;
    if (UNSPACED.test(w)) {
      const chars = [...w].filter((c) => UNSPACED.test(c));
      for (let i = 0; i + 1 < chars.length; i++) out.push(`${chars[i]}${chars[i + 1]}`);
    } else out.push(w);
  }
  return out;
}

/** The headline's words that only this story would use. */
export function distinctiveWords(title: string, domain: string): string[] {
  const outlet = new Set<string>();
  for (const label of domain.split(".")) for (const run of fold(label).match(/\p{L}+/gu) ?? []) outlet.add(run);
  const headline = withoutOutlet(title.normalize("NFKC"), domain).trim();
  // "… en la zona de Chanchamayo Correo por Diario Correo": a closing credit names the outlet, not the story.
  const credit = /\s(?:por|by)\s((?:\p{Lu}[\p{L}\p{N}.'’&-]*\s*){1,3})$/u.exec(headline);
  if (credit?.[1]) for (const w of tokens(credit[1])) outlet.add(w);
  return [...new Set(tokens(headline))].filter(
    (w) => !/^\p{N}+$/u.test(w) && (UNSPACED.test(w) || w.length >= 3) && !STOP.has(w) && !FURNITURE.has(w) && !OUTAGE.has(w) && !outlet.has(w),
  );
}

/** Whether a page's text is the story the headline names: it shares one of the headline's distinctive words. */
export function isStoryText(text: string, title: string, domain: string): boolean {
  const words = distinctiveWords(title, domain);
  if (words.length < MIN_WORDS_TO_JUDGE) return true;
  const inText = new Set(tokens(text.slice(0, TEXT_LIMIT)));
  return words.some((w) => inText.has(w));
}

/** The local date (YYYY-MM-DD) of a published time in a time zone; without one, the date as the time states it. */
export function localDate(published: string, timeZone?: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(published)) return published;
  const when = new Date(published);
  if (!Number.isFinite(when.getTime())) return published.slice(0, 10);
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(when);
      const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
      const date = `${part("year")}-${part("month")}-${part("day")}`;
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    } catch {
      // not a time zone Intl knows
    }
  }
  // An offset other than Z is the outlet's own clock, a fair guess at the local date.
  if (/[+-]\d{2}:\d{2}$/.test(published)) return published.slice(0, 10);
  return when.toISOString().slice(0, 10);
}

/** A word from the model, made safe and short for a flag. */
const flagWord = (s: string) =>
  s
    .replace(/[^\p{L}\p{N} '’-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);

const isBlank = (v: unknown) => typeof v === "string" && v.trim() === "";
/** At most 14 words and 300 characters: a longer quote keeps its start and ends with "…". */
export function shortQuote(q: string): string {
  const words = q.trim().split(/\s+/);
  const cut = words.length > MAX_QUOTE_WORDS ? `${words.slice(0, MAX_QUOTE_WORDS).join(" ")}…` : words.join(" ");
  return cut.length > 300 ? `${cut.slice(0, 299)}…` : cut;
}

/** An answer split into the extraction as it will be stored and the English that goes to the articles' headlines. */
export type CleanedAnswer = { stored: unknown; titleEn: string | null | undefined; titlesEn: Map<string, string | null>; dropped: boolean };

const QUOTE_MARKS = /["'`´“”‘’«»„‚‹›]/g;
/** A headline or quote as compared with its English: case, spaces and quote marks aside. */
export const plainText = (s: string) => s.replace(QUOTE_MARKS, "").replace(/\s+/g, " ").trim().toLowerCase();
/** A headline's English is at most 300 characters, as a headline is. */
export const shortTitle = (s: string) => (s.length > 300 ? `${s.slice(0, 299)}…` : s);
/**
 * An English as stored: null when there is nothing to add (null given, a blank, or the original again), the English
 * cut to fit otherwise, and undefined when there is no English at all, which leaves the original unchecked.
 */
export function englishOf(en: unknown, original: string, cut: (s: string) => string): string | null | undefined {
  if (en === null) return null;
  if (typeof en !== "string") return undefined;
  const t = en.trim();
  return t === "" || plainText(t) === plainText(original) ? null : cut(t);
}

/**
 * The answer as it will be stored, before it is checked, with its English apart. Structured outputs can't require "at
 * least one character", so the model may send "" for a field it means to leave out: those are dropped. Quotes are kept
 * to three, each under 15 words, and each keeps its English (evidence_en, by quote): a blank quote goes with its
 * English, and an English is cut as its quote is. The headline's English (title_en) and the other headlines' it was
 * given (titles_en, matched to them) go to the articles. A missing English leaves its headline or quote unchecked and
 * sets `dropped`; nothing about the English makes an answer invalid.
 */
export function cleanAnswer(json: unknown, headline = "", otherTitles: readonly string[] = []): CleanedAnswer {
  if (!json || typeof json !== "object" || Array.isArray(json)) return { stored: json, titleEn: undefined, titlesEn: new Map(), dropped: true };
  const a = structuredClone(json) as Record<string, unknown>;
  for (const key of ["agent", "date"]) if (isBlank(a[key])) delete a[key];
  const place = a.place;
  if (place && typeof place === "object" && !Array.isArray(place)) {
    const p = place as Record<string, unknown>;
    for (const key of ["city", "region", "country"]) {
      if (isBlank(p[key])) delete p[key];
      else if (typeof p[key] === "string") p[key] = (p[key] as string).trim();
    }
  }
  if (Array.isArray(a.targets)) a.targets = a.targets.filter((t) => !isBlank(t));
  let dropped = false;
  if (Array.isArray(a.evidence)) {
    const kept: { quote: string; en: string | null | undefined }[] = [];
    for (const pair of a.evidence) {
      // A quote that came without its pair (a plain string) is kept, unchecked.
      const p = typeof pair === "string" ? { quote: pair } : pair && typeof pair === "object" ? (pair as { quote?: unknown; en?: unknown }) : {};
      if (typeof p.quote !== "string" || p.quote.trim() === "") continue;
      const quote = shortQuote(p.quote);
      if (kept.length === 3 || kept.some((k) => k.quote === quote)) continue;
      kept.push({ quote, en: "en" in p ? englishOf(p.en, p.quote, shortQuote) : undefined });
    }
    a.evidence = kept.map((k) => k.quote);
    const checked = kept.filter((k) => k.en !== undefined);
    if (checked.length > 0) a.evidence_en = Object.fromEntries(checked.map((k) => [k.quote, k.en]));
    dropped ||= checked.length < kept.length;
  }
  const titleEn = "title_en" in a ? englishOf(a.title_en, headline, shortTitle) : undefined;
  dropped ||= titleEn === undefined;
  const titlesEn = new Map<string, string | null>();
  for (const t of Array.isArray(a.titles_en) ? a.titles_en : []) {
    if (!t || typeof t !== "object") continue;
    const { title, en } = t as { title?: unknown; en?: unknown };
    const given = typeof title === "string" ? otherTitles.find((o) => plainText(o) === plainText(title)) : undefined;
    if (given === undefined || titlesEn.has(given)) continue;
    const english = englishOf(en, given, shortTitle);
    if (english !== undefined) titlesEn.set(given, english);
  }
  dropped ||= otherTitles.some((o) => !titlesEn.has(o));
  delete a.title_en;
  delete a.titles_en;
  return { stored: a, titleEn, titlesEn, dropped };
}

/** An agent as data/reference/agents.json has it for the cause: a key, an alias or species word, or nothing. */
function normalizeAgent(e: Extraction, ref: Reference, flags: string[]): void {
  if (e.agent === undefined) return;
  const word = e.agent.trim().toLowerCase();
  const key = word.replace(/[\s-]+/g, "_");
  const own = Object.entries(ref.agents).filter(([, d]) => d.cause === e.cause);
  const found = own.find(([k, d]) => k === word || k === key || d.aliases.includes(word) || (d.species_aliases ?? []).includes(word));
  if (found) {
    e.agent = found[0];
    return;
  }
  if (e.cause === "animal") {
    e.agent = "unidentified";
    flags.push(`agent_unlisted:${flagWord(word)}`);
  } else {
    delete e.agent;
    flags.push(`agent_dropped:${flagWord(word)}`);
  }
}

function normalizeTargets(e: Extraction, ref: Reference, flags: string[]): void {
  const kept: string[] = [];
  for (const t of e.targets) {
    const word = t.trim().toLowerCase();
    const key = word.replace(/[\s-]+/g, "_");
    const found = Object.entries(ref.targets).find(([k, d]) => k === word || k === key || d.aliases.includes(word))?.[0];
    if (found) {
      if (!kept.includes(found)) kept.push(found);
    } else flags.push(`target_unlisted:${flagWord(word)}`);
  }
  e.targets = kept;
}

function normalizeCountry(e: Extraction, ref: Reference, flags: string[]): void {
  const raw = e.place.country;
  if (raw === undefined) return;
  const code = raw.trim().toUpperCase();
  const lower = raw.trim().toLowerCase();
  const found = ref.countries[code] ? code : Object.entries(ref.countries).find(([, d]) => d.aliases.includes(lower))?.[0];
  if (found) e.place.country = found;
  else {
    delete e.place.country;
    flags.push(`country_unlisted:${flagWord(code)}`);
  }
}

const DAY_MS = 86_400_000;

/** The place's time zone; a lookup that fails (no gazetteer) leaves the date to the outlet's clock or UTC. */
function zoneOf(timeZoneOf: ExtractOptions["timeZoneOf"], place: Extraction["place"]): string | undefined {
  try {
    return timeZoneOf?.(place);
  } catch {
    return undefined;
  }
}

/**
 * Reads one article. The text, when there is any and it is the story, is cut to 12,000 characters. An answer that
 * isn't valid gets one retry; a second failure, a refusal or an API error throws an ExtractionError naming the url.
 */
export async function extractIncident(input: ExtractInput, llm: LlmClient, ref: Reference, opts: ExtractOptions = {}): Promise<ExtractResult> {
  const model = opts.model ?? DEFAULT_MODEL;
  const domain = input.domain ?? hostOf(input.url);
  const flags: string[] = [];
  let text = input.text !== undefined && input.text.trim() !== "" ? input.text : undefined;
  if (text === undefined) flags.push("headline_only");
  else if (!isStoryText(text, input.title, domain)) {
    text = undefined;
    flags.push("text_not_story");
  }
  const others = [...new Set(input.otherTitles ?? [])].filter((t) => plainText(t) !== plainText(input.title));
  const args = { system: systemPrompt(ref), user: userMessage({ title: input.title, published: input.published, domain, otherTitles: others }, text), schema: EXTRACTION_JSON_SCHEMA, model };

  let usage = NO_USAGE;
  let problem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    let answer;
    try {
      answer = await llm.extract(args);
    } catch (error) {
      const failed = error instanceof LlmError ? error : undefined;
      const spent = failed?.usage ? addUsage(usage, failed.usage) : usage;
      throw new ExtractionError(input.url, (error as Error).message, { usage: spent, fatal: failed?.fatal ?? false, declined: failed?.declined ?? false, cause: error });
    }
    usage = addUsage(usage, answer.usage);
    if (answer.json === undefined) {
      problem = "the answer is not JSON";
      continue;
    }
    const cleaned = cleanAnswer(answer.json, input.title, others);
    const parsed = ExtractionSchema.safeParse(cleaned.stored);
    if (!parsed.success) {
      problem = parsed.error.issues.map((i) => `${i.path.join(".") || "(answer)"}: ${i.message}`).join("; ");
      continue;
    }
    const e = parsed.data;
    const more: string[] = [];
    normalizeAgent(e, ref, more);
    normalizeTargets(e, ref, more);
    normalizeCountry(e, ref, more);
    if (input.published) {
      const published = localDate(input.published, zoneOf(opts.timeZoneOf, e.place));
      if (e.date === undefined && ExtractionSchema.shape.date.safeParse(published).success) {
        e.date = published;
        e.date_basis = "published";
      } else if (e.date !== undefined && Date.parse(e.date) - Date.parse(published) > DAY_MS) more.push("date_after_published");
    }
    if (answer.model && answer.model !== model) more.push(`fallback_model:${flagWord(answer.model)}`);
    if (cleaned.dropped) more.push("translation_dropped");
    return {
      extraction: ExtractionSchema.parse(e),
      titleEn: cleaned.titleEn,
      titlesEn: cleaned.titlesEn,
      flags: [...flags, ...more],
      usage,
      attempts: attempt,
      model: answer.model ?? model,
      hadText: text !== undefined,
    };
  }
  throw new ExtractionError(input.url, `no valid answer after 2 tries (${problem})`, { usage });
}
