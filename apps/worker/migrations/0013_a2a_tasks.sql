-- M8 step 3 (docs/DECISIONS.md D71): A2A tasks. One row per accepted task. No message text is
-- stored (T5): only the typed plan (rules), the document and the outcome.
CREATE TABLE a2a_tasks (
  tenant_id   TEXT NOT NULL,
  id          TEXT NOT NULL,
  context_id  TEXT NOT NULL,
  message_id  TEXT NOT NULL CHECK (length(message_id) <= 200),
  document_id TEXT NOT NULL,
  scope       TEXT NOT NULL,                  -- JSON, as documents.review_scope
  state       TEXT NOT NULL CHECK (state IN ('TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING',
    'TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED')),
  error       TEXT,                           -- our own code, never a library's message
  review_job  TEXT,                           -- ticket of the review started for this task
  report      TEXT,                           -- JSON snapshot: a later review cannot change it
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id) ON DELETE CASCADE
);

-- A resent message answers with the task it already made, never a second review.
CREATE UNIQUE INDEX a2a_tasks_message ON a2a_tasks (tenant_id, message_id);

-- One unfinished task per document: two reviews of one document cannot run at once.
CREATE UNIQUE INDEX a2a_tasks_active ON a2a_tasks (tenant_id, document_id)
  WHERE state IN ('TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING');

-- ListTasks: newest change first.
CREATE INDEX a2a_tasks_updated ON a2a_tasks (tenant_id, updated_at DESC, id DESC);
