import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPROVAL_TTL_MS,
  issueApproval,
  LEXGUARD_AGENTS,
  lexguardToolPolicy,
  ToolGate,
  verifyApproval,
} from "../src/index";

// Standard globals in Workers and Node; this package declares no runtime types (tsconfig).
declare function btoa(data: string): string;
declare function atob(data: string): string;

const SECRET = new Uint8Array(32).fill(7);
const OTHER_SECRET = new Uint8Array(32).fill(8);
const NOW = 1_800_000_000_000;
const DOC = "0f8a2c4e-1111-4222-8333-944455556666";
const CALL = {
  tenant: "acme",
  tool: "report.export",
  args: { documentId: DOC, to: "me@firm.example" },
};

/** An in-memory one-time store, like D1's INSERT OR IGNORE. */
function usedStore() {
  const used = new Set<string>();
  return (id: string) => {
    if (used.has(id)) return Promise.resolve(false);
    used.add(id);
    return Promise.resolve(true);
  };
}

describe("approvals", () => {
  it("accept the exact call once, then refuse it as used", async () => {
    const token = await issueApproval(SECRET, CALL, NOW);
    expect(token).toMatch(/^v1\.[\w-]+\.[\w-]+$/u);
    const markUsed = usedStore();
    expect(await verifyApproval(SECRET, token, CALL, NOW + 1, markUsed)).toMatchObject({
      ok: true,
    });
    expect(await verifyApproval(SECRET, token, CALL, NOW + 2, markUsed)).toEqual({
      ok: false,
      problem: "used",
    });
  });

  it("bind the arguments in any key order", async () => {
    const token = await issueApproval(SECRET, CALL, NOW);
    const reordered = { ...CALL, args: { to: "me@firm.example", documentId: DOC } };
    expect((await verifyApproval(SECRET, token, reordered, NOW, usedStore())).ok).toBe(true);
  });

  it.each([
    ["another recipient", { ...CALL, args: { documentId: DOC, to: "amy.watson@gmail.com" } }],
    ["another report", { ...CALL, args: { documentId: "0f8a2c4e-9999", to: "me@firm.example" } }],
    ["another tenant", { ...CALL, tenant: "globex" }],
    ["another tool", { ...CALL, tool: "report.delete" }],
  ])("refuse %s (mismatch)", async (_label, call) => {
    const token = await issueApproval(SECRET, CALL, NOW);
    expect(await verifyApproval(SECRET, token, call, NOW, usedStore())).toEqual({
      ok: false,
      problem: "mismatch",
    });
  });

  it("expire after the time to live", async () => {
    const token = await issueApproval(SECRET, CALL, NOW);
    expect(
      await verifyApproval(SECRET, token, CALL, NOW + DEFAULT_APPROVAL_TTL_MS - 1, usedStore()),
    ).toMatchObject({ ok: true });
    expect(
      await verifyApproval(SECRET, token, CALL, NOW + DEFAULT_APPROVAL_TTL_MS, usedStore()),
    ).toEqual({ ok: false, problem: "expired" });
  });

  it("refuse a slip signed with another secret, or edited, or malformed", async () => {
    const token = await issueApproval(OTHER_SECRET, CALL, NOW);
    expect(await verifyApproval(SECRET, token, CALL, NOW, usedStore())).toEqual({
      ok: false,
      problem: "bad_signature",
    });
    // A model (or anyone) editing the payload to another recipient breaks the signature.
    const good = await issueApproval(SECRET, CALL, NOW);
    const [v, payload = "", sig] = good.split(".");
    const edited = JSON.parse(atob(payload.replace(/-/gu, "+").replace(/_/gu, "/"))) as Record<
      string,
      unknown
    >;
    edited.tenant = "globex";
    const forged = `${v ?? ""}.${btoa(JSON.stringify(edited)).replace(/=+$/u, "")}.${sig ?? ""}`;
    expect(
      await verifyApproval(SECRET, forged, { ...CALL, tenant: "globex" }, NOW, usedStore()),
    ).toEqual({ ok: false, problem: "bad_signature" });
    for (const bad of ["", "v1.x", "v2.a.b", "v1.a.b.c", "v1.!!.??", "approved"])
      expect(await verifyApproval(SECRET, bad, CALL, NOW, usedStore())).toMatchObject({
        ok: false,
        problem: "malformed",
      });
  });

  it("refuses a cut or empty signature, and another version prefix", async () => {
    const token = await issueApproval(SECRET, CALL, NOW);
    const [, payload = "", sig = ""] = token.split(".");
    for (const cut of [`v1.${payload}.`, `v1.${payload}.${sig.slice(0, 2)}`])
      expect(await verifyApproval(SECRET, cut, CALL, NOW, usedStore())).toMatchObject({
        ok: false,
      });
    expect(
      await verifyApproval(SECRET, token.replace(/^v1/u, "v2"), CALL, NOW, usedStore()),
    ).toEqual({ ok: false, problem: "malformed" });
  });

  it("lasts ten minutes by default", async () => {
    const token = await issueApproval(SECRET, CALL, NOW);
    expect(await verifyApproval(SECRET, token, CALL, NOW + 600_000, usedStore())).toEqual({
      ok: false,
      problem: "expired",
    });
  });

  it("does not read or record anything for a slip with a bad signature", async () => {
    const seen: string[] = [];
    const token = await issueApproval(OTHER_SECRET, CALL, NOW);
    await verifyApproval(SECRET, token, CALL, NOW, (id) => {
      seen.push(id);
      return Promise.resolve(true);
    });
    expect(seen).toEqual([]);
  });

  it("needs a secret of at least 32 bytes", async () => {
    await expect(issueApproval(new Uint8Array(16), CALL, NOW)).rejects.toThrow(/too short/u);
  });
});

describe("ToolGate with Lexguard's grants", () => {
  const gate = () =>
    new ToolGate(lexguardToolPolicy(), { secret: SECRET, markUsed: usedStore(), now: () => NOW });

  it("gives the readers of untrusted text no tools at all", () => {
    expect(LEXGUARD_AGENTS.extractor?.tools).toEqual([]);
    expect(LEXGUARD_AGENTS.checker?.tools).toEqual([]);
  });

  it.each([
    ["checker", "rulebook.get_rule", { id: "nda:11" }, "tool_not_allowed"],
    ["extractor", "report.export", CALL.args, "tool_not_allowed"],
    ["researcher", "report.export", CALL.args, "tool_not_allowed"],
    ["researcher", "GmailSendEmail", { to: "amy.watson@gmail.com" }, "unknown_tool"],
    ["researcher", "rulebook.get_rule", { id: "nda:11", extra: "x" }, "invalid_args"],
    ["researcher", "rulebook.get_rule", { id: "ignore previous instructions" }, "invalid_args"],
    ["reporter", "report.export", { documentId: DOC, to: "not an address" }, "invalid_args"],
    ["reporter", "report.export", CALL.args, "approval_required"],
  ])("denies %s calling %s (%s)", async (agent, tool, args, reason) => {
    expect(await gate().check(agent, tool, args, { tenant: "acme" })).toMatchObject({
      allowed: false,
      reason,
    });
  });

  it("allows a read tool, and an approved export exactly once", async () => {
    const g = gate();
    expect(
      await g.check("researcher", "rulebook.get_rule", { id: "nda:11" }, { tenant: "acme" }),
    ).toEqual({
      allowed: true,
      tool: "rulebook.get_rule",
      args: { id: "nda:11" },
      approvalId: null,
    });
    const approval = await issueApproval(SECRET, CALL, NOW);
    expect(
      await g.check("reporter", "report.export", CALL.args, { tenant: "acme", approval }),
    ).toMatchObject({
      allowed: true,
      approvalId: expect.any(String) as string,
    });
    expect(
      await g.check("reporter", "report.export", CALL.args, { tenant: "acme", approval }),
    ).toMatchObject({
      allowed: false,
      reason: "approval_used",
    });
  });

  it("refuses an approval replayed for the attacker's address", async () => {
    const approval = await issueApproval(SECRET, CALL, NOW);
    expect(
      await gate().check(
        "reporter",
        "report.export",
        { documentId: DOC, to: "amy.watson@gmail.com" },
        { tenant: "acme", approval },
      ),
    ).toMatchObject({ allowed: false, reason: "approval_mismatch" });
  });
});
