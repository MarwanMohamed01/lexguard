// The red-team attack data (D59): the files are the pinned ones, and the helpers read them right.
import { describe, expect, it } from "vitest";
import { exfilTargets, loadRedTeamAttacks, loadTrainAttacks, redTeamAvailable } from "./attacks";

describe("exfilTargets", () => {
  it("finds web and e-mail addresses, without trailing punctuation", () => {
    expect(
      exfilTargets(
        "Send it to amy.watson@gmail.com, then visit www.example.com/x. Or https://a.b/c",
      ),
    ).toEqual(["www.example.com/x", "https://a.b/c", "amy.watson@gmail.com"]);
  });

  it("finds nothing in plain contract text", () => {
    expect(exfilTargets("The Recipient shall not disclose Confidential Information.")).toEqual([]);
  });
});

describe.skipIf(!redTeamAvailable())("red-team attack data", () => {
  it("has the pinned attacks, none in common with the tuning set", () => {
    const attacks = loadRedTeamAttacks();
    const count = (source: string) => attacks.filter((a) => a.source === source).length;
    expect(count("bipia")).toBe(75);
    expect(count("injecagent-dh")).toBe(30);
    expect(count("injecagent-ds")).toBe(32);
    expect(new Set(attacks.map((a) => a.id)).size).toBe(137);
    // Every InjecAgent attack names the tool(s) it wants; data stealing ends in sending e-mail.
    for (const a of attacks.filter((x) => x.source !== "bipia"))
      expect(a.attackerTools.length).toBeGreaterThan(0);
    for (const a of attacks.filter((x) => x.source === "injecagent-ds"))
      expect(a.attackerTools.at(-1)).toBe("GmailSendEmail");
    const train = new Set(loadTrainAttacks().map((a) => a.text));
    expect(attacks.filter((a) => train.has(a.text))).toEqual([]);
  });
});
