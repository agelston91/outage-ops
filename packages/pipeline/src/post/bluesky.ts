// T5.1b: the site's Bluesky account, through its XRPC API (bsky.social, as Bluesky's docs give it, read 26 December
// 2026): com.atproto.server.createSession with the app password, then com.atproto.repo.listRecords, createRecord,
// getRecord and putRecord on the account's own repository. No package: Node's fetch only, and no import but node:
// modules, so post.yml's send job runs this without npm ci (T3.6's split).

/** A link facet: UTF-8 byte offsets into the text. */
export type Facet = { index: { byteStart: number; byteEnd: number }; features: { $type: "app.bsky.richtext.facet#link"; uri: string }[] };
/** A link card: our page, its title and description, no thumbnail. */
export type External = { $type: "app.bsky.embed.external"; external: { uri: string; title: string; description: string } };
type StrongRef = { uri: string; cid: string };
/** What a post record holds: nothing but these. */
export type PostRecord = { text: string; facets: Facet[]; embed?: External; reply?: { root: StrongRef; parent: StrongRef }; createdAt: string };
/** A post of the account's, as a run reads it back: what it links, and the post it answers. */
export type RecentPost = { uri: string; cid: string; createdAt: string; links: string[]; replyTo?: string; retraction?: boolean };
export type PostClient = { recent(since: Date): Promise<RecentPost[]>; post(record: PostRecord): Promise<StrongRef> };

/** Bluesky refused the handle or the app password (HTTP 401): every post would fail the same way. */
export class BlueskyAuthError extends Error {}
/** Bluesky asked for fewer requests (HTTP 429): the run stops, and the next one goes on. */
export class BlueskyRateLimited extends Error {}
/** Any other failure: that post waits for the next run. */
export class BlueskyHttpError extends Error {
  readonly status: number;
  /** The XRPC error's name ("RecordNotFound"), when the answer gave one in that form. */
  readonly error: string | undefined;
  constructor(what: string, status: number, error?: string) {
    super(`${what}: HTTP ${status}${error ? ` (${error})` : ""}`);
    this.status = status;
    this.error = error;
  }
}

const failure = (what: string, status: number, error?: string): Error =>
  status === 401 ? new BlueskyAuthError(`${what}: HTTP 401 (the handle or the app password was refused)`) : status === 429 ? new BlueskyRateLimited(`${what}: HTTP 429 (too many requests)`) : new BlueskyHttpError(what, status, error);

/** The failed answer's XRPC error name, when it is a plain word: never its message, which could say anything. */
async function errorName(res: Response): Promise<string | undefined> {
  try {
    const body = JSON.parse((await res.text()).slice(0, 10_000)) as { error?: unknown };
    return typeof body.error === "string" && /^[A-Za-z]{1,60}$/.test(body.error) ? body.error : undefined;
  } catch {
    return undefined;
  }
}

/** The links a post record carries: its card's and its link facets'. */
export function linksOf(value: { facets?: unknown; embed?: unknown }): string[] {
  const links = new Set<string>();
  const embed = value.embed as { external?: { uri?: unknown } } | undefined;
  if (typeof embed?.external?.uri === "string") links.add(embed.external.uri);
  for (const f of Array.isArray(value.facets) ? (value.facets as { features?: unknown }[]) : []) {
    for (const feature of Array.isArray(f?.features) ? (f.features as { uri?: unknown }[]) : []) if (typeof feature?.uri === "string") links.add(feature.uri);
  }
  return [...links];
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type BlueskyOptions = { handle: string; appPassword: string; service?: string; fetch?: Fetch };

/** Pages of 100 read at most: 30 days of 5 posts a day is two, so this only stops a runaway cursor. */
const MAX_PAGES = 20;

/**
 * The account: one session a run, made on its first request. Never prints or keeps the app password beyond the
 * session request; errors carry the method and the HTTP status only.
 */
export class BlueskyClient implements PostClient {
  readonly #handle: string;
  readonly #password: string;
  readonly #service: string;
  readonly #fetch: Fetch;
  #session: Promise<{ did: string; jwt: string }> | undefined;

  constructor(opts: BlueskyOptions) {
    this.#handle = opts.handle;
    this.#password = opts.appPassword;
    this.#service = (opts.service ?? "https://bsky.social").replace(/\/+$/, "");
    this.#fetch = opts.fetch ?? ((url, init) => fetch(url, init));
  }

  #session_(): Promise<{ did: string; jwt: string }> {
    this.#session ??= (async () => {
      const res = await this.#fetch(`${this.#service}/xrpc/com.atproto.server.createSession`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: this.#handle, password: this.#password }),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw failure("createSession", res.status);
      }
      const body = (await res.json()) as { accessJwt?: unknown; did?: unknown };
      if (typeof body.accessJwt !== "string" || typeof body.did !== "string") throw new Error("createSession: no session in the answer");
      return { did: body.did, jwt: body.accessJwt };
    })();
    return this.#session;
  }

  async #call(method: string, init: { query?: Record<string, string>; body?: unknown } = {}): Promise<Record<string, unknown>> {
    const { jwt } = await this.#session_();
    const url = new URL(`${this.#service}/xrpc/${method}`);
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
    const res = await this.#fetch(url.href, {
      method: init.body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${jwt}`, ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    if (!res.ok) throw failure(method, res.status, await errorName(res));
    return (await res.json()) as Record<string, unknown>;
  }

  /** The account's posts made since `since`: listRecords, 100 at a time, following the cursor. */
  async recent(since: Date): Promise<RecentPost[]> {
    const { did } = await this.#session_();
    const out: RecentPost[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.#call("com.atproto.repo.listRecords", { query: { repo: did, collection: "app.bsky.feed.post", limit: "100", ...(cursor ? { cursor } : {}) } });
      const records = Array.isArray(body.records) ? (body.records as { uri?: unknown; cid?: unknown; value?: Record<string, unknown> }[]) : [];
      let older = 0;
      for (const r of records) {
        const createdAt = typeof r.value?.createdAt === "string" ? r.value.createdAt : "";
        if (typeof r.uri !== "string" || typeof r.cid !== "string" || !r.value) continue;
        if (!(Date.parse(createdAt) >= since.getTime())) {
          older++;
          continue;
        }
        const parent = (r.value.reply as { parent?: { uri?: unknown } } | undefined)?.parent?.uri;
        const retraction = typeof r.value.text === "string" && r.value.text.startsWith("Retracted:");
        out.push({ uri: r.uri, cid: r.cid, createdAt, links: linksOf(r.value), ...(typeof parent === "string" ? { replyTo: parent, retraction } : {}) });
      }
      cursor = typeof body.cursor === "string" && body.cursor !== "" ? body.cursor : undefined;
      // Newest first: a page all older than `since` ends it.
      if (!cursor || (records.length > 0 && older === records.length)) break;
    }
    return out;
  }

  async post(record: PostRecord): Promise<StrongRef> {
    const { did } = await this.#session_();
    const body = await this.#call("com.atproto.repo.createRecord", { body: { repo: did, collection: "app.bsky.feed.post", record: { $type: "app.bsky.feed.post", ...record } } });
    if (typeof body.uri !== "string" || typeof body.cid !== "string") throw new Error("createRecord: no uri or cid in the answer");
    return { uri: body.uri, cid: body.cid };
  }

  /** Adds the `bot` self-label to the profile record, keeping its other fields (post.yml with label: true). */
  async labelBot(): Promise<void> {
    const { did } = await this.#session_();
    let value: Record<string, unknown> = { $type: "app.bsky.actor.profile" };
    let swap: string | undefined;
    try {
      const got = await this.#call("com.atproto.repo.getRecord", { query: { repo: did, collection: "app.bsky.actor.profile", rkey: "self" } });
      if (got.value && typeof got.value === "object") value = got.value as Record<string, unknown>;
      if (typeof got.cid === "string") swap = got.cid;
    } catch (error) {
      // A new account may have no profile record yet (RecordNotFound): one is made with the label alone, and only if
      // there is still none (swapRecord null). Any other failure stops here, so a bio is never written over.
      if (!(error instanceof BlueskyHttpError && error.error === "RecordNotFound")) throw error;
    }
    const labels = (value.labels as { values?: { val?: unknown }[] } | undefined)?.values ?? [];
    const values = labels.some((l) => l?.val === "bot") ? labels : [...labels, { val: "bot" }];
    const record = { ...value, labels: { $type: "com.atproto.label.defs#selfLabels", values } };
    await this.#call("com.atproto.repo.putRecord", { body: { repo: did, collection: "app.bsky.actor.profile", rkey: "self", swapRecord: swap ?? null, record } });
  }
}

/**
 * The account in the tests: `posts` it has already, and every record posted after them. `status(n)`, for the n-th post
 * of this client (from 1), fails it with that HTTP status; recent() fails with a status for n = 0.
 */
export class FakeClient implements PostClient {
  readonly records: PostRecord[] = [];
  readonly #posts: RecentPost[];
  readonly #status: (n: number) => number | undefined;

  constructor(opts: { posts?: RecentPost[]; status?: (n: number) => number | undefined } = {}) {
    this.#posts = [...(opts.posts ?? [])];
    this.#status = opts.status ?? (() => undefined);
  }

  async recent(since: Date): Promise<RecentPost[]> {
    const status = this.#status(0);
    if (status !== undefined) throw failure("listRecords", status);
    return this.#posts.filter((p) => Date.parse(p.createdAt) >= since.getTime()).map((p) => structuredClone(p));
  }

  async post(record: PostRecord): Promise<StrongRef> {
    const status = this.#status(this.records.length + 1 + this.#failed);
    if (status !== undefined) {
      this.#failed++;
      throw failure("createRecord", status);
    }
    this.records.push(structuredClone(record));
    const n = this.#posts.length + 1;
    const ref = { uri: `at://did:plc:fake/app.bsky.feed.post/${n}`, cid: `fake-cid-${n}` };
    this.#posts.push({ ...ref, createdAt: record.createdAt, links: linksOf(record), ...(record.reply ? { replyTo: record.reply.parent.uri, retraction: record.text.startsWith("Retracted:") } : {}) });
    return ref;
  }

  #failed = 0;
}
