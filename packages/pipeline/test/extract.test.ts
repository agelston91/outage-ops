import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ExtractionSchema, loadReference } from "@oo/schema";
import { ExtractionError, TEXT_LIMIT, extractIncident, isStoryText, localDate, systemPrompt } from "../src/intake/extract.ts";
import { AnthropicLlm, FakeLlm, LlmError } from "../src/intake/llm.ts";
import type { AnthropicMessages } from "../src/intake/llm.ts";

const ref = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));

const answer = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  is_power_outage: true,
  cause: "animal",
  agent: "squirrel",
  date: "2026-12-01",
  date_basis: "text",
  place: { city: "Topeka", region: "KS", country: "US" },
  customers: 3000,
  duration_min: 120,
  targets: ["school"],
  fire: false,
  confidence: 0.9,
  title_en: null,
  titles_en: [],
  evidence: [{ quote: "A squirrel climbed into equipment at the Elm Street substation", en: null }],
  ...over,
});
const without = (key: string, over: Record<string, unknown> = {}) => {
  const a = answer(over);
  delete a[key];
  return a;
};
/** What an extract-v2 answer is stored as: the quotes, each one's English under its quote, and no headline English. */
const stored = (a: Record<string, unknown>) => {
  const { title_en: _title, titles_en: _titles, evidence, ...rest } = a as { evidence: { quote: string; en: string | null }[] } & Record<string, unknown>;
  return ExtractionSchema.parse({ ...rest, evidence: evidence.map((p) => p.quote), evidence_en: Object.fromEntries(evidence.map((p) => [p.quote, p.en])) });
};

const story = [
  "A squirrel climbed into equipment at the Elm Street substation on Tuesday morning and cut power to about 3,000 customers in Topeka.",
  "Evergy crews restored service to most homes within two hours, the utility said, and the last customers were back on by noon.",
  "The outage closed two schools for the morning and left traffic signals dark along Wanamaker Road while crews worked.",
].join("\n\n");
const input = {
  url: "https://news.example/squirrel",
  title: "Squirrel knocks out power to 3,000 in Topeka, closing two schools",
  text: story,
  published: "2026-12-02T15:00:00Z",
};

test("a valid answer gives the parsed extraction, with the tokens it cost", async () => {
  const llm = new FakeLlm([answer()]);
  const result = await extractIncident(input, llm, ref);
  assert.deepEqual(result.extraction, stored(answer()));
  assert.equal(result.titleEn, null, "an English headline: checked, nothing to add");
  assert.deepEqual(result.flags, []);
  assert.equal(result.attempts, 1);
  assert.equal(llm.calls.length, 1);
  assert.deepEqual(result.usage, { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 });
  const [call] = llm.calls;
  assert.equal(call?.model, "claude-sonnet-5-5");
  assert.match(call?.user ?? "", /^Published: 2026-12-02T15:00:00Z\nOutlet: news\.example\nHeadline: Squirrel knocks out power/);
  assert.match(call?.user ?? "", /Article text:\nA squirrel climbed into equipment/);
});

test("an invalid answer, then a valid one, takes one retry", async () => {
  const llm = new FakeLlm([answer({ is_power_outage: "yes" }), answer()]);
  const result = await extractIncident(input, llm, ref);
  assert.equal(result.attempts, 2);
  assert.equal(llm.calls.length, 2);
  assert.equal(result.extraction.is_power_outage, true);
  assert.deepEqual(result.usage, { input: 2000, output: 200, cacheRead: 0, cacheWrite: 0 });
});

test("two invalid answers throw an ExtractionError naming the url", async () => {
  const llm = new FakeLlm([answer({ cause: "squirrel" }), undefined]);
  await assert.rejects(extractIncident(input, llm, ref), (error: unknown) => {
    assert.ok(error instanceof ExtractionError);
    assert.equal(error.url, input.url);
    assert.match(error.message, /https:\/\/news\.example\/squirrel/);
    assert.match(error.message, /not JSON|cause/);
    return true;
  });
  assert.equal(llm.calls.length, 2);
});

test("a refusal or an API failure is an ExtractionError at once, without a retry", async () => {
  const llm = new FakeLlm([new LlmError("the model declined (cyber)")]);
  await assert.rejects(extractIncident(input, llm, ref), (error: unknown) => error instanceof ExtractionError && /declined \(cyber\)/.test(error.message));
  assert.equal(llm.calls.length, 1);
});

test("an answer from a fallback model is flagged for the reviewer", async () => {
  const result = await extractIncident(input, new FakeLlm([answer()], { model: "claude-sonnet-5" }), ref);
  assert.equal(result.model, "claude-sonnet-5");
  assert.deepEqual(result.flags, ["fallback_model:claude-sonnet-5"]);
});

test('agent "squirel" becomes unidentified with a flag; other unlisted agents are dropped with one', async () => {
  const animal = await extractIncident(input, new FakeLlm([answer({ agent: "squirel" })]), ref);
  assert.equal(animal.extraction.agent, "unidentified");
  assert.deepEqual(animal.flags, ["agent_unlisted:squirel"]);

  const weather = await extractIncident(input, new FakeLlm([answer({ cause: "weather", agent: "Hailstorm" })]), ref);
  assert.equal("agent" in weather.extraction, false);
  assert.deepEqual(weather.flags, ["agent_dropped:hailstorm"]);

  // A key of another cause is no agent of this one.
  const other = await extractIncident(input, new FakeLlm([answer({ cause: "other", agent: "unidentified" })]), ref);
  assert.equal("agent" in other.extraction, false);
  assert.deepEqual(other.flags, ["agent_dropped:unidentified"]);
});

test("an agent's alias or species becomes its key, without a flag", async () => {
  const storm = await extractIncident(input, new FakeLlm([answer({ cause: "weather", agent: "Thunderstorm" })]), ref);
  assert.equal(storm.extraction.agent, "storm");
  const eagle = await extractIncident(input, new FakeLlm([answer({ agent: "eagle" })]), ref);
  assert.equal(eagle.extraction.agent, "bird");
  const spaced = await extractIncident(input, new FakeLlm([answer({ cause: "equipment", agent: "human error" })]), ref);
  assert.equal(spaced.extraction.agent, "human_error");
  assert.deepEqual([...storm.flags, ...eagle.flags, ...spaced.flags], []);
});

test("a 30,000-character text is sent as its first 12,000", async () => {
  const long = `${story}\n\n${"More of the story. ".repeat(2000)}`.slice(0, 30_000);
  assert.equal(long.length, 30_000);
  const llm = new FakeLlm([answer()]);
  await extractIncident({ ...input, text: long }, llm, ref);
  const user = llm.calls[0]?.user ?? "";
  assert.equal(TEXT_LIMIT, 12_000);
  assert.ok(user.endsWith(`Article text:\n${long.slice(0, TEXT_LIMIT)}`));
});

test("no date in the text gives the local publication date, with date_basis published", async () => {
  const late = { ...input, published: "2026-12-02T03:30:00Z" };
  const utc = await extractIncident(late, new FakeLlm([without("date", { date_basis: "published" })]), ref);
  assert.equal(utc.extraction.date, "2026-12-02");
  assert.equal(utc.extraction.date_basis, "published");

  // 03:30 UTC is still the evening before in Kansas.
  const local = await extractIncident(late, new FakeLlm([without("date", { date_basis: "none" })]), ref, { timeZoneOf: () => "America/Chicago" });
  assert.equal(local.extraction.date, "2026-12-01");
  assert.equal(local.extraction.date_basis, "published");

  const undated = await extractIncident({ ...input, published: undefined }, new FakeLlm([without("date", { date_basis: "none" })]), ref);
  assert.equal("date" in undated.extraction, false);
  assert.equal(undated.extraction.date_basis, "none");
});

test("localDate reads a published time as the date where the outage happened", () => {
  assert.equal(localDate("2026-12-02T03:30:00Z"), "2026-12-02");
  assert.equal(localDate("2026-12-02T03:30:00Z", "America/Los_Angeles"), "2026-12-01");
  assert.equal(localDate("2026-12-02T23:30:00Z", "Asia/Taipei"), "2026-12-03");
  assert.equal(localDate("2026-12-02T03:30:00Z", "Not/AZone"), "2026-12-02");
  assert.equal(localDate("2026-12-02"), "2026-12-02");
});

test("empty strings in an answer are dropped before it is checked, so no retry is spent on them", async () => {
  const llm = new FakeLlm([answer({ agent: "", date: "", place: { city: "", region: "KS", country: "US" } })]);
  const result = await extractIncident(input, llm, ref);
  assert.equal(result.attempts, 1);
  assert.equal("agent" in result.extraction, false);
  assert.deepEqual(result.extraction.place, { region: "KS", country: "US" });
  assert.equal(result.extraction.date, "2026-12-02", "the empty date is filled from the publication date");
});

test("targets, countries and quotes are kept to what the queue accepts, with flags for what was dropped", async () => {
  const long = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
  const llm = new FakeLlm([
    answer({
      targets: ["school", "Traffic lights", "moon"],
      place: { city: "Tórshavn", country: "fo" },
      evidence: ["first quote", long, "third quote", "fourth quote"].map((quote) => ({ quote, en: null })),
    }),
  ]);
  const { extraction, flags } = await extractIncident(input, llm, ref);
  assert.deepEqual(extraction.targets, ["school", "traffic_signals"]);
  assert.deepEqual(extraction.place, { city: "Tórshavn" });
  assert.equal(extraction.evidence.length, 3);
  assert.ok(extraction.evidence.every((q) => q.split(/\s+/).length < 15));
  assert.equal(extraction.evidence[1], "one two three four five six seven eight nine ten eleven twelve thirteen fourteen…");
  assert.deepEqual(flags, ["target_unlisted:moon", "country_unlisted:FO"]);
  // The US Virgin Islands are a country of their own in countries.json, as Puerto Rico and Guam are.
  const vi = await extractIncident(input, new FakeLlm([answer({ place: { city: "Charlotte Amalie", country: "vi" } })]), ref);
  assert.deepEqual(vi.extraction.place, { city: "Charlotte Amalie", country: "VI" });

  const lower = await extractIncident(input, new FakeLlm([answer({ place: { city: "Topeka", country: "us" } })]), ref);
  assert.deepEqual(lower.extraction.place, { city: "Topeka", country: "US" });
});

const corozal = {
  url: "https://elvocero.example/iguana",
  title: "Iguana provoca apagón en Corozal",
  text: "Una iguana provocó un apagón que dejó sin luz a 4,000 clientes de LUMA en Corozal el martes por la mañana.",
  published: "2026-12-02T15:00:00Z",
};
const spanish = (over: Record<string, unknown> = {}) =>
  answer({
    place: { city: "Corozal", country: "PR" },
    title_en: "Iguana causes blackout in Corozal",
    evidence: [{ quote: "Una iguana provocó un apagón", en: "An iguana caused a blackout" }],
    ...over,
  });

test("a story in another language gets its headline's English and each quote's; an English one gets null for both", async () => {
  const r = await extractIncident(corozal, new FakeLlm([spanish()]), ref);
  assert.equal(r.titleEn, "Iguana causes blackout in Corozal");
  assert.deepEqual(r.extraction.evidence, ["Una iguana provocó un apagón"]);
  assert.deepEqual(r.extraction.evidence_en, { "Una iguana provocó un apagón": "An iguana caused a blackout" });
  assert.deepEqual(r.flags, []);

  const english = await extractIncident(input, new FakeLlm([answer()]), ref);
  assert.equal(english.titleEn, null);
  assert.deepEqual(english.extraction.evidence_en, { "A squirrel climbed into equipment at the Elm Street substation": null });

  // The headline given back as its English, with other spaces, case or quote marks, is no English.
  const again = await extractIncident(input, new FakeLlm([answer({ title_en: ` "squirrel knocks out power to 3,000 in  Topeka, closing two schools" ` })]), ref);
  assert.equal(again.titleEn, null);
  assert.deepEqual(again.flags, []);
  const long = await extractIncident(corozal, new FakeLlm([spanish({ title_en: "x".repeat(400) })]), ref);
  assert.equal(long.titleEn?.length, 300, "cut to 300 characters");
});

test("a blank quote, a fourth one, a blank English or a 20-word quote are read on the first try, each quote with its English", async () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `palabra${i + 1}`).join(" ");
  const twentyEn = Array.from({ length: 20 }, (_, i) => `word${i + 1}`).join(" ");
  const r = await extractIncident(
    corozal,
    new FakeLlm([
      spanish({
        evidence: [
          { quote: "  ", en: "a quote that isn't there" },
          { quote: "sin luz", en: "  " },
          { quote: twenty, en: twentyEn },
          { quote: "4,000 clientes", en: "4,000 customers" },
          { quote: "en Corozal", en: "in Corozal" },
        ],
      }),
    ]),
    ref,
  );
  assert.equal(r.attempts, 1);
  const cut = `${twenty.split(" ").slice(0, 14).join(" ")}…`;
  assert.deepEqual(r.extraction.evidence, ["sin luz", cut, "4,000 clientes"]);
  assert.deepEqual(r.extraction.evidence_en, { "sin luz": null, [cut]: `${twentyEn.split(" ").slice(0, 14).join(" ")}…`, "4,000 clientes": "4,000 customers" });
  // A quote given back as its own English is nothing to add.
  const same = await extractIncident(corozal, new FakeLlm([spanish({ evidence: [{ quote: "Corozal", en: "corozal" }] })]), ref);
  assert.deepEqual(same.extraction.evidence_en, { Corozal: null });
});

test("the copy group's other headlines go in the same call, each getting its own English; one left out stays unchecked and is flagged", async () => {
  const others = ["Iguana deja sin servicio a miles en Corozal", "LUMA: iguana causó la avería en Corozal"];
  const llm = new FakeLlm([
    spanish({
      titles_en: [
        { title: "Iguana deja sin servicio a miles en Corozal", en: "Iguana leaves thousands without service in Corozal" },
        { title: "LUMA: iguana causó la avería en Corozal", en: "LUMA: iguana caused the fault in Corozal" },
        { title: "A headline it wasn't given", en: "Anything" },
      ],
    }),
  ]);
  const r = await extractIncident({ ...corozal, otherTitles: others }, llm, ref);
  assert.match(llm.calls[0]?.user ?? "", /\nHeadline: Iguana provoca apagón en Corozal\nOther headlines for this story:\n- Iguana deja sin servicio a miles en Corozal\n- LUMA: iguana causó la avería en Corozal\n/);
  assert.deepEqual([...r.titlesEn], [
    ["Iguana deja sin servicio a miles en Corozal", "Iguana leaves thousands without service in Corozal"],
    ["LUMA: iguana causó la avería en Corozal", "LUMA: iguana caused the fault in Corozal"],
  ]);
  assert.deepEqual(r.flags, []);

  const short = await extractIncident({ ...corozal, otherTitles: others }, new FakeLlm([spanish({ titles_en: [{ title: others[0], en: "Iguana leaves thousands without service in Corozal" }] })]), ref);
  assert.deepEqual([...short.titlesEn.keys()], [others[0]]);
  assert.deepEqual(short.flags, ["translation_dropped"]);
});

test("nothing about the English fails a reading: no title_en, or quotes without their English, are read on the first try and flagged", async () => {
  const noTitle = await extractIncident(corozal, new FakeLlm([without("title_en", spanish())]), ref);
  assert.equal(noTitle.attempts, 1);
  assert.equal(noTitle.titleEn, undefined, "not checked");
  assert.deepEqual(noTitle.flags, ["translation_dropped"]);
  const plain = await extractIncident(corozal, new FakeLlm([spanish({ evidence: ["Una iguana provocó un apagón"] })]), ref);
  assert.equal(plain.attempts, 1);
  assert.deepEqual(plain.extraction.evidence, ["Una iguana provocó un apagón"]);
  assert.equal(plain.extraction.evidence_en, undefined, "its quote not checked");
  assert.deepEqual(plain.flags, ["translation_dropped"]);
});

test("text that shares no distinctive word with the headline is treated as no text", async () => {
  const menu = "Atlantic Nova Scotia New Brunswick Calgary Lethbridge Kitchener Guelph Northern Ontario Sudbury North Bay Toronto Watch Weather Vancouver Politics World Latest";
  const llm = new FakeLlm([answer()]);
  const result = await extractIncident({ ...input, text: menu }, llm, ref);
  assert.match(llm.calls[0]?.user ?? "", /\nOnly the headline is available\.$/);
  assert.deepEqual(result.flags, ["text_not_story"]);

  const none = new FakeLlm([answer()]);
  const headlineOnly = await extractIncident({ ...input, text: undefined }, none, ref);
  assert.match(none.calls[0]?.user ?? "", /Only the headline is available\./);
  assert.deepEqual(headlineOnly.flags, ["headline_only"]);
});

test("isStoryText: the story's words, in any script, and never the outlet's name", () => {
  assert.equal(isStoryText(story, input.title, "news.example"), true);
  // Chinese has no spaces: its headline is compared two characters at a time.
  assert.equal(isStoryText("高雄市大寮區今天清晨發生停電事故，停電原因為松鼠誤觸電線桿。", "又是松鼠惹禍！誤觸電線桿釀火警 造成高雄大寮752戶停電", "udn.com"), true);
  // A list of other videos that shares only the channel's name.
  const videos = "Desde Diario Correo. Lambayeque: crecida del río arrastra dos buses. Papa León XIV expresa su solidaridad. Familias sepultan a sus muertos en Piura Correo.";
  assert.equal(isStoryText(videos, "Video: ¡ FUERTE TEMBLOR EN JUNÍN! Sismo de 6. 7 provoca apagones y alarma en la zona de Chanchamayo Correo por Diario Correo", "deperu.com"), false);
  // Too few words to judge ("National - Carroll Broadcasting Inc."): the text is kept.
  assert.equal(isStoryText("ABC News: storms left 160,000 homes without power.", "National - Carroll Broadcasting Inc.", "wkjc.com"), true);
  // Power words are in every candidate's headline, so they prove nothing.
  assert.equal(isStoryText("Power outage map. Report an outage. Power outages near you.", "Widespread power outage in Gatineau caused by raccoon entering substation", "ctvnews.ca"), false);
});

test("the system prompt lists every agent by cause and the place rules, and is the same for every article", async () => {
  const system = systemPrompt(ref);
  for (const key of Object.keys(ref.agents)) assert.ok(system.includes(key), `agent ${key}`);
  assert.match(system, /- animal: squirrel \(squirrels\); bird \(birds\)/);
  assert.match(system, /ENG, SCT, WLS, NIR/);
  assert.match(system, /Puerto Rico \(PR\), Guam \(GU\), the US Virgin Islands \(VI\), American Samoa \(AS\) and the Northern Mariana Islands \(MP\) are countries of their own/);
  assert.match(system, /title_en: the headline in English/);
  assert.match(system, /Latin/);
  assert.doesNotMatch(system, /\{\{/);
  const llm = new FakeLlm([answer(), answer()]);
  await extractIncident(input, llm, ref);
  await extractIncident({ ...input, url: "https://other.example/x", title: "Storm leaves 40,000 without power in Maine" }, llm, ref);
  assert.equal(llm.calls[0]?.system, llm.calls[1]?.system);
  assert.equal(llm.calls[0]?.system, system);
});

/** A stand-in for the SDK's beta.messages.create, recording what it was sent. */
function fakeMessages(reply: Record<string, unknown>): { api: AnthropicMessages; sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = [];
  const api: AnthropicMessages = {
    create: async (params) => {
      sent.push(params as unknown as Record<string, unknown>);
      return reply as never;
    },
  };
  return { api, sent };
}
const reply = (over: Record<string, unknown> = {}) => ({
  model: "claude-sonnet-5-5",
  stop_reason: "end_turn",
  content: [
    { type: "thinking", thinking: "", signature: "x" },
    { type: "text", text: JSON.stringify(answer()) },
  ],
  usage: { input_tokens: 120, output_tokens: 150, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 },
  ...over,
});

test("AnthropicLlm asks for structured output at low effort, caches the system prompt and sends no temperature", async () => {
  const { api, sent } = fakeMessages(reply());
  const llm = new AnthropicLlm({ messages: api });
  const out = await llm.extract({ system: "SYSTEM", user: "USER", schema: { type: "object" }, model: "claude-sonnet-5-5" });
  assert.deepEqual(out.json, answer());
  assert.deepEqual(out.usage, { input: 3120, output: 150, cacheRead: 3000, cacheWrite: 0 });
  assert.equal(out.model, "claude-sonnet-5-5");
  const [params] = sent;
  assert.equal(params?.model, "claude-sonnet-5-5");
  assert.deepEqual(params?.output_config, { effort: "low", format: { type: "json_schema", schema: { type: "object" } } });
  assert.deepEqual(params?.system, [{ type: "text", text: "SYSTEM", cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(params?.messages, [{ role: "user", content: "USER" }]);
  assert.equal(params?.fallbacks, "default");
  assert.deepEqual(params?.betas, ["server-side-fallback-2026-07-01"]);
  for (const absent of ["temperature", "tool_choice", "tools", "thinking"]) assert.equal(absent in (params ?? {}), false, absent);
});

test("AnthropicLlm treats a failure that isn't the API's own (no key set) as fatal for the run", async () => {
  const noKey: AnthropicMessages = {
    create: async () => {
      throw new Error("Could not resolve authentication method. Expected either apiKey or authToken to be set.");
    },
  };
  await assert.rejects(new AnthropicLlm({ messages: noKey }).extract({ system: "S", user: "U", schema: {}, model: "claude-sonnet-5-5" }), (e: unknown) => e instanceof LlmError && e.fatal);
  // A connection dropped while the reply is read (undici's "terminated") is one story's bad luck, not the run's.
  const dropped: AnthropicMessages = {
    create: async () => {
      throw new TypeError("terminated");
    },
  };
  await assert.rejects(new AnthropicLlm({ messages: dropped }).extract({ system: "S", user: "U", schema: {}, model: "claude-sonnet-5-5" }), (e: unknown) => e instanceof LlmError && !e.fatal);
});

test("a refused request's tokens are counted, and the story is marked as declined", async () => {
  const usage = { input_tokens: 120, output_tokens: 0, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 };
  const refused = new AnthropicLlm({ messages: fakeMessages(reply({ stop_reason: "refusal", stop_details: { type: "refusal", category: "general_harms" }, content: [], usage })).api });
  await assert.rejects(refused.extract({ system: "S", user: "U", schema: {}, model: "claude-sonnet-5-5" }), (e: unknown) => {
    assert.ok(e instanceof LlmError);
    assert.equal(e.declined, true);
    assert.deepEqual(e.usage, { input: 3120, output: 0, cacheRead: 3000, cacheWrite: 0 });
    return true;
  });
  const llm = new FakeLlm([new LlmError("the model declined (general_harms)", { declined: true, usage: { input: 3120, output: 0, cacheRead: 3000, cacheWrite: 0 } })]);
  await assert.rejects(extractIncident(input, llm, ref), (e: unknown) => {
    assert.ok(e instanceof ExtractionError);
    assert.equal(e.declined, true);
    assert.equal(e.usage.input, 3120);
    return true;
  });
});

test("when a fallback model read the article, the tokens of every attempt are counted", async () => {
  const iterations = [
    { type: "message", model: "claude-sonnet-5-5", input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, cache_creation: null },
    { type: "fallback_message", model: "claude-sonnet-5", input_tokens: 3200, output_tokens: 150, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null },
  ];
  const usage = { input_tokens: 3200, output_tokens: 150, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, iterations };
  const out = await new AnthropicLlm({ messages: fakeMessages(reply({ model: "claude-sonnet-5", usage })).api }).extract({ system: "S", user: "U", schema: {}, model: "claude-sonnet-5-5" });
  assert.deepEqual(out.usage, { input: 6300, output: 170, cacheRead: 3000, cacheWrite: 0 });
});

test("AnthropicLlm reports a refusal as an error and an answer that isn't JSON as no JSON", async () => {
  const refused = new AnthropicLlm({ messages: fakeMessages(reply({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber" }, content: [] })).api });
  await assert.rejects(refused.extract({ system: "S", user: "U", schema: {}, model: "claude-sonnet-5-5" }), (e: unknown) => e instanceof LlmError && /declined \(cyber\)/.test(e.message));
  const prose = new AnthropicLlm({ messages: fakeMessages(reply({ content: [{ type: "text", text: "Here is the record: {" }] })).api });
  const out = await prose.extract({ system: "S", user: "U", schema: {}, model: "claude-sonnet-5-5" });
  assert.equal(out.json, undefined);
  assert.equal(out.text, "Here is the record: {");
});
