// M6 tests (D54, D56). Part 1: the scoring code on tiny made-up pairs (unit tests; the data
// behind the eval is never hand-made). Part 2, the CI gate: the committed per-pair data
// (evals/results/m6-pairs.json, derived from saved real answers) is re-scored with the real
// router code, with no network and no key.
import { POLICIES, escalationReason } from "@lexguard/router";
import type { CheckResult } from "@lexguard/checker";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { keywordRankings } from "./baselines";
import { contractNliAvailable, loadContractNli, type Choice } from "./load";
import {
  bootstrapDifference,
  exactLookup,
  m6Cases,
  mulberry32,
  nearLookup,
  neuronsOf,
  oracleDecision,
  policyDecision,
  randomRouting,
  replayCache,
  riskByHypothesis,
  scoreRouting,
  LARGE_MODEL,
  SMALL_MODEL,
  type CachePair,
  type PairRecord,
  type TierAnswer,
} from "./m6";
import { pinnedSubset } from "../extraction/dataset";

const answer = (choice: Choice, extra: Partial<TierAnswer> = {}): TierAnswer => ({
  ok: true,
  verdict: choice === "Entailment" ? "agrees" : choice === "Contradiction" ? "conflicts" : "silent",
  downgraded: false,
  choice,
  evidence: choice === "NotMentioned" ? [] : [1],
  inputTokens: 1_000_000,
  outputTokens: 0,
  ms: 1_000,
  ...extra,
});
const pair = (
  nda: string,
  key: string,
  gold: Choice,
  small: TierAnswer | null,
  large: TierAnswer | null,
): PairRecord => ({
  nda,
  key,
  gold: { choice: gold, evidence: gold === "NotMentioned" ? [] : [1] },
  small,
  large,
});

describe("scoreRouting", () => {
  // small is right on 1 of 2, large right on both, so escalating the wrong one pays off.
  const pairs = [
    pair("a", "nda-1", "Entailment", answer("Entailment"), answer("Entailment")),
    pair("a", "nda-2", "Contradiction", answer("NotMentioned"), answer("Contradiction")),
  ];

  it("charges the small model always and the large model only when escalated", () => {
    const small = scoreRouting("s", pairs, () => false);
    const second = scoreRouting("r", pairs, (p) => p.key === "nda-2");
    const large = scoreRouting("l", pairs, () => true);
    const smallN = neuronsOf(answer("Entailment"), SMALL_MODEL);
    const largeN = neuronsOf(answer("Entailment"), LARGE_MODEL);
    expect(small.neuronsPer100).toBeCloseTo(smallN * 100, 6);
    expect(second.neuronsPer100).toBeCloseTo(((2 * smallN + largeN) / 2) * 100, 6);
    expect(large.neuronsPer100).toBeCloseTo((smallN + largeN) * 100, 6);
    expect(second.secondsPerPair).toBeCloseTo(1.5, 6);
    expect(small.accuracy).toBe(0.5);
    expect(second.accuracy).toBe(1);
    expect(second.escalated).toBe(1);
    expect(second.escalationRate).toBe(0.5);
    expect(second.smallAccuracyOnEscalated).toBe(0);
    expect(second.largeAccuracyOnEscalated).toBe(1);
    expect(small.smallAccuracyOnEscalated).toBeNull();
  });

  it("a large-first pair pays only for the large model and is not counted as an escalation", () => {
    const first = scoreRouting("f", pairs, () => false, { largeFirst: (p) => p.key === "nda-2" });
    const smallN = neuronsOf(answer("Entailment"), SMALL_MODEL);
    const largeN = neuronsOf(answer("Entailment"), LARGE_MODEL);
    expect(first.neuronsPer100).toBeCloseTo(((smallN + largeN) / 2) * 100, 6);
    expect(first.escalated).toBe(0);
    expect(first.accuracy).toBe(1);
  });

  it("needs both answers", () => {
    expect(() =>
      scoreRouting("x", [pair("a", "k", "Entailment", answer("Entailment"), null)], () => false),
    ).toThrow("both answers");
  });

  it("the oracle escalates exactly where small is wrong and large right", () => {
    const o = scoreRouting("o", pairs, oracleDecision);
    expect(o.escalated).toBe(1);
    expect(o.accuracy).toBe(1);
    expect(
      oracleDecision(pair("a", "k", "Entailment", answer("Entailment"), answer("Entailment"))),
    ).toBe(false);
    expect(
      oracleDecision(pair("a", "k", "Entailment", answer("NotMentioned"), answer("NotMentioned"))),
    ).toBe(false);
    expect(oracleDecision(pair("a", "k", "Entailment", null, answer("Entailment")))).toBe(false);
  });

  it("random routing at rate 0 is always small and at rate 1 always large", () => {
    expect(randomRouting(pairs, 0, 5).accuracy).toBe(0.5);
    expect(randomRouting(pairs, 1, 5).accuracy).toBe(1);
    const mid = randomRouting(pairs, 0.5, 100);
    expect(mid.escalationRate).toBeGreaterThan(0.3);
    expect(mid.escalationRate).toBeLessThan(0.7);
  });

  it("a seeded generator repeats and stays in [0, 1)", () => {
    const a = mulberry32(3);
    const b = mulberry32(3);
    const xs = Array.from({ length: 50 }, () => a());
    expect(xs).toEqual(Array.from({ length: 50 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(mulberry32(4)()).not.toBe(xs[0]);
  });

  it("the bootstrap difference is zero for 'never' and positive for a helpful rule", () => {
    // Only every other NDA has a pair the large model fixes, so resampling NDAs gives a spread.
    const many = Array.from({ length: 12 }, (_, i) => {
      const nda = "n" + String(i);
      return [
        pair(nda, "nda-1", "Entailment", answer("Entailment"), answer("Entailment")),
        i % 2 === 0
          ? pair(nda, "nda-2", "Contradiction", answer("NotMentioned"), answer("Contradiction"))
          : pair(nda, "nda-2", "NotMentioned", answer("NotMentioned"), answer("NotMentioned")),
      ];
    }).flat();
    expect(bootstrapDifference(many, () => false, 50)).toEqual({ mean: 0, low: 0, high: 0 });
    const gain = bootstrapDifference(many, (p) => p.key === "nda-2", 200);
    expect(gain.mean).toBeGreaterThan(0);
    expect(gain.low).toBeLessThan(gain.mean);
    expect(gain.high).toBeGreaterThan(gain.mean);
  });

  it("policyDecision applies the real router policy to the saved small answer", () => {
    const broken = answer("Entailment", { ok: false });
    const downgraded = answer("NotMentioned", { downgraded: true });
    const conflicts = answer("Contradiction");
    const agrees = answer("Entailment");
    const p = (s: TierAnswer | null) => pair("a", "k", "Entailment", s, answer("Entailment"));
    expect(policyDecision(POLICIES.broken)(p(broken))).toBe(true);
    expect(policyDecision(POLICIES.broken)(p(downgraded))).toBe(true);
    expect(policyDecision(POLICIES.broken)(p(conflicts))).toBe(false);
    expect(policyDecision(POLICIES.broken_or_conflicts)(p(conflicts))).toBe(true);
    expect(policyDecision(POLICIES.broken_or_conflicts)(p(agrees))).toBe(false);
    expect(policyDecision(POLICIES.never)(p(broken))).toBe(false);
    expect(policyDecision(POLICIES.broken)(p(null))).toBe(false);
  });
});

describe("riskByHypothesis", () => {
  it("marks the rules with the most train contradictions, never from test", () => {
    const doc = (a: Choice, b: Choice, c: Choice) => ({
      answers: new Map([
        ["nda-1", { choice: a, evidence: [] }],
        ["nda-2", { choice: b, evidence: [] }],
        ["nda-3", { choice: c, evidence: [] }],
      ]),
    });
    const train = {
      docs: [
        doc("Contradiction", "Entailment", "Entailment"),
        doc("Contradiction", "Contradiction", "Entailment"),
      ],
    };
    const risk = riskByHypothesis(train, ["nda-1", "nda-2", "nda-3"], 2);
    expect([...risk]).toEqual([
      ["nda-1", "high"],
      ["nda-2", "high"],
      ["nda-3", "low"],
    ]);
    expect(riskByHypothesis({ docs: [] }, ["nda-1"], 1).get("nda-1")).toBe("high");
  });
});

describe("replayCache", () => {
  const rule = (key: string) => ({ id: key, text: `Rule ${key} text.` });
  const text =
    "The Receiving Party shall hold the Confidential Information in strict confidence and use it only for the Purpose";
  const pairs: CachePair[] = [
    {
      nda: "a",
      key: "nda-1",
      passages: [`${text} A.`],
      answer: { verdict: "agrees", neurons: 2, ms: 3_000 },
    },
    {
      nda: "b",
      key: "nda-1",
      passages: [`${text} A.`],
      answer: { verdict: "silent", neurons: 4, ms: 5_000 },
    },
    {
      nda: "c",
      key: "nda-2",
      passages: [`${text} A.`],
      answer: { verdict: "agrees", neurons: 1, ms: 1_000 },
    },
    { nda: "d", key: "nda-2", passages: ["x"], answer: null },
  ];

  it("counts hits, wrong hits (saved verdict differs), and the Neurons and seconds saved", async () => {
    const out = await replayCache("t", pairs, exactLookup(rule));
    // pair 2 has the same passages and rule as pair 1: a hit, but the model said silent, not agrees.
    expect(out).toMatchObject({
      asked: 3,
      hits: 1,
      wrongHits: 1,
      wrongKinds: { "agrees->silent": 1 },
    });
    expect(out.hitRate).toBeCloseTo(1 / 3, 6);
    expect(out.wrongHitRate).toBe(1);
    expect(out.neuronsSaved).toBe(4);
    expect(out.secondsSaved).toBe(5);
  });

  it("a rerun is served entirely from the cache", async () => {
    const out = await replayCache("t", pairs, exactLookup(rule), ["a"], 2);
    expect(out.asked).toBe(6);
    expect(out.hits).toBe(4);
    expect(out.neuronsSaved).toBe(2 + 4 + 1 + 4);
  });

  it("never serves one tenant from another's entries", async () => {
    const one = await replayCache("t", pairs, exactLookup(rule), ["a"]);
    const two = await replayCache("t", pairs, exactLookup(rule), ["a", "b"]);
    expect(two.asked).toBe(2 * one.asked);
    expect(two.hits).toBe(2 * one.hits);
    const nearTwo = await replayCache("t", pairs, nearLookup(rule, 0.5, true), ["a", "b"]);
    const nearOne = await replayCache("t", pairs, nearLookup(rule, 0.5, true), ["a"]);
    expect(nearOne.hits).toBeGreaterThan(0);
    expect(nearOne.hits).toBeGreaterThan(0);
    expect(nearTwo.hits).toBe(2 * nearOne.hits);
  });
});

// ---- the CI gate ------------------------------------------------------------------------------

interface Committed {
  pairs: PairRecord[];
}
const committed = JSON.parse(
  readFileSync(new URL("../results/m6-pairs.json", import.meta.url), "utf8"),
) as Committed;
const both = committed.pairs.filter((p) => p.small !== null && p.large !== null);

describe("M6 gate: routing on the committed pairs", () => {
  const small = scoreRouting("small", both, () => false);
  const large = scoreRouting("large", both, () => true);

  it("covers the 200 pairs both saved models answered, 20 NDAs of 17 rules", () => {
    expect(committed.pairs).toHaveLength(340);
    expect(both).toHaveLength(200);
    expect(new Set(committed.pairs.map((p) => p.nda)).size).toBe(20);
  });

  it("the cheap model holds its measured quality (D49): the default every route starts from", () => {
    expect(small.macroF1).toBeGreaterThanOrEqual(0.67);
    expect(small.accuracy).toBeGreaterThanOrEqual(0.77);
    expect(small.evidencePrecision).toBeGreaterThanOrEqual(0.9);
  });

  it("the large candidate costs more and is slower, so it must earn its calls", () => {
    expect(large.neuronsPer100).toBeGreaterThan(2 * small.neuronsPer100);
    expect(large.secondsPerPair).toBeGreaterThan(small.secondsPerPair);
  });

  const oracle = scoreRouting("oracle", both, oracleDecision);
  for (const policy of Object.values(POLICIES)) {
    it(`policy ${policy.name}: escalation matches an independent count, cost between the bounds`, () => {
      const row = scoreRouting(policy.name, both, policyDecision(policy));
      const wanted = both.filter((p) => {
        const s = p.small;
        if (s === null) return false;
        if (!s.ok) return policy.onFailure;
        return (
          (s.downgraded && policy.onDowngrade) ||
          (policy.onVerdicts as readonly string[]).includes(s.verdict)
        );
      }).length;
      expect(row.escalated).toBe(wanted);
      expect(row.neuronsPer100).toBeGreaterThanOrEqual(small.neuronsPer100 - 1e-9);
      expect(row.neuronsPer100).toBeLessThanOrEqual(
        small.neuronsPer100 + large.neuronsPer100 + 1e-9,
      );
      // Nothing can beat the oracle that knows where the small model is wrong.
      expect(row.macroF1).toBeLessThanOrEqual(oracle.macroF1 + 1e-9);
    });
  }

  it("the oracle ceiling is real: some pairs exist where only the large answer is right", () => {
    expect(oracle.escalated).toBeGreaterThanOrEqual(5);
    expect(oracle.macroF1).toBeGreaterThan(small.macroF1);
  });

  // The default (D56): only broken answers go up. It must cost almost nothing extra and not
  // lose quality; a policy that makes it worse fails the build.
  it("the default policy keeps quality and cost within a hair of always-small", () => {
    const row = scoreRouting("default", both, policyDecision(POLICIES.broken));
    expect(row.escalationRate).toBeLessThanOrEqual(0.05);
    expect(row.macroF1).toBeGreaterThanOrEqual(small.macroF1 - 0.01);
    expect(row.neuronsPer100).toBeLessThanOrEqual(small.neuronsPer100 * 1.1);
  });

  it("escalationReason agrees with policyDecision on every saved small answer", () => {
    for (const p of both) {
      const s = p.small;
      if (s === null) continue;
      const result: CheckResult = s.ok
        ? {
            ok: true,
            promptVersion: "check/1",
            verdict: s.verdict,
            claimed: s.verdict,
            downgraded: s.downgraded,
            evidence: [],
            ruleQuote: null,
            reason: "",
            quotesNotFound: 0,
            quotesTooShort: 0,
            labelsStripped: 0,
            noteFiltered: 0,
          }
        : { ok: false, promptVersion: "check/1", reason: "schema", message: "" };
      for (const policy of Object.values(POLICIES)) {
        expect(escalationReason(policy, result) !== null).toBe(policyDecision(policy)(p));
      }
    }
  });
});

describe.skipIf(!contractNliAvailable())("M6 gate: the cache on real ContractNLI prompts", () => {
  const test = loadContractNli("test");
  const docs = pinnedSubset(test.docs, 20);
  const keys = [...test.hypotheses.keys()];
  const cases = m6Cases(docs, keys, keywordRankings(docs, test.hypotheses, 50));
  const ruleOf = (key: string) =>
    cases.find((c) => c.c.key === key)?.ruleInput ?? { id: key, text: key };
  const pairs: CachePair[] = cases.map((x, i) => {
    const s = committed.pairs[i]?.small ?? null;
    expect(committed.pairs[i]?.key).toBe(x.c.key);
    expect(committed.pairs[i]?.nda).toBe(x.c.doc.title);
    return {
      nda: x.c.doc.title,
      key: x.c.key,
      passages: x.passages,
      answer:
        s === null ? null : { verdict: s.verdict, neurons: neuronsOf(s, SMALL_MODEL), ms: s.ms },
    };
  });

  it("the same review run twice is half hits, with no wrong answer", async () => {
    const out = await replayCache("rerun", pairs, exactLookup(ruleOf), ["acme"], 2);
    expect(out.hitRate).toBeGreaterThanOrEqual(0.5);
    expect(out.wrongHits).toBe(0);
    expect(out.neuronsSaved).toBeGreaterThan(0);
    // Timeouts are generous: under a full parallel `npm run check` (the needle test adds about
    // 20 s of CPU, M9) these replays took over 5 s; alone they take about 1 s.
  }, 60_000);

  it("two tenants with the same documents never share an entry", async () => {
    const one = await replayCache("1", pairs, exactLookup(ruleOf), ["acme"]);
    const two = await replayCache("2", pairs, exactLookup(ruleOf), ["acme", "globex"]);
    expect(two.hits).toBe(2 * one.hits);
    expect(two.wrongHits).toBe(2 * one.wrongHits);
  }, 60_000);

  it("the risky-words guard never adds wrong hits, and strict near hits are never wrong", async () => {
    for (const threshold of [0.95, 0.8, 0.6, 0.5]) {
      const loose = await replayCache("l", pairs, nearLookup(ruleOf, threshold, false));
      const guarded = await replayCache("g", pairs, nearLookup(ruleOf, threshold, true));
      expect(guarded.wrongHits).toBeLessThanOrEqual(loose.wrongHits);
      expect(guarded.hits).toBeLessThanOrEqual(loose.hits);
      if (threshold >= 0.8) expect(guarded.wrongHits).toBe(0);
    }
  }, 300_000);
});
