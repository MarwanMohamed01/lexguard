// M6 measurement (D54, D56): routing and caching on saved ContractNLI answers. Calls no model.
//   npm run m6:contractnli -w @lexguard/evals
// Reads the answer caches of the two models, scores them with the real checker code, writes:
//   results/m6-pairs.json    derived data (labels, verdicts, tokens, no contract text); the CI
//                            gate (m6.test.ts) re-scores it with the real router code;
//   results/m6-routing.json  the quality / cost / escalation table;
//   results/m6-cache.json    hit rate, wrong hits, savings.
import { checkRule, CHECK_PROMPT_VERSION } from "@lexguard/checker";
import { jaccard, normalizeText, POLICIES, shingles } from "@lexguard/router";
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { pinnedSubset } from "../extraction/dataset";
import { AnswerCache, workersAiChat, type ModelAnswer } from "../extraction/models";
import { keywordRankings } from "./baselines";
import { toPrediction } from "./checker";
import { loadContractNli } from "./load";
import {
  bootstrapDifference,
  mulberry32,
  LARGE_MODEL,
  neuronsOf,
  oracleDecision,
  policyDecision,
  randomRouting,
  replayCache,
  riskByHypothesis,
  scoreRouting,
  SMALL_MODEL,
  exactLookup,
  m6Cases,
  nearLookup,
  type CachePair,
  type Decision,
  type PairRecord,
  type TierAnswer,
} from "./m6";

const CACHE_DIR = new URL("../data/contractnli/answers/", import.meta.url);
const RESULTS = new URL("../results/", import.meta.url);

it("scores routing and caching on the saved answers", async () => {
  const train = loadContractNli("train");
  const test = loadContractNli("test");
  const docs = pinnedSubset(test.docs, 20);
  const keys = [...test.hypotheses.keys()];
  const small = new AnswerCache(workersAiChat(SMALL_MODEL).name, CHECK_PROMPT_VERSION, CACHE_DIR);
  const large = new AnswerCache(
    "groq-openai/gpt-oss-20b-json-low-t0",
    CHECK_PROMPT_VERSION,
    CACHE_DIR,
  );

  const cases = m6Cases(docs, keys, keywordRankings(docs, test.hypotheses, 50));

  const tierAnswer = async (x: (typeof cases)[number], answer: ModelAnswer | undefined) => {
    if (answer === undefined) return null;
    const result = await checkRule(x.ruleInput, x.passages, () => Promise.resolve(answer.text), {
      nonce: x.nonce,
    });
    const prediction = toPrediction(x.c, result);
    const out: TierAnswer = {
      ok: result.ok,
      verdict: result.ok ? result.verdict : "silent",
      downgraded: result.ok && result.downgraded,
      choice: prediction.choice,
      evidence: [...prediction.evidence],
      inputTokens: answer.inputTokens ?? Math.round((x.key.length + 1_500) / 3),
      outputTokens: answer.outputTokens ?? 100,
      ms: answer.ms,
    };
    return out;
  };

  const records: PairRecord[] = [];
  for (const x of cases) {
    records.push({
      nda: x.c.doc.title,
      key: x.c.key,
      gold: x.c.gold,
      small: await tierAnswer(x, small.get(x.key)),
      large: await tierAnswer(x, large.get(x.key)),
    });
  }
  const both = records.filter((r) => r.small !== null && r.large !== null);
  console.log(
    `pairs ${String(records.length)}, small answered ${String(records.filter((r) => r.small !== null).length)}, both ${String(both.length)}`,
  );
  writeFileSync(
    new URL("m6-pairs.json", RESULTS),
    `${JSON.stringify(
      {
        note: "Derived from saved model answers on the pinned ContractNLI subset (D54, D56). No contract text.",
        smallModel: SMALL_MODEL,
        largeModel: LARGE_MODEL,
        largeIsPricedAs: "Groq gpt-oss-20b answers, tokens priced as Workers AI gpt-oss-20b",
        promptVersion: CHECK_PROMPT_VERSION,
        pairs: records,
      },
      null,
      1,
    )}\n`,
  );

  // ---- routing ----
  const risk = riskByHypothesis(train, keys);
  const highRisk: Decision = (p) => risk.get(p.key) === "high";
  const never = scoreRouting("always small (gemma-4)", both, () => false);
  const always = scoreRouting("always large (gpt-oss-20b)", both, () => true);
  const oracle = scoreRouting("oracle ceiling", both, oracleDecision);
  const policies = Object.values(POLICIES).filter((p) => p.name !== "never");
  const rows = policies.map((policy) => {
    const decision = policyDecision(policy);
    const row = scoreRouting(policy.name, both, decision);
    return {
      ...row,
      random: randomRouting(both, row.escalationRate),
      versusSmall: bootstrapDifference(both, decision),
    };
  });
  const riskRow = scoreRouting("large first for 4 high-risk rules", both, () => false, {
    largeFirst: highRisk,
  });
  const riskPlus = scoreRouting(
    "large first for high-risk + broken_or_conflicts",
    both,
    policyDecision(POLICIES.broken_or_conflicts),
    { largeFirst: highRisk },
  );
  // Selection without peeking: choose on even NDAs, report on odd ones (and the reverse).
  const ndas = [...new Set(both.map((r) => r.nda))];
  const half = (parity: number) => both.filter((r) => ndas.indexOf(r.nda) % 2 === parity);
  const split = policies.map((policy) => {
    const decision = policyDecision(policy);
    return {
      policy: policy.name,
      evenNdas: scoreRouting(policy.name, half(0), decision),
      oddNdas: scoreRouting(policy.name, half(1), decision),
      smallEven: scoreRouting("small", half(0), () => false).macroF1,
      smallOdd: scoreRouting("small", half(1), () => false).macroF1,
    };
  });
  writeFileSync(
    new URL("m6-routing.json", RESULTS),
    `${JSON.stringify(
      {
        pairs: both.length,
        ndas: ndas.length,
        highRiskRules: [...risk].filter(([, v]) => v === "high").map(([k]) => k),
        baselines: { never, always, oracle },
        policies: rows,
        riskFirst: [riskRow, riskPlus],
        split,
        neuronsPerPairSmall: neuronsOf(both[0]?.small ?? (undefined as never), SMALL_MODEL),
      },
      null,
      1,
    )}\n`,
  );
  console.table(
    [never, always, ...rows, riskRow, riskPlus, oracle].map((r) => ({
      name: r.name,
      esc: r.escalationRate.toFixed(3),
      acc: r.accuracy.toFixed(3),
      macroF1: r.macroF1.toFixed(3),
      contrF1: r.contradictionF1.toFixed(3),
      evP: r.evidencePrecision.toFixed(3),
      N100: r.neuronsPer100.toFixed(1),
      s: r.secondsPerPair.toFixed(1),
      smallAccOnEsc: r.smallAccuracyOnEscalated?.toFixed(3),
      largeAccOnEsc: r.largeAccuracyOnEscalated?.toFixed(3),
    })),
  );

  // A stronger candidate, measured later (D56: gpt-oss-120b on Workers AI, run with
  // PROVIDER=workers-ai MODEL=@cf/openai/gpt-oss-120b npm run check:contractnli). Skipped until
  // its answers exist; no model is called here.
  const STRONG = "@cf/openai/gpt-oss-120b";
  const strong = new AnswerCache(workersAiChat(STRONG).name, CHECK_PROMPT_VERSION, CACHE_DIR);
  const strongRecords: PairRecord[] = [];
  for (const [i, x] of cases.entries()) {
    const answer = await tierAnswer(x, strong.get(x.key));
    const record = records[i];
    if (answer !== null && record?.small != null) strongRecords.push({ ...record, large: answer });
  }
  if (strongRecords.length >= 10) {
    const options = { largeModel: STRONG };
    const rows120 = [
      scoreRouting("always small (gemma-4)", strongRecords, () => false, options),
      scoreRouting("always large (gpt-oss-120b)", strongRecords, () => true, options),
      ...policies.map((p) => scoreRouting(p.name, strongRecords, policyDecision(p), options)),
      scoreRouting("oracle ceiling", strongRecords, oracleDecision, options),
    ];
    // The same honesty checks as for the 20b model: random routing at the same rate, and the
    // difference to always-small with an interval over NDAs (scored at the 120b price).
    const checks120 = policies.map((p) => {
      const row = scoreRouting(p.name, strongRecords, policyDecision(p), options);
      const rand = mulberry32(11);
      const draws = Array.from({ length: 200 }, () =>
        scoreRouting("random", strongRecords, () => rand() < row.escalationRate, options),
      );
      return {
        policy: p.name,
        randomMacroF1: draws.reduce((s, d) => s + d.macroF1, 0) / draws.length,
        versusSmall: bootstrapDifference(strongRecords, policyDecision(p)),
      };
    });
    writeFileSync(
      new URL("m6-routing-gpt-oss-120b.json", RESULTS),
      `${JSON.stringify({ pairs: strongRecords.length, rows: rows120, checks: checks120 }, null, 1)}\n`,
    );
    console.table(
      rows120.map((r) => ({
        name: r.name,
        pairs: r.pairs,
        esc: r.escalationRate.toFixed(3),
        acc: r.accuracy.toFixed(3),
        macroF1: r.macroF1.toFixed(3),
        contrF1: r.contradictionF1.toFixed(3),
        N100: r.neuronsPer100.toFixed(1),
        smallAccOnEsc: r.smallAccuracyOnEscalated?.toFixed(3),
        largeAccOnEsc: r.largeAccuracyOnEscalated?.toFixed(3),
      })),
    );
  }

  // ---- cache ----
  const cachePairs: CachePair[] = cases.map((x, i) => {
    const s = records[i]?.small ?? null;
    return {
      nda: x.c.doc.title,
      key: x.c.key,
      passages: x.passages,
      answer:
        s === null ? null : { verdict: s.verdict, neurons: neuronsOf(s, SMALL_MODEL), ms: s.ms },
    };
  });
  const ruleOf = (key: string) => {
    const x = cases.find((c) => c.c.key === key);
    return x?.ruleInput ?? { id: key, text: key };
  };
  const exact = () => exactLookup(ruleOf);
  const near = (threshold: number, guard: boolean) => nearLookup(ruleOf, threshold, guard);
  const cache = {
    exactOneTenant: await replayCache("exact, 1 tenant, 20 NDAs", cachePairs, exact()),
    exactTwoTenants: await replayCache("exact, 2 tenants", cachePairs, exact(), ["acme", "globex"]),
    exactRerun: await replayCache("exact, the same review twice", cachePairs, exact(), ["acme"], 2),
    near: [] as Awaited<ReturnType<typeof replayCache>>[],
  };
  for (const guard of [false, true]) {
    for (const threshold of [0.95, 0.9, 0.8, 0.7, 0.6, 0.5]) {
      cache.near.push(
        await replayCache(
          `near ${String(threshold)} ${guard ? "with" : "without"} guard`,
          cachePairs,
          near(threshold, guard),
        ),
      );
    }
  }
  // How alike are two NDAs' passages for the same rule? Best Jaccard of each pair to any earlier
  // NDA's passages for that rule (why near-duplicate hits are rare, or not).
  const byRule = new Map<string, Set<string>[]>();
  const best: number[] = [];
  for (const p of cachePairs) {
    const sh = shingles(p.passages);
    const earlier = byRule.get(p.key) ?? [];
    best.push(earlier.reduce((m, e) => Math.max(m, jaccard(sh, e)), 0));
    byRule.set(p.key, [...earlier, sh]);
  }
  const later = best.filter((_, i) => i >= keys.length);
  const similarity = {
    pairsWithAnEarlierNda: later.length,
    max: Math.max(...later),
    median: [...later].sort((a, b) => a - b)[Math.floor(later.length / 2)] ?? 0,
    atLeast: Object.fromEntries(
      [0.9, 0.7, 0.5, 0.3, 0.2, 0.1].map((t) => [String(t), later.filter((x) => x >= t).length]),
    ),
  };
  // The same question one level down: single passages (sentences) that an earlier NDA already
  // had, word for word or nearly, among the passages for the same rule.
  const seenPassages = new Map<string, { text: string; sh: Set<string> }[]>();
  let passageTotal = 0;
  let passageExact = 0;
  let passageNear = 0;
  for (const [i, p] of cachePairs.entries()) {
    const earlier = seenPassages.get(p.key) ?? [];
    for (const text of p.passages) {
      const sh = shingles([text]);
      if (i >= keys.length) {
        passageTotal++;
        if (earlier.some((e) => normalizeText(e.text) === normalizeText(text))) passageExact++;
        else if (earlier.some((e) => jaccard(sh, e.sh) >= 0.8)) passageNear++;
      }
      earlier.push({ text, sh });
    }
    seenPassages.set(p.key, earlier);
  }
  writeFileSync(
    new URL("m6-cache.json", RESULTS),
    `${JSON.stringify({ ...cache, similarity, passageLevel: { passageTotal, passageExact, passageNear } }, null, 1)}\n`,
  );
  console.table(
    [cache.exactOneTenant, cache.exactTwoTenants, cache.exactRerun, ...cache.near].map((r) => ({
      name: r.name,
      asked: r.asked,
      hits: r.hits,
      hitRate: r.hitRate.toFixed(3),
      wrong: r.wrongHits,
      wrongRate: r.wrongHitRate.toFixed(3),
      neuronsSaved: r.neuronsSaved.toFixed(1),
      sSaved: r.secondsSaved.toFixed(1),
      kinds: JSON.stringify(r.wrongKinds),
    })),
  );
}, 600_000);
