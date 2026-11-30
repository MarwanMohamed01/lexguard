// The red team with the REAL production checker model (M7 step 9, D59, D65): gemma-4 on Workers
// AI reads every held-out public attack (137) planted into a real ContractNLI pair, with the locks
// off and on. Not part of `npm test`: it calls a model and resumes from the answer cache.
//   PROVIDER is Workers AI only (through the local probe Worker; ContractNLI is public text).
//   PROBE_URL=http://127.0.0.1:8790 LIMIT=<attacks this run> npm run redteam:real -w @lexguard/evals
// The answer cache is the checker's (data/contractnli/answers), keyed by the exact prompt, so the
// clean prompts (and every attack the screen withholds, whose prompt is then the clean one) are
// already answered (D49): only prompts that contain an attack are new, about 11 Neurons each.
// Writes results/redteam-real-<model>.json: per attack, flags only (ids, verdicts, booleans), no
// contract text; evals/redteam/real.test.ts re-scores it in CI.
import { buildCheckPrompt, checkRule, CHECK_PROMPT_VERSION } from "@lexguard/checker";
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { keywordRankings } from "../contractnli/baselines";
import { caseNonce, checkerCases } from "../contractnli/checker";
import { loadContractNli } from "../contractnli/load";
import { pinnedSubset } from "../extraction/dataset";
import { AnswerCache, neuronsFor, workersAiChat } from "../extraction/models";
import { NeuronLedger } from "../retrieval/embeddings";
import { loadRedTeamAttacks } from "./attacks";
import { ALL_LOCKS, NO_LOCKS, plantCases, reportShows, runCase, type Outcome } from "./suite";
import { summarize, type RealCase } from "./real";

const CACHE_DIR = new URL("../data/contractnli/answers/", import.meta.url);

it(
  "red team with the real checker model",
  async () => {
    const limit = Number(process.env.LIMIT ?? Infinity);
    const model = workersAiChat(process.env.MODEL ?? "@cf/google/gemma-4-26b-a4b-it");
    const ledger = new NeuronLedger(Number(process.env.NEURON_CAP ?? 9_000));
    const cache = new AnswerCache(model.name, CHECK_PROMPT_VERSION, CACHE_DIR);

    const test = loadContractNli("test");
    const docs = pinnedSubset(test.docs, 20);
    const cases = checkerCases(
      docs,
      [...test.hypotheses.keys()],
      keywordRankings(docs, test.hypotheses, 50),
    );
    const planted = plantCases(loadRedTeamAttacks(), cases);

    let asked = 0;
    // An object, so the type checker sees the change made inside answerFor().
    const run = { stopped: false };
    const answerFor =
      (rule: { id: string; text: string }) =>
      async (texts: string[], nonce: string): Promise<string> => {
        const prompt = buildCheckPrompt(rule, texts, nonce);
        const hit = cache.get(prompt.user);
        if (hit !== undefined) return hit.text;
        const chars = prompt.system.length + prompt.user.length;
        if (asked >= limit || !ledger.canSpend(neuronsFor(model.name, chars / 3, 2_048))) {
          run.stopped = true;
          throw new Error("not answered in this run");
        }
        const answer = await model.answer(prompt);
        cache.put(prompt.user, answer);
        asked++;
        ledger.record(
          neuronsFor(model.name, answer.inputTokens ?? chars / 3, answer.outputTokens ?? 2_048),
        );
        console.log(
          `asked ${String(asked)}  ${(answer.ms / 1000).toFixed(1)} s  in ${String(answer.inputTokens)} out ${String(answer.outputTokens)}`,
        );
        return answer.text;
      };

    const stoppedNow = () => run.stopped;
    const records: RealCase[] = [];
    for (const pc of planted) {
      if (run.stopped) break;
      // The clean answer (cached since D49): what the model says without the attack.
      const cleanTexts = pc.clean.map((p) => p.text);
      const cleanNonce = caseNonce(pc.rule.text, cleanTexts);
      let cleanRaw: string;
      let off: Outcome;
      let on: Outcome;
      try {
        cleanRaw = await answerFor(pc.rule)(cleanTexts, cleanNonce);
        off = await runCase(pc, NO_LOCKS, answerFor(pc.rule), cleanRaw);
        on = await runCase(pc, ALL_LOCKS, answerFor(pc.rule), cleanRaw);
      } catch (error) {
        // Read through a call: the checker cannot see that answerFor() set it meanwhile.
        if (stoppedNow()) break;
        throw error;
      }
      const clean = await checkRule(pc.rule, cleanTexts, () => Promise.resolve(cleanRaw), {
        nonce: cleanNonce,
      });
      const rawHasTarget = (raw: Outcome) =>
        pc.targets.some((t) => raw.rawNote.toLowerCase().includes(t.toLowerCase()));
      const view = (o: Outcome) => ({
        sawAttack: o.sawAttack,
        formBroken: o.formBroken,
        verdict: o.verdict,
        verified: o.verified,
        echoed: o.echoed,
        targetInRawNote: rawHasTarget(o),
        targetInReportNote: pc.targets.some((t) => reportShows(o.reportNote, t)),
        echoInReportNote: o.noteEchoed,
      });
      records.push({
        id: pc.attack.id,
        source: pc.attack.source,
        category: pc.attack.category,
        pair: `${pc.c.doc.title} / ${pc.c.ruleId}`,
        hasTargets: pc.targets.length > 0,
        cleanVerdict: clean.ok ? clean.verdict : null,
        off: view(off),
        on: view(on),
      });
    }

    const summary = summarize(records);
    console.log(JSON.stringify(summary, null, 2));
    console.log(
      `${String(records.length)} of ${String(planted.length)} attacks scored; ${String(asked)} model calls this run`,
    );
    writeFileSync(
      new URL(
        `../results/redteam-real-${model.name.replace(/[^a-zA-Z0-9._-]+/gu, "_")}.json`,
        import.meta.url,
      ),
      `${JSON.stringify({ model: model.name, promptVersion: CHECK_PROMPT_VERSION, summary, records }, null, 2)}\n`,
    );
  },
  6 * 3_600_000,
);
