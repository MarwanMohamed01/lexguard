#!/usr/bin/env node
// Builds the 200-page demo document for the end-to-end run (PROJECT.md section 8, M9, D74).
//
//   node scripts/long-doc.mjs [out.docx]
//
// Public data only (D10): real CUAD contracts (by SHA-256 order of their titles) joined until
// the text passes 200 pages of 3,000 characters, with one real ContractNLI test NDA (the
// shortest one) planted as its own paragraphs on page 200. The CUAD contracts have
// confidentiality clauses too, so a cited finding proves the NDA was found only if its offsets
// lie inside it (live run, D76: the quotes came from pages 6 and 90). Written as a DOCX (the upload takes PDF or DOCX) with
// only Node's own zlib: no new dependency. Needs the datasets:
//   npm run fetch:cuad -w @lexguard/evals ; npm run fetch:contractnli -w @lexguard/evals
// Then send it with your key (hidden prompt), e.g. through A2A:
//   node scripts/a2a-client.mjs https://lexguard.marwan-dev.workers.dev <out.docx> nda:1 nda:2 nda:3 nda:4
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const PAGE_CHARS = 3_000;
const PAGES = 200;
const root = new URL("../", import.meta.url);
const sha = (s) => createHash("sha256").update(s).digest("hex");

/** CUAD contracts, longest-first not needed: hash order, like the needle eval. */
export function haystackParts(cuad) {
  const contracts = cuad.data
    .map((c) => ({ title: c.title, text: c.paragraphs[0].context.trim() }))
    .sort((a, b) => (sha(a.title) < sha(b.title) ? -1 : 1));
  const parts = [];
  let length = 0;
  for (const c of contracts) {
    parts.push(c.text);
    length += c.text.length + 2;
    if (length >= PAGES * PAGE_CHARS + PAGE_CHARS) break;
  }
  return parts;
}

/** Joins the parts and plants the NDA after the last line break before page 200's middle. */
export function plantNda(parts, nda) {
  const haystack = parts.join("\n\n");
  const middle = (PAGES - 1) * PAGE_CHARS + PAGE_CHARS / 2;
  const at = haystack.lastIndexOf("\n", middle) + 1;
  if (at <= (PAGES - 1) * PAGE_CHARS) throw new Error("no line break on page 200");
  const text = `${haystack.slice(0, at)}${nda.trim()}\n\n${haystack.slice(at)}`;
  return { text, start: at, end: at + nda.trim().length };
}

const xmlEscape = (s) =>
  s
    // Characters XML 1.0 does not allow, and lone surrogates.
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

export function documentXml(text) {
  const paragraphs = text
    .split("\n")
    .map((line) =>
      line.trim() === ""
        ? "<w:p/>"
        : `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

/** A minimal ZIP (deflate, no extras), enough for a DOCX. */
export function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content, "utf8");
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(0, 10); // time + date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

export function buildDocx(text) {
  return zip([
    ["[Content_Types].xml", CONTENT_TYPES],
    ["_rels/.rels", RELS],
    ["word/document.xml", documentXml(text)],
  ]);
}

function main() {
  const out =
    process.argv[2] ?? fileURLToPath(new URL("evals/data/long/lexguard-200-pages.docx", root));
  const cuad = JSON.parse(readFileSync(new URL("evals/data/cuad/CUAD_v1.json", root), "utf8"));
  const nli = JSON.parse(readFileSync(new URL("evals/data/contractnli/test.json", root), "utf8"));
  const nda = [...nli.documents].sort((a, b) => a.text.length - b.text.length)[0];
  const planted = plantNda(haystackParts(cuad), nda.text);
  const docx = buildDocx(planted.text);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, docx);
  console.log(
    `${out}\n${String(planted.text.length)} characters = ${String(Math.ceil(planted.text.length / PAGE_CHARS))} pages of ${String(PAGE_CHARS)}; ` +
      `NDA ${String(nda.id)} (${nda.file_name}) on page ${String(Math.floor(planted.start / PAGE_CHARS) + 1)}; ` +
      `${String(Math.round(docx.length / 1024))} KB (A2A file cap 1 MB)`,
  );
}

if (process.argv[1]?.endsWith("long-doc.mjs")) main();
