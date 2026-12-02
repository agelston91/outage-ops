// The one way intake asks a model to read an article: a system prompt, the article, and the JSON schema the answer
// must follow. AnthropicLlm calls the Claude API; FakeLlm hands back answers a test chose.
//
// API notes (Claude API reference, December 2026; T3.3's spike, spikes/extraction/REPORT.md): the answer's shape
// comes from structured outputs (output_config.format with a JSON schema), not from a forced tool as T3.4's card
// planned, because a forced tool_choice is a 400 on claude-sonnet-5-5. No temperature is sent (also a 400). Effort is
// "low", the setting the spike measured. The system prompt is the same for every article, so it is cached. A
// refusal is retried on another model by the API itself (server-side fallback, "default"); the answer says which
// model read the article.
import Anthropic from "@anthropic-ai/sdk";

export type LlmUsage = {
  /** Every input token, cached or not, so a budget counts what was read. */
  input: number;
  output: number;
  /** Of `input`: tokens read from the prompt cache, and tokens written to it. */
  cacheRead: number;
  cacheWrite: number;
};
export type LlmArgs = { system: string; user: string; schema: object; model: string };
export type LlmAnswer = {
  /** The parsed answer, or undefined when the model's text isn't JSON. */
  json: unknown;
  usage: LlmUsage;
  /** The model that answered: another than the one asked for when a fallback ran. */
  model?: string;
  /** The model's raw text, when it isn't JSON. */
  text?: string;
};
export type LlmClient = { extract(args: LlmArgs): Promise<LlmAnswer> };

/**
 * A request the model or the API refused or failed: retrying the same article won't help. `fatal` means no other
 * article will fare better either (a bad key, no access, a model that doesn't exist), so a run should stop.
 * `declined` means the model (and any fallback) refused the article; `usage` is what the request still cost.
 */
export class LlmError extends Error {
  override name = "LlmError";
  readonly fatal: boolean;
  readonly declined: boolean;
  readonly usage: LlmUsage | undefined;
  constructor(message: string, opts: { fatal?: boolean; declined?: boolean; usage?: LlmUsage; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.fatal = opts.fatal ?? false;
    this.declined = opts.declined ?? false;
    this.usage = opts.usage;
  }
}

/**
 * Every input token (cached or not) and output token a reply cost. When a server-side fallback ran, the reply lists
 * each model's attempt in `iterations`, and they are added up.
 */
export function usageOf(u: Anthropic.Beta.BetaUsage): LlmUsage {
  const attempts = (u.iterations ?? []).filter((i) => i.type === "message" || i.type === "fallback_message");
  const parts =
    attempts.length > 1
      ? attempts.map((i) => ({ input: i.input_tokens, output: i.output_tokens, cacheRead: i.cache_read_input_tokens ?? 0, cacheWrite: i.cache_creation_input_tokens ?? 0 }))
      : [{ input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }];
  return parts.reduce<LlmUsage>(
    (sum, p) => ({ input: sum.input + p.input + p.cacheRead + p.cacheWrite, output: sum.output + p.output, cacheRead: sum.cacheRead + p.cacheRead, cacheWrite: sum.cacheWrite + p.cacheWrite }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );
}
/** 401 bad key, 403 no access, 404 no such model: every request would fail the same way. */
const FATAL_STATUS = new Set([401, 403, 404]);

export const addUsage = (a: LlmUsage, b: LlmUsage): LlmUsage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});
export const NO_USAGE: LlmUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** US dollars per million tokens, December 2026. Cache writes (5-minute) cost 1.25 times input. */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

/** What the tokens cost, in dollars; 0 for a model without a price here. */
export function costOf(usage: LlmUsage, model: string): number {
  const p = PRICES[model];
  if (!p) return 0;
  const fresh = usage.input - usage.cacheRead - usage.cacheWrite;
  return (fresh * p.input + usage.cacheRead * p.cacheRead + usage.cacheWrite * p.cacheWrite + usage.output * p.output) / 1e6;
}

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
/** The part of the SDK client AnthropicLlm uses (client.beta.messages), so tests can stand in for it. */
export type AnthropicMessages = { create(params: CreateParams): PromiseLike<Anthropic.Beta.BetaMessage> };

export type AnthropicLlmOptions = {
  /** Defaults to a client reading ANTHROPIC_API_KEY from this process's environment. */
  messages?: AnthropicMessages;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
};

export class AnthropicLlm implements LlmClient {
  #messages: AnthropicMessages | undefined;
  readonly #effort: "low" | "medium" | "high";
  readonly #maxTokens: number;

  constructor(opts: AnthropicLlmOptions = {}) {
    this.#messages = opts.messages;
    this.#effort = opts.effort ?? "low";
    this.#maxTokens = opts.maxTokens ?? 8000;
  }

  async extract(args: LlmArgs): Promise<LlmAnswer> {
    let res: Anthropic.Beta.BetaMessage;
    try {
      // Made here, so a missing key is this request's error rather than the caller's crash.
      // At most three tries of 90 seconds each (an answer takes a few seconds), so one stalled request can't outlast
      // a run's time limit.
      this.#messages ??= new Anthropic({ maxRetries: 2, timeout: 90_000 }).beta.messages;
      res = await this.#messages.create({
        model: args.model,
        max_tokens: this.#maxTokens,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: args.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: args.user }],
        output_config: { effort: this.#effort, format: { type: "json_schema", schema: args.schema as Record<string, unknown> } },
      });
    } catch (error) {
      // The SDK has already retried what can be retried (429, 5xx, dropped connections: APIConnectionError is an
      // APIError too). A TypeError or SyntaxError is a reply cut off or garbled while it was read: this story's bad
      // luck. Anything else failed before reaching the API, such as the client finding no key, and no later
      // request will fare better.
      const api = error instanceof Anthropic.APIError;
      const status = api ? error.status : undefined;
      const fatal = api ? status !== undefined && FATAL_STATUS.has(status) : !(error instanceof TypeError || error instanceof SyntaxError);
      throw new LlmError(`Claude API${status ? ` ${status}` : ""}: ${(error as Error).message}`, { fatal, cause: error });
    }
    const usage = usageOf(res.usage);
    if (res.stop_reason === "refusal") {
      throw new LlmError(`the model declined${res.stop_details?.category ? ` (${res.stop_details.category})` : ""}`, { declined: true, usage });
    }
    // Thinking blocks come first and carry no answer; the answer is the text.
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    try {
      return { json: JSON.parse(text), usage, model: res.model };
    } catch {
      return { json: undefined, usage, model: res.model, text: text.slice(0, 2000) };
    }
  }
}

/**
 * Hands back the answers it was given, one per call, in order: a value as the parsed answer, `undefined` as text
 * that isn't JSON, an Error thrown. With `repeat`, the last answer is given again once the others are used up.
 * Records every call.
 */
export class FakeLlm implements LlmClient {
  readonly calls: LlmArgs[] = [];
  readonly #answers: unknown[];
  readonly #model: string | undefined;
  readonly #usage: LlmUsage;
  readonly #repeat: boolean;
  #next = 0;

  constructor(answers: unknown[], opts: { model?: string; usage?: LlmUsage; repeat?: boolean } = {}) {
    this.#answers = answers;
    this.#model = opts.model;
    this.#usage = opts.usage ?? { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 };
    this.#repeat = opts.repeat ?? false;
  }

  async extract(args: LlmArgs): Promise<LlmAnswer> {
    this.calls.push(args);
    if (this.#repeat && this.#answers.length > 0) this.#next = Math.min(this.#next, this.#answers.length - 1);
    if (this.#next >= this.#answers.length) throw new Error(`FakeLlm: no answer left for call ${this.#next + 1}`);
    const answer = this.#answers[this.#next++];
    if (answer instanceof Error) throw answer;
    const usage = { ...this.#usage };
    const model = this.#model ?? args.model;
    return answer === undefined ? { json: undefined, usage, model, text: "not JSON" } : { json: structuredClone(answer), usage, model };
  }
}
