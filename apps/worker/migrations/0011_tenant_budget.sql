-- M7 step 6 (docs/DECISIONS.md D66): each tenant's share of the daily Neuron budget (T15).
-- One row per tenant per UTC day; a reservation moves this row and the account-wide
-- neuron_budget row together or not at all (apps/worker/src/budget.ts). No contract text.
CREATE TABLE tenant_neuron_budget (
  tenant_id TEXT NOT NULL,
  day       TEXT NOT NULL,                                  -- 'YYYY-MM-DD', UTC
  neurons   REAL NOT NULL DEFAULT 0 CHECK (neurons >= 0),
  PRIMARY KEY (tenant_id, day)
) WITHOUT ROWID;
