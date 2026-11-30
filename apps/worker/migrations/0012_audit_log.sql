-- M7 step 7 (docs/DECISIONS.md D67): the audit log (T18). One hash chain per tenant: each event
-- stores the SHA-256 of the one before it (@lexguard/trace audit.ts), so an edited, deleted or
-- reordered event is found by re-checking the chain. Decisions only (IDs, verdicts, counts),
-- never contract text. Append-only: the triggers refuse any UPDATE or DELETE.
CREATE TABLE audit_log (
  tenant_id TEXT NOT NULL,
  seq       INTEGER NOT NULL CHECK (seq >= 1),
  at        TEXT NOT NULL,
  actor     TEXT NOT NULL,
  action    TEXT NOT NULL,
  subject   TEXT NOT NULL,
  details   TEXT NOT NULL CHECK (length(details) <= 8000),
  prev      TEXT NOT NULL CHECK (length(prev) = 64),
  hash      TEXT NOT NULL CHECK (length(hash) = 64),
  PRIMARY KEY (tenant_id, seq)
) WITHOUT ROWID;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
