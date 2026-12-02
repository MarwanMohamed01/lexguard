// Writing and reading the tenant's audit chain in D1 (T18, M7 step 7, D67). The chain logic is
// in @lexguard/trace; this file stores it. Two jobs of one tenant may append at the same time:
// both read the same tail, the second INSERT hits the (tenant, seq) primary key, and it reads
// the new tail and tries again, so the chain never forks.
import {
  nextEvent,
  verifyChain,
  type AuditEvent,
  type AuditInput,
  type AuditValue,
  type ChainCheck,
} from "@lexguard/trace";

const ATTEMPTS = 20;

export async function appendAudit(
  db: D1Database,
  tenantId: string,
  input: AuditInput,
  now: () => string = () => new Date().toISOString(),
): Promise<AuditEvent> {
  for (let attempt = 1; ; attempt++) {
    const tail = await db
      .prepare("SELECT seq, hash FROM audit_log WHERE tenant_id = ? ORDER BY seq DESC LIMIT 1")
      .bind(tenantId)
      .first<{ seq: number; hash: string }>();
    const event = await nextEvent(tail, input, now());
    try {
      await db
        .prepare(
          `INSERT INTO audit_log (tenant_id, seq, at, actor, action, subject, details, prev, hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          tenantId,
          event.seq,
          event.at,
          event.actor,
          event.action,
          event.subject,
          JSON.stringify(event.details),
          event.prev,
          event.hash,
        )
        .run();
      return event;
    } catch (error) {
      // Someone else took this sequence number: read the new tail and link to it.
      if (attempt >= ATTEMPTS || !/UNIQUE|PRIMARY KEY|constraint/iu.test(String(error)))
        throw error;
      // A short random wait, so racing writers do not collide again in lockstep.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * attempt));
    }
  }
}

/** The tenant's whole chain in order (for verification and replay). */
export async function readAudit(db: D1Database, tenantId: string): Promise<AuditEvent[]> {
  const { results } = await db
    .prepare(
      `SELECT seq, at, actor, action, subject, details, prev, hash FROM audit_log
       WHERE tenant_id = ? ORDER BY seq`,
    )
    .bind(tenantId)
    .all<Omit<AuditEvent, "details"> & { details: string }>();
  return results.map((r) => ({
    ...r,
    details: JSON.parse(r.details) as Record<string, AuditValue>,
  }));
}

export const verifyAudit = async (db: D1Database, tenantId: string): Promise<ChainCheck> =>
  verifyChain(await readAudit(db, tenantId));

/**
 * Replay: what the log says each rule of a document ended with (the last "rule.checked" event
 * per rule wins, since a retried Workflow step logs again). Compared with the stored claims, it
 * shows whether the stored results are the ones the review decided.
 */
export function replayReview(
  events: readonly AuditEvent[],
  documentId: string,
): Map<string, { outcome: AuditValue; verdict: AuditValue }> {
  const out = new Map<string, { outcome: AuditValue; verdict: AuditValue }>();
  const prefix = `${documentId}/`;
  for (const e of events) {
    if (e.action !== "rule.checked" || !e.subject.startsWith(prefix)) continue;
    out.set(e.subject.slice(prefix.length), {
      outcome: e.details.outcome ?? null,
      verdict: e.details.verdict ?? null,
    });
  }
  return out;
}

/** The newest event's number and hash: what a report prints (T18, D73). */
export const auditHead = (db: D1Database, tenantId: string) =>
  db
    .prepare("SELECT seq, hash FROM audit_log WHERE tenant_id = ? ORDER BY seq DESC LIMIT 1")
    .bind(tenantId)
    .first<{ seq: number; hash: string }>();

/** Events per page: about 200 hashes fit in the 10 ms of CPU a request has. */
export const AUDIT_PAGE = 200;

/**
 * One page of the chain after event `after`, checked against the event before it. Checking every
 * page in turn checks the whole chain: each page starts from the hash the previous one verified.
 */
export async function auditPage(db: D1Database, tenantId: string, after: number) {
  const { results } = await db
    .prepare(
      `SELECT seq, at, actor, action, subject, details, prev, hash FROM audit_log
       WHERE tenant_id = ? AND seq >= ? ORDER BY seq LIMIT ?`,
    )
    .bind(tenantId, after, AUDIT_PAGE + 1)
    .all<Omit<AuditEvent, "details"> & { details: string }>();
  const rows = results.map((r) => ({
    ...r,
    details: JSON.parse(r.details) as Record<string, AuditValue>,
  }));
  const previous = after === 0 ? undefined : rows[0];
  if (after > 0 && previous?.seq !== after) return null; // no such event to continue from
  const events = (after === 0 ? rows : rows.slice(1)).slice(0, AUDIT_PAGE);
  return { events, check: await verifyChain(events, previous) };
}

/** Whether event `seq` still has the hash a report printed. */
export async function checkAnchor(db: D1Database, tenantId: string, seq: number, hash: string) {
  const row = await db
    .prepare("SELECT hash FROM audit_log WHERE tenant_id = ? AND seq = ?")
    .bind(tenantId, seq)
    .first<{ hash: string }>();
  return row === null ? "missing" : row.hash === hash ? "matches" : "differs";
}
