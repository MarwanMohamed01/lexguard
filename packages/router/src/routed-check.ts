import { checkRule, type CheckResult } from "@lexguard/checker";
import type { Prompt } from "@lexguard/extraction";
import type { SpanHandle } from "@lexguard/trace";
import type { CheckCache } from "./cache";
import { neuronsFor } from "./cost";
import { escalationReason, startTier, type EscalationPolicy } from "./escalation";
import type { ModelUsage, Risk, Tier } from "./router";

// One checker call, routed: cheap model first, the strong one only on an objective signal
// (escalation.ts), every decision logged. Hard cap: at most 2 model calls per check (small,
// then large), so no loop is possible (T16).

export interface Completion {
  text: string;
  usage: ModelUsage;
}

export interface TierModel {
  /** The model ID, as priced in cost.ts. */
  model: string;
  complete(prompt: Prompt): Promise<Completion>;
}

export interface RoutedCheckInput {
  rule: { id: string; text: string };
  passages: readonly string[];
  risk: Risk;
  policy: EscalationPolicy;
  tiers: Readonly<Record<Tier, TierModel>>;
  /** A fresh random nonce per model call (never reused between the two calls). */
  nonce(): string;
  /**
   * Asked before the large model is called, with the Neurons it could cost at most; false keeps
   * the small result (or "failed" when there is none). The daily budget lives behind this.
   */
  canAfford?(tier: Tier, neurons: number): boolean | Promise<boolean>;
  /** Saved model answers; a failing cache never fails a check. */
  cache?: CheckCache;
  parent?: SpanHandle;
}

export interface CallRecord {
  tier: Tier;
  model: string;
  /** null when the call threw before returning text. */
  usage: ModelUsage | null;
  neurons: number;
  error: string | null;
  /** The answer came from the cache: no model call, no Neurons, no waiting. */
  cached: boolean;
}

export interface RoutedCheck {
  result: CheckResult;
  /** The tier whose answer is in `result`. */
  tier: Tier;
  calls: CallRecord[];
  /** Why the large model was wanted (null: it was not, or it read first for a risky rule). */
  escalatedFor: string | null;
  /** The large model was wanted but unaffordable or failed, so the small answer stands. */
  keptSmall: boolean;
  neurons: number;
}

const UNREAD: CheckResult = {
  ok: false,
  promptVersion: "",
  reason: "not_json",
  message: "model call failed",
};

export async function routedCheck(input: RoutedCheckInput): Promise<RoutedCheck> {
  const calls: CallRecord[] = [];
  const first = startTier(input.policy, input.risk);
  decide(input, "initial", first, first === "large" ? "high_risk" : "default");

  const ask = async (tier: Tier): Promise<CheckResult | null> => {
    const client = input.tiers[tier];
    const span = input.parent?.child("model_call", `check ${input.rule.id} (${tier})`, {
      tier,
      model: client.model,
    });
    const seen: { usage: ModelUsage | null; text: string | null } = { usage: null, text: null };

    // A saved answer is re-checked against today's passages like a fresh one; one that no
    // longer passes (a quote that is gone) is ignored. A broken cache is never a failed check.
    const saved = await lookup(input.cache, tier, client.model);
    if (saved !== null) {
      const replay = await checkRule(input.rule, input.passages, () => Promise.resolve(saved), {
        nonce: input.nonce(),
      });
      if (replay.ok && !replay.downgraded) {
        calls.push(callRecord(tier, client.model, null, null, true));
        span?.end({ verdict: replay.verdict, cache: "hit" });
        return replay;
      }
    }

    try {
      const result = await checkRule(
        input.rule,
        input.passages,
        async (prompt) => {
          const completion = await client.complete(prompt);
          seen.usage = completion.usage;
          seen.text = completion.text;
          return completion.text;
        },
        { nonce: input.nonce() },
      );
      calls.push(callRecord(tier, client.model, seen.usage, null));
      if (seen.usage !== null) span?.recordModelUsage({ model: client.model, ...seen.usage });
      if (result.ok) span?.end({ verdict: result.verdict });
      else span?.fail(result.reason);
      // Only answers that passed the evidence check are worth keeping.
      if (result.ok && !result.downgraded && seen.text !== null) {
        await save(input.cache, tier, client.model, seen.text);
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      calls.push(callRecord(tier, client.model, seen.usage, message));
      span?.fail(message);
      return null;
    }
  };
  const total = () => calls.reduce((sum, c) => sum + c.neurons, 0);

  const firstResult = await ask(first);
  const reason = first === "small" ? escalationReason(input.policy, firstResult) : null;

  if (reason === null) {
    return {
      result: firstResult ?? UNREAD,
      tier: first,
      calls,
      escalatedFor: null,
      keptSmall: false,
      neurons: total(),
    };
  }

  const kept = (): RoutedCheck => ({
    result: firstResult ?? UNREAD,
    tier: "small",
    calls,
    escalatedFor: reason,
    keptSmall: true,
    neurons: total(),
  });

  // Worst case for the large model: the whole prompt plus a generous answer.
  if (input.canAfford !== undefined) {
    const chars = input.rule.text.length + input.passages.reduce((n, p) => n + p.length, 0);
    const worst = neuronsFor(input.tiers.large.model, {
      inputTokens: Math.ceil(chars / 3) + 700,
      outputTokens: 600,
    });
    if (!(await input.canAfford("large", worst))) {
      decide(input, "stay", "small", "unaffordable");
      return kept();
    }
  }

  decide(input, "escalate", "large", reason);
  const second = await ask("large");
  // A valid small answer beats a broken large one.
  if (second === null || (!second.ok && firstResult?.ok === true)) return kept();
  return {
    result: second,
    tier: "large",
    calls,
    escalatedFor: reason,
    keptSmall: false,
    neurons: total(),
  };
}

function callRecord(
  tier: Tier,
  model: string,
  usage: ModelUsage | null,
  error: string | null,
  cached = false,
): CallRecord {
  return {
    tier,
    model,
    usage,
    neurons: usage === null ? 0 : neuronsFor(model, usage),
    error,
    cached,
  };
}

async function lookup(
  cache: CheckCache | undefined,
  tier: Tier,
  model: string,
): Promise<string | null> {
  if (cache === undefined) return null;
  try {
    return await cache.lookup(tier, model);
  } catch {
    return null;
  }
}

async function save(
  cache: CheckCache | undefined,
  tier: Tier,
  model: string,
  text: string,
): Promise<void> {
  if (cache === undefined) return;
  try {
    await cache.save(tier, model, text);
  } catch {
    // The answer is still good; only the saving failed.
  }
}

function decide(
  input: RoutedCheckInput,
  step: "initial" | "escalate" | "stay",
  tier: Tier,
  reason: string,
): void {
  input.parent
    ?.child("decision", `route check ${input.rule.id}: ${step}`, {
      step,
      tier,
      reason,
      risk: input.risk,
      policy: input.policy.name,
    })
    .end();
}
