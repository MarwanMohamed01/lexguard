// M6 eval logic (D54): routing and caching measured on saved model answers, no model call.
//
// Routing: every pair has an answer from a "small" model (gemma-4) and, for 200 pairs, from a
// "large" candidate (gpt-oss-20b). A policy decides from objective signals which pairs the large
// model would have re-read; the routed prediction takes the large answer for those. Cost is the
// Neuron price of the tokens each model really used.
//
// Cache: replay the pairs' real prompts and see how often a saved answer would have been served,
// and how often that saved answer differs from what the model said for this very pair.
import {
  buildCheckPrompt,
  CHECK_PROMPT_VERSION,
  type CheckResult,
  type Verdict,
} from "@lexguard/checker";
import { getRule, ndaPlaybook, ruleText } from "@lexguard/rulebook";
import {
  cacheKey,
  escalationReason,
  NearIndex,
  neuronsFor,
  scopeKey,
  type CacheScope,
  type EscalationPolicy,
} from "@lexguard/router";
import { caseNonce, checkerCases, passagesOf, TOP_K, type CheckCase } from "./checker";
import type { Choice, NliAnswer } from "./load";
import { scoreEvidence, scoreLabels, type NliCase } from "./score";

/** What was kept of one model answer (derived data, no contract text). */
export interface TierAnswer {
  ok: boolean;
  verdict: Verdict;
  downgraded: boolean;
  choice: Choice;
  /** Span indices the accepted quotes pointed at. */
  evidence: number[];
  inputTokens: number;
  outputTokens: number;
  ms: number;
}

export interface PairRecord {
  nda: string;
  key: string;
  gold: NliAnswer;
  small: TierAnswer | null;
  large: TierAnswer | null;
}

/** Which Workers AI price each measured answer set is billed at (D54). */
export const SMALL_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const LARGE_MODEL = "@cf/openai/gpt-oss-20b";

const asResult = (a: TierAnswer): CheckResult =>
  a.ok
    ? {
        ok: true,
        promptVersion: "check/1",
        verdict: a.verdict,
        claimed: a.verdict,
        downgraded: a.downgraded,
        evidence: [],
        ruleQuote: null,
        reason: "",
        quotesNotFound: 0,
        quotesTooShort: 0,
        labelsStripped: 0,
        noteFiltered: 0,
      }
    : { ok: false, promptVersion: "check/1", reason: "schema", message: "" };

export const neuronsOf = (a: TierAnswer, model: string) =>
  neuronsFor(model, { inputTokens: a.inputTokens, outputTokens: a.outputTokens });

export interface RoutingScore {
  name: string;
  pairs: number;
  escalated: number;
  escalationRate: number;
  accuracy: number;
  macroF1: number;
  contradictionF1: number;
  evidencePrecision: number;
  evidenceRecall: number;
  neuronsPer100: number;
  secondsPerPair: number;
  /** Among the escalated pairs: the small model's accuracy (the break-even for a large model),
   * and the measured large model's accuracy. */
  smallAccuracyOnEscalated: number | null;
  largeAccuracyOnEscalated: number | null;
}

export type Decision = (pair: PairRecord) => boolean;

/** The routed outcome of a decision rule over pairs that both models answered. */
export function scoreRouting(
  name: string,
  pairs: readonly PairRecord[],
  escalate: Decision,
  options: { largeFirst?: (pair: PairRecord) => boolean; largeModel?: string } = {},
): RoutingScore {
  let neurons = 0;
  let ms = 0;
  let escalated = 0;
  let smallOkOnEsc = 0;
  let largeOkOnEsc = 0;
  const cases: NliCase[] = [];
  for (const pair of pairs) {
    const { small, large } = pair;
    if (small === null || large === null) throw new Error("routing needs both answers");
    const first = options.largeFirst?.(pair) === true;
    const goes = first || escalate(pair);
    const use = goes ? large : small;
    if (!first) {
      neurons += neuronsOf(small, SMALL_MODEL);
      ms += small.ms;
    }
    if (goes) {
      neurons += neuronsOf(large, options.largeModel ?? LARGE_MODEL);
      ms += large.ms;
      if (!first) {
        escalated++;
        if (small.choice === pair.gold.choice) smallOkOnEsc++;
        if (large.choice === pair.gold.choice) largeOkOnEsc++;
      }
    }
    cases.push({ gold: pair.gold, predicted: { choice: use.choice, evidence: use.evidence } });
  }
  const labels = scoreLabels(cases);
  const evidence = scoreEvidence(cases);
  const n = pairs.length;
  return {
    name,
    pairs: n,
    escalated,
    escalationRate: n === 0 ? 0 : escalated / n,
    accuracy: labels.accuracy,
    macroF1: labels.macroF1,
    contradictionF1: labels.perClass.Contradiction.f1,
    evidencePrecision: evidence.precision,
    evidenceRecall: evidence.recall,
    neuronsPer100: n === 0 ? 0 : (neurons / n) * 100,
    secondsPerPair: n === 0 ? 0 : ms / 1000 / n,
    smallAccuracyOnEscalated: escalated === 0 ? null : smallOkOnEsc / escalated,
    largeAccuracyOnEscalated: escalated === 0 ? null : largeOkOnEsc / escalated,
  };
}

/** A router policy from the real router code, applied to the saved small answer. */
export const policyDecision =
  (policy: EscalationPolicy): Decision =>
  (pair) =>
    pair.small !== null && escalationReason(policy, asResult(pair.small)) !== null;

// Seeded generator so the random baseline is the same on every run.
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random routing at a given escalation rate: the mean of many seeded draws. */
export function randomRouting(
  pairs: readonly PairRecord[],
  rate: number,
  draws = 200,
): RoutingScore {
  const scores: RoutingScore[] = [];
  for (let seed = 1; seed <= draws; seed++) {
    const rand = mulberry32(seed);
    scores.push(scoreRouting("random", pairs, () => rand() < rate));
  }
  const mean = (pick: (s: RoutingScore) => number) =>
    scores.reduce((sum, s) => sum + pick(s), 0) / scores.length;
  return {
    name: "random",
    pairs: pairs.length,
    escalated: mean((s) => s.escalated),
    escalationRate: mean((s) => s.escalationRate),
    accuracy: mean((s) => s.accuracy),
    macroF1: mean((s) => s.macroF1),
    contradictionF1: mean((s) => s.contradictionF1),
    evidencePrecision: mean((s) => s.evidencePrecision),
    evidenceRecall: mean((s) => s.evidenceRecall),
    neuronsPer100: mean((s) => s.neuronsPer100),
    secondsPerPair: mean((s) => s.secondsPerPair),
    smallAccuracyOnEscalated: null,
    largeAccuracyOnEscalated: null,
  };
}

/** The ceiling: escalate exactly where the small answer is wrong and the large one is right. */
export const oracleDecision: Decision = (pair) =>
  pair.small !== null &&
  pair.large !== null &&
  pair.small.choice !== pair.gold.choice &&
  pair.large.choice === pair.gold.choice;

/**
 * Bootstrap interval of (routed - always small) macro F1, resampling whole NDAs (pairs of one
 * NDA share a contract, so resampling pairs would look more certain than it is).
 */
export function bootstrapDifference(
  pairs: readonly PairRecord[],
  escalate: Decision,
  draws = 1_000,
  seed = 7,
): { mean: number; low: number; high: number } {
  const byNda = new Map<string, PairRecord[]>();
  for (const p of pairs) byNda.set(p.nda, [...(byNda.get(p.nda) ?? []), p]);
  const groups = [...byNda.values()];
  const rand = mulberry32(seed);
  const diffs: number[] = [];
  for (let b = 0; b < draws; b++) {
    const sample = Array.from(
      { length: groups.length },
      () => groups[Math.floor(rand() * groups.length)] ?? [],
    ).flat();
    const routed = scoreRouting("r", sample, escalate).macroF1;
    const small = scoreRouting("s", sample, () => false).macroF1;
    diffs.push(routed - small);
  }
  diffs.sort((x, y) => x - y);
  const at = (q: number) => diffs[Math.min(diffs.length - 1, Math.floor(q * diffs.length))] ?? 0;
  return { mean: diffs.reduce((s, d) => s + d, 0) / diffs.length, low: at(0.025), high: at(0.975) };
}

// ---- cache ------------------------------------------------------------------------------------

export interface CachePair {
  nda: string;
  key: string;
  passages: string[];
  /** What the model answered for exactly this pair (null: not answered, pair skipped). */
  answer: { verdict: Verdict; neurons: number; ms: number } | null;
}

export interface CacheScore {
  name: string;
  asked: number;
  hits: number;
  hitRate: number;
  /** The saved verdict differs from what the model said for this pair. */
  wrongHits: number;
  wrongHitRate: number;
  /** "saved->fresh" verdict pairs of the wrong hits. */
  wrongKinds: Record<string, number>;
  neuronsSaved: number;
  secondsSaved: number;
}

export interface CacheLookup {
  /** Returns the saved answer for these passages, or null. Entries are per tenant and rule. */
  find(tenant: string, ruleKey: string, passages: readonly string[]): Promise<Verdict | null>;
  add(
    tenant: string,
    ruleKey: string,
    passages: readonly string[],
    verdict: Verdict,
  ): Promise<void>;
}

/** Replays `tenants` x pairs in order against a cache: a miss "calls the model" and saves. */
export async function replayCache(
  name: string,
  pairs: readonly CachePair[],
  cache: CacheLookup,
  tenants: readonly string[] = ["acme"],
  rounds = 1,
): Promise<CacheScore> {
  let asked = 0;
  let hits = 0;
  let wrong = 0;
  const wrongKinds: Record<string, number> = {};
  let neurons = 0;
  let ms = 0;
  for (let round = 0; round < rounds; round++) {
    for (const tenant of tenants) {
      for (const pair of pairs) {
        if (pair.answer === null) continue;
        asked++;
        const saved = await cache.find(tenant, pair.key, pair.passages);
        if (saved === null) {
          await cache.add(tenant, pair.key, pair.passages, pair.answer.verdict);
          continue;
        }
        hits++;
        neurons += pair.answer.neurons;
        ms += pair.answer.ms;
        if (saved !== pair.answer.verdict) {
          wrong++;
          const kind = `${saved}->${pair.answer.verdict}`;
          wrongKinds[kind] = (wrongKinds[kind] ?? 0) + 1;
        }
      }
    }
  }
  return {
    name,
    asked,
    hits,
    hitRate: asked === 0 ? 0 : hits / asked,
    wrongHits: wrong,
    wrongHitRate: hits === 0 ? 0 : wrong / hits,
    wrongKinds,
    neuronsSaved: neurons,
    secondsSaved: ms / 1000,
  };
}

/** Rules whose train labels hold the most contradictions are "high" risk (never from test). */
export function riskByHypothesis(
  train: { docs: readonly { answers: ReadonlyMap<string, NliAnswer> }[] },
  keys: readonly string[],
  highCount = 4,
): Map<string, "high" | "low"> {
  const share = (key: string) => {
    const answers = train.docs.flatMap((d) => d.answers.get(key) ?? []);
    return answers.length === 0
      ? 0
      : answers.filter((a) => a.choice === "Contradiction").length / answers.length;
  };
  const ranked = [...keys].sort((a, b) => share(b) - share(a) || (a < b ? -1 : 1));
  return new Map(keys.map((k) => [k, ranked.slice(0, highCount).includes(k) ? "high" : "low"]));
}

// ---- shared by the measurement and the CI gate ----------------------------------------------

export const RULEBOOK_VERSION = "nda@1";

type Rule = { id: string; text: string };

const scopeOf = (tenant: string): CacheScope => ({
  tenantId: tenant,
  promptVersion: CHECK_PROMPT_VERSION,
  rulebookVersion: RULEBOOK_VERSION,
  model: SMALL_MODEL,
});

/** The real exact-key cache (router code), one map, tenants told apart by the key itself. */
export function exactLookup(ruleOf: (key: string) => Rule): CacheLookup {
  const store = new Map<string, Verdict>();
  return {
    async find(tenant, key, passages) {
      return store.get(await cacheKey(scopeOf(tenant), ruleOf(key), passages)) ?? null;
    },
    async add(tenant, key, passages, verdict) {
      store.set(await cacheKey(scopeOf(tenant), ruleOf(key), passages), verdict);
    },
  };
}

/** The real near-duplicate finder (router code), with or without the risky-words guard. */
export function nearLookup(
  ruleOf: (key: string) => Rule,
  threshold: number,
  guard: boolean,
): CacheLookup {
  const index = new NearIndex<Verdict>();
  return {
    async find(tenant, key, passages) {
      const scope = await scopeKey(scopeOf(tenant), ruleOf(key));
      return index.find(scope, passages, { threshold, guard })?.value ?? null;
    },
    async add(tenant, key, passages, verdict) {
      index.add(await scopeKey(scopeOf(tenant), ruleOf(key)), passages, verdict);
    },
  };
}

/** One (NDA, rule) pair with the exact prompt input the checker saw in the saved runs. */
export interface M6Case {
  c: CheckCase;
  ruleInput: Rule;
  passages: string[];
  nonce: string;
  /** The saved-answer key: the exact user prompt. */
  key: string;
}

export function m6Cases(
  docs: Parameters<typeof checkerCases>[0],
  keys: readonly string[],
  rankings: Parameters<typeof checkerCases>[2],
): M6Case[] {
  return checkerCases(docs, keys, rankings, TOP_K).map((c) => {
    const rule = getRule(ndaPlaybook, c.ruleId);
    if (rule === undefined) throw new Error(`no playbook rule ${c.ruleId}`);
    const ruleInput = { id: c.ruleId, text: ruleText(ndaPlaybook, rule) };
    const passages = passagesOf(c);
    const nonce = caseNonce(ruleInput.text, passages);
    return {
      c,
      ruleInput,
      passages,
      nonce,
      key: buildCheckPrompt(ruleInput, passages, nonce).user,
    };
  });
}
