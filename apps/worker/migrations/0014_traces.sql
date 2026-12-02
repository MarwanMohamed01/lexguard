-- M8 step 6 (docs/DECISIONS.md D72): run traces. One row per run and one row per Workflow step
-- (the step's spans as JSON), because D1 writes are a daily budget. IDs, counts, model names and
-- times only: never contract text, prompts or answers. Kept 30 days (src/traces.ts).
CREATE TABLE trace_runs (
  tenant_id   TEXT NOT NULL,
  id          TEXT NOT NULL,                  -- the job's ticket, also the Workflow instance ID
  kind        TEXT NOT NULL CHECK (kind IN ('index', 'extract', 'review')),
  document_id TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
) WITHOUT ROWID;

CREATE INDEX trace_runs_started ON trace_runs (tenant_id, started_at DESC);

CREATE TABLE trace_steps (
  tenant_id TEXT NOT NULL,
  run_id    TEXT NOT NULL,
  span_id   TEXT NOT NULL,                    -- one per attempt: a retried step shows twice
  spans     TEXT NOT NULL CHECK (length(spans) <= 200000),
  PRIMARY KEY (tenant_id, run_id, span_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES trace_runs (tenant_id, id) ON DELETE CASCADE
) WITHOUT ROWID;
