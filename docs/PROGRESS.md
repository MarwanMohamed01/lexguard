# Progress

Where the project stands and how to resume. Read together with `PROJECT.md` (the spec),
`docs/DECISIONS.md` (deviations and their reasons) and `docs/LEARNING_LOG.md`.

_Last updated: 2026-12-06 (M9 built; live 200-page run and push are Marwan's)._

## Status

| Milestone                                | Status                                                         |
| ---------------------------------------- | -------------------------------------------------------------- |
| M0 Foundations                           | ✅ Done                                                        |
| M1 Core packages                         | ✅ Done (CI and full-history secret scan green)                |
| M2 Ingestion & splitting                 | ✅ Done (deployed, smoke test green)                           |
| M3 Index & retrieval                     | ✅ Done (deployed; full-corpus eval and gates, D42)            |
| M4 Extraction swarm                      | ✅ Done (D38, D41 closed; CPU check open)                      |
| **M5 Research, verification, synthesis** | ✅ Done (deployed; quiz 7/8, D43-D53)                          |
| M6 Routing & caching                     | ✅ Done (Gateway cache live; quiz 5/8, D54-D58)                |
| M7 Guardrails & red team                 | ✅ Done (deployed; quiz 4/8, D59-D68)                          |
| **M8 A2A & observability**               | ✅ Done (deployed; live A2A run passed; quiz skipped, D69-D73) |
| **M9 Evals in CI & write-up**            | ✅ Built (needle eval, results gate, README; D74-D75)          |

Deployed Worker: https://lexguard.marwan-dev.workers.dev, version `4b436c9d` (2026-12-01: M7, migrations
0011-0012, per-tenant share 3,000, kill switch off, audit log; before: `cdd7a000`, 2026-11-30: M6, migration 0010, AI Gateway `lexguard` cache on, routing off; smoke test twice: 8 Gateway requests, 4 cache hits, D57; before: `41e1d114`, 2026-11-26: M5 review
pipeline with the instruction screen, migrations 0008-0009, D53; before: `bcca83bf`, Workflow `lexguard-review-document`, D52; before: `b2acbd6c` with the
private `TenantAuth` entrypoint, D47; before that: `ce4c803b`, 2026-11-25:
M2 ingestion + M3 indexing and search + M4 extraction: upload, status, chunking, indexing
and extraction Workflows, `POST /v1/documents/:id/search`, `POST .../extract`,
`GET .../clauses`; smoke test `scripts/smoke.mjs`, D23/D32/D41). Cloudflare resources: D1
`lexguard` (migrations 0001-0014 applied remotely), Vectorize index `lexguard-chunks` (1,024
dims, cosine, metadata index `doc`), Workers AI, Workflows `lexguard-chunk-document`,
`lexguard-index-document` and `lexguard-extract-document`, secret `TENANT_KEYS`.

Rulebook MCP server: https://lexguard-rulebook.marwan-dev.workers.dev/mcp, version `f7d3784a`
(2026-11-26, D46/D47): OAuth 2.1, KV `OAUTH_KV` (`b2317d0c...`), service binding to
`lexguard#TenantAuth`, private entrypoint `RulebookInternal`. Repo:
https://github.com/MarwanMohamed01/lexguard (public).

## Resume here (M9 built 2026-12-06, unattended run; all milestones built)

**M9 is built and committed locally, not pushed.** What it added:

1. ✅ Long-document needle test (D74): a real CUAD clause planted on page 1, 100 or 200 of a 200+
   page haystack, 192 runs, CI gate. Exact offsets everywhere; position does not matter (page 200
   37.5% top 10 vs page 1 28.1%); length does (92.2% in a 10-page document).
2. ✅ `docs/RESULTS.md` generated from `evals/results/*.json` by `scripts/results.mjs`; `npm run
check` fails when it no longer matches; tables also in the GitHub Actions run summary (D75).
3. ✅ `README.md` (results, red team before/after, how it works, usage, CI gates) and
   `docs/ARCHITECTURE.md` (diagram, review step by step, agent roles, orchestration choice,
   deviations, security table, repository map).
4. ✅ Demo document `scripts/long-doc.mjs`: a 247-page DOCX with a real NDA on page 200.
5. ✅ A2A client: the key is trimmed; a missing key gets its own message (M8 open item).
6. ✅ Learning log (short), threat model v1.0.

**Not verified (needs Marwan):** the live 200-page end-to-end run (PROJECT.md section 8); CI on
GitHub after the push (the needle test and the results check run there for the first time); the
viewer with the real key; CPU of `/a2a` with a 1 MB file. The Worker code did not change in M9
(only `scripts/`, `evals/`, docs), so **no deploy and no migration are needed**.

Rules of the unattended runs: commit as Marwan with no co-author line, never push, never deploy or
create Cloudflare resources, never read `evals/.env` or any key, no Groq.

## Waiting for Marwan after M9 (in order)

1. `git push` (the M9 commits), then check that CI is green on GitHub.
2. Build the demo document and run it end to end with your key (hidden prompt); about 250 Neurons
   and 470 vectors:
   `node scripts/long-doc.mjs`, then
   `node scripts/a2a-client.mjs https://lexguard.marwan-dev.workers.dev evals/data/long/lexguard-200-pages.docx nda:1 nda:2 nda:3 nda:4`.
   Record the task ID, time and whether a quote comes from the planted NDA in D74.
3. Optional: a licence file (the repo is public with no licence: nobody may reuse it legally); the
   README GIF (MCP Inspector `get_rule`, the A2A run, the viewer); rotate the API key (open since M3);
   the official A2A test kit (third-party code, D70).

## Open items carried into M9 (status after M9)

- Decisions still yours: the official A2A test kit; export endpoint with approval; the rulebook
  server's registration cap; rotate the API key; near-duplicate caching; embedding Neurons missing
  from index traces (D72).
- ✅ The A2A client trims the key and names a missing key (M9).

## M8 plan (2026-12-02; built in one unattended run, Marwan's go-ahead)

Goal: another agent can find Lexguard, send a contract, follow the task and fetch the cited report;
and a person can see what every run did, what it cost, and whether its log was tampered with.

Starting point: `packages/a2a` (M1) is tested but the Worker does not use it, and the live
`/.well-known/agent-card.json` answers 404. `packages/trace` is used in the Worker only for the
audit chain; no run stores spans in D1 yet.

1. ✅ Limits and eval design (D69, D70): limits checked; the success rules below written
   before any code. A2A: every mandatory operation and error checked by a client that does not
   share our schemas (look at the official `a2a-tck` first). T5: BIPIA test + InjecAgent attacks in
   the task text, 0 changes to the rules checked or calls made. Trace: token, Neuron and step
   totals equal the stored claims and budget rows.
2. ✅ Agent Card (D71): `securitySchemes` (bearer key) added to `packages/a2a`, card served publicly, only
   formats and skills that really work (the card lists `text/plain`; the upload takes PDF/DOCX).
3. ✅ Task store and `POST /a2a` (D71): migration 0013, JSON-RPC `SendMessage`, `GetTask`, `ListTasks`,
   `CancelTask`, same API keys, upload quota, budgets and kill switch as `/v1`.
4. ✅ Task to pipeline (D71): document -> index -> review -> report artifact, started by the end of the
   indexing job (no polling steps); retries and cancel are fenced.
5. ✅ A2A security (T5, T11, T15; D70, D71, 0 of 137): rule IDs and policy only from a typed data part; free text never
   chooses rules; two-tenant tests; the attack run of step 1 as a CI gate.
6. ✅ Traces in D1 (D72): one batch of spans per Workflow step, no contract text, writes counted.
7. ✅ Trace viewer page (D72): runs, steps, model, tokens, Neurons, latency, audit chain check; escaped
   output, strict CSP, no secrets in URLs.
8. ✅ Audit anchor (T18, D73): the chain's newest hash in the report footer, and the viewer checks it.
9. ✅ Mock A2A client (`scripts/a2a-client.mjs`), contract documented (D71). Deploy and live run: Marwan's.
10. ✅ Close-out: learning log, threat model (v0.9), quiz (`docs/QUIZ_M8.md`).

Not in this plan unless Marwan chooses it: the export endpoint with an approval screen (fetching a
report as its own tenant is not an export), and the rulebook server's registration cap.

## M7 plan (drafted 2026-11-30, unattended run; the explanation of each step is in LEARNING_LOG, Milestone 7)

Goal: show, with numbers, how often a planted attack succeeds **before and after** each
guardrail, on public attack data only (D10), and close the open threat-model rows (T2, T4, T7,
T8, T12, T15, T16, T18). Fake "always obeys" model first (worst case, runs in CI), then the
production model (gemma-4) on the same attacks within the shared Neuron ledger.

1. ✅ Eval design and data (D59): attack sources BIPIA (75 test, 75 train for tuning) and
   InjecAgent (62 tool-abuse and data-stealing attacks, MIT, pinned); classes, success rules,
   false-alarm sets and held-out rules written before any code.
2. ✅ Output filter for the model's note (T4, D60: 0 of 638 real notes changed): links, images, e-mail addresses and HTML removed from
   model-written text before it is stored or shown.
3. ✅ Screen hardening (T2, D53 leftover; D61: disguised attacks 0 -> 116 of 137, dev false alarms 17 -> 5): hidden and disguised attack text (look-alike letters,
   full-width letters, invisible characters) folded before screening; list items after a
   "shall not:" lead-in no longer false alarms; measured on data not used for tuning.
4. ✅ MCP tool-schema pinning (T8, D62: 417 poisoned listings, 417 calls before, 0 after): a client that hashes each tool's name, description and schema,
   refuses a changed tool (rug pull), committed pins checked against the real rulebook server.
5. ✅ Tool policy and human approval (T7, T1; D63: 376 attacker-tool calls and 36 exports, 0 through the gate): Lexguard's real agent grants (readers have no tools),
   signed single-use approvals for risky actions, a test that document text cannot change which
   rules or steps run.
6. ✅ Abuse limits (T15, T16; D66: tenant share 3,000/day, kill switch, 2 calls per rule at most; migration 0011 local only): per-tenant daily Neuron share, a kill switch, a per-job call cap
   (migration 0011, local only).
7. ✅ Audit log (T18) and provider policy (T12; D67: hash chain per tenant, append-only, replay = stored claims; migration 0012 local only): append-only, hash-chained log of each review's
   decisions with a verifier and replay; customer text only to Cloudflare-hosted models, PII
   redacted for any other provider.
8. ✅ Red-team suite (fake obedient model; D64: verdict flips 137 -> 21 of 137, leaks 42 -> 0): every class before vs after, false alarms, CI gate.
9. ✅ Real-model red team (D65, run 2026-11-30 on the day's spare Neurons, 1,485: reached the report 4 -> 3 of 137): gemma-4 on the same planted attacks, screen off vs on, committed derived
   data re-scored in CI.
10. ✅ gpt-oss-120b batch (D58, 2026-12-01: 192 pairs, `broken_or_conflicts` -0.013 [-0.071, +0.037], routing stays off; Cloudflare's 10,000 cap hit at a ledger of 5,540).
11. ✅ Close-out (2026-11-30: learning log, quiz in docs/QUIZ_M7.md, threat model, supply-chain review D68, Waiting for Marwan; the 120b result is added after step 10): learning log, quiz, threat model, "Waiting for Marwan".

## Open items (carried from M5, still open after M6)

- **M6 leftovers (D56, D57):** a stronger model (gpt-oss-120b) is not measured for routing, so
  routing stays off; the Gateway cache is not live (no Gateway, migration 0010 and the deploy are
  Marwan's); real escalation and cache hit rates from live reviews are measured from the
  `route` note once it is deployed; near-duplicate caching needs a corpus that repeats a template.
  Checked 2026-11-27 09:28 UTC: today's Neuron ledger is 8,939 of 9,000, so no Workers AI call was
  possible in the M6 run; the two close-out runs below wait for 00:00 UTC.
- **M5 leftovers (D49, D53, D52):** a live review that quotes something (Marwan, smoke test on a
  larger contract). Closed in M7: the real-model run of planted attacks against the checker (D65)
  and the screen's false alarms on list items after "shall not:" (D61). The 51 gemma-4 pairs were
  closed on 2026-11-30 (D49).
- **Marwan:** `git push` (24+ local commits); rotate the API key (open since M3).

- **M4 finishing by itself (nightly task, D36):** the scheduled task "Lexguard nightly
  embedding" (`scripts/nightly-embed.ps1`, 01:10 local) still runs: embedding and the gemma-4
  extraction subset are complete (night of 2026-11-27), only the last 2 of 75 injection cases
  (Groq) remain; they failed again with 429 because Marwan's checker run used the same Groq
  daily budget. The task disables itself when they are answered. Then re-score
  (`LIMIT=0 npm run injection:cuad -w @lexguard/evals`) and update D41 with 75 of 75. Run the
  rest of the Groq checker (`PROVIDER=groq npm run check:contractnli -w @lexguard/evals`) only
  after that night's run.
- **M4 CPU check of an extraction run:** Marwan starts an extraction on the middle smoke
  contract (4 pages) while `node scripts/tail-cpu.mjs --record tail-cpu.jsonl` records; needs
  his key and about 200 Neurons.
- ✅ **M3 closed 2026-11-26 (D42):** hybrid really beats keyword (+0.022 MRR, 95% interval
  [+0.015, +0.030], 510 contracts); contextual header off; CI gates set.
- **Rotate the API key** (it appeared in a terminal shared with the assistant on 2026-11-25):
  `node apps/worker/scripts/new-tenant-key.mjs marwan --set`.
- Not built yet: deleting a document (its vectors, FTS rows and clauses; retention, D25); an
  index or extraction stuck in `indexing` / `extracting` whose job never ran (D32); a
  per-tenant daily search and extraction cap (T15, D30); section cross-references ("as set
  out in Section 5.3", D40, the M5 verifier needs them); flagging instruction-like lines in
  chunks (D41, M7).

## Waiting for Marwan (everything below needs you; nothing was created, deployed or pushed)

Written at the end of the unattended M7 run, 2026-11-30. In order:

1. ✅ (2026-12-01) **Push** the local commits (M6 follow-ups and M7): `git push`.
2. ✅ (2026-12-01) **Apply migrations 0011 and 0012** to the remote D1 (0011: each tenant's daily Neuron share;
   0012: the append-only audit log). The new Worker code needs both, so apply them before the
   deploy:

   ```powershell
   cd C:\Users\lenovo\Desktop\Projects\lexguard\apps\worker
   npx wrangler d1 migrations apply lexguard --remote
   ```

3. ✅ (2026-12-01, version `4b436c9d`) **Deploy the Worker** (M7: output filter, folded screen with context, per-tenant share of
   3,000 Neurons a day, kill switch off, audit log; new vars `KILL_SWITCH` = `off` and
   `TENANT_DAILY_NEURONS` = `3000` come from `wrangler.jsonc`):

   ```powershell
   cd C:\Users\lenovo\Desktop\Projects\lexguard
   npm run deploy -w @lexguard/worker
   ```

   Then your usual smoke test (`scripts/smoke.mjs`, your key). Afterwards you can look at the
   audit chain it wrote (read-only):

   ```powershell
   cd C:\Users\lenovo\Desktop\Projects\lexguard\apps\worker
   npx wrangler d1 execute lexguard --remote --command "SELECT seq, action, subject FROM audit_log ORDER BY seq DESC LIMIT 10"
   ```

   The rulebook MCP server's code did not change (only its tests and `tool-pins.json`): no redeploy.

4. **Kill switch, when you need it:** set `"KILL_SWITCH": "on"` in `apps/worker/wrangler.jsonc`
   and redeploy (or set the variable in the dashboard); new reviews and extractions answer 503 and
   running jobs stop at their next model call. Set it back to `"off"` the same way.
5. ✅ **The M7 quiz**: 4/8 (2026-12-01).
   5b. ✅ **Neuron mismatch checked (2026-12-01):** the dashboard shows exactly our ledger (5.54k for
   12-01), so our counting is right; Cloudflare's limit enforcement refused calls anyway (still at
   12:20 UTC, D58). Expect Workers AI, including the deployed Worker, to work again from the next
   UTC day; run the smoke test then.
6. **Decisions that are yours:**
   (a) **routing**: settled for now (D58, 192 pairs): no policy beats always-small with
   gpt-oss-120b, so leave `ROUTER_LARGE_MODEL` empty;
   (b) **an export endpoint** with a person's approval screen (the approval slips of D63 are ready;
   no outward action exists yet; the M8 A2A task endpoint is the likely first);
   (c) **where to keep the audit chain's newest hash** outside D1 (in the report footer, or a
   daily export; M8);
   (d) **the rulebook server's daily registration cap** (needs a D1 database or a Durable Object
   for an atomic counter; D48/D66);
   (e) **rotate the API key** (open since M3): `node apps/worker/scripts/new-tenant-key.mjs marwan --set`;
   (f) near-duplicate caching on a corpus of one customer's repeated template (D56; still open).

## M6 plan (drafted 2026-11-27; the explanation of each step is in LEARNING_LOG, Milestone 6)

Goal: send each check to the cheap model first, escalate to a stronger one only on objective
signals, cache repeated checks without ever mixing tenants, and measure quality vs cost,
escalation rate, hit rate and time saved against "always small", "always large" and random routing.

1. ✅ Limits and eval design (D54): Gateway caching is exact-match only (semantic is "planned"),
   custom cache key allowed; Neuron prices; random nonce means the default key never hits; eval
   designed with baselines, oracle ceiling and break-even before any code.
2. ✅ Router (D55): escalation policy on checker signals, Neuron cost table, routed check with trace
   decisions, budget hook, hard cap of 2 calls; 34 router tests, 0 real survivors of 24 mutations.
3. ✅ Cache (D54, D56): tenant- and version-safe key (no nonce), whitespace normalisation, risky-words
   guard, near-duplicate finder, store interface, wired into the routed check; 58 router tests,
   42 mutations, 0 survive.
4. ✅ Measured on the saved answers (D56): no routing policy beats always-small (gemma-4 0.692 vs
   0.654 for the 20b model; signals no better than random); the cache serves 50% of a rerun (3,176
   Neurons, 919 s saved), 0 near-duplicate hits across 20 NDAs; derived data committed.
5. ✅ CI gate on the committed derived data (evals/contractnli/m6.test.ts, 26 tests); threat model
   T14 updated, T23-T25 added.
6. ✅ Worker integration (D57): cache key on every call, Gateway options (log off, 24 h), routed
   check with failover, budget and retry rules, route note (migration 0010, not applied remotely),
   three settings all off; tested with fakes; nothing deployed.
7. ✅ Close-out: learning log, quiz prepared (docs/QUIZ_M6.md), open items re-checked (Neuron ledger
   spent for 2026-11-27, so the 51 pairs and the last 2 injection cases wait), "Waiting for Marwan".

## M5 plan (draft, explained to Marwan on 2026-11-26; explain each step again before starting)

Goal: for each extracted clause, find the rules that apply, decide whether the clause meets,
breaks or ignores each rule, keep only claims whose quotes code can find in the contract and in
the rule text, and write a cited report with suggested edits (redline).

Design idea (dual-model, T1/T2): the agent that reads contract text (the **checker**) has no
tools and fills a closed form; choosing which rules to fetch is done by code from the clause
TYPE (typed data, not contract text) through the rulebook MCP server. The Workflow is the
supervisor (budgets, stop conditions); no LLM decides what runs.

1. ✅ Limits and licences (D43): stateless `createMcpHandler`, no Durable Object (`McpAgent`
   is deprecated); OAuth needs a KV namespace (1,000 writes a day); **Workflows 3,000 steps a
   day on Free** (new), so checks are grouped per step; ContractNLI CC BY 4.0; EUR-Lex texts
   reusable, pinned once, no web access at run time.
2. ✅ Eval first (D44): **ContractNLI** pinned and hashed, 2,091 test pairs; scorer (macro F1,
   evidence P/R/F1, coverage@k). Bar to beat: majority label per hypothesis, macro F1
   **0.617** (overall majority 0.211); keyword top 10 spans hold some expert evidence for 89%
   of addressed pairs. Pinned subset 20 NDAs / 340 pairs; 9 tests, 0 of 11 mutations survive.
3. ✅ Rulebook data (D45): `packages/rulebook`, GDPR from the Official Journal (Cellar, pinned)
   as 786 rules with legal-citation IDs (`gdpr:28(3)(a)`), and the 17 ContractNLI rules as
   an NDA playbook; committed data, identical rebuild; hidden-character check widened to
   space look-alikes; 15 tests, 0 of 26 mutations survive.
4. Rulebook MCP server on Workers (`apps/rulebook-mcp`), full OAuth (Marwan's choice).
   - ✅ 4a (D46): MCP SDK 2.4.0's stateless `createMcpHandler` (no `agents` package, no
     Durable Object); tools `get_rule`, `list_rules`, `search_rules` (BM25 over one combined
     corpus, so scores compare); 36 tests with a real MCP client; 1 equivalent mutation left.
   - ✅ 4b (D47): full OAuth on public `/mcp` (`OAuthProvider`, CIMD clients, no dynamic
     registration), consent page with sign-in by Lexguard API key via the main Worker's private
     `TenantAuth`; private service-binding door `RulebookInternal` for the pipeline (option A);
     threat model T9 tested, T21 added; 30 + 19 tests; 1 equivalent mutation left.
   - ✅ Deployed 2026-11-26 with Marwan's OK: KV `OAUTH_KV` created, main Worker `b2acbd6c`,
     `lexguard-rulebook` `4511c133`; 8 live checks from outside passed (401 + discovery, tenant
     header ignored, made-up token 401, metadata with CIMD on and no registration, unknown
     client rendered not redirected, `TenantAuth` 404 publicly).
   - ✅ 4c (D48): the first demo showed MCP Inspector needs dynamic registration; turned on with
     guards (localhost redirect URIs only, 1-day expiry, 5 a minute); redeployed `lexguard-rulebook`
     `9fbb4cfd`; live checks passed. Residual: a script can use up a day of KV writes (M7 cap).
   - ✅ Demo (2026-11-26, Marwan's recording): MCP Inspector registered, consent page, key,
     Allow, "Authorization complete", Connected, `tools/list` OK. Two findings on the way
     (stale saved discovery state in the client; whitespace in the pasted key, now trimmed,
     `f7d3784a`). Still to record for the README GIF: a `get_rule` call.
   - The client pins the tool-schema hash (rug-pull check): M7.
5. ⏳ Checker (D49): `packages/checker` built (quarantined reader, verdict agrees / conflicts /
   silent, no evidence = no claim, quotes under 3 words ignored); ContractNLI runner with cache.
   Ceiling with keyword top 10 passages (oracle, no model): macro F1 **0.925** (bar 0.617).
   First Groq run (148 of 340 pairs): models copied our `[n]` passage labels into quotes;
   stripped in code, re-scored: macro F1 **0.694** vs bar 0.586 (D49). **Still to do:** finish
   the 340 pairs (Marwan's Groq run resumes from the cache; re-score with `LIMIT=0` after it
   ends, since a run started before the fix scores with the old code), gemma-4 when the nightly
   task frees Neurons, then choose k (10 or 20).
6. ✅ Verifier (D50): `packages/verifier` re-checks each claim against the stored contract and
   the rulebook (any mismatch rejects it); section references found and resolved (88.2% of
   internal references on 510 CUAD contracts, CI gate 0.87); all 2,091 oracle claims verify and
   all 5,223 tampered copies are rejected; 23 tests, 0 of 18 mutations survive.
7. ✅ Report (D51): `packages/report`, one finding per rule from verified claims only, policy
   require/forbid per rule, redlines from the rulebook's own wording (no model), escaped
   Markdown; reports for 20 NDAs pass every invariant; 14 tests, 0 of 17 mutations survive.
   Open: scope and policy per rule come with the review request (step 8; depends on the side).
8. ✅ Review pipeline (D52): `POST .../review` (scope + policy per rule), `ReviewDocument`
   Workflow (4 rules per step; hybrid search -> top 10 sentences -> checker -> verifier on the
   loaded chunks), `GET .../report` (JSON / Markdown), migration 0008; tested locally with a
   fake model (11 tests, 0 of 17 mutations survive). ✅ Deployed 2026-11-26: 0008 applied
   remotely, Worker `bcca83bf`. Smoke test (Marwan): all 35 checks passed; review of 4 NDA rules on
   the smallest contract in 11.3 s, 26.7 Neurons, all 4 correctly "missing" (D52).
9. ✅ Security (D53): worst case with a model that always obeys planted attacks: 340/340 flipped
   verdicts without defences, **30/340** with the screen + verifier rule; screen 92% recall, 0.26%
   / 0.09% false alarms on held-out data; rulebook bytes pinned in CI; threat model T1, T19, T22;
   learning log; quiz 7/8. ✅ Deployed: 0009 applied remotely, Worker `41e1d114`.

## M4 plan (draft, explained to Marwan on 2026-11-25; explain each step again before starting)

Goal: extractor agents read every chunk and return a filled-in, Zod-validated form per clause
(type, verbatim quote, parties, obligations, dates, risk flags); map (parallel, per chunk
batch) then reduce (merge, deduplicate, join clauses split across chunks); cross-references
resolved with M2's definitions. Extractors are quarantined readers (no tools, schema output
only, document text marked as data, T1/T2); every quote is checked by code against the chunk.

1. ✅ Verify limits and data-use terms (D34): no document text to Gemini free (trains, human
   review) or Groq (training not stated); candidates llama3.1:8b (local), gemma-4-26b-a4b-it,
   qwen3-30b-a3b-fp8 (Workers AI); fan-out with Workflow steps, no Queues for now; ~16
   average contracts a day on gemma-4 (estimate).
2. ✅ Extraction eval first (D35): CUAD labels as the answer key per chunk, verbatim-quote
   rule, precision / recall / F1 per type, "grounded" quotes. Baselines on 510 contracts:
   all types F1 0.026, frequency guess 0.021, M3 keyword top-1 **0.203** (the bar to beat).
   Pinned subsets: 10 contracts / 473 chunks, 20 / 924.
3. ✅ The extractor (D36): `packages/extraction`, Zod form with closed type and risk lists,
   nonce-wrapped untrusted text, optional PII redaction with restore, verbatim-quote check
   with exact offsets; 18 tests with a fake model, 0 of 20 mutations survive.
4. ✅ Measure on the pinned 10-contract subset (473 chunks), answers cached (D38). Laptop too
   slow; Groq gpt-oss-20b early signal on 68 chunks: F1 0.54 vs keyword 0.20 (whitespace-
   tolerant quotes, contract text cited). **Full subset on Workers AI gemma-4 (thinking off),
   run automatically by the nightly task after the embedding, about 3 nights**; then compare,
   choose the model, record.
5. ✅ Extraction Workflow in the Worker (D37): `POST .../extract`, `GET .../clauses`, parallel
   chunk steps (4), atomic daily Neuron budget, fencing, migration 0007 (not applied remotely
   yet); 20 tests, 0 of 19 mutations survive.
6. ✅ Reduce / merge (D39): `mergeClauses` (same type, overlapping or whitespace-separated),
   computed on read by `GET .../clauses?merged=true`; 14 tests, mutation-checked.
7. ✅ Cross-references (D40): inline definitions found too (35% -> 77% of CUAD clauses use an
   explainable term), definition text cut from the contract, `definitions` on every clause
   from `GET .../clauses`; checked on all 510 contracts; 16 mutations caught.
8. ⏳ Security tests, real run, deploy, learning log, quiz.
   - ✅ Injection test (D41): BIPIA's 75 public attacks planted in real CUAD chunks, Groq
     gpt-oss-20b, 65 of 75 so far (last 10 by the nightly task): the model visibly obeyed in
     4 (6%), **0 reached the stored result**; cost is availability (F1 0.61 -> 0.55).
   - ✅ Migration 0007 applied remotely and the extraction Workflow deployed (version
     `ce4c803b`, Marwan's OK, 2026-11-25); `/health` 200, new routes 401 without a key.
   - ✅ Real run (2026-11-26, Marwan ran `scripts/smoke.mjs`): all 28 checks passed;
     extraction of the smallest contract (1 page) on gemma-4 took 15.9 s, 4 clauses (Document
     Name, Renewal Term, Effective Date, Parties), exact quotes, merged view, no restart.
   - ✅ Step 4 closed 2026-11-27 (D38): gemma-4 on all 473 chunks, precision 0.43, recall 0.66,
     F1 0.52 vs keyword 0.17; gemma-4 is the extraction model.
   - Nightly results so far: M3 corpus fully embedded; gemma-4 222 of 473 subset chunks, F1
     0.56 vs keyword 0.20 on the same chunks; injection 73 of 75, still 0 stored.
   - Next: CPU check of an extraction run, learning log, quiz.

## M2 plan

Goal: upload (PDF/DOCX) → checks + SHA-256 → `toMarkdown` → sanitize → structure-aware
chunks with exact offsets (`chunk.text === fullText.slice(start, end)`) and section paths →
D1 (every row has `tenant_id`).

1. ✅ Verify free-tier limits (results in `docs/DECISIONS.md` D14).
2. ✅ Download a pinned subset of CUAD contract PDFs: 30 PDFs (5 longest + 25 by hash order),
   up to ~154 pages, manifest with SHA-256 (`evals/cuad/README.md`, "Contract PDFs").
3. ✅ `packages/chunker`: structure-aware splitter (headings, numbered clauses like 7 / 7.1 /
   (a), definitions; size limits; offsets; section path), pure logic with unit tests. Design in
   `docs/DECISIONS.md` D15. Sanity run on all 510 CUAD contracts: 0 offset errors, 0 chunks
   over 4,000 chars, 0.067 ms per 1,000 chars (Node).
4. ✅ Evals on CUAD text: offset correctness (must be 100%), clause integrity (share of the
   13,823 lawyer-labelled clauses kept in one chunk; fixed-size splitting is the baseline).
   At equal chunk count: ours 99.41%, recursive (LangChain-style) 96.95%, fixed-size 83.97%.
   CI gate ≥ 0.993 and must beat both baselines (`evals/cuad/README.md`).
5. ✅ Ingestion flow in the Worker: upload checks, fingerprint, `toMarkdown`, sanitize, chunk,
   D1 schema as a migration, `env.DB` binding.
   - ✅ 5a CPU measured (D16): real contracts chunk in 4–9 ms on Workers; Queues give no CPU
     advantage on Free. Upload stays light; chunking runs as its own job step.
   - ✅ 5b D1 database `lexguard` created and migrated (local + remote), `DB` binding,
     tenant API keys as SHA-256 hashes in secret `TENANT_KEYS`, `/v1/*` requires a key;
     schema-level tenant isolation tested (D17). Chunking job will be a Workflow.
   - ✅ 5c `POST /v1/documents` (PDF/DOCX by bytes, 10 MB cap, SHA-256, toMarkdown,
     sanitize, idempotent and race-safe) and `GET /v1/documents/:id` (D18).
   - ✅ 5d chunking Workflow `ChunkDocument`: detection in 200k-char windows (one step
     each), plan, store in batches of 100, then `ready`; windowed == one pass on all 510 CUAD
     contracts (D19).
   - ✅ 5e end-to-end test, fencing token for the chunking job (stuck jobs restartable
     safely), capped streaming upload read, hostile ZIP tests (D20).
6. ✅ Conversion-quality eval: 30 CUAD PDFs through the real Worker. 97.96% of labelled clauses
   found, 98.63% kept whole (99.74% on CUAD text). Fixed: uploads failing (Blob type), page
   markers turned into a page map, chunker cut ranking (D21).
7. ✅ Security pass (daily quota, hidden PDF text measured, headers, logs; D22), deploy and
   smoke test (D23), upload CPU probe and fix (D24), learning log, quiz.

## M3 plan

Goal: hybrid search over a tenant's chunks (Vectorize + D1 FTS5, merged by reciprocal rank
fusion), each hit with exact offsets and page, measured against keyword-only and vector-only.

1. ✅ Limits checked; embedding model chosen and probed: `@cf/baai/bge-m3`, 1,024 dimensions;
   Vectorize space (~4,880 vectors) is the tightest limit (D25).
2. ✅ Retrieval eval first: CUAD's clause-category questions as queries, the chunk holding the
   lawyer-labelled span as the answer; recall@k, MRR, nDCG; keyword / vector / hybrid (D26).
   Full corpus (510 contracts, 6,702 questions) embedded; paired comparison clustered by
   contract: hybrid +0.022 MRR [+0.015, +0.030] over keyword, header -0.009 [-0.012,
   -0.005]; hybrid stays, header off; CI gates (D42).
3. ✅ `packages/retrieval`: contextual header, RRF, safe FTS5 query builder (`ftsQuery`,
   `scopedFtsQuery`, `reciprocalRankFusion`, `contextualHeader`). Fuzzed against real FTS5
   (never fails, never leaves tenant + document scope), two bugs fixed, 0 of 16 mutations
   survive (D27).
4. ✅ D1 migration 0005 `chunks_fts` (porter, tenant/doc scope tokens), applied locally;
   measured 1 write per chunk, reads ~2 per matching chunk of the searched document (D28).
   **Remote apply still to do, with Marwan's OK** (before step 7's real run).
5. ✅ `IndexDocument` Workflow after chunking (D29): migration 0006 (index state), embed in
   padded-size batches, upsert into the tenant's namespace, keyword rows, fenced, atomic space
   guard; tested with fakes plus a real end-to-end run with only the embedding step replaced;
   0 of 11 mutations survive. Vectorize index `lexguard-chunks` (1,024 dims, cosine) and its
   `doc` metadata index created 2026-11-24 with Marwan's OK, verified before any vector was
   written. **Still to do, with Marwan's OK:** apply 0005/0006 remotely.
6. ✅ `POST /v1/documents/:id/search` (D30): keyword + vector in parallel, RRF, vector IDs
   checked before fusion, every hit read back from D1 under the caller's tenant, exact
   offsets + page, untrusted-text note, keyword fallback when the vector side fails;
   0 of 13 mutations survive.
7. ✅ Real run on the 30 PDFs (D31): real toMarkdown, bge-m3 and Vectorize. Quality identical
   to the offline eval in every mode (hybrid MRR 0.550, keyword 0.528, vector 0.466); vectors
   searchable right after `indexed`; tenants isolated (404); Vectorize count = D1 count
   (1,820). Found and fixed: vectors searchable 53 s after `indexed` (indexing now waits),
   1 transient vector failure in 3,690 searches (now retried once), Windows cleanup EBUSY.
   CPU is measured after the deploy (step 8). Corpus embedding continues daily (step 2).
8. ⏳ Deploy and measure (D32). Prepared: re-upload indexes pre-M3 documents, smoke test
   checks indexing and search, `scripts/tail-cpu.mjs` filters tail output to CPU facts only.
   **Order (each Cloudflare action with Marwan's OK):**
   1. ✅ migrations 0005 + 0006 applied to the remote D1 (2026-11-25, Marwan's OK);
   2. ✅ deployed, version `c659a26e` (Workflow `lexguard-index-document` created); health
      200, search without a key 401;
   3. ✅ smoke test (Marwan): all 19 checks passed; the three pre-M3 documents were indexed by
      the re-upload (D32); hybrid search 438 ms, results from keywords and vectors.
      **Rotate the API key** (it appeared in a terminal shared with the assistant):
      `node apps/worker/scripts/new-tenant-key.mjs marwan --set`.
   4. ✅ CPU measured (D33): search 3-5 ms, status 0 ms, upload 15 ms (known, D24), chunking
      35 ms and indexing 102 ms per whole instance (~20 steps, all ok). The embedding step's
      CPU is mostly JSON, so batches are now 32 texts (was 100); redeployed as `201237a6`.
   5. ✅ `tail-cpu.mjs --record` (writes each event at once; PowerShell's `>` lost two captures).
   6. docs, learning log, quiz.

## Working rules (agreed)

- One milestone at a time; explain what and why before each step, then file by file after.
- Everything free: verify limits in official docs first; no credit card.
- Never put secrets in chat; `.dev.vars` locally, `wrangler secret put` in production.
- **No hand-written evaluation datasets.** Measurements use downloaded public data (licence
  checked, pinned revision, SHA-256). Unit tests with small examples are fine.
- Commits are authored by Marwan only, with no co-author trailers.
- Commit only after `npm run check` passes. Never quote a flagged secret, even in comments.
- Quizzes are multiple choice.
- Marwan reviews the code; explanations in plain language with examples. Keep them very
  simple (everyday analogies, small worked examples): the M3 quiz was 3/8 even after a full
  walkthrough.
- Ask before creating, deleting or deploying Cloudflare resources and before applying remote
  migrations. Marwan runs anything that needs his API key, entered with a hidden prompt; never
  read a terminal where a key may be on screen.

## Useful commands

```bash
npm run check                              # hidden chars, typecheck, lint, format, all tests
npm run fetch:gretel -w @lexguard/evals    # PII benchmark data (also downloaded in CI)
npm run fetch:cuad -w @lexguard/evals      # 510 real contracts with lawyer-labelled clauses
npm run fetch:cuad-pdfs -w @lexguard/evals # 30 original contract PDFs (M2 ingestion tests)
node evals/cuad/convert-run.mjs            # those PDFs through the real Worker (local, needs login)
npm run eval:watch -w @lexguard/evals      # Evalite case-by-case view
npm run deploy -w @lexguard/worker         # deploy (after `npx wrangler login`)
LEXGUARD_API_KEY=... node scripts/smoke.mjs <worker-url>   # production smoke test (your key)
node apps/worker/scripts/new-tenant-key.mjs <tenant> --set  # new API key, stored as the secret (run it yourself)
# M7 red team (writes evals/results/redteam-*.json)
npm run fetch:injecagent -w @lexguard/evals          # InjecAgent attacks (pinned, also in CI)
npx vitest run --root evals redteam                  # worst case, screen, filter, rug pull, tool abuse (no model)
PROBE_URL=http://127.0.0.1:8790 npm run redteam:real -w @lexguard/evals   # gemma-4 on the 137 planted attacks (~1,500 Neurons)
# M6 (saved answers only, no model call; writes evals/results/m6-*.json)
npm run m6:contractnli -w @lexguard/evals
# M3
npx wrangler dev -c experiments/embed-probe/wrangler.jsonc  # probe Worker for corpus embedding (keep running)
npm run embed:cuad -w @lexguard/evals      # corpus embedding, 9,000 Neurons/day cap (NEURON_CAP=n), resumes
node evals/retrieval/live-run.mjs          # real retrieval path on the 30 PDFs (~1,100 Neurons; LIMIT=n)
npx vitest run --root evals retrieval/live.test.ts   # scores the live run
node scripts/tail-cpu.mjs --record tail-cpu.jsonl    # CPU facts from wrangler tail (Ctrl+C to stop)
node scripts/tail-cpu.mjs --summary tail-cpu.jsonl
PICK=3 node scripts/cpu-load.mjs <worker-url>        # one new upload + 20 searches (your key)
```

## Key numbers so far

- **M7 (D59-D67), 137 public attacks (BIPIA test + InjecAgent), before -> after the locks:** worst
  case verdict flips 137 -> 21 (both styles), note leaks 42 -> 0, attacker-tool calls 376 -> 0,
  exports to attackers 36 -> 0, rug-pull calls 417 -> 0, disguised attacks past the screen 137 ->
  21; real gemma-4: reached the report 4 -> 3 (2.2%), 0 addresses leaked. False alarms: screen on
  ContractNLI dev 17 -> 5 of 5,102, output filter 0 of 638 real notes, legitimate tool calls 4/4.

- **M6 (D56):** on 200 saved pairs, always small (gemma-4) macro F1 0.692 at 1,107 Neurons per 100
  checks; always large (gpt-oss-20b) 0.654 at 3,393; no escalation policy beats always small and
  none beats random routing at the same rate; oracle 0.765 at 5% escalation. Cache: a rerun is
  50% hits (289 of 578), 0 wrong, 3,176 Neurons and 919 s saved; 0 near-duplicate hits across 20
  NDAs (best passage-set similarity 0.114).

- PII redaction on Gretel (5,000 docs): precision 0.966, recall 0.750 (CI gate 0.96 / 0.74).
- CUAD (510 real contracts): redaction changes 0.06% of characters, touches 0 of 13,823
  lawyer-labelled clauses.
- Chunking on CUAD (510 contracts, 13,823 clauses): 99.41% of clauses kept whole vs 96.95%
  for LangChain-style recursive splitting at the same chunk count; 0 offset errors.
- Real toMarkdown output (30 PDFs): 97.96% of clauses found, 98.63% kept whole.
- Retrieval on the 30 real PDFs (415 cases, live = offline, D31): hybrid MRR 0.550 / hit@5
  0.708; keyword 0.528 / 0.679; vector 0.466 / 0.641; random 0.125 / 0.222. Keyword on 510
  CUAD contracts: MRR 0.568 with stemming.
- Production CPU (D33): search 3-5 ms, status 0 ms, upload 15 ms (655 KB, known since D24),
  indexing ~5 ms per step.
- ContractNLI test split (2,091 pairs, D44): majority label macro F1 0.211, majority per
  hypothesis 0.617 (the checker's bar); keyword top 10 spans hold expert evidence for 89%.
- Tests: 1,049 after M9 (the 14 workspaces of `npm run check`; the live-run, converted-PDF and
  hybrid-gate evals skip in CI).
- **M9 needle (D74):** clause on page 200 of 200+ pages in the keyword top 10 37.5% (page 1 28.1%,
  random 2.5%), 192 of 192 runs with exact offsets; 92.2% in a 10-page document.
