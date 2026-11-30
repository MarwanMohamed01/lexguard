import type { CheckResult } from "@lexguard/checker";
import { MemorySink, Tracer } from "@lexguard/trace";
import { describe, expect, it } from "vitest";
import {
  NEURON_PRICES,
  POLICIES,
  escalationReason,
  neuronsFor,
  routedCheck,
  startTier,
  type EscalationPolicy,
  type RoutedCheckInput,
  type TierModel,
} from "../src/index";

const RULE = { id: "nda:1", text: "All Confidential Information shall be expressly identified." };
const PASSAGES = [
  "The Receiving Party shall hold all information in confidence at all times.",
  "Confidential Information includes information that a reasonable person would see as such.",
];

const agrees = JSON.stringify({
  verdict: "agrees",
  quotes: ["shall hold all information in confidence"],
  reason: "ok",
});
const conflicts = JSON.stringify({
  verdict: "conflicts",
  quotes: ["a reasonable person would see as such"],
  reason: "not expressly identified",
});
const silent = JSON.stringify({ verdict: "silent", quotes: [], reason: "" });
// Claims "agrees" with a quote that is not in any passage: the checker downgrades it.
const invented = JSON.stringify({
  verdict: "agrees",
  quotes: ["this sentence is nowhere in the contract text"],
  reason: "",
});

class Fake implements TierModel {
  readonly prompts: string[] = [];
  constructor(
    readonly model: string,
    private readonly answers: (string | Error)[],
  ) {}
  complete(prompt: { system: string; user: string }) {
    this.prompts.push(prompt.user);
    const next = this.answers.shift();
    if (next === undefined) return Promise.reject(new Error("no scripted answer left"));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve({ text: next, usage: { inputTokens: 1_000, outputTokens: 100 } });
  }
}

const SMALL = "@cf/google/gemma-4-26b-a4b-it";
const LARGE = "@cf/openai/gpt-oss-120b";

function run(
  small: (string | Error)[],
  large: (string | Error)[],
  policy: EscalationPolicy = POLICIES.broken_or_silent,
  extra: Partial<RoutedCheckInput> = {},
) {
  const tiers = { small: new Fake(SMALL, small), large: new Fake(LARGE, large) };
  let n = 0;
  const promise = routedCheck({
    rule: RULE,
    passages: PASSAGES,
    risk: "low",
    policy,
    tiers,
    nonce: () => `nonce${String(++n).padStart(14, "0")}`,
    ...extra,
  });
  return { promise, tiers };
}

describe("routedCheck", () => {
  it("keeps a clean small answer: one call, no escalation, cost of the small model", async () => {
    const { promise, tiers } = run([agrees], []);
    const out = await promise;
    expect(out.tier).toBe("small");
    expect(out.result.ok && out.result.verdict).toBe("agrees");
    expect(out.escalatedFor).toBeNull();
    expect(out.keptSmall).toBe(false);
    expect(out.calls).toHaveLength(1);
    expect(tiers.large.prompts).toHaveLength(0);
    expect(out.neurons).toBeCloseTo((1_000 * 9_091 + 100 * 27_273) / 1_000_000, 6);
  });

  it("escalates a claim with no findable quote and uses the large answer", async () => {
    const { promise } = run([invented], [conflicts]);
    const out = await promise;
    expect(out.tier).toBe("large");
    expect(out.escalatedFor).toBe("downgraded");
    expect(out.result.ok && out.result.verdict).toBe("conflicts");
    expect(out.calls.map((c) => c.tier)).toEqual(["small", "large"]);
    // The cost of an escalated check is both calls.
    expect(out.neurons).toBeCloseTo(
      (1_000 * 9_091 + 100 * 27_273 + 1_000 * 31_818 + 100 * 68_182) / 1_000_000,
      6,
    );
  });

  it("escalates a broken form, and a thrown model error", async () => {
    const broken = await run(["not json at all"], [agrees]).promise;
    expect(broken.escalatedFor).toBe("failed");
    expect(broken.tier).toBe("large");
    const thrown = await run([new Error("429")], [agrees]).promise;
    expect(thrown.escalatedFor).toBe("failed");
    expect(thrown.calls[0]).toMatchObject({ tier: "small", error: "429", neurons: 0 });
    expect(thrown.tier).toBe("large");
  });

  it("does not escalate when the policy does not ask for it", async () => {
    const { promise, tiers } = run(["not json"], [agrees], POLICIES.never);
    const out = await promise;
    expect(out.result.ok).toBe(false);
    expect(out.escalatedFor).toBeNull();
    expect(tiers.large.prompts).toHaveLength(0);
  });

  it("escalates a silent only under a policy that distrusts silence", async () => {
    expect((await run([silent], [conflicts], POLICIES.broken).promise).tier).toBe("small");
    const out = await run([silent], [conflicts], POLICIES.broken_or_silent).promise;
    expect(out.escalatedFor).toBe("verdict_silent");
    expect(out.tier).toBe("large");
  });

  it("makes at most two model calls, however badly both models answer", async () => {
    const { promise, tiers } = run(["junk"], ["junk", "junk", "junk"]);
    const out = await promise;
    expect(out.calls).toHaveLength(2);
    expect(tiers.large.prompts).toHaveLength(1);
    expect(out.result.ok).toBe(false);
  });

  it("keeps a valid small answer when the large model fails or breaks the form", async () => {
    const throwing = await run([invented], [new Error("down")]).promise;
    expect(throwing).toMatchObject({ tier: "small", keptSmall: true, escalatedFor: "downgraded" });
    expect(throwing.result.ok).toBe(true);
    const junk = await run([invented], ["junk"]).promise;
    expect(junk).toMatchObject({ tier: "small", keptSmall: true });
    expect(junk.result.ok && junk.result.downgraded).toBe(true);
  });

  it("reports the large model's failure when both answers are broken", async () => {
    const out = await run(["junk"], ["{}"]).promise;
    expect(out.tier).toBe("large");
    expect(out.result.ok).toBe(false);
    expect(!out.result.ok && out.result.reason).toBe("schema");
  });

  it("reports failure when neither model produced a valid form", async () => {
    const out = await run([new Error("a")], [new Error("b")]).promise;
    expect(out.result.ok).toBe(false);
    expect(out.keptSmall).toBe(true);
    expect(out.calls.map((c) => c.error)).toEqual(["a", "b"]);
  });

  it("stays small when the budget refuses the large model, and says what it asked", async () => {
    const asked: [string, number][] = [];
    const { promise, tiers } = run([invented], [conflicts], POLICIES.broken, {
      canAfford: (tier, neurons) => {
        asked.push([tier, neurons]);
        return false;
      },
    });
    const out = await promise;
    expect(out).toMatchObject({ tier: "small", keptSmall: true, escalatedFor: "downgraded" });
    expect(tiers.large.prompts).toHaveLength(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.[0]).toBe("large");
    // The worst case is positive and covers more than the prompt alone.
    const chars = RULE.text.length + PASSAGES.reduce((n, p) => n + p.length, 0);
    expect(asked[0]?.[1]).toBeCloseTo(
      neuronsFor(LARGE, { inputTokens: Math.ceil(chars / 3) + 700, outputTokens: 600 }),
      6,
    );
  });

  it("asks the budget only when it is about to escalate", async () => {
    let asked = 0;
    await run([agrees], [], POLICIES.broken, {
      canAfford: () => {
        asked++;
        return true;
      },
    }).promise;
    expect(asked).toBe(0);
  });

  it("lets high-risk rules skip the small model", async () => {
    const policy: EscalationPolicy = { ...POLICIES.broken, largeFirstFor: ["high"] };
    const { promise, tiers } = run([], [agrees], policy, { risk: "high" });
    const out = await promise;
    expect(out.tier).toBe("large");
    expect(out.escalatedFor).toBeNull();
    expect(tiers.small.prompts).toHaveLength(0);
    expect(out.calls).toHaveLength(1);
    // A risky rule whose large answer is silent is not asked again.
    const silentLarge = await run(
      [],
      [silent],
      { ...policy, onVerdicts: ["silent"] },
      { risk: "high" },
    ).promise;
    expect(silentLarge.calls).toHaveLength(1);
  });

  it("logs why a risky rule went straight to the large model", async () => {
    const sink = new MemorySink();
    const tracer = new Tracer({ traceId: "t", sink, now: () => 0, newId: () => "x" });
    const parent = tracer.start("run", "review");
    const policy: EscalationPolicy = { ...POLICIES.broken, largeFirstFor: ["high"] };
    await run([], [agrees], policy, { risk: "high", parent }).promise;
    parent.end();
    await tracer.flush();
    const [first] = sink.spans.filter((s) => s.kind === "decision");
    expect(first?.attributes).toMatchObject({
      step: "initial",
      tier: "large",
      reason: "high_risk",
    });
  });

  it("uses a different nonce for every model call", async () => {
    const { promise, tiers } = run([invented], [conflicts]);
    await promise;
    const nonceOf = (prompt: string | undefined) => /nonce\d{14}/u.exec(prompt ?? "")?.[0];
    expect(nonceOf(tiers.small.prompts[0])).toBe("nonce00000000000001");
    expect(nonceOf(tiers.large.prompts[0])).toBe("nonce00000000000002");
  });

  it("logs every routing decision and model call in the trace", async () => {
    const sink = new MemorySink();
    let id = 0;
    const tracer = new Tracer({
      traceId: "t",
      sink,
      now: () => 0,
      newId: () => `s${String(++id)}`,
    });
    const parent = tracer.start("run", "review");
    const { promise } = run([invented], [conflicts], POLICIES.broken, { parent });
    await promise;
    parent.end();
    await tracer.flush();
    const decisions = sink.spans.filter((s) => s.kind === "decision");
    expect(
      decisions.map((s) => [s.attributes.step, s.attributes.tier, s.attributes.reason]),
    ).toEqual([
      ["initial", "small", "default"],
      ["escalate", "large", "downgraded"],
    ]);
    expect(decisions[0]?.attributes.policy).toBe("broken");
    const calls = sink.spans.filter((s) => s.kind === "model_call");
    expect(
      calls.map((s) => [s.attributes.tier, s.attributes.model, s.attributes.inputTokens]),
    ).toEqual([
      ["small", SMALL, 1_000],
      ["large", LARGE, 1_000],
    ]);
  });
});

describe("escalationReason and startTier", () => {
  const ok = (verdict: "agrees" | "conflicts" | "silent", downgraded = false): CheckResult => ({
    ok: true,
    promptVersion: "check/1",
    verdict,
    claimed: verdict,
    downgraded,
    evidence: [],
    ruleQuote: null,
    reason: "",
    quotesNotFound: 0,
    quotesTooShort: 0,
    labelsStripped: 0,
    noteFiltered: 0,
  });
  const fail: CheckResult = {
    ok: false,
    promptVersion: "check/1",
    reason: "not_json",
    message: "",
  };

  it("maps each signal to a reason, per policy", () => {
    expect(escalationReason(POLICIES.never, fail)).toBeNull();
    expect(escalationReason(POLICIES.never, null)).toBeNull();
    expect(escalationReason(POLICIES.never, ok("silent", true))).toBeNull();
    expect(escalationReason(POLICIES.broken, fail)).toBe("failed");
    expect(escalationReason(POLICIES.broken, null)).toBe("failed");
    expect(escalationReason(POLICIES.broken, ok("silent", true))).toBe("downgraded");
    expect(escalationReason(POLICIES.broken, ok("conflicts"))).toBeNull();
    expect(escalationReason(POLICIES.broken_or_conflicts, ok("conflicts"))).toBe(
      "verdict_conflicts",
    );
    expect(escalationReason(POLICIES.broken_or_conflicts, ok("silent"))).toBeNull();
    expect(escalationReason(POLICIES.broken_or_nonagree, ok("silent"))).toBe("verdict_silent");
    expect(escalationReason(POLICIES.broken_or_nonagree, ok("conflicts"))).toBe(
      "verdict_conflicts",
    );
    expect(escalationReason(POLICIES.broken_or_nonagree, ok("agrees"))).toBeNull();
    // A single flag at a time.
    const onlyFailure = { ...POLICIES.never, onFailure: true };
    expect(escalationReason(onlyFailure, ok("silent", true))).toBeNull();
    const onlyDowngrade = { ...POLICIES.never, onDowngrade: true };
    expect(escalationReason(onlyDowngrade, fail)).toBeNull();
  });

  it("starts large only for the listed risk levels", () => {
    const policy: EscalationPolicy = { ...POLICIES.never, largeFirstFor: ["high"] };
    expect(startTier(policy, "high")).toBe("large");
    expect(startTier(policy, "medium")).toBe("small");
    expect(startTier(POLICIES.never, "high")).toBe("small");
  });
});

describe("neuronsFor", () => {
  it("applies the per-million prices to input and output separately", () => {
    expect(neuronsFor(SMALL, { inputTokens: 1_000_000, outputTokens: 0 })).toBe(9_091);
    expect(neuronsFor(SMALL, { inputTokens: 0, outputTokens: 1_000_000 })).toBe(27_273);
    expect(neuronsFor(LARGE, { inputTokens: 2_000_000, outputTokens: 1_000_000 })).toBe(
      2 * 31_818 + 68_182,
    );
  });

  it("refuses unknown models and negative tokens instead of reporting zero", () => {
    expect(() => neuronsFor("made-up", { inputTokens: 1, outputTokens: 1 })).toThrow(RangeError);
    expect(() => neuronsFor("__proto__", { inputTokens: 1, outputTokens: 1 })).toThrow(RangeError);
    expect(() => neuronsFor(SMALL, { inputTokens: -1, outputTokens: 0 })).toThrow(RangeError);
    expect(() => neuronsFor(SMALL, { inputTokens: 0, outputTokens: -1 })).toThrow(RangeError);
  });

  it("prices both default models, the larger model above the default", () => {
    expect(Object.keys(NEURON_PRICES)).toContain(SMALL);
    expect(NEURON_PRICES[LARGE]?.input).toBeGreaterThan(NEURON_PRICES[SMALL]?.input ?? Infinity);
  });
});
