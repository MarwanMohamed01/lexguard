// A tamper-evident audit log (threat model T18, M7 step 7, D67).
//
// Each event carries the SHA-256 of the event before it, like numbered pages whose next page
// repeats a fingerprint of the previous one: editing, deleting or reordering any old event breaks
// every link after it, and `verifyChain` names the first broken one. One chain per tenant, so a
// tenant's log verifies on its own and never mixes with another's.
//
// Events hold decisions, never contract text: actor, action, subject (an ID) and small details
// (numbers, booleans, short codes). Strings are capped and scrubbed for secrets, so the log
// cannot become a leak (A7).
import { scrubSecrets } from "./redact";

declare const crypto: {
  subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> };
};
declare class TextEncoder {
  encode(text: string): Uint8Array;
}

export type AuditValue = string | number | boolean | null;

export interface AuditInput {
  /** Who decided: "review-workflow", "checker", "verifier", "api". */
  actor: string;
  /** What happened: "review.started", "rule.checked", "review.finished", ... */
  action: string;
  /** What it is about: a document ID, or "documentId/ruleId". */
  subject: string;
  details: Readonly<Record<string, AuditValue>>;
}

export interface AuditEvent extends AuditInput {
  /** 1, 2, 3 ... within one tenant's chain. */
  seq: number;
  /** ISO time. */
  at: string;
  /** The previous event's hash (GENESIS for the first). */
  prev: string;
  hash: string;
}

export const GENESIS = "0".repeat(64);
const MAX_STRING = 200;
const MAX_DETAILS = 24;

/** Small values only: long strings are cut, secrets scrubbed, at most 24 fields (A7). */
export function cleanDetails(
  details: Readonly<Record<string, AuditValue>>,
): Record<string, AuditValue> {
  const out: Record<string, AuditValue> = {};
  for (const [key, value] of Object.entries(details).slice(0, MAX_DETAILS)) {
    out[key.slice(0, 40)] =
      typeof value === "string" ? scrubSecrets(value).slice(0, MAX_STRING) : value;
  }
  return out;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

/** The hash of an event: SHA-256 over the canonical JSON of everything but the hash itself. */
export async function eventHash(event: Omit<AuditEvent, "hash">): Promise<string> {
  const material = canonical({
    seq: event.seq,
    at: event.at,
    actor: event.actor,
    action: event.action,
    subject: event.subject,
    details: event.details,
    prev: event.prev,
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The next event after `tail` (null for an empty chain). */
export async function nextEvent(
  tail: Pick<AuditEvent, "seq" | "hash"> | null,
  input: AuditInput,
  at: string,
): Promise<AuditEvent> {
  const base = {
    seq: (tail?.seq ?? 0) + 1,
    at,
    actor: input.actor.slice(0, 40),
    action: input.action.slice(0, 60),
    subject: input.subject.slice(0, MAX_STRING),
    details: cleanDetails(input.details),
    prev: tail?.hash ?? GENESIS,
  };
  return { ...base, hash: await eventHash(base) };
}

export type ChainCheck =
  | { ok: true; events: number }
  | { ok: false; seq: number; problem: "sequence_gap" | "broken_link" | "hash_mismatch" };

/**
 * Checks a chain in order; reports the first event that does not fit. `after` is the event before
 * the first one given (for checking a long chain in pages); without it the chain starts at 1.
 */
export async function verifyChain(
  events: readonly AuditEvent[],
  after: Pick<AuditEvent, "seq" | "hash"> = { seq: 0, hash: GENESIS },
): Promise<ChainCheck> {
  let prev = after.hash;
  for (const [i, e] of events.entries()) {
    if (e.seq !== after.seq + i + 1) return { ok: false, seq: e.seq, problem: "sequence_gap" };
    if (e.prev !== prev) return { ok: false, seq: e.seq, problem: "broken_link" };
    const { hash: stored, ...rest } = e;
    if ((await eventHash(rest)) !== stored)
      return { ok: false, seq: e.seq, problem: "hash_mismatch" };
    prev = stored;
  }
  return { ok: true, events: events.length };
}
