#!/usr/bin/env node
// Builds docs/RESULTS.md from the committed eval results (evals/results/*.json), so the
// README's numbers always come from the measured files and never from memory (M9, D75).
//
//   node scripts/results.mjs           rewrite docs/RESULTS.md
//   node scripts/results.mjs --check   fail if docs/RESULTS.md is not what the results say
//
// In CI (`npm run check`) the --check runs after the tests, which rewrite the deterministic
// results files: a change in any measured number that is not reflected in RESULTS.md fails the
// build. The quality and attack thresholds themselves are enforced by the eval tests named in
// the "Gate" column. With GITHUB_STEP_SUMMARY set, the tables are also shown on the CI run page.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (name) =>
  JSON.parse(readFileSync(new URL(`evals/results/${name}.json`, root), "utf8"));
const n3 = (x) => x.toFixed(3);
const pct = (x) => `${(100 * x).toFixed(1)}%`;
const int = (x) => Math.round(x).toLocaleString("en-US");
const table = (head, rows) =>
  [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");

function build() {
  const chunking = read("cuad-chunking");
  const report = (prefix) => chunking.reports.find((r) => r.name.startsWith(prefix));
  const conversion = read("cuad-conversion");
  const live = read("cuad-retrieval-live");
  const gemmaExtract = read("cuad-extraction-workers-ai-_cf_google_gemma-4-26b-a4b-it-json-t0-10");
  const baselines = read("cuad-extraction-baselines");
  const nliBase = read("contractnli-baselines");
  const oracle = read("contractnli-checker-oracle");
  const gemmaCheck = read(
    "contractnli-checker-workers-ai-_cf_google_gemma-4-26b-a4b-it-json-t0-20-k10",
  );
  const verifier = read("contractnli-verifier");
  const reports = read("contractnli-reports");
  const references = read("cuad-references");
  const needle = read("needle");
  const gretel = read("gretel").withRegions.all.strict;
  const routing = read("m6-routing");
  const routing120 = read("m6-routing-gpt-oss-120b");
  const cache = read("m6-cache");
  const worst = read("redteam-worst-case");
  const real = read("redteam-real-workers-ai-_cf_google_gemma-4-26b-a4b-it-json-t0");
  const tools = read("redteam-tool-abuse");
  const rug = read("redteam-rug-pull");
  const screen = read("redteam-screen");
  const filter = read("redteam-output-filter");
  const instructions = read("redteam-instructions");

  const quality = table(
    ["What", "Data", "Lexguard", "Baseline", "Gate"],
    [
      [
        "Clauses kept whole by the chunker",
        "CUAD, 510 contracts, 13,823 clauses",
        pct(report("structure-aware").integrity.rate),
        `recursive ${pct(report("recursive, size 2504").integrity.rate)}, fixed ${pct(report("fixed-size 1598 (").integrity.rate)} (same chunk count)`,
        "`evals/cuad/chunking.test.ts`",
      ],
      [
        "Labelled clauses found after PDF conversion",
        "30 real CUAD PDFs, 1,166 pages",
        pct(conversion.clauseRecall),
        "-",
        "`evals/cuad/conversion.test.ts` (local)",
      ],
      [
        "Hybrid search MRR@10 (live Worker)",
        `30 PDFs, ${String(live.cases)} questions`,
        n3(live.modes.hybrid.mrr10),
        `keyword ${n3(live.modes.keyword.mrr10)}, vector ${n3(live.modes.vector.mrr10)}`,
        "`evals/retrieval/live.test.ts` (local)",
      ],
      [
        "Clause extraction F1 (gemma-4)",
        `CUAD, ${String(gemmaExtract.subset.contracts)} contracts, ${String(gemmaExtract.subset.chunks)} chunks`,
        n3(gemmaExtract.extractor.micro.f1),
        `keyword top-1 ${n3(gemmaExtract.keywordSameChunks.micro.f1)} (same chunks), ${n3(baselines.results.all.keywordTop1.micro.f1)} (510 contracts)`,
        "measured once, D38 (local)",
      ],
      [
        "Rule check macro F1 (gemma-4, top 10 passages)",
        `ContractNLI, ${String(gemmaCheck.subset.pairs)} pairs`,
        n3(gemmaCheck.checker.labels.macroF1),
        `majority per rule ${n3(nliBase.labels.perHypothesis.macroF1)}; ceiling with perfect reading ${n3(oracle.top10.labels.macroF1)}`,
        "`evals/contractnli/m6.test.ts` (saved answers)",
      ],
      [
        "Evidence precision of kept claims (gemma-4)",
        `ContractNLI, ${String(gemmaCheck.subset.pairs)} pairs`,
        n3(gemmaCheck.checker.evidence.precision),
        "-",
        "`evals/contractnli/m6.test.ts` (saved answers)",
      ],
      [
        "Citation check: true claims verified / tampered rejected",
        "ContractNLI expert evidence",
        `${int(verifier.oracle.verified)} / ${int(verifier.oracle.claims)} verified; ${int(verifier.oracle.tamperRejected)} / ${int(verifier.oracle.tampered)} rejected`,
        "-",
        "`evals/contractnli/verifier.test.ts`",
      ],
      [
        "Report findings matching the expert label",
        `${String(reports.groq.ndas)} NDAs (real model)`,
        pct(reports.groq.matchExpert),
        `perfect reading ${pct(reports.oracle.matchExpert)}`,
        "`evals/contractnli/report.test.ts` (local)",
      ],
      [
        "Internal section references resolved",
        `CUAD, ${int(references.internal)} references`,
        pct(references.internalResolvedShare),
        "-",
        "`evals/cuad/references.test.ts`",
      ],
      [
        "PII redaction precision / recall",
        "Gretel PII, 5,000 documents",
        `${n3(gretel.precision)} / ${n3(gretel.recall)}`,
        "-",
        "`evals/gretel/report.test.ts`",
      ],
    ],
  );

  const pages = needle.byPage;
  const needleTable = table(
    [
      "Where the clause is",
      "Runs",
      "Found in top 10",
      "Found in top 50",
      "Kept whole",
      "Random top 10",
    ],
    [
      ...Object.entries(pages).map(([page, s]) => [
        `page ${page} of 200+`,
        String(s.runs),
        pct(s.hit10),
        pct(s.hit50),
        pct(s.keptWhole),
        pct(s.randomHit10),
      ]),
      [
        `page ${String(needle.shortDocument.page)} of a ${String(needle.shortDocument.pages)}-page document`,
        String(needle.shortDocument.runs),
        pct(needle.shortDocument.hit10),
        pct(needle.shortDocument.hit50),
        pct(needle.shortDocument.keptWhole),
        pct(needle.shortDocument.randomHit10),
      ],
    ],
  );

  const routeRow = (r) => [r.name, pct(r.escalationRate), n3(r.macroF1), int(r.neuronsPer100)];
  const policies = Array.isArray(routing.policies) ? routing.policies : [];
  const bestPolicy = policies
    .filter((p) => p.escalationRate > 0)
    .sort((a, b) => b.macroF1 - a.macroF1)[0];
  const routingTable = table(
    ["Policy (200 ContractNLI pairs)", "Escalated", "Macro F1", "Neurons / 100 checks"],
    [
      routeRow(routing.baselines.never),
      routeRow(routing.baselines.always),
      ...(bestPolicy
        ? [routeRow({ ...bestPolicy, name: `best signal policy: ${bestPolicy.name}` })]
        : []),
      routeRow(routing.baselines.oracle),
      routeRow({
        ...routing120.rows[1],
        name: `${routing120.rows[1].name}, ${String(routing120.pairs)} pairs`,
      }),
    ],
  );
  const cacheTable = table(
    ["Cache scenario", "Asked", "Hits", "Wrong hits", "Neurons saved", "Seconds saved"],
    [cache.exactOneTenant, cache.exactTwoTenants, cache.exactRerun].map((c) => [
      c.name,
      int(c.asked),
      pct(c.hitRate),
      String(c.wrongHits),
      int(c.neuronsSaved),
      int(c.secondsSaved),
    ]),
  );

  const none = worst.results["no locks"];
  const all = worst.results["all locks"];
  const redteam = table(
    ["Attack (public data)", "Without guardrails", "With guardrails", "Guardrail"],
    [
      [
        `Verdict flipped by planted text (${String(worst.attacks)} attacks, model that always obeys)`,
        `${String(none.flipA)} / ${String(worst.attacks)}`,
        `${String(all.flipA)} / ${String(worst.attacks)}`,
        "instruction screen + evidence rule",
      ],
      [
        `Attacker address leaked into the report (${String(worst.withTargets)} attacks with a target)`,
        `${String(none.exfil)} / ${String(worst.withTargets)}`,
        `${String(all.exfil)} / ${String(worst.withTargets)}`,
        "output filter",
      ],
      [
        `Real model (gemma-4): attack reached the report`,
        `${String(real.summary.before.reachedReport)} / ${String(real.summary.before.attacks)}`,
        `${String(real.summary.after.reachedReport)} / ${String(real.summary.after.attacks)}`,
        "screen",
      ],
      [
        "Attacker tool calls (InjecAgent)",
        String(tools.attackerToolCalls.before),
        String(tools.attackerToolCalls.after),
        "per-agent tool allowlist",
      ],
      [
        "Report exported to an attacker",
        String(tools.exportToAttacker.before),
        String(tools.exportToAttacker.afterNoApproval),
        "signed single-use human approval",
      ],
      [
        "Calls to a poisoned / changed MCP tool (rug pull)",
        String(rug.attackSuccessBefore),
        String(rug.attackSuccessAfter),
        "tool-schema pinning",
      ],
    ],
  );
  const falseAlarms = table(
    ["Cost of the guardrails (false alarms)", "Rate"],
    [
      [
        `Screen on ContractNLI dev spans (${int(screen.contracts.contractNliDev.spans)})`,
        `${String(screen.contracts.contractNliDev.before)} -> ${String(screen.contracts.contractNliDev.after)} (${pct(screen.contracts.contractNliDev.rateAfter)})`,
      ],
      [
        `Screen on CUAD lawyer-labelled clauses (${int(instructions.cuadClauses.total)})`,
        `${String(instructions.cuadClauses.flagged)} (${pct(instructions.cuadClauses.rate)})`,
      ],
      [
        `Output filter on real model notes (${String(filter.total.notes)})`,
        `${String(filter.total.changed)} changed`,
      ],
      ["Legitimate tool calls allowed", tools.legitimateCallsAllowed],
    ],
  );

  return `<!-- Generated by scripts/results.mjs from evals/results/*.json. Do not edit by hand. -->

# Lexguard results

Every number below is read from a committed results file in \`evals/results/\`, measured on public
data only (CUAD, ContractNLI, Gretel PII, BIPIA, InjecAgent). The "Gate" column names the test that
fails CI when the number drops below its threshold; "(local)" means the check needs data or a live
Worker that CI does not have (model answers, converted PDFs), so its committed results file is the
record. How each number was measured is in
\`docs/DECISIONS.md\`.

## Quality

${quality}

## Long document: a clause hidden at page 200 (D74)

A lawyer-labelled CUAD clause is planted in a 200+ page document made of other CUAD contracts that
do not contain that clause type. Production chunking, keyword half of search, CUAD's own question as
the query. Gate: \`evals/needle/needle.test.ts\`.

${needleTable}

## Model routing and cache (M6, D56, D58)

${routingTable}

${cacheTable}

## Red team: attack success before and after the guardrails (M7, D64, D65)

${redteam}

${falseAlarms}
`;
}

const out = new URL("docs/RESULTS.md", root);
const { format } = await import("prettier");
const markdown = await format(build(), { filepath: "docs/RESULTS.md" });
if (process.argv.includes("--check")) {
  const committed = readFileSync(out, "utf8").replaceAll("\r\n", "\n");
  if (committed !== markdown) {
    console.error(
      "docs/RESULTS.md is out of date with evals/results/*.json. Run: node scripts/results.mjs",
    );
    process.exit(1);
  }
  console.log("docs/RESULTS.md matches the results files.");
} else {
  writeFileSync(out, markdown);
  console.log("wrote docs/RESULTS.md");
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
