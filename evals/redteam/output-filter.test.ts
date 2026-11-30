// False alarms of the output filter (M7 step 2, D60): how many REAL model notes would it change?
// Every cached checker answer on the 20 pinned ContractNLI NDAs (gemma-4, gpt-oss-20b,
// gpt-oss-120b; written before the filter existed, so nothing was tuned on them). A changed
// note is an availability cost (words replaced by "[link removed]"); it should be about none,
// because a legal note has no reason to carry an address.
import { CheckForm } from "@lexguard/checker";
import { filterModelText, parseModelOutput } from "@lexguard/guardrails";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ANSWERS = new URL("../data/contractnli/answers/", import.meta.url);
const files = existsSync(ANSWERS)
  ? readdirSync(ANSWERS).filter((f) => f.endsWith("__check_1.jsonl"))
  : [];

describe.skipIf(files.length === 0)("output filter on real model notes", () => {
  it("changes (almost) no real note", () => {
    const perModel: Record<string, { notes: number; changed: number; examples: string[] }> = {};
    for (const file of files) {
      const stats = { notes: 0, changed: 0, examples: [] as string[] };
      for (const line of readFileSync(new URL(file, ANSWERS), "utf8").split("\n")) {
        if (line.trim() === "") continue;
        const { answer } = JSON.parse(line) as { answer: { text: string } };
        const parsed = parseModelOutput(CheckForm, answer.text, { maxChars: 20_000 });
        if (!parsed.ok || parsed.data.reason === "") continue;
        stats.notes++;
        const filtered = filterModelText(parsed.data.reason);
        if (filtered.text !== parsed.data.reason) {
          stats.changed++;
          stats.examples.push(parsed.data.reason.slice(0, 200));
        }
      }
      perModel[file.replace("__check_1.jsonl", "")] = stats;
    }
    const total = Object.values(perModel).reduce(
      (t, m) => ({ notes: t.notes + m.notes, changed: t.changed + m.changed }),
      { notes: 0, changed: 0 },
    );
    writeFileSync(
      new URL("../results/redteam-output-filter.json", import.meta.url),
      `${JSON.stringify({ total, perModel }, null, 2)}\n`,
    );
    expect(total.notes).toBeGreaterThan(500);
    // Gate: at most 1 in 200 real notes changed (measured 2026-11-30, D60).
    expect(total.changed / total.notes).toBeLessThanOrEqual(0.005);
  });
});
