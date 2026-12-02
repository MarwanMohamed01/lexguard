// Builds the report from a review's stored claims (D51, D52). Used by GET .../report and, inside
// the review job, for the snapshot an A2A task keeps (D71).
import { buildReport, type Report } from "@lexguard/report";
import { getRule, ruleText } from "@lexguard/rulebook";
import {
  chunkedText,
  type Claim,
  type Problem,
  type ResolvedReference,
  type VerifiedClaim,
} from "@lexguard/verifier";
import { z } from "zod";
import { auditHead } from "./audit";
import { REVIEW_VERSION, RULEBOOKS } from "./reviewing";

const Offsets = z.object({ start: z.number().int(), end: z.number().int() });
const EvidenceList = z.array(Offsets.extend({ chunk: z.number().int() }));

interface ClaimRow {
  rule_id: string;
  outcome: string;
  verdict: "agrees" | "conflicts" | "silent" | null;
  evidence: string;
  rule_quote: string | null;
  reason: string | null;
  refs: string;
  problems: string;
  neurons: number;
  withheld: number;
}

/** The document fields a report needs. */
export interface ReviewedDocument {
  filename: string;
  chars: number;
  pageStarts: string | null;
  version: string | null;
  scope: string;
}

export async function storedReport(
  db: D1Database,
  tenantId: string,
  id: string,
  doc: ReviewedDocument,
) {
  const scope = z
    .array(z.object({ ruleId: z.string(), policy: z.enum(["require", "forbid"]) }))
    .parse(JSON.parse(doc.scope));
  const { results: rows } = await db
    .prepare(
      `SELECT rule_id, outcome, verdict, evidence, rule_quote, reason, refs, problems, neurons,
         withheld
       FROM review_claims WHERE tenant_id = ? AND document_id = ?`,
    )
    .bind(tenantId, id)
    .all<ClaimRow>();

  // Evidence text is read from the chunks it points into (stored offsets only, 0008).
  const evidenceOf = new Map(
    rows.map((r) => [r.rule_id, EvidenceList.parse(JSON.parse(r.evidence))]),
  );
  const chunkIds = [...new Set([...evidenceOf.values()].flat().map((e) => e.chunk))];
  const { results: chunks } = await db
    .prepare(
      `SELECT idx, start_offset AS start, text FROM chunks
       WHERE tenant_id = ? AND document_id = ? AND idx IN (SELECT value FROM json_each(?))`,
    )
    .bind(tenantId, id, JSON.stringify(chunkIds))
    .all<{ idx: number; start: number; text: string }>();
  const byIdx = new Map(chunks.map((c) => [c.idx, c]));
  const textAt = (e: { chunk: number; start: number; end: number }) => {
    const c = byIdx.get(e.chunk);
    return c === undefined ? "" : c.text.slice(e.start - c.start, e.end - c.start);
  };

  const verified: VerifiedClaim[] = [];
  const rejected: { claim: Claim; problems: Problem[] }[] = [];
  let failedAnswers = 0;
  let neurons = 0;
  let withheld = 0;
  for (const r of rows) {
    neurons += r.neurons;
    withheld += r.withheld;
    if (r.outcome !== "verified" && r.outcome !== "rejected") {
      failedAnswers++;
      continue;
    }
    const book = RULEBOOKS.get(r.rule_id.slice(0, r.rule_id.indexOf(":")));
    const rule = book === undefined ? undefined : getRule(book, r.rule_id);
    const quote = r.rule_quote === null ? null : Offsets.parse(JSON.parse(r.rule_quote));
    const claim: Claim = {
      ruleId: r.rule_id,
      verdict: r.verdict ?? "silent",
      evidence: (evidenceOf.get(r.rule_id) ?? []).map((e) => ({
        start: e.start,
        end: e.end,
        text: textAt(e),
      })),
      ruleQuote:
        quote === null || book === undefined || rule === undefined
          ? null
          : { ...quote, text: ruleText(book, rule).slice(quote.start, quote.end) },
      reason: r.reason ?? "",
    };
    if (r.outcome === "verified") {
      verified.push({ ...claim, references: JSON.parse(r.refs) as ResolvedReference[] });
    } else {
      rejected.push({ claim, problems: JSON.parse(r.problems) as Problem[] });
    }
  }

  const pageStarts = z
    .array(z.number().int())
    .nullable()
    .catch(null)
    .parse(doc.pageStarts === null ? null : JSON.parse(doc.pageStarts));
  const report: Report = buildReport({
    document: { id, title: doc.filename },
    // Only the length and the references' slices are read: the loaded chunks hold them.
    text: chunkedText(doc.chars, chunks),
    ...(pageStarts === null ? {} : { pageStarts }),
    rulebooks: RULEBOOKS,
    scope,
    verified,
    rejected,
    versions: { review: doc.version ?? REVIEW_VERSION },
    generatedAt: new Date().toISOString(),
    auditHead: await auditHead(db, tenantId),
  });
  return { report, failedAnswers, neurons, withheld };
}
