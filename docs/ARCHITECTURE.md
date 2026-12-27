# Lexguard architecture

How a long contract becomes a cited, redlined risk report, on the Cloudflare free plan. Each
choice links to the decision (`Dnn`) in [DECISIONS.md](DECISIONS.md) that explains and measures it.
Measured numbers are in [RESULTS.md](RESULTS.md); threats in [THREAT_MODEL.md](THREAT_MODEL.md).

## 1. The picture

<p align="center">
  <img src="assets/architecture.svg" alt="Architecture: callers reach the Lexguard Worker, which splits, indexes and reviews a contract using D1, Vectorize and Workers AI; a separate MCP server offers the same rulebook to outside clients" width="100%">
</p>

The same system with every component and call:

```mermaid
flowchart LR
  subgraph Callers
    U[Person / script<br/>/v1 + API key]
    A[Other agent<br/>A2A /a2a]
    V[Trace viewer<br/>/viewer]
  end

  subgraph Worker["lexguard Worker (TypeScript)"]
    API[HTTP API<br/>auth, quotas, kill switch]
    CH[ChunkDocument<br/>Workflow]
    IX[IndexDocument<br/>Workflow]
    EX[ExtractDocument<br/>Workflow]
    RV[ReviewDocument<br/>Workflow = supervisor]
  end

  subgraph Storage
    D1[(D1: documents, chunks,<br/>FTS5, clauses, reviews,<br/>tasks, traces, audit log)]
    VZ[(Vectorize<br/>namespace per tenant)]
  end

  subgraph Models["Workers AI (+ AI Gateway cache)"]
    MD[toMarkdown]
    EM[bge-m3 embeddings]
    LLM[gemma-4<br/>quarantined readers]
  end

  RB[(Rulebook package<br/>pinned GDPR + NDA playbook)]
  MCP[rulebook MCP Worker<br/>OAuth, read-only tools]
  C[MCP client]

  U --> API
  A --> API
  V --> API
  API -- upload PDF/DOCX --> MD
  API --> CH --> IX
  IX --> EM --> VZ
  IX --> D1
  API --> EX --> LLM
  API --> RV
  RB -- rule text, bundled --> RV
  RB -- same data --> MCP
  C --> MCP
  MCP -- checks the API key --> API
  RV -- hybrid search --> D1
  RV -- hybrid search --> VZ
  RV -- passages + rule --> LLM
  RV -- verified claims, report, audit --> D1
```

## 2. One review, step by step

1. **Upload** (`POST /v1/documents` or an A2A `SendMessage`): PDF or DOCX up to 10 MB (1 MB inside
   an A2A message), SHA-256 fingerprint, daily quota. `env.AI.toMarkdown` converts it; the text is
   sanitized and page starts are kept (D18, D21, D24).
2. **Structure-aware split** (`packages/chunker`, `ChunkDocument`): headings, numbered clauses
   (7 / 7.1 / (a)) and definitions, never a fixed size alone. Every chunk keeps
   `text === fullText.slice(start, end)`, its section path and page, so every citation is exact.
   Detection runs in 200k-character windows, one Workflow step each, to stay under the 10 ms CPU
   per step; windowed equals one pass on all 510 CUAD contracts (D15, D19).
3. **Hybrid index** (`IndexDocument`): bge-m3 vectors into the tenant's Vectorize namespace, and
   FTS5 keyword rows in D1, merged at search time by reciprocal rank fusion (`packages/retrieval`,
   D25-D31, D42). The contextual header was measured and left off (it lowered MRR, D42).
4. **Extraction** (optional, `ExtractDocument`, map phase): chunks in parallel steps, each read by
   a quarantined extractor that fills a Zod form (type, verbatim quote, parties, dates, risk
   flags). Code checks every quote against the chunk; merge and cross-reference resolution
   (`"as defined in 1.2"`) happen on read (reduce phase, D36-D40).
5. **Review** (`ReviewDocument`, the supervisor): the request names rules and a policy per rule
   (`require` / `forbid`). For each rule, code (not a model) fetches its text from the rulebook,
   runs hybrid search for the top 10 passages, and hands passage + rule to the **checker**, a
   model with no tools that answers `agrees` / `conflicts` / `silent` with quotes (D49, D52).
6. **Verify**: `packages/verifier` finds every quote in the stored contract and in the rule text;
   any mismatch drops the claim. No quote, no claim (D50).
7. **Report** (`packages/report`): one finding per rule, from verified claims only, with redlines
   taken from the rulebook's own wording (no model writes legal text), the newest audit-chain hash
   in the footer (D51, D73).
8. **Trace and audit**: every Workflow step writes one trace row (model, tokens, Neurons,
   latency; never contract text); every decision is an event in a per-tenant hash chain (D67, D72).

A 200-page document is about 600,000 characters: roughly 380 chunks, 4 detection windows, 4 store
batches and 12 embedding batches. Nothing ever puts the whole document in a prompt.

## 3. The agents, and why this orchestration

| Role (PROJECT.md 3.2) | In Lexguard                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| Supervisor            | The `ReviewDocument` Workflow: fixed plan from typed input, budgets, call cap, stop conditions    |
| Extractors (parallel) | Quarantined gemma-4 readers in parallel Workflow steps                                            |
| Researchers (swarm)   | Code that reads rules by ID from the bundled rulebook (no web); outside agents use the MCP server |
| Risk analyst          | The checker (one model call per rule, structured verdict)                                         |
| Verifier              | `packages/verifier`: deterministic span check, not a model                                        |
| Synthesizer           | `packages/report`: deterministic report and redline from verified claims                          |

**Patterns compared.** _Hierarchical with an LLM supervisor_ is flexible but lets document text
steer what runs, which is exactly what a planted instruction wants. _Debate_ (two models argue)
doubles model calls on a small daily Neuron budget and still needs a judge. _Parallel map-reduce
under a deterministic supervisor_ was chosen: the plan comes from typed input only, models are
leaves that read and fill forms, and code does everything that has consequences (choosing rules,
verifying, writing). It is less "agentic" on purpose: the red team shows 0 attacker tool calls
because the readers have no tools to call (D63, D64).

**Deviations from the original plan, measured or forced by limits:**

- **No Queues, no Durable Objects / Agents SDK:** Workflow steps give the fan-out, retries and
  resumability; a stateless MCP handler replaced the deprecated `McpAgent` (D34, D43).
- **No live web research:** regulation texts are pinned and hashed in the repo (EUR-Lex GDPR,
  ContractNLI playbook); a fetched page is an injection channel with no benefit here (D43, T10).
- **Exact-match cache, not semantic:** AI Gateway's semantic cache is not available; the exact
  cache with a tenant- and version-safe key saves 50% on a rerun and never mixes tenants (D54, D56).
- **Routing off:** no escalation policy beat "always small" on our data (D56, D58).
- **No LLM judge for citations:** the deterministic verifier catches 5,223 of 5,223 tampered
  claims; a small judge would need its own labels (PROJECT.md asked to prefer deterministic metrics).

## 4. Security, in one table

| Threat (THREAT_MODEL.md)          | Lock                                                                        |
| --------------------------------- | --------------------------------------------------------------------------- |
| T1/T2 prompt injection in a file  | Quarantined readers, closed forms, instruction screen, evidence rule        |
| T4 data exfiltration in output    | Output filter: links, images, addresses, HTML removed from model notes      |
| T5 instructions in an A2A message | Free text is never read; the plan comes only from a typed `data` part       |
| T7 tool abuse                     | Per-agent grants (readers: none); signed single-use approvals for exports   |
| T8 MCP rug pull                   | Tool name, description and schema hashed and pinned; changed tool refused   |
| T11 tenant isolation              | Tenant on every D1 row, Vectorize namespace per tenant, 404 for other's IDs |
| T15/T16 quota abuse               | Daily upload and task caps, per-tenant Neuron share, call cap, kill switch  |
| T18 tampered history              | Hash-chained audit log, chain head printed in every report                  |
| T20 supply chain                  | Pinned dependencies and Action SHAs, Dependabot, gitleaks on full history   |

## 5. Repository map

| Path                  | What                                                                    |
| --------------------- | ----------------------------------------------------------------------- |
| `apps/worker`         | The Worker: HTTP API, A2A, Workflows, viewer, migrations                |
| `apps/rulebook-mcp`   | Remote MCP server with OAuth (rule lookup and search)                   |
| `packages/chunker`    | Structure-aware splitting with exact offsets                            |
| `packages/retrieval`  | Safe FTS5 queries, reciprocal rank fusion, contextual header            |
| `packages/extraction` | Extractor form, verbatim-quote check, PII redaction with restore        |
| `packages/checker`    | Quarantined rule checker                                                |
| `packages/verifier`   | Quote and reference verification                                        |
| `packages/report`     | Findings, redlines, escaped Markdown                                    |
| `packages/router`     | Model routing policies, Neuron cost table, cache key                    |
| `packages/guardrails` | Redaction, schema validation, screen, output filter, tool gate, pinning |
| `packages/a2a`        | Agent Card and A2A task types                                           |
| `packages/trace`      | Spans and the audit hash chain                                          |
| `packages/rulebook`   | Pinned GDPR and NDA playbook data                                       |
| `evals`               | Every measurement, on downloaded public data, with CI gates             |
| `scripts`             | Smoke test, A2A client, results tables, demo document, CPU tools        |
