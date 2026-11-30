// The audit chain stored in D1 (T18, D67), on the real local D1 with migration 0012.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { appendAudit, readAudit, verifyAudit } from "../src/audit";

let n = 0;
/** A fresh tenant per test: each test has its own chain. */
const freshTenant = () => `audit${String(++n)}`;
const input = (i: number) => ({
  actor: "review-workflow",
  action: "rule.checked",
  subject: `doc-1/nda:${String(i)}`,
  details: { verdict: "agrees", neurons: 10 + i },
});

describe("audit log in D1", () => {
  it("appends a verifiable chain per tenant, each starting at 1", async () => {
    const a = freshTenant();
    const b = freshTenant();
    for (let i = 1; i <= 3; i++) await appendAudit(env.DB, a, input(i));
    await appendAudit(env.DB, b, input(9));
    expect((await readAudit(env.DB, a)).map((e) => [e.seq, e.subject])).toEqual([
      [1, "doc-1/nda:1"],
      [2, "doc-1/nda:2"],
      [3, "doc-1/nda:3"],
    ]);
    expect((await readAudit(env.DB, b)).map((e) => e.seq)).toEqual([1]);
    expect(await verifyAudit(env.DB, a)).toEqual({ ok: true, events: 3 });
    expect(await verifyAudit(env.DB, b)).toEqual({ ok: true, events: 1 });
  });

  it("never forks when many appends race", async () => {
    const t = freshTenant();
    await Promise.all(Array.from({ length: 8 }, (_, i) => appendAudit(env.DB, t, input(i))));
    const events = await readAudit(env.DB, t);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(await verifyAudit(env.DB, t)).toEqual({ ok: true, events: 8 });
  });

  it("refuses to change or delete an event (append-only)", async () => {
    const t = freshTenant();
    await appendAudit(env.DB, t, input(1));
    await expect(
      env.DB.prepare("UPDATE audit_log SET details = '{}' WHERE tenant_id = ?").bind(t).run(),
    ).rejects.toThrow(/append-only/u);
    await expect(
      env.DB.prepare("DELETE FROM audit_log WHERE tenant_id = ?").bind(t).run(),
    ).rejects.toThrow(/append-only/u);
    expect(await verifyAudit(env.DB, t)).toEqual({ ok: true, events: 1 });
  });

  it("finds a forged event slipped in at the end", async () => {
    const t = freshTenant();
    const first = await appendAudit(env.DB, t, input(1));
    await env.DB.prepare(
      `INSERT INTO audit_log (tenant_id, seq, at, actor, action, subject, details, prev, hash)
       VALUES (?, 2, ?, 'api', 'review.finished', 'doc-1', '{}', ?, ?)`,
    )
      .bind(t, first.at, "f".repeat(64), "e".repeat(64))
      .run();
    expect(await verifyAudit(env.DB, t)).toEqual({ ok: false, seq: 2, problem: "broken_link" });
  });
});

describe("replayReview", () => {
  it("takes the last decision per rule (a retried step logs again) and ignores other documents", async () => {
    const { replayReview } = await import("../src/audit");
    const t = freshTenant();
    const log = async (subject: string, verdict: string) =>
      appendAudit(env.DB, t, {
        actor: "review-workflow",
        action: "rule.checked",
        subject,
        details: { outcome: "verified", verdict },
      });
    await log("doc-1/nda:11", "silent");
    await log("doc-2/nda:11", "conflicts");
    await log("doc-1/nda:11", "agrees");
    const replayed = replayReview(await readAudit(env.DB, t), "doc-1");
    expect([...replayed]).toEqual([["nda:11", { outcome: "verified", verdict: "agrees" }]]);
  });
});
