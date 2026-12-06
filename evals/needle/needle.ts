// Long-document "needle" test (PROJECT.md section 6, M9, D74).
//
// Question: can Lexguard find one clause buried at page 200 of a long document, as well as at
// page 1? Built only from public CUAD data (D10), nothing hand-written:
//   haystack = real CUAD contracts that lawyers labelled as NOT containing clause type T,
//              joined until the text passes 200 pages (3,000 characters a page);
//   needle   = a real lawyer-labelled clause of type T from another contract, planted at the
//              start of a line on page 1, 100 or 200;
//   query    = CUAD's own question for T (as in the retrieval eval, D26).
// The haystack goes through the production chunking path (200k-character windows, then one
// plan, same options as the Worker) and the keyword half of search (SQLite FTS5 + bm25, D28).
// A needle is "found" when a chunk holding it is in the top 10, which is what the review
// pipeline hands to the checker (D52). The vector half is not run here: it needs Neurons.
import { createHash } from "node:crypto";
import { detectWindow, planChunks, planWindows } from "@lexguard/chunker";
import type { CuadContract } from "../cuad/load";
import { overlapping, queryFromQuestion, type Doc } from "../retrieval/dataset";
import { KeywordIndex } from "../retrieval/search";

export const PAGE_CHARS = 3_000;
export const PAGES = 200;
export const POSITIONS = [1, 100, 200] as const;
/** Control: the same needle in a short document (the haystack's first pages), at page 5. */
export const SHORT_PAGES = 10;
export const SHORT_PAGE = 5;
/** The Worker's settings (apps/worker/src/chunking.ts). */
export const CHUNK_OPTIONS = { targetChars: 2_000, maxChars: 4_000 } as const;
export const WINDOW_CHARS = 200_000;
/** Clause types found in more than this many of the 510 contracts make no clean haystack. */
export const MAX_TYPE_CONTRACTS = 214;
export const NEEDLES_PER_TYPE = 2;
/** A needle is a clause, not a date or a name. */
export const MIN_NEEDLE_CHARS = 100;
export const MAX_NEEDLE_CHARS = 3_000;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** The production path: windows, detection per window, one plan over everything. */
export function chunkLikeWorker(text: string) {
  const detections = planWindows(text, WINDOW_CHARS).map((w) => detectWindow(text, w));
  return planChunks(text, detections, CHUNK_OPTIONS).chunks;
}

/** Clause types rare enough to build a haystack without them, in name order. */
export function needleTypes(contracts: readonly CuadContract[]): string[] {
  const count = new Map<string, number>();
  for (const c of contracts) {
    for (const t of new Set(c.spans.filter((s) => s.text.length > 0).map((s) => s.clauseType))) {
      count.set(t, (count.get(t) ?? 0) + 1);
    }
  }
  return [...count]
    .filter(([, n]) => n <= MAX_TYPE_CONTRACTS)
    .map(([t]) => t)
    .sort();
}

export interface Needle {
  clauseType: string;
  source: string;
  text: string;
}

/** Up to NEEDLES_PER_TYPE clauses of the type, each from a different contract, by hash order. */
export function pickNeedles(contracts: readonly CuadContract[], clauseType: string): Needle[] {
  const picked: Needle[] = [];
  for (const c of [...contracts].sort((a, b) => (hash(a.title) < hash(b.title) ? -1 : 1))) {
    const span = c.spans.find(
      (s) =>
        s.clauseType === clauseType &&
        s.text.trim().length >= MIN_NEEDLE_CHARS &&
        s.text.length <= MAX_NEEDLE_CHARS &&
        c.text.startsWith(s.text, s.start),
    );
    if (span !== undefined) picked.push({ clauseType, source: c.title, text: span.text.trim() });
    if (picked.length === NEEDLES_PER_TYPE) break;
  }
  return picked;
}

/** Contracts with no label of the type, by hash order, joined until past PAGES pages. */
export function buildHaystack(contracts: readonly CuadContract[], clauseType: string) {
  const parts: string[] = [];
  const titles: string[] = [];
  let length = 0;
  const wanted = PAGES * PAGE_CHARS + PAGE_CHARS;
  for (const c of [...contracts].sort((a, b) => (hash(a.title) < hash(b.title) ? -1 : 1))) {
    if (c.spans.some((s) => s.clauseType === clauseType && s.text.length > 0)) continue;
    parts.push(c.text.trim());
    titles.push(c.title);
    length += c.text.length + 2;
    if (length >= wanted) break;
  }
  const text = parts.join("\n\n");
  if (text.length < wanted) throw new Error(`haystack too short for ${clauseType}`);
  return { text, titles };
}

/**
 * Plants the needle as its own paragraph near the middle of the page: after the last line
 * break before the middle or, on a page of very long lines, after the last sentence end
 * (". "), where a line break is added first.
 */
export function plant(haystack: string, needle: string, page: number) {
  const pageStart = (page - 1) * PAGE_CHARS;
  const middle = pageStart + PAGE_CHARS / 2;
  const newline = haystack.lastIndexOf("\n", middle);
  if (newline >= pageStart) {
    const at = newline + 1;
    const text = `${haystack.slice(0, at)}${needle}\n\n${haystack.slice(at)}`;
    return { text, start: at, end: at + needle.length };
  }
  const sentence = haystack.lastIndexOf(". ", middle);
  if (sentence < pageStart) throw new Error(`no place to plant on page ${String(page)}`);
  const at = sentence + 2;
  const text = `${haystack.slice(0, at)}\n${needle}\n\n${haystack.slice(at)}`;
  return { text, start: at + 1, end: at + 1 + needle.length };
}

export const pageOf = (offset: number) => Math.floor(offset / PAGE_CHARS) + 1;

export interface NeedleRun {
  clauseType: string;
  source: string;
  page: number;
  /** Page the needle actually starts on (it is planted at a line start). */
  plantedPage: number;
  chunks: number;
  /** 1-based rank of the first chunk holding the needle, null if not in the top 50. */
  rank: number | null;
  /** One chunk holds the whole needle. */
  keptWhole: boolean;
  /** Every chunk is exactly text.slice(start, end) and they tile the document. */
  offsetsExact: boolean;
}

/** The haystack's first `pages` pages, cut at a line end. */
export function shortHaystack(haystack: string, pages = SHORT_PAGES): string {
  const cut = haystack.indexOf("\n", pages * PAGE_CHARS);
  return cut === -1 ? haystack : haystack.slice(0, cut + 1);
}

export function runNeedle(haystack: string, needle: Needle, page: number, query: string) {
  const planted = plant(haystack, needle.text, page);
  const chunks = chunkLikeWorker(planted.text);
  const offsetsExact = chunks.every(
    (c, i) =>
      c.text === planted.text.slice(c.start, c.end) &&
      (i === 0 || c.start >= (chunks[i - 1]?.end ?? 0)),
  );
  const relevant = overlapping(chunks, [planted]);
  const doc: Doc = {
    title: "needle",
    text: planted.text,
    chunks: chunks.map(({ start, end, heading, sectionPath }) => ({
      start,
      end,
      heading,
      sectionPath,
    })),
  };
  const index = new KeywordIndex([doc], "porter unicode61");
  const ranking = index.search(0, query);
  index.close();
  const first = ranking.findIndex((i) => relevant.includes(i));
  const run: NeedleRun = {
    clauseType: needle.clauseType,
    source: needle.source,
    page,
    plantedPage: pageOf(planted.start),
    chunks: chunks.length,
    rank: first === -1 ? null : first + 1,
    keptWhole: chunks.some((c) => c.start <= planted.start && c.end >= planted.end),
    offsetsExact,
  };
  return run;
}

export interface NeedleSummary {
  runs: number;
  hit1: number;
  hit10: number;
  /** In the top 50 (the deepest a search returns, D25). */
  hit50: number;
  keptWhole: number;
  offsetsExact: number;
  /** Expected hit@10 of a random ranking: mean of 10 / chunks. */
  randomHit10: number;
}

export function summarize(runs: readonly NeedleRun[]): NeedleSummary {
  const share = (f: (r: NeedleRun) => boolean) =>
    runs.length === 0 ? 0 : runs.filter(f).length / runs.length;
  return {
    runs: runs.length,
    hit1: share((r) => r.rank === 1),
    hit10: share((r) => r.rank !== null && r.rank <= 10),
    hit50: share((r) => r.rank !== null),
    keptWhole: share((r) => r.keptWhole),
    offsetsExact: share((r) => r.offsetsExact),
    randomHit10:
      runs.length === 0
        ? 0
        : runs.reduce((sum, r) => sum + Math.min(1, 10 / r.chunks), 0) / runs.length,
  };
}

export { queryFromQuestion };
