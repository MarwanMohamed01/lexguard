-- M6 step 6 (docs/DECISIONS.md D57): which model answered each check, whether the large model
-- was asked and why, and whether the answer came from the cache. One small JSON object per
-- claim, for example {"tier":"small","escalatedFor":null,"calls":[{"tier":"small","model":"...",
-- "cached":false,"neurons":11.2}]}; NULL for claims made before routing. It is how the
-- escalation rate and cache hit rate of real reviews are measured later. No contract text.
ALTER TABLE review_claims ADD COLUMN route TEXT CHECK (route IS NULL OR length(route) <= 2000);
