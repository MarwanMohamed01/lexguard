// Answer cache for checker calls (M6 step 3, D54/D56).
//
// What an answer depends on is the KEY: tenant, prompt version, rulebook version, model, rule
// text and the (whitespace-normalised) passages. The random nonce of the untrusted-text wrapper
// is NOT in it (it changes on every call, so no two keys would ever match). Different tenant,
// version or model means a different key: an old answer can never be served for a changed
// question (threat model T11, T14).
//
import type { Tier } from "./router";

// Exact keys can go through AI Gateway's `cf-aig-cache-key`. Near-duplicate matching (below) is
// our own and only allowed by the measurement of step 4.

declare const crypto: {
  subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> };
};
declare class TextEncoder {
  encode(input: string): Uint8Array;
}

export interface CacheScope {
  tenantId: string;
  promptVersion: string;
  rulebookVersion: string;
  /** The model that gave the answer (a small and a large answer are never mixed). */
  model: string;
}

export interface CacheRule {
  id: string;
  text: string;
}

/** NFKC, every run of whitespace becomes one space, trimmed. Case and punctuation stay. */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

// Length-prefixed fields: no value can imitate a field boundary ("a|b" + "c" vs "a" + "b|c").
const field = (value: string) => `${String(value.length)}:${value}`;

function scopeMaterial(scope: CacheScope, rule: CacheRule): string {
  const named: [string, string][] = [
    ["tenantId", scope.tenantId],
    ["promptVersion", scope.promptVersion],
    ["rulebookVersion", scope.rulebookVersion],
    ["model", scope.model],
    ["rule id", rule.id],
  ];
  for (const [name, value] of named) {
    if (value.trim() === "") throw new RangeError(`cache scope ${name} must not be empty`);
  }
  return [
    "lexguard-check-cache/1",
    scope.tenantId,
    scope.promptVersion,
    scope.rulebookVersion,
    scope.model,
    rule.id,
    normalizeText(rule.text),
  ]
    .map(field)
    .join("");
}

export function cacheMaterial(
  scope: CacheScope,
  rule: CacheRule,
  passages: readonly string[],
): string {
  return scopeMaterial(scope, rule) + passages.map((p) => field(normalizeText(p))).join("");
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The exact cache key (64 hex characters). Also usable as AI Gateway's `cf-aig-cache-key`. */
export async function cacheKey(
  scope: CacheScope,
  rule: CacheRule,
  passages: readonly string[],
): Promise<string> {
  return sha256Hex(cacheMaterial(scope, rule, passages));
}

/** Everything but the passages: near-duplicates are only compared inside one of these. */
export async function scopeKey(scope: CacheScope, rule: CacheRule): Promise<string> {
  return sha256Hex(scopeMaterial(scope, rule));
}

// ---- near-duplicates ------------------------------------------------------------------------

const words = (text: string): string[] =>
  normalizeText(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .filter((w) => w.length > 0);

/** The set of 5-word groups of a passage set (passages are joined with a break marker, which no word can contain). */
export function shingles(passages: readonly string[], size = 5): Set<string> {
  const all = passages.flatMap((p) => [...words(p), "|"]);
  const out = new Set<string>();
  // Text shorter than one group still gets one, or all short texts would look identical.
  if (all.length > 0 && all.length < size) out.add(all.join(" "));
  for (let i = 0; i + size <= all.length; i++) out.add(all.slice(i, i + size).join(" "));
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const x of a) if (b.has(x)) shared++;
  return shared / (a.size + b.size - shared);
}

// Words that flip or bound a legal meaning. A near-duplicate must contain exactly the same ones.
const RISK_WORDS = new Set([
  "not",
  "no",
  "nor",
  "never",
  "neither",
  "none",
  "without",
  "cannot",
  "shall",
  "may",
  "must",
  "should",
  "will",
  "only",
  "solely",
  "exclusively",
  "except",
  "excluding",
  "unless",
  "provided",
  "notwithstanding",
  "any",
  "all",
  "each",
  "every",
  "either",
  "both",
  "before",
  "after",
  "within",
  "prior",
  "year",
  "years",
  "month",
  "months",
  "week",
  "weeks",
  "day",
  "days",
  "indefinitely",
  "perpetual",
  "perpetuity",
  "oral",
  "orally",
  "written",
  "writing",
  "expressly",
  "implied",
  "mutual",
  "unilateral",
  "disclosing",
  "receiving",
  "terminate",
  "survive",
  "survives",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "twelve",
  "fifteen",
  "twenty",
  "thirty",
  "sixty",
  "ninety",
  "hundred",
]);

/** The risky words and every number in the text, sorted: equal profiles = same risky wording. */
export function riskProfile(passages: readonly string[]): string {
  const found: string[] = [];
  for (const p of passages) {
    for (const w of words(p)) {
      const bare = w.endsWith("n't") ? "not" : w;
      if (RISK_WORDS.has(bare) || /\d/u.test(bare)) found.push(bare);
    }
  }
  return found.sort().join(" ");
}

export interface NearHit<T> {
  value: T;
  similarity: number;
}

/**
 * Finds a stored answer for passages that are *almost* the same as the asked ones. Only entries
 * with the same scope (tenant, versions, model, rule) are compared, and with `guard` on, only
 * those whose risky words and numbers are identical.
 */
export class NearIndex<T> {
  readonly #entries = new Map<string, { sh: Set<string>; profile: string; value: T }[]>();

  add(scope: string, passages: readonly string[], value: T): void {
    const list = this.#entries.get(scope) ?? [];
    list.push({ sh: shingles(passages), profile: riskProfile(passages), value });
    this.#entries.set(scope, list);
  }

  find(
    scope: string,
    passages: readonly string[],
    options: { threshold: number; guard: boolean },
  ): NearHit<T> | null {
    const sh = shingles(passages);
    const profile = riskProfile(passages);
    let best: NearHit<T> | null = null;
    for (const entry of this.#entries.get(scope) ?? []) {
      if (options.guard && entry.profile !== profile) continue;
      const similarity = jaccard(sh, entry.sh);
      if (similarity >= options.threshold && (best === null || similarity > best.similarity)) {
        best = { value: entry.value, similarity };
      }
    }
    return best;
  }
}

// ---- the store the routed check talks to ---------------------------------------------------

export interface AnswerStore {
  get(key: string): Promise<string | null>;
  put(key: string, text: string, ttlSeconds: number): Promise<void>;
}

export class MemoryAnswerStore implements AnswerStore {
  readonly entries = new Map<string, string>();
  get(key: string): Promise<string | null> {
    return Promise.resolve(this.entries.get(key) ?? null);
  }
  put(key: string, text: string): Promise<void> {
    this.entries.set(key, text);
    return Promise.resolve();
  }
}

/** What routedCheck needs: saved model text per tier and model, nothing else. */
export interface CheckCache {
  lookup(tier: Tier, model: string): Promise<string | null>;
  save(tier: Tier, model: string, text: string): Promise<void>;
}

/** An exact-key cache for one check (one rule, one passage set, one tenant). */
export function exactCheckCache(
  store: AnswerStore,
  base: Omit<CacheScope, "model">,
  rule: CacheRule,
  passages: readonly string[],
  ttlSeconds: number,
): CheckCache {
  const keyFor = (model: string) => cacheKey({ ...base, model }, rule, passages);
  return {
    async lookup(_tier, model) {
      return store.get(await keyFor(model));
    },
    async save(_tier, model, text) {
      await store.put(await keyFor(model), text, ttlSeconds);
    },
  };
}
