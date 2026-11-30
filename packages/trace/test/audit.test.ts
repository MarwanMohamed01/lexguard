import { describe, expect, it } from "vitest";
import { cleanDetails, GENESIS, nextEvent, verifyChain, type AuditEvent } from "../src/index";

const AT = "2026-11-30T12:00:00.000Z";
const withoutHash = (e: AuditEvent) =>
  Object.fromEntries(Object.entries(e).filter(([k]) => k !== "hash")) as Omit<AuditEvent, "hash">;

async function chain(n: number): Promise<AuditEvent[]> {
  const events: AuditEvent[] = [];
  for (let i = 0; i < n; i++)
    events.push(
      await nextEvent(
        events.at(-1) ?? null,
        {
          actor: "review-workflow",
          action: "rule.checked",
          subject: `doc-1/nda:${String(i + 1)}`,
          details: { verdict: "agrees", verified: true, neurons: 11.5 },
        },
        AT,
      ),
    );
  return events;
}

describe("audit chain (T18, D67)", () => {
  it("links each event to the one before, starting from GENESIS", async () => {
    const events = await chain(3);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events[0]?.prev).toBe(GENESIS);
    expect(events[1]?.prev).toBe(events[0]?.hash);
    expect(events[2]?.prev).toBe(events[1]?.hash);
    expect(events[0]?.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(await verifyChain(events)).toEqual({ ok: true, events: 3 });
    expect(await verifyChain([])).toEqual({ ok: true, events: 0 });
  });

  it("names the first event that was edited", async () => {
    const events = await chain(4);
    const edited = events.map((e) =>
      e.seq === 2 ? { ...e, details: { ...e.details, verdict: "conflicts" } } : e,
    );
    expect(await verifyChain(edited)).toEqual({ ok: false, seq: 2, problem: "hash_mismatch" });
    // Re-hashing the edited event does not help: the next one still points at the old hash.
    const second = edited[1];
    if (second === undefined) throw new Error("no event 2");
    const rest = withoutHash(second);
    const rehashed = await nextEvent(edited[0] ?? null, rest, rest.at);
    expect(await verifyChain([edited[0] as AuditEvent, rehashed, ...edited.slice(2)])).toEqual({
      ok: false,
      seq: 3,
      problem: "broken_link",
    });
  });

  it("catches an edit re-hashed and re-linked: the next event's own hash covers its link", async () => {
    const events = await chain(4);
    const second = events[1];
    const third = events[2];
    if (second === undefined || third === undefined) throw new Error("short chain");
    const rest = withoutHash(second);
    const forged = await nextEvent(
      events[0] ?? null,
      { ...rest, details: { verdict: "conflicts" } },
      rest.at,
    );
    // The forger also points event 3 at the forged hash, but cannot re-hash event 3 without
    // breaking event 4: event 3's hash covers its link.
    const relinked = { ...third, prev: forged.hash };
    expect(
      await verifyChain([events[0] as AuditEvent, forged, relinked, events[3] as AuditEvent]),
    ).toEqual({
      ok: false,
      seq: 3,
      problem: "hash_mismatch",
    });
  });

  it.each([
    ["deleted", (e: AuditEvent[]) => [e[0], e[2], e[3]]],
    ["reordered", (e: AuditEvent[]) => [e[0], e[2], e[1], e[3]]],
  ])("names a %s event", async (_label, change) => {
    const events = await chain(4);
    const result = await verifyChain(change(events) as AuditEvent[]);
    expect(result).toMatchObject({ ok: false, problem: "sequence_gap" });
  });

  it("catches a whole chain rebuilt with new sequence numbers after a deletion", async () => {
    const events = await chain(3);
    const renumbered = [events[0], { ...events[2], seq: 2 }] as AuditEvent[];
    expect(await verifyChain(renumbered)).toEqual({ ok: false, seq: 2, problem: "broken_link" });
  });

  it("covers every field: actor, action, subject, time", async () => {
    const [e] = await chain(1);
    if (e === undefined) throw new Error("no event");
    for (const change of [
      { actor: "api" },
      { action: "rule.skipped" },
      { subject: "doc-2/nda:1" },
      { at: "2026-11-30T12:00:01.000Z" },
    ])
      expect(await verifyChain([{ ...e, ...change }])).toMatchObject({ ok: false });
  });

  it("keeps details small and free of secrets", () => {
    const details = cleanDetails({
      note: "x".repeat(500),
      key: "Bearer lg_abcdefghijklmnopqrstuvwxyz0123456789",
      n: 3,
      ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${String(i)}`, i])),
    });
    expect(String(details.note)).toHaveLength(200);
    expect(String(details.key)).not.toContain("abcdefghijklmnop");
    expect(Object.keys(details)).toHaveLength(24);
  });
});
