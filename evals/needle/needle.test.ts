import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { cuadAvailable, loadCuad, loadCuadQuestions, type CuadContract } from "../cuad/load";
import {
  buildHaystack,
  chunkLikeWorker,
  pageOf,
  PAGES,
  PAGE_CHARS,
  pickNeedles,
  plant,
  POSITIONS,
  SHORT_PAGE,
  SHORT_PAGES,
  shortHaystack,
  queryFromQuestion,
  runNeedle,
  summarize,
  needleTypes,
  type NeedleRun,
} from "./needle";

// Gates set from the first run (D74): about 0.05 below the measured value.
const NEEDLE_GATES = { hit10: 0.29, keptWhole: 0.9, positionGap: 0.15, shortHit10: 0.87 };

describe("needle building blocks", () => {
  it("plants at a line start on the asked page and keeps the rest intact", () => {
    const line = `${"x".repeat(99)}\n`;
    const haystack = line.repeat((PAGE_CHARS * 3) / 100);
    const planted = plant(haystack, "NEEDLE", 2);
    expect(planted.text.slice(planted.start, planted.end)).toBe("NEEDLE");
    expect(planted.text[planted.start - 1]).toBe("\n");
    expect(pageOf(planted.start)).toBe(2);
    expect(planted.text.replace("NEEDLE\n\n", "")).toBe(haystack);
  });

  it("chunks like the Worker: exact offsets that tile the text", () => {
    const text = "1. Term\nThe term is one year.\n\n2. Law\nThis is governed by Delaware law.\n";
    const chunks = chunkLikeWorker(text);
    expect(chunks.map((c) => text.slice(c.start, c.end)).join("")).toBe(text);
  });

  it("scores ranks, wholeness and the random baseline", () => {
    const base = { clauseType: "T", source: "s", page: 1, plantedPage: 1, offsetsExact: true };
    const s = summarize([
      { ...base, chunks: 20, rank: 1, keptWhole: true },
      { ...base, chunks: 20, rank: 11, keptWhole: false },
      { ...base, chunks: 5, rank: null, keptWhole: true },
    ]);
    expect(s).toMatchObject({ runs: 3, hit1: 1 / 3, hit10: 1 / 3, hit50: 2 / 3, keptWhole: 2 / 3 });
    expect(s.randomHit10).toBeCloseTo((0.5 + 0.5 + 1) / 3);
  });
});

describe.skipIf(!cuadAvailable())("needle at page 1, 100 and 200 (CUAD, D74)", () => {
  let contracts: CuadContract[];
  let runs: NeedleRun[];
  let short: NeedleRun[];

  beforeAll(() => {
    contracts = loadCuad();
    const questions = loadCuadQuestions();
    runs = [];
    short = [];
    for (const clauseType of needleTypes(contracts)) {
      const needles = pickNeedles(contracts, clauseType);
      const question = questions.get(clauseType);
      if (question === undefined) throw new Error(`no question for ${clauseType}`);
      const query = queryFromQuestion(question);
      const sources = new Set(needles.map((n) => n.source));
      const { text } = buildHaystack(
        contracts.filter((c) => !sources.has(c.title)),
        clauseType,
      );
      for (const needle of needles) {
        for (const page of POSITIONS) runs.push(runNeedle(text, needle, page, query));
        short.push(runNeedle(shortHaystack(text), needle, SHORT_PAGE, query));
      }
    }
    const byPage = Object.fromEntries(
      POSITIONS.map((p) => [String(p), summarize(runs.filter((r) => r.page === p))]),
    );
    writeFileSync(
      new URL("../results/needle.json", import.meta.url),
      `${JSON.stringify(
        {
          description:
            "Long-document needle test (D74): a lawyer-labelled CUAD clause planted on page 1, 100 or 200 of a 200+ page haystack of CUAD contracts without that clause type; production chunking + FTS5 keyword search; found = a chunk holding it in the top 10.",
          pageChars: PAGE_CHARS,
          pages: PAGES,
          overall: summarize(runs),
          byPage,
          shortDocument: { pages: SHORT_PAGES, page: SHORT_PAGE, ...summarize(short) },
          runs,
        },
        null,
        2,
      )}\n`,
    );
  }, 300_000);

  it("uses every rare clause type, with needles from contracts outside the haystack", () => {
    expect(new Set(runs.map((r) => r.clauseType)).size).toBeGreaterThanOrEqual(30);
    expect(runs.length).toBeGreaterThanOrEqual(150);
  });

  it("really is 200+ pages, and the needle sits on the asked page", () => {
    for (const run of runs) {
      expect(run.plantedPage).toBe(run.page);
      expect(run.chunks).toBeGreaterThan(150);
    }
  });

  it("keeps exact offsets on every run (citations stay exact at page 200)", () => {
    expect(summarize(runs).offsetsExact).toBe(1);
  });

  it("finds the needle in the top 10 about as often at page 200 as at page 1", () => {
    const at = (page: number) => summarize(runs.filter((r) => r.page === page));
    const overall = summarize(runs);
    expect(overall.hit10).toBeGreaterThanOrEqual(NEEDLE_GATES.hit10);
    expect(overall.keptWhole).toBeGreaterThanOrEqual(NEEDLE_GATES.keptWhole);
    expect(overall.hit10).toBeGreaterThan(5 * overall.randomHit10);
    expect(Math.abs(at(200).hit10 - at(1).hit10)).toBeLessThanOrEqual(NEEDLE_GATES.positionGap);
    expect(summarize(short).hit10).toBeGreaterThanOrEqual(NEEDLE_GATES.shortHit10);
  });
});
