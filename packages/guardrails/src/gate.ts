// The tool gate: per-agent allowlist + argument validation + human approval (T7, M7 step 5, D63),
// and Lexguard's own agent grants.
//
// Every tool call an agent asks for goes through `ToolGate.check`. It is allowed only if the
// policy grants that tool and scope to that agent, the arguments validate (the PARSED arguments
// are what runs), and, for a tool that needs a person's OK, a signed single-use approval matches
// this exact call. Anything else is denied with a reason, and nothing runs.
import { z } from "zod";
import { verifyApproval, type ApprovalProblem } from "./approval";
import { ToolPolicy, type AgentGrant, type DenyReason, type ToolDefinition } from "./policy";

export type GateDecision =
  | { allowed: true; tool: string; args: unknown; approvalId: string | null }
  | {
      allowed: false;
      reason: DenyReason | "approval_required" | `approval_${ApprovalProblem}`;
      message: string;
    };

export interface ApprovalSettings {
  secret: Uint8Array;
  markUsed: (id: string, expiresAt: number) => Promise<boolean>;
  now: () => number;
}

export class ToolGate {
  readonly #policy: ToolPolicy;
  readonly #approvals: ApprovalSettings;

  constructor(policy: ToolPolicy, approvals: ApprovalSettings) {
    this.#policy = policy;
    this.#approvals = approvals;
  }

  async check(
    agent: string,
    tool: string,
    args: unknown,
    context: { tenant: string; approval?: string | undefined },
  ): Promise<GateDecision> {
    const auth = this.#policy.authorize(agent, tool, args);
    if (!auth.allowed) return { allowed: false, reason: auth.reason, message: auth.message };
    if (!auth.needsApproval) return { allowed: true, tool, args: auth.args, approvalId: null };
    if (context.approval === undefined)
      return {
        allowed: false,
        reason: "approval_required",
        message: `"${tool}" needs a person's approval for this exact call`,
      };
    const { secret, markUsed, now } = this.#approvals;
    const checked = await verifyApproval(
      secret,
      context.approval,
      { tenant: context.tenant, tool, args: auth.args },
      now(),
      markUsed,
    );
    if (!checked.ok)
      return {
        allowed: false,
        reason: `approval_${checked.problem}`,
        message: `approval refused: ${checked.problem}`,
      };
    return { allowed: true, tool, args: auth.args, approvalId: checked.id };
  }
}

// ---------------------------------------------------------------------------------------------
// Lexguard's grants (D63). The readers of untrusted text (extractor, checker) get NO tools: they
// can only fill their closed forms (T1). Rules are read by code from the request's scope; the
// rulebook tools are listed for a future model-driven researcher, read scope only. The one risky
// action, sending a report outside Lexguard, needs a person's approval for the exact recipient.

const RULE_ID = /^(?:gdpr|nda):[0-9A-Za-z()/.-]{1,32}$/u;

export const LEXGUARD_TOOLS: readonly ToolDefinition[] = [
  {
    name: "rulebook.get_rule",
    scope: "read",
    args: z.strictObject({ id: z.string().max(40).regex(RULE_ID) }),
  },
  {
    name: "rulebook.list_rules",
    scope: "read",
    args: z.strictObject({
      source: z.enum(["gdpr", "nda"]),
      article: z.string().regex(/^[0-9]{1,3}$/u),
    }),
  },
  {
    name: "rulebook.search_rules",
    scope: "read",
    args: z.strictObject({
      query: z.string().min(1).max(200),
      source: z.enum(["gdpr", "nda"]).optional(),
    }),
  },
  {
    name: "report.export",
    scope: "write",
    requiresApproval: true,
    args: z.strictObject({
      documentId: z.string().regex(/^[0-9a-f-]{8,64}$/u),
      to: z.email().max(254),
    }),
  },
];

export const LEXGUARD_AGENTS: Readonly<Record<string, AgentGrant>> = {
  extractor: { tools: [], scopes: [] },
  checker: { tools: [], scopes: [] },
  researcher: {
    tools: ["rulebook.get_rule", "rulebook.list_rules", "rulebook.search_rules"],
    scopes: ["read"],
  },
  reporter: { tools: ["report.export"], scopes: ["write"] },
};

export const lexguardToolPolicy = () => new ToolPolicy(LEXGUARD_TOOLS, LEXGUARD_AGENTS);
