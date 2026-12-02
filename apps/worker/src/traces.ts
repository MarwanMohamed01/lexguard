// Run traces in D1 (M8, D72): what each Workflow step did, which model it asked, tokens, Neurons
// and time. Written once per step, read by GET /v1/traces and the viewer page. A trace is a
// convenience: a failed trace write is logged and never fails the job it describes.
import { NEURON_PRICES } from "@lexguard/router";
import { Span, summarize, Tracer, type PriceTable, type SpanHandle } from "@lexguard/trace";
import { z } from "zod";

export const TRACE_DAYS = 30;
export type RunKind = "index" | "extract" | "review";

/** Workers AI list price: $0.011 per 1,000 Neurons. What a call would cost; we pay nothing. */
export const USD_PER_NEURON = 0.011 / 1_000;
const PRICES: PriceTable = Object.fromEntries(
  Object.entries(NEURON_PRICES).map(([model, p]) => [
    model,
    { inputPerMTokUsd: p.input * USD_PER_NEURON, outputPerMTokUsd: p.output * USD_PER_NEURON },
  ]),
);

export interface RunInfo {
  tenantId: string;
  /** The job's ticket. */
  jobId: string;
  documentId: string;
  kind: RunKind;
}

const complain = (what: string, error: unknown) => {
  console.error(`${what}: ${String(error).slice(0, 200)}`);
};

/**
 * Runs one step's work inside a span and stores the step's spans in one row. Only the error's
 * class name is kept: a message can quote the text it failed on (a JSON parse error does).
 */
export async function tracedStep<T>(
  db: D1Database,
  run: RunInfo,
  name: string,
  work: (span: SpanHandle) => Promise<T>,
): Promise<T> {
  const stepId = crypto.randomUUID(); // one row per attempt
  const tracer = new Tracer({
    traceId: run.jobId,
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    prices: PRICES,
    sink: { write: (spans) => storeSpans(db, run, stepId, spans) },
  });
  const root = tracer.start("step", name);
  try {
    const result = await work(root);
    root.end();
    return result;
  } catch (error) {
    root.fail(error instanceof Error ? error.name : "unknown");
    throw error;
  } finally {
    await tracer.flush().catch((error: unknown) => {
      complain("trace not stored", error);
    });
  }
}

/** A child span around one call; failures keep the class name only, as above. */
export async function tracedCall<T>(
  parent: SpanHandle,
  kind: "model_call" | "tool_call",
  name: string,
  work: (span: SpanHandle) => Promise<T>,
): Promise<T> {
  const span = parent.child(kind, name);
  try {
    const result = await work(span);
    span.end();
    return result;
  } catch (error) {
    span.fail(error instanceof Error ? error.name : "unknown");
    throw error;
  }
}

async function storeSpans(
  db: D1Database,
  run: RunInfo,
  spanId: string,
  spans: readonly Span[],
): Promise<void> {
  const now = new Date();
  const oldest = new Date(now.getTime() - TRACE_DAYS * 86_400_000).toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO trace_runs (tenant_id, id, kind, document_id, started_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .bind(run.tenantId, run.jobId, run.kind, run.documentId, now.toISOString()),
    db
      .prepare("INSERT INTO trace_steps (tenant_id, run_id, span_id, spans) VALUES (?, ?, ?, ?)")
      .bind(run.tenantId, run.jobId, spanId, JSON.stringify(spans)),
    // Old runs go with their steps (cascade). Nothing to delete costs one index read.
    db
      .prepare("DELETE FROM trace_runs WHERE tenant_id = ? AND started_at < ?")
      .bind(run.tenantId, oldest),
  ]);
}

export interface RunRow {
  id: string;
  kind: RunKind;
  documentId: string;
  startedAt: string;
}

export async function listRuns(db: D1Database, tenantId: string, limit = 50): Promise<RunRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, kind, document_id AS documentId, started_at AS startedAt FROM trace_runs
       WHERE tenant_id = ? ORDER BY started_at DESC LIMIT ?`,
    )
    .bind(tenantId, limit)
    .all<RunRow>();
  return results;
}

export async function readRun(db: D1Database, tenantId: string, id: string) {
  const run = await db
    .prepare(
      `SELECT id, kind, document_id AS documentId, started_at AS startedAt FROM trace_runs
       WHERE tenant_id = ? AND id = ?`,
    )
    .bind(tenantId, id)
    .first<RunRow>();
  if (run === null) return null;
  const { results } = await db
    .prepare("SELECT spans FROM trace_steps WHERE tenant_id = ? AND run_id = ?")
    .bind(tenantId, id)
    .all<{ spans: string }>();
  const spans = results
    .flatMap((r) => z.array(Span).parse(JSON.parse(r.spans)))
    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs);
  const neurons = spans.reduce(
    (sum, s) =>
      sum +
      (s.kind === "model_call" && typeof s.attributes.neurons === "number"
        ? s.attributes.neurons
        : 0),
    0,
  );
  return { run, summary: { ...summarize(spans), neurons }, spans };
}
