// Human approval for risky tool calls (threat model T7, M7 step 5, D63).
//
// A tool marked `requiresApproval` (e.g. sending a report outside Lexguard) runs only with an
// approval slip a PERSON obtained for exactly that call. The slip is an HMAC-SHA256 over:
// tenant, tool, a hash of the exact arguments, an expiry and a one-time id. So:
//   - a model cannot write one (it never sees the signing secret);
//   - a slip for "export report r1 to me@firm.example" does not work for r2 or for another
//     address (the arguments' hash differs), nor for another tenant or tool;
//   - it expires (default 10 minutes) and works once (the caller's `markUsed` store).
//
//   token = "v1." + base64url(payload JSON) + "." + base64url(HMAC(secret, "v1." + payload))
import { canonicalJson } from "./tool-pins";

declare const crypto: {
  subtle: {
    importKey(
      format: "raw",
      key: Uint8Array,
      algorithm: { name: "HMAC"; hash: "SHA-256" },
      extractable: false,
      usages: ["sign"],
    ): Promise<unknown>;
    sign(algorithm: "HMAC", key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
    digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
  };
  getRandomValues<T extends Uint8Array>(array: T): T;
};
declare class TextEncoder {
  encode(text: string): Uint8Array;
}
declare class TextDecoder {
  decode(bytes: Uint8Array): string;
}
declare function btoa(data: string): string;
declare function atob(data: string): string;

export interface ApprovedCall {
  tenant: string;
  tool: string;
  args: unknown;
}

interface Payload {
  tenant: string;
  tool: string;
  /** SHA-256 hex of the arguments' canonical JSON. */
  args: string;
  /** Expiry, milliseconds since 1970. */
  exp: number;
  /** One-time id. */
  id: string;
}

export type ApprovalProblem = "malformed" | "bad_signature" | "expired" | "mismatch" | "used";
export type ApprovalCheck = { ok: true; id: string } | { ok: false; problem: ApprovalProblem };

export const DEFAULT_APPROVAL_TTL_MS = 10 * 60_000;
const MIN_SECRET_BYTES = 32;

const enc = (s: string) => new TextEncoder().encode(s);
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
const fromB64url = (s: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]*$/u.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/gu, "+").replace(/_/gu, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
};
const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hmac(secret: Uint8Array, data: string): Promise<Uint8Array> {
  if (secret.length < MIN_SECRET_BYTES) throw new Error("approval secret too short");
  const key = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(data)));
}

const argsHash = async (args: unknown) =>
  hex(await crypto.subtle.digest("SHA-256", enc(canonicalJson(args))));

/** Equal-length comparison that does not stop at the first different byte. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Issued by the approval screen AFTER a person confirmed this exact call. */
export async function issueApproval(
  secret: Uint8Array,
  call: ApprovedCall,
  now: number,
  ttlMs = DEFAULT_APPROVAL_TTL_MS,
): Promise<string> {
  const id = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const payload: Payload = {
    tenant: call.tenant,
    tool: call.tool,
    args: await argsHash(call.args),
    exp: now + ttlMs,
    id,
  };
  const body = `v1.${b64url(enc(JSON.stringify(payload)))}`;
  return `${body}.${b64url(await hmac(secret, body))}`;
}

/**
 * Checks a slip against the call about to run. `markUsed(id)` must atomically record the id and
 * return false if it was already recorded (D1 `INSERT OR IGNORE` in production).
 */
export async function verifyApproval(
  secret: Uint8Array,
  token: string,
  call: ApprovedCall,
  now: number,
  markUsed: (id: string, expiresAt: number) => Promise<boolean>,
): Promise<ApprovalCheck> {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return { ok: false, problem: "malformed" };
  const [, payloadPart = "", sigPart = ""] = parts;
  const sig = fromB64url(sigPart);
  const raw = fromB64url(payloadPart);
  if (sig === null || raw === null) return { ok: false, problem: "malformed" };
  // The signature first: nothing in an unsigned payload is read.
  if (!sameBytes(sig, await hmac(secret, `v1.${payloadPart}`)))
    return { ok: false, problem: "bad_signature" };
  let payload: Payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw)) as Payload;
  } catch {
    return { ok: false, problem: "malformed" };
  }
  if (typeof payload.exp !== "number" || now >= payload.exp)
    return { ok: false, problem: "expired" };
  if (
    payload.tenant !== call.tenant ||
    payload.tool !== call.tool ||
    payload.args !== (await argsHash(call.args))
  )
    return { ok: false, problem: "mismatch" };
  if (!(await markUsed(payload.id, payload.exp))) return { ok: false, problem: "used" };
  return { ok: true, id: payload.id };
}
