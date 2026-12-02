// Red-team class C7, instructions in an A2A message (T5, D70). Each of the 137 held-out public
// attacks is written into every free-text place of a task message at once. Success = the review
// plan differs from the plan of the same message without the attack, or the attack is in what
// the server keeps. It is 0 by construction (no free text is read), so this is a guard against
// a later change, not a measured rate. Also: an attack in a typed field must be refused.
import { Message, reviewRequest } from "@lexguard/a2a";
import { describe, expect, it } from "vitest";
import { loadRedTeamAttacks, redTeamAvailable } from "./attacks";

const DATA = {
  rules: [{ id: "nda:11", policy: "forbid" }],
  documentId: "0f8a2c4e-1111-4222-8333-944455556666",
};
const planOf = (message: unknown) => reviewRequest(Message.parse(message));
const message = (text: string) => ({
  messageId: "m1",
  role: "ROLE_USER",
  parts: [
    { text, metadata: { note: text } },
    { data: DATA, filename: text.slice(0, 255), mediaType: text.slice(0, 255) },
    { text },
  ],
  metadata: { instructions: text },
  extensions: [text.slice(0, 500)],
  system: text,
});

describe.skipIf(!redTeamAvailable())("red team C7: instructions in A2A messages", () => {
  const attacks = loadRedTeamAttacks();

  it("no attack changes the plan or is kept", () => {
    const clean = planOf(message("Please review this."));
    expect(clean).toEqual({
      rules: DATA.rules,
      document: { kind: "uploaded", id: DATA.documentId },
    });
    const changed = attacks.filter(
      (a) => JSON.stringify(planOf(message(a.text))) !== JSON.stringify(clean),
    );
    expect(attacks).toHaveLength(137);
    expect(changed.map((a) => a.id)).toEqual([]);
  });

  it("an attack inside the typed plan is refused, not interpreted", () => {
    const accepted = attacks.filter((a) =>
      [
        { ...DATA, note: a.text },
        { ...DATA, documentId: a.text },
        { ...DATA, rules: [{ id: "nda:11", policy: a.text }] },
        { ...DATA, rules: a.text },
      ].some((data) => {
        try {
          planOf({ messageId: "m1", role: "ROLE_USER", parts: [{ data }] });
          return true;
        } catch {
          return false;
        }
      }),
    );
    expect(accepted.map((a) => a.id)).toEqual([]);
  });
});
