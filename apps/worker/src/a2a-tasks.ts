// A2A tasks in D1 (M8, D71). A task follows one document into one review:
//
//   SUBMITTED  the document is being chunked or indexed
//   WORKING    its review runs under the ticket in review_job
//   COMPLETED  the report was stored on the task, in the same transaction that ended the review
//   FAILED / CANCELED
//
// Every move is one transaction with its condition in the SQL, so a slow or replaced job, a
// cancel and a poll can race without a task ending up in two states.
import type { Scope } from "./reviewing";
import type { StartReview } from "./review";

/** A task that has not moved for this long lost its job; the next read fails it. */
export const STALE_TASK_MS = 2 * 60 * 60 * 1000;

export type StoredState =
  | "TASK_STATE_SUBMITTED"
  | "TASK_STATE_WORKING"
  | "TASK_STATE_COMPLETED"
  | "TASK_STATE_FAILED"
  | "TASK_STATE_CANCELED";

export interface TaskRow {
  id: string;
  contextId: string;
  documentId: string;
  state: StoredState;
  error: string | null;
  report: string | null;
  updatedAt: string;
}

const COLUMNS = `id, context_id AS contextId, document_id AS documentId, state, error,
  updated_at AS updatedAt`;
const ACTIVE = "state IN ('TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING')";

export interface NewTask {
  id: string;
  contextId: string;
  messageId: string;
  documentId: string;
  scope: Scope;
}

/** False when this message already made a task, or the document has an unfinished one. */
export async function insertTask(db: D1Database, tenantId: string, task: NewTask, now: string) {
  const result = await db
    .prepare(
      `INSERT INTO a2a_tasks (tenant_id, id, context_id, message_id, document_id, scope, state,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'TASK_STATE_SUBMITTED', ?, ?) ON CONFLICT DO NOTHING`,
    )
    .bind(
      tenantId,
      task.id,
      task.contextId,
      task.messageId,
      task.documentId,
      JSON.stringify(task.scope),
      now,
      now,
    )
    .run();
  return result.meta.changes === 1;
}

export async function taskForMessage(db: D1Database, tenantId: string, messageId: string) {
  const row = await db
    .prepare("SELECT id FROM a2a_tasks WHERE tenant_id = ? AND message_id = ?")
    .bind(tenantId, messageId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

export async function countTasksSince(db: D1Database, tenantId: string, since: string) {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM a2a_tasks WHERE tenant_id = ? AND created_at >= ?")
    .bind(tenantId, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Starts the review of the document's waiting task, if it has one and the document is ready and
 * indexed. Called after the task is stored AND at the end of the indexing job: whichever comes
 * second finds both, and the transaction lets only one of them win.
 */
export async function startWaitingTask(
  db: D1Database,
  tenantId: string,
  documentId: string,
  start: StartReview | undefined,
  now: string,
): Promise<boolean> {
  if (start === undefined) {
    await db
      .prepare(
        `UPDATE a2a_tasks SET state = 'TASK_STATE_FAILED', error = 'unavailable', updated_at = ?
         WHERE tenant_id = ? AND document_id = ? AND state = 'TASK_STATE_SUBMITTED'`,
      )
      .bind(now, tenantId, documentId)
      .run();
    return false;
  }
  const jobId = crypto.randomUUID();
  const [, task] = await db.batch([
    db
      .prepare(
        `UPDATE documents SET review_status = 'reviewing', review_job = ?, review_error = NULL,
           review_scope = (SELECT scope FROM a2a_tasks t WHERE t.tenant_id = documents.tenant_id
             AND t.document_id = documents.id AND t.state = 'TASK_STATE_SUBMITTED')
         WHERE tenant_id = ? AND id = ? AND status = 'ready' AND index_status = 'indexed'
           AND (review_status IS NULL OR review_status != 'reviewing')
           AND EXISTS (SELECT 1 FROM a2a_tasks t WHERE t.tenant_id = documents.tenant_id
             AND t.document_id = documents.id AND t.state = 'TASK_STATE_SUBMITTED')`,
      )
      .bind(jobId, tenantId, documentId),
    db
      .prepare(
        `UPDATE a2a_tasks SET state = 'TASK_STATE_WORKING', review_job = ?, updated_at = ?
         WHERE tenant_id = ? AND document_id = ? AND state = 'TASK_STATE_SUBMITTED'
           AND EXISTS (SELECT 1 FROM documents d WHERE d.tenant_id = a2a_tasks.tenant_id
             AND d.id = a2a_tasks.document_id AND d.review_job = ?)`,
      )
      .bind(jobId, now, tenantId, documentId, jobId),
  ]);
  if (task?.meta.changes !== 1) return false;
  try {
    await start({ tenantId, documentId, jobId });
    return true;
  } catch (error) {
    console.error(`a2a review start failed: ${String(error).slice(0, 200)}`);
    await db
      .prepare(
        `UPDATE documents SET review_status = 'failed', review_error = 'review_not_started',
           review_job = NULL
         WHERE tenant_id = ? AND id = ? AND review_job = ? AND review_status = 'reviewing'`,
      )
      .bind(tenantId, documentId, jobId)
      .run();
    return false;
  }
}

/** The statement that completes a task with its report; batched with the end of its review. */
export const completeTaskStatement = (
  db: D1Database,
  tenantId: string,
  jobId: string,
  documentId: string,
  report: string,
  now: string,
) =>
  db
    .prepare(
      // changes() = 1: only if the statement before it (the review's fenced end) took effect.
      `UPDATE a2a_tasks SET state = 'TASK_STATE_COMPLETED', report = ?, updated_at = ?
       WHERE tenant_id = ? AND document_id = ? AND review_job = ?
         AND state = 'TASK_STATE_WORKING' AND changes() = 1`,
    )
    .bind(report, now, tenantId, documentId, jobId);

export async function taskOfReview(
  db: D1Database,
  tenantId: string,
  documentId: string,
  jobId: string,
) {
  return (
    (await db
      .prepare(
        `SELECT 1 AS x FROM a2a_tasks WHERE tenant_id = ? AND document_id = ? AND review_job = ?
           AND state = 'TASK_STATE_WORKING'`,
      )
      .bind(tenantId, documentId, jobId)
      .first()) !== null
  );
}

/**
 * Fails this tenant's unfinished tasks whose work has ended without them: the document or its
 * index failed, the review stopped, or nothing moved for STALE_TASK_MS. Run before every read,
 * so no job has to remember to report its own death.
 */
export async function reconcileTasks(db: D1Database, tenantId: string, now: Date): Promise<void> {
  const at = now.toISOString();
  const stale = new Date(now.getTime() - STALE_TASK_MS).toISOString();
  const doc = `FROM documents d WHERE d.tenant_id = a2a_tasks.tenant_id AND d.id = a2a_tasks.document_id`;
  await db.batch([
    db
      .prepare(
        `UPDATE a2a_tasks SET state = 'TASK_STATE_FAILED', updated_at = ?,
           error = (SELECT CASE WHEN d.status = 'failed' THEN COALESCE(d.error, 'document_failed')
             ELSE COALESCE(d.index_error, 'index_failed') END ${doc})
         WHERE tenant_id = ? AND state = 'TASK_STATE_SUBMITTED'
           AND EXISTS (SELECT 1 ${doc} AND (d.status = 'failed' OR d.index_status = 'failed'))`,
      )
      .bind(at, tenantId),
    db
      .prepare(
        `UPDATE a2a_tasks SET state = 'TASK_STATE_FAILED', updated_at = ?,
           error = COALESCE((SELECT d.review_error ${doc}), 'review_replaced')
         WHERE tenant_id = ? AND state = 'TASK_STATE_WORKING'
           AND NOT EXISTS (SELECT 1 ${doc} AND d.review_status = 'reviewing'
             AND d.review_job = a2a_tasks.review_job)`,
      )
      .bind(at, tenantId),
    ...releaseReview(db, tenantId, "stalled", "t.updated_at < ?", [stale]),
    db
      .prepare(
        `UPDATE a2a_tasks SET state = 'TASK_STATE_FAILED', error = 'stalled', updated_at = ?
         WHERE tenant_id = ? AND ${ACTIVE} AND updated_at < ?`,
      )
      .bind(at, tenantId, stale),
  ]);
}

/** Takes the review ticket back from a task's job: its next fenced read or write stops it. */
function releaseReview(
  db: D1Database,
  tenantId: string,
  code: string,
  which: string,
  params: readonly string[],
) {
  return [
    db
      .prepare(
        `UPDATE documents SET review_status = 'failed', review_error = ?, review_job = NULL
         WHERE tenant_id = ? AND review_status = 'reviewing' AND review_job IN (
           SELECT t.review_job FROM a2a_tasks t WHERE t.tenant_id = ?
             AND t.state = 'TASK_STATE_WORKING' AND ${which})`,
      )
      .bind(code, tenantId, tenantId, ...params),
  ];
}

/** True when this call canceled the task; false when it was already finished. */
export async function cancelTask(db: D1Database, tenantId: string, id: string, now: string) {
  const results = await db.batch([
    ...releaseReview(db, tenantId, "canceled", "t.id = ?", [id]),
    db
      .prepare(
        `UPDATE a2a_tasks SET state = 'TASK_STATE_CANCELED', updated_at = ?
         WHERE tenant_id = ? AND id = ? AND ${ACTIVE}`,
      )
      .bind(now, tenantId, id),
  ]);
  return results.at(-1)?.meta.changes === 1;
}

export function readTask(db: D1Database, tenantId: string, id: string): Promise<TaskRow | null> {
  return db
    .prepare(`SELECT ${COLUMNS}, report FROM a2a_tasks WHERE tenant_id = ? AND id = ?`)
    .bind(tenantId, id)
    .first<TaskRow>();
}

export interface TaskFilter {
  contextId?: string | undefined;
  status?: string | undefined;
  updatedAfter?: string | undefined;
  /** Last row of the previous page. */
  before?: { updatedAt: string; id: string } | undefined;
  limit: number;
  withReport: boolean;
}

export async function listTasks(db: D1Database, tenantId: string, f: TaskFilter) {
  const where = ["tenant_id = ?"];
  const params: (string | number)[] = [tenantId];
  const add = (sql: string, ...values: string[]) => {
    where.push(sql);
    params.push(...values);
  };
  if (f.contextId !== undefined) add("context_id = ?", f.contextId);
  if (f.status !== undefined) add("state = ?", f.status);
  if (f.updatedAfter !== undefined) add("updated_at >= ?", f.updatedAfter);
  const total = await db
    .prepare(`SELECT COUNT(*) AS n FROM a2a_tasks WHERE ${where.join(" AND ")}`)
    .bind(...params)
    .first<{ n: number }>();
  if (f.before !== undefined) add("(updated_at, id) < (?, ?)", f.before.updatedAt, f.before.id);
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS}, ${f.withReport ? "report" : "NULL AS report"} FROM a2a_tasks
       WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, id DESC LIMIT ?`,
    )
    .bind(...params, f.limit + 1)
    .all<TaskRow>();
  return { total: total?.n ?? 0, rows: results.slice(0, f.limit), more: results.length > f.limit };
}
