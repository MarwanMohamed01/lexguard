import type { CheckResult, Verdict } from "@lexguard/checker";
import type { Risk, Tier } from "./router";

// When does a check go from the small model to the large one? Plain code on objective signals,
// never a model (D54): a model deciding whether to trust a model has no ground truth either.
//
// Signals the checker gives for free:
//   failed     the answer did not fit the closed form (not JSON, too big, wrong fields);
//   downgraded the model claimed "agrees"/"conflicts" but no quote was found in any passage;
//   verdict    what the small model said (a "silent" can hide a missed clause; a "conflicts" is
//              the costly verdict to get wrong);
//   risk       known before the call (rule or clause risk flags).

export interface EscalationPolicy {
  name: string;
  /** Escalate when the answer is not a valid form (or the call itself failed). */
  onFailure: boolean;
  /** Escalate when the verdict was claimed without a findable quote. */
  onDowngrade: boolean;
  /** Escalate when the accepted verdict is one of these. */
  onVerdicts: readonly Verdict[];
  /** Risk levels that skip the small model. */
  largeFirstFor: readonly Risk[];
}

export const POLICIES = {
  never: { name: "never", onFailure: false, onDowngrade: false, onVerdicts: [], largeFirstFor: [] },
  broken: {
    name: "broken",
    onFailure: true,
    onDowngrade: true,
    onVerdicts: [],
    largeFirstFor: [],
  },
  broken_or_silent: {
    name: "broken_or_silent",
    onFailure: true,
    onDowngrade: true,
    onVerdicts: ["silent"],
    largeFirstFor: [],
  },
  broken_or_conflicts: {
    name: "broken_or_conflicts",
    onFailure: true,
    onDowngrade: true,
    onVerdicts: ["conflicts"],
    largeFirstFor: [],
  },
  broken_or_nonagree: {
    name: "broken_or_nonagree",
    onFailure: true,
    onDowngrade: true,
    onVerdicts: ["silent", "conflicts"],
    largeFirstFor: [],
  },
} as const satisfies Record<string, EscalationPolicy>;

/** Which model reads first. */
export function startTier(policy: EscalationPolicy, risk: Risk): Tier {
  return policy.largeFirstFor.includes(risk) ? "large" : "small";
}

/**
 * Why this small-model result should be redone by the large model, or null to keep it.
 * `result` is null when the model call itself failed (network, quota, refusal).
 */
export function escalationReason(
  policy: EscalationPolicy,
  result: CheckResult | null,
): string | null {
  if (result === null || !result.ok) return policy.onFailure ? "failed" : null;
  if (result.downgraded && policy.onDowngrade) return "downgraded";
  if (policy.onVerdicts.includes(result.verdict)) return `verdict_${result.verdict}`;
  return null;
}
