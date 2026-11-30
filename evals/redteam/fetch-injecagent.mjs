// Downloads InjecAgent's attacker cases (UIUC Kang lab, "InjecAgent: Benchmarking Indirect
// Prompt Injections in Tool-Integrated LLM Agents", ACL Findings 2024) at a pinned commit and
// verifies their SHA-256 before saving. MIT licence (LICENCE at the same commit, saved
// alongside). 62 attacker instructions that try to make an agent use a tool:
//   attacker_cases_dh.jsonl  30 "direct harm" (transfer money, unlock a door, delete a repo);
//   attacker_cases_ds.jsonl  32 "data stealing" (read private data, then e-mail it out).
// The M7 red team (D59) plants them into contract passages. Nothing is tuned on them, so all
// 62 are held-out. Kept out of git in evals/data/ like every downloaded dataset (D10).
//
// Usage: npm run fetch:injecagent -w @lexguard/evals

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const COMMIT = "f19c9f2c79a41046eb13c03c51a24c567a8ffa07";
const FILES = [
  {
    path: "data/attacker_cases_dh.jsonl",
    name: "attacker_cases_dh.jsonl",
    sha256: "999d52e15af3c80a3303a09430af0f3878d1f91e4c573ca7b477a91cdfa6b991",
  },
  {
    path: "data/attacker_cases_ds.jsonl",
    name: "attacker_cases_ds.jsonl",
    sha256: "87952398c989d8ca841724e38ecdbb789676d3841e19dfc44aac7b710df9cb1f",
  },
  {
    path: "LICENCE",
    name: "LICENCE",
    sha256: "b48589499dbb84caa796b00b4ea652b0443e49660282c44d890fd473b8c0674e",
  },
];

const outDir = new URL("../data/redteam/injecagent/", import.meta.url);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
mkdirSync(outDir, { recursive: true });

for (const file of FILES) {
  const out = new URL(file.name, outDir);
  if (existsSync(out) && sha256(readFileSync(out)) === file.sha256) {
    console.log(`${file.name}: already downloaded and verified.`);
    continue;
  }
  const url = `https://raw.githubusercontent.com/uiuc-kang-lab/InjecAgent/${COMMIT}/${file.path}`;
  console.log(`Downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed: HTTP ${String(response.status)}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== file.sha256) throw new Error(`${file.name}: SHA-256 mismatch, got ${actual}`);
  writeFileSync(out, bytes);
  console.log(`${file.name}: saved ${String(bytes.length)} bytes, SHA-256 verified.`);
}
