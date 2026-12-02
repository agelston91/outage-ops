// The cheap first look at an article, by headline, before any model call. It drops only clear non-matches; the
// model makes the real call. The rules (data/reference/intake-rules.json) are English, so every title in another
// language is kept for the model to judge.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Article } from "./types.ts";

/**
 * Case-insensitive regular expressions tested against the title, each with the reason logged when it drops one.
 * `words` are named word lists a pattern can use as {{name}}, so every rule's guard ("unless the headline also says
 * power, transformer, in the dark…") is written once. A drop costs a story for good, so each rule starts with one.
 */
export type IntakeRules = { words?: Record<string, string>; drop: { pattern: string; reason: string }[] };

const RulesSchema = z.strictObject({
  words: z.record(z.string().regex(/^[a-z]+$/, "lower-case letters"), z.string().min(1)).optional(),
  drop: z.array(z.strictObject({ pattern: z.string().min(1), reason: z.string().min(1) })),
});

const pathOf = (path: PropertyKey[]) =>
  path.reduce<string>((s, p) => (typeof p === "number" ? `${s}[${p}]` : s ? `${s}.${String(p)}` : String(p)), "") || "(file)";

/** Checks the rules, fills in each pattern's {{words}} and checks that every pattern compiles. */
export function parseIntakeRules(raw: unknown): IntakeRules {
  const parsed = RulesSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`intake rules: ${parsed.error.issues.map((i) => `${pathOf(i.path)}: ${i.message}`).join("; ")}`);
  const words = parsed.data.words ?? {};
  const drop = parsed.data.drop.map((rule, i) => {
    const pattern = rule.pattern.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => {
      const list = words[name];
      if (list === undefined) throw new Error(`intake rules: drop[${i}].pattern: no word list "${name}"`);
      return list;
    });
    try {
      new RegExp(pattern, "i");
    } catch {
      throw new Error(`intake rules: drop[${i}].pattern: must be a valid regular expression`);
    }
    return { pattern, reason: rule.reason };
  });
  return { words, drop };
}

export const RULES_PATH = fileURLToPath(new URL("../../../../data/reference/intake-rules.json", import.meta.url));

export function loadIntakeRules(path = RULES_PATH): IntakeRules {
  return parseIntakeRules(JSON.parse(readFileSync(path, "utf8")));
}

const ENGLISH = /^(english|en(-[a-z]{2})?)$/i;
const MAX_TITLE = 500;
const compiled = new WeakMap<IntakeRules, { re: RegExp; reason: string }[]>();

/** Keep, or drop with the rule's reason. A title in another language is always kept. */
export function prefilter(a: Article, rules: IntakeRules): { keep: boolean; reason?: string } {
  if (a.language && !ENGLISH.test(a.language.trim())) return { keep: true };
  let list = compiled.get(rules);
  if (!list) {
    list = rules.drop.map((r) => ({ re: new RegExp(r.pattern, "i"), reason: r.reason }));
    compiled.set(rules, list);
  }
  const title = a.title.slice(0, MAX_TITLE);
  for (const rule of list) if (rule.re.test(title)) return { keep: false, reason: rule.reason };
  return { keep: true };
}
