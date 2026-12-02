// The review job (M5 step 8, D52): a Workflow that checks a ready, indexed document against
// the rules in its review scope and stores one verified-or-rejected claim per rule.
//
//   load -> rules 1-4, rules 5-8, ... (REVIEW_PARALLEL groups at a time) -> finish
//
//   load    check the ticket, the document is ready and indexed; read the scope; delete the
//           claims of a previous review.
//   group   for each rule: hybrid search for its top chunks (M3) -> the top sentences of those
//           chunks (passages) -> reserve Neurons (atomic, daily, shared with extraction) ->
//           checker (quarantined, D49) -> claim in document offsets -> verifier against the
//           loaded chunks and the rulebook (D50) -> store. Several rules per step: the Free
//           plan allows 3,000 Workflow steps a day (D43). Returns only small counts (D33).
//   finish  mark the document reviewed with the version.
//
// Fencing (D20) as extraction: every read and write checks documents.review_job in the same
// statement. Budget (T15): a rule that cannot reserve its Neurons stops the job, which keeps
// what it has and marks the document failed with 'daily_budget'.
import {
  buildCheckPrompt,
  checkRule,
  CHECK_PROMPT_VERSION,
  screenedPassages,
  type CheckResult,
} from "@lexguard/checker";
import type { Section } from "@lexguard/chunker";
import { isInstructionLike } from "@lexguard/guardrails";
import { gdpr, getRule, ndaPlaybook, ruleText, type Rulebook } from "@lexguard/rulebook";
import {
  cacheKey,
  NEURON_PRICES,
  POLICIES,
  routedCheck,
  type EscalationPolicy,
  type TierModel,
} from "@lexguard/router";
import { chunkedText, verifyClaim, type Claim } from "@lexguard/verifier";
import type { SpanHandle } from "@lexguard/trace";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { completeTaskStatement, taskOfReview } from "./a2a-tasks";
import { appendAudit } from "./audit";
import {
  DEFAULT_LIMITS,
  limitsFrom,
  remainingNeurons,
  reserveNeurons,
  settleStatements,
  type BudgetLimits,
  type BudgetRefusal,
} from "./budget";
import {
  actualNeurons,
  estimateNeurons,
  EXTRACT_MODEL,
  MAX_OUTPUT_TOKENS,
  STEP,
  workersAiCompletion,
  type Completion,
  type CompletionHint,
  type GatewayOptions,
  type StepRunner,
} from "./extraction";
import { storedReport, type ReviewedDocument } from "./report-store";
import { hybridTopChunks, type SearchServices } from "./search";
import { tracedCall, tracedStep, type RunInfo } from "./traces";
import { vectorIndex, workersAiEmbedder } from "./indexing";

export const REVIEW_MODEL = EXTRACT_MODEL;
/** Price for a routed model with no table entry: the dearest one we know, never zero. */
const MODEL_PRICE_FALLBACK = { input: 127_273, output: 400_000 };
/** Model, checker prompt and verifier rules: a change to any of them is a new version. */
export const REVIEW_VERSION = `${REVIEW_MODEL}/${CHECK_PROMPT_VERSION}/verify-1`;
/** Rules per Workflow step (3,000 steps a day on Free, D43). */
export const RULES_PER_STEP = 4;
export const REVIEW_PARALLEL = 2;
export const MAX_REVIEW_RULES = 40;
/** Chunks the search hands over per rule, and sentences of them the checker reads (D49). */
export const CHUNKS_PER_RULE = 5;
export const PASSAGES_PER_RULE = 10;

export const RULEBOOKS: ReadonlyMap<string, Rulebook> = new Map([
  ["gdpr", gdpr],
  ["nda", ndaPlaybook],
]);

export const ScopeSchema = z
  .array(z.object({ ruleId: z.string(), policy: z.enum(["require", "forbid"]) }))
  .min(1)
  .max(MAX_REVIEW_RULES);
export type Scope = z.infer<typeof ScopeSchema>;

export interface ReviewParams {
  tenantId: string;
  documentId: string;
  /** The ticket in documents.review_job; also the instance ID. */
  jobId: string;
}

/**
 * Model routing for the checker (D55, D57). Off unless a large model is configured: with one
 * model there is nobody to escalate to, and the measurement (D56) found no policy that beats
 * always-small with the models we could test.
 */
export interface RoutingServices {
  policy: EscalationPolicy;
  /** Must have a Neuron price (cost.ts); asked only when the policy says so. */
  largeModel: string;
}

export interface ReviewServices {
  complete(prompt: { system: string; user: string }, hint?: CompletionHint): Promise<Completion>;
  routing?: RoutingServices | undefined;
  nonce(): string;
  today(): string;
  /** Embeddings and Vectorize for hybrid search; without them, keyword search only. */
  search?: SearchServices | undefined;
  /** Daily caps and the kill switch (D66); default: the built-in caps, switch off. */
  limits?: BudgetLimits | undefined;
}

const OWNS = `EXISTS (SELECT 1 FROM documents
  WHERE tenant_id = ? AND id = ? AND review_job = ? AND review_status = 'reviewing')`;

const superseded = () => new NonRetryableError("a newer review job owns this document");

export type ReviewOutcome =
  | { skipped: true }
  | { superseded: true }
  | { failed: BudgetRefusal }
  | { rules: number; verified: number; rejected: number; failedAnswers: number; neurons: number };

async function markReviewFailed(db: D1Database, owner: readonly string[], code: string) {
  const result = await db
    .prepare(
      `UPDATE documents SET review_status = 'failed', review_error = ?, review_job = NULL
       WHERE tenant_id = ? AND id = ? AND review_job = ? AND review_status = 'reviewing'`,
    )
    .bind(code, ...owner)
    .run();
  return result.meta.changes === 1;
}

/**
 * Sections rebuilt from the chunks' headings (the chunker's sections are not stored): a
 * section starts at the first chunk under a new heading and ends where the next heading of
 * the same or a higher level starts. Enough to resolve "Section 5.3" to its heading and start.
 */
export function sectionsFromChunks(
  rows: readonly { start: number; heading: string | null; path: string[] }[],
  length: number,
): Section[] {
  const opened: Section[] = [];
  let previous: string | null = null;
  for (const row of rows) {
    if (row.heading === null || row.heading === previous) {
      previous = row.heading;
      continue;
    }
    previous = row.heading;
    opened.push({
      start: row.start,
      end: length,
      depth: row.path.length,
      label: row.heading,
      path: row.path,
    });
  }
  for (const [i, s] of opened.entries()) {
    const next = opened.slice(i + 1).find((n) => n.depth <= s.depth);
    if (next !== undefined) s.end = next.start;
  }
  return opened;
}

type RuleResult = { budget: BudgetRefusal } | { budget: false; outcome: string; neurons: number };

export async function runReview(
  db: D1Database,
  services: ReviewServices,
  params: ReviewParams,
  step: StepRunner,
): Promise<ReviewOutcome> {
  const { tenantId, documentId, jobId } = params;
  const owner = [tenantId, documentId, jobId] as const;
  const run: RunInfo = { tenantId, jobId, documentId, kind: "review" };
  /** A Workflow step whose work is recorded as a trace step (D72). */
  const traced = <T>(name: string, work: (span: SpanHandle) => Promise<T>) =>
    step.do(name, STEP, () => tracedStep(db, run, name, work));

  try {
    const loaded = await traced("load", async () => {
      const doc = await db
        .prepare(
          `SELECT review_scope AS scope, chars, indexed_chunks AS chunks FROM documents
           WHERE tenant_id = ? AND id = ? AND review_job = ? AND review_status = 'reviewing'
             AND status = 'ready' AND index_status = 'indexed'`,
        )
        .bind(...owner)
        .first<{ scope: string | null; chars: number; chunks: number }>();
      if (doc === null || doc.scope === null) return null;
      const scope = ScopeSchema.parse(JSON.parse(doc.scope));
      await db
        .prepare(`DELETE FROM review_claims WHERE tenant_id = ? AND document_id = ? AND ${OWNS}`)
        .bind(tenantId, documentId, ...owner)
        .run();
      // Audit (T18, D67): what was asked, decided by the request, not by any model.
      await appendAudit(db, tenantId, {
        actor: "review-workflow",
        action: "review.started",
        subject: documentId,
        details: { job: jobId, rules: scope.length, ruleIds: scope.map((r) => r.ruleId).join(" ") },
      });
      return { rules: scope.map((r) => r.ruleId), chars: doc.chars, chunks: doc.chunks };
    });
    if (loaded === null) return { skipped: true };

    const checkOne = async (
      ruleId: string,
      sections: Section[],
      span: SpanHandle,
    ): Promise<RuleResult> => {
      // Every model call of this rule, recorded with its real tokens and Neurons.
      const complete: ReviewServices["complete"] = (prompt, hint) =>
        tracedCall(span, "model_call", "check", async (call) => {
          const model = hint?.model ?? REVIEW_MODEL;
          const price = NEURON_PRICES[model] ?? MODEL_PRICE_FALLBACK;
          call.set("rule", ruleId);
          call.set("model", model);
          const answer = await services.complete(prompt, hint);
          if (answer.inputTokens !== null && answer.outputTokens !== null)
            call.recordModelUsage({
              model,
              inputTokens: answer.inputTokens,
              outputTokens: answer.outputTokens,
            });
          call.set("neurons", actualNeurons(answer, estimateNeurons(prompt, price), price));
          return answer;
        });
      const book = RULEBOOKS.get(ruleId.slice(0, ruleId.indexOf(":")));
      const rule = book === undefined ? undefined : getRule(book, ruleId);
      if (book === undefined || rule === undefined)
        throw new NonRetryableError(`unknown rule ${ruleId}`);
      const rulePrompt = { id: ruleId, text: ruleText(book, rule) };
      const query = `${rule.title} ${rulePrompt.text}`;

      const { top } = await tracedCall(span, "tool_call", "search", (call) => {
        call.set("rule", ruleId);
        return hybridTopChunks(
          db,
          services.search,
          tenantId,
          documentId,
          loaded.chunks,
          query,
          CHUNKS_PER_RULE,
        );
      });
      const { results: rows } = await db
        .prepare(
          `SELECT idx, start_offset AS start, text FROM chunks
           WHERE tenant_id = ? AND document_id = ? AND idx IN (SELECT value FROM json_each(?))
             AND ${OWNS}`,
        )
        .bind(tenantId, documentId, JSON.stringify(top), ...owner)
        .all<{ idx: number; start: number; text: string }>();
      if (rows.length === 0 && top.length > 0) throw superseded();
      // Sentences that read like instructions to an AI never reach the checker (D53).
      const { passages, withheld } = screenedPassages(
        rows,
        query,
        PASSAGES_PER_RULE,
        (text, previous) => isInstructionLike(text, { previous }),
      );

      let result: CheckResult | null = null;
      let neurons = 0;
      let route: string | null = null;
      if (passages.length > 0) {
        const texts = passages.map((p) => p.text);
        // Exact-match cache key (D56): tenant, pipeline version, rulebook, model, rule, passages.
        // The nonce is not in it; a different tenant or version can never share an answer (T14).
        const keyFor = (model: string) =>
          cacheKey(
            {
              tenantId,
              promptVersion: REVIEW_VERSION,
              rulebookVersion: `${book.source.id}@${book.source.sourceSha256.slice(0, 16)}`,
              model,
            },
            rulePrompt,
            texts,
          );
        const day = services.today();
        // One atomic reservation per model call, settled with the real cost afterwards.
        // The account's and this tenant's day both have to cover each call (D66).
        const limits = services.limits ?? DEFAULT_LIMITS;
        // An object, so the type checker sees the change made inside reserve().
        const refusal: { reason: BudgetRefusal | null } = { reason: null };
        const reserve = async (estimate: number) => {
          refusal.reason = await reserveNeurons(db, tenantId, day, estimate, limits);
          return refusal.reason === null;
        };
        const settle = (estimate: number, actual: number) =>
          db.batch(settleStatements(db, tenantId, day, actual - estimate));

        const routing = services.routing;
        if (routing === undefined) {
          const nonce = services.nonce();
          const estimate = estimateNeurons(buildCheckPrompt(rulePrompt, texts, nonce));
          if (!(await reserve(estimate))) return { budget: refusal.reason ?? "daily_budget" };
          const call: { completion: Completion | null } = { completion: null };
          result = await checkRule(
            rulePrompt,
            texts,
            async (prompt) => {
              call.completion = await complete(prompt, {
                cacheKey: await keyFor(REVIEW_MODEL),
              });
              return call.completion.text;
            },
            { nonce },
          );
          neurons = call.completion === null ? estimate : actualNeurons(call.completion, estimate);
          await settle(estimate, neurons);
        } else {
          const budget = { refused: false };
          const priceOf = (model: string) =>
            Object.hasOwn(NEURON_PRICES, model)
              ? (NEURON_PRICES[model] ?? MODEL_PRICE_FALLBACK)
              : MODEL_PRICE_FALLBACK;
          const tier = (model: string): TierModel => ({
            model,
            complete: async (prompt) => {
              const price = priceOf(model);
              const estimate = estimateNeurons(prompt, price);
              if (!(await reserve(estimate))) {
                budget.refused = true;
                throw new Error("daily_budget");
              }
              const completion = await complete(prompt, {
                model,
                cacheKey: await keyFor(model),
              });
              await settle(estimate, actualNeurons(completion, estimate, price));
              return {
                text: completion.text,
                usage: {
                  inputTokens:
                    completion.inputTokens ??
                    Math.ceil((prompt.system.length + prompt.user.length) / 3),
                  outputTokens: completion.outputTokens ?? MAX_OUTPUT_TOKENS,
                },
              };
            },
          });
          const routed = await routedCheck({
            rule: rulePrompt,
            passages: texts,
            risk: "low",
            policy: routing.policy,
            tiers: { small: tier(REVIEW_MODEL), large: tier(routing.largeModel) },
            nonce: () => services.nonce(),
            // The atomic reservation inside the call is the real guard; this only avoids
            // asking for a call that cannot be paid for.
            canAfford: async (_tier, worst) =>
              worst <= (await remainingNeurons(db, tenantId, day, limits)),
          });
          if (!routed.result.ok) {
            if (budget.refused) return { budget: refusal.reason ?? "daily_budget" };
            // Every call threw (provider down): let the Workflow step retry, as one model does.
            const first = routed.calls[0]?.error;
            if (first != null && routed.calls.every((c) => c.error !== null)) {
              throw new Error(first);
            }
          }
          result = routed.result;
          neurons = routed.neurons;
          route = JSON.stringify({
            tier: routed.tier,
            escalatedFor: routed.escalatedFor,
            keptSmall: routed.keptSmall,
            calls: routed.calls.map((c) => ({
              tier: c.tier,
              model: c.model,
              cached: c.cached,
              neurons: Math.round(c.neurons * 100) / 100,
            })),
          });
        }
      }

      // No passage at all: nothing addresses the rule, a silent claim without a model call.
      const checked: Extract<CheckResult, { ok: true }> | null =
        result === null
          ? {
              ok: true,
              promptVersion: CHECK_PROMPT_VERSION,
              verdict: "silent",
              claimed: "silent",
              downgraded: false,
              evidence: [],
              ruleQuote: null,
              reason: "",
              quotesNotFound: 0,
              quotesTooShort: 0,
              labelsStripped: 0,
              noteFiltered: 0,
            }
          : result.ok
            ? result
            : null;

      let outcome: string;
      let claim: Claim | null = null;
      let refs: unknown[] = [];
      let problems: string[] = [];
      let evidence: { chunk: number; start: number; end: number }[] = [];
      if (checked === null) {
        outcome = result !== null && !result.ok ? result.reason : "not_json";
      } else {
        claim = {
          ruleId,
          verdict: checked.verdict,
          evidence: checked.evidence.map((e) => {
            const p = passages[e.passage];
            const start = (p?.start ?? 0) + e.start;
            return { start, end: start + (e.end - e.start), text: e.text };
          }),
          ruleQuote: checked.ruleQuote,
          reason: checked.reason,
        };
        const verified = verifyClaim(claim, {
          text: chunkedText(loaded.chars, rows),
          rulebooks: RULEBOOKS,
          sections,
        });
        outcome = verified.ok ? "verified" : "rejected";
        if (verified.ok) refs = verified.claim.references;
        else problems = verified.problems;
        evidence = claim.evidence.map((e) => ({
          chunk:
            rows.find((r) => r.start <= e.start && e.end <= r.start + r.text.length)?.idx ?? -1,
          start: e.start,
          end: e.end,
        }));
      }

      const written = await db
        .prepare(
          `INSERT OR REPLACE INTO review_claims (tenant_id, document_id, rule_id, outcome, verdict,
             claimed, evidence, rule_quote, reason, refs, problems, passages, neurons, withheld, route)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWNS}`,
        )
        .bind(
          tenantId,
          documentId,
          ruleId,
          outcome,
          claim?.verdict ?? null,
          checked?.claimed ?? null,
          JSON.stringify(evidence),
          claim?.ruleQuote == null
            ? null
            : JSON.stringify({ start: claim.ruleQuote.start, end: claim.ruleQuote.end }),
          claim?.reason ?? null,
          JSON.stringify(refs),
          JSON.stringify(problems),
          passages.length,
          neurons,
          withheld,
          route,
          ...owner,
        )
        .run();
      // Audit (T18, D67): the decision for this rule, as stored. No contract text.
      if (written.meta.changes === 1)
        await appendAudit(db, tenantId, {
          actor: "review-workflow",
          action: "rule.checked",
          subject: `${documentId}/${ruleId}`,
          details: {
            job: jobId,
            outcome,
            verdict: claim?.verdict ?? null,
            claimed: checked?.claimed ?? null,
            evidence: evidence.length,
            problems: problems.join(" "),
            passages: passages.length,
            withheld,
            noteFiltered: checked?.noteFiltered ?? 0,
            neurons: Math.round(neurons * 100) / 100,
          },
        });
      span
        .child("decision", "rule checked", {
          rule: ruleId,
          outcome,
          verdict: claim?.verdict ?? null,
          passages: passages.length,
          withheld,
        })
        .end();
      return { budget: false, outcome, neurons };
    };

    const groupStep = (rules: string[], index: number) =>
      traced(
        `rules ${String(index * RULES_PER_STEP + 1)}-${String(index * RULES_PER_STEP + rules.length)}`,
        async (span) => {
          // Headings of every chunk (no text), to resolve section references.
          const { results: heads } = await db
            .prepare(
              `SELECT start_offset AS start, heading, section_path AS path FROM chunks
             WHERE tenant_id = ? AND document_id = ? AND ${OWNS} ORDER BY idx`,
            )
            .bind(tenantId, documentId, ...owner)
            .all<{ start: number; heading: string | null; path: string }>();
          const sections = sectionsFromChunks(
            heads.map((h) => ({
              ...h,
              path: z.array(z.string()).catch([]).parse(JSON.parse(h.path)),
            })),
            loaded.chars,
          );
          const counts = {
            budget: null as BudgetRefusal | null,
            verified: 0,
            rejected: 0,
            failed: 0,
            neurons: 0,
          };
          for (const ruleId of rules) {
            const r = await checkOne(ruleId, sections, span);
            if (r.budget !== false) {
              counts.budget = r.budget;
              break;
            }
            counts.neurons += r.neurons;
            if (r.outcome === "verified") counts.verified++;
            else if (r.outcome === "rejected") counts.rejected++;
            else counts.failed++;
          }
          return counts;
        },
      );

    const groups: string[][] = [];
    for (let i = 0; i < loaded.rules.length; i += RULES_PER_STEP)
      groups.push(loaded.rules.slice(i, i + RULES_PER_STEP));
    const totals = { verified: 0, rejected: 0, failedAnswers: 0, neurons: 0 };
    let outOfBudget: BudgetRefusal | null = null;
    for (let g = 0; g < groups.length && outOfBudget === null; g += REVIEW_PARALLEL) {
      const batch = groups.slice(g, g + REVIEW_PARALLEL);
      const results = await Promise.all(batch.map((rules, k) => groupStep(rules, g + k)));
      for (const r of results) {
        if (r.budget !== null) outOfBudget = r.budget;
        totals.verified += r.verified;
        totals.rejected += r.rejected;
        totals.failedAnswers += r.failed;
        totals.neurons += r.neurons;
      }
    }
    if (outOfBudget !== null) {
      const code = outOfBudget;
      const marked = await traced("mark budget", async () => {
        const ok = await markReviewFailed(db, owner, code);
        if (ok)
          await appendAudit(db, tenantId, {
            actor: "review-workflow",
            action: "review.stopped",
            subject: documentId,
            details: { job: jobId, code },
          });
        return ok;
      });
      return marked ? { failed: code } : { superseded: true };
    }

    await traced("finish", async () => {
      // An A2A task waiting for this review keeps its own copy of the report, made while this job
      // still holds the ticket, and is completed in the transaction that ends the review (D71).
      const report = (await taskOfReview(db, tenantId, documentId, jobId))
        ? await reportSnapshot(db, owner)
        : null;
      const end = db
        .prepare(
          `UPDATE documents SET review_status = 'reviewed', review_job = NULL,
             review_version = ?, review_error = NULL
           WHERE tenant_id = ? AND id = ? AND review_job = ? AND review_status = 'reviewing'`,
        )
        .bind(REVIEW_VERSION, ...owner);
      const now = new Date().toISOString();
      const [result] = await db.batch(
        report === null
          ? [end]
          : [end, completeTaskStatement(db, tenantId, jobId, documentId, report, now)],
      );
      if (result?.meta.changes !== 1) throw superseded();
      await appendAudit(db, tenantId, {
        actor: "review-workflow",
        action: "review.finished",
        subject: documentId,
        details: {
          job: jobId,
          version: REVIEW_VERSION,
          verified: totals.verified,
          rejected: totals.rejected,
          failedAnswers: totals.failedAnswers,
          neurons: Math.round(totals.neurons * 100) / 100,
        },
      });
      return true;
    });
    return { rules: loaded.rules.length, ...totals };
  } catch (error) {
    const failed = await step.do("mark failed", STEP, () =>
      markReviewFailed(db, owner, "review_failed"),
    );
    if (!failed) return { superseded: true };
    throw error;
  }
}

async function reportSnapshot(
  db: D1Database,
  owner: readonly [string, string, string],
): Promise<string> {
  const [tenantId, documentId] = owner;
  const doc = await db
    .prepare(
      `SELECT filename, chars, page_starts AS pageStarts, review_scope AS scope FROM documents
       WHERE tenant_id = ? AND id = ? AND review_job = ? AND review_status = 'reviewing'`,
    )
    .bind(...owner)
    .first<Omit<ReviewedDocument, "version">>();
  if (doc === null) throw superseded();
  const version = REVIEW_VERSION;
  return JSON.stringify((await storedReport(db, tenantId, documentId, { ...doc, version })).report);
}

/** A saved answer holds contract-derived text: keep it a day, no longer. */
export const CACHE_TTL_SECONDS = 86_400;

/** AI Gateway for the cache; an empty or missing ID means no Gateway (D56, T24). */
export function gatewayFrom(env: { AI_GATEWAY_ID?: string }): GatewayOptions | undefined {
  const id = env.AI_GATEWAY_ID?.trim() ?? "";
  return id === "" ? undefined : { id, ttlSeconds: CACHE_TTL_SECONDS };
}

/** Routing needs a priced large model; any other setting leaves routing off. */
export function routingFrom(env: {
  ROUTER_LARGE_MODEL?: string;
  ROUTER_POLICY?: string;
}): RoutingServices | undefined {
  const largeModel = env.ROUTER_LARGE_MODEL?.trim() ?? "";
  if (largeModel === REVIEW_MODEL || !Object.hasOwn(NEURON_PRICES, largeModel)) return undefined;
  const name = env.ROUTER_POLICY?.trim() ?? "broken";
  const policy = Object.hasOwn(POLICIES, name)
    ? POLICIES[name as keyof typeof POLICIES]
    : POLICIES.broken;
  return { policy, largeModel };
}

/** Everything the review job calls out to, from the environment's bindings and settings. */
export function reviewServices(env: Env): ReviewServices {
  return {
    complete: workersAiCompletion(env.AI, gatewayFrom(env)),
    routing: routingFrom(env),
    nonce: () => crypto.randomUUID().replaceAll("-", ""),
    today: () => new Date().toISOString().slice(0, 10),
    search: { embed: workersAiEmbedder(env.AI), vectors: vectorIndex(env) },
    limits: limitsFrom(env),
  };
}

export class ReviewDocument extends WorkflowEntrypoint<Env, ReviewParams> {
  override async run(event: Readonly<WorkflowEvent<ReviewParams>>, step: WorkflowStep) {
    return runReview(this.env.DB, reviewServices(this.env), event.payload, step);
  }
}
