-- Up Migration
ALTER TABLE investigations
  ADD COLUMN ai_outcome text CHECK (ai_outcome IN ('OFF','PROPOSED','UNAVAILABLE','REJECTED','LIMITED')),
  ADD COLUMN ai_code text,
  ADD CONSTRAINT investigations_ai_origin CHECK (ai_outcome IS NULL OR (origin = 'AI') = (ai_outcome = 'PROPOSED'));
COMMENT ON COLUMN investigations.ai_outcome IS 'What happened to the model''s part in this proposal. NULL: created before this was recorded.';
-- Counts model calls for the daily limits.
CREATE INDEX audit_ai_requests ON audit_events (created_at) WHERE action = 'AI_REQUESTED';
