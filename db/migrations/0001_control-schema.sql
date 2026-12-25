-- Up Migration
DO $$ BEGIN
  CREATE ROLE dataguard_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('VIEWER','OPERATOR','ADMIN')),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('POSTGRES','MONGODB','ORACLE')),
  display_name text NOT NULL,
  config_ref text NOT NULL CHECK (config_ref ~ '^SOURCE_[A-Z_]+_URL$'),
  enabled boolean NOT NULL DEFAULT true,
  last_health jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN sources.config_ref IS 'Name of an allowlisted environment variable; never a credential.';

CREATE TABLE datasets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  display_name text NOT NULL,
  reference_source_id uuid NOT NULL REFERENCES sources(id),
  downstream_source_id uuid NOT NULL REFERENCES sources(id),
  mappings jsonb NOT NULL,
  max_rows integer NOT NULL CHECK (max_rows BETWEEN 1 AND 100000),
  freshness_hours integer NOT NULL CHECK (freshness_hours > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reference_source_id <> downstream_source_id)
);

CREATE TABLE batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id uuid NOT NULL REFERENCES datasets(id),
  batch_code text NOT NULL,
  demo boolean NOT NULL DEFAULT false,
  as_of timestamptz,
  expected_count integer CHECK (expected_count > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dataset_id, batch_code),
  UNIQUE (id, dataset_id)
);
COMMENT ON COLUMN batches.as_of IS 'Fixed fixture clock; NULL means real UTC time at first execution.';

CREATE TABLE schema_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES sources(id),
  dataset_id uuid NOT NULL REFERENCES datasets(id),
  fingerprint text NOT NULL,
  schema_json jsonb NOT NULL,
  sampling_info jsonb NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX schema_snapshots_latest ON schema_snapshots (source_id, dataset_id, observed_at DESC);

CREATE TABLE check_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code IN ('CONNECTIVITY','SCHEMA_CONTRACT','FRESHNESS','FIELD_VALIDITY',
    'DUPLICATE_KEYS','ROW_COUNT','KEY_COVERAGE','AMOUNT_MATCH')),
  version integer NOT NULL CHECK (version > 0),
  enabled boolean NOT NULL DEFAULT true,
  description text NOT NULL,
  rule_config jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id uuid NOT NULL,
  batch_id uuid NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT false,
  interval_seconds integer NOT NULL CHECK (interval_seconds BETWEEN 60 AND 86400),
  next_due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (batch_id, dataset_id) REFERENCES batches (id, dataset_id),
  CHECK (NOT enabled OR next_due_at IS NOT NULL)
);
CREATE INDEX schedules_due ON schedules (next_due_at) WHERE enabled;

CREATE TABLE runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('MANUAL','SCHEDULED')),
  requested_by uuid REFERENCES users(id),
  schedule_id uuid REFERENCES schedules(id),
  idempotency_key text CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_fingerprint text,
  scheduled_for timestamptz,
  state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN ('QUEUED','RUNNING','COMPLETED','FAILED')),
  outcome text CHECK (outcome IN ('PASS','WARN','FAIL','ERROR','INCONCLUSIVE')),
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token uuid,
  as_of timestamptz,
  config_snapshot jsonb NOT NULL,
  metrics jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  error_summary text,
  FOREIGN KEY (batch_id, dataset_id) REFERENCES batches (id, dataset_id),
  UNIQUE (requested_by, idempotency_key),
  UNIQUE (schedule_id, scheduled_for),
  CHECK (attempt_count BETWEEN 0 AND max_attempts),
  CHECK ((state = 'COMPLETED') = (outcome IS NOT NULL)),
  CHECK ((state = 'RUNNING') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((state IN ('COMPLETED','FAILED')) = (completed_at IS NOT NULL)),
  CHECK (CASE trigger
    WHEN 'MANUAL' THEN requested_by IS NOT NULL AND idempotency_key IS NOT NULL AND request_fingerprint IS NOT NULL
      AND schedule_id IS NULL AND scheduled_for IS NULL
    ELSE schedule_id IS NOT NULL AND scheduled_for IS NOT NULL AND idempotency_key IS NULL END)
);
CREATE INDEX runs_state_available ON runs (state, available_at);
CREATE INDEX runs_state_lease ON runs (state, lease_until);
CREATE INDEX runs_created ON runs (created_at DESC, id);
CREATE INDEX runs_batch_completed ON runs (batch_id, completed_at DESC);

CREATE TABLE check_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs(id),
  code text NOT NULL REFERENCES check_definitions(code),
  scope text NOT NULL CHECK (scope IN ('REFERENCE','DOWNSTREAM','CROSS_SOURCE')),
  status text NOT NULL CHECK (status IN ('PASS','WARN','FAIL','ERROR','INCONCLUSIVE')),
  severity text NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','LOW','INFO')),
  summary text NOT NULL,
  metrics jsonb NOT NULL,
  evidence jsonb NOT NULL,
  duration_ms double precision NOT NULL CHECK (duration_ms >= 0),
  rule_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, code, scope)
);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs(id),
  check_result_id uuid NOT NULL UNIQUE REFERENCES check_results(id),
  title text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','LOW')),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_by uuid REFERENCES users(id),
  acknowledged_at timestamptz,
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  resolution_note text,
  CHECK ((acknowledged_by IS NULL) = (acknowledged_at IS NULL)),
  CHECK (status <> 'ACKNOWLEDGED' OR acknowledged_at IS NOT NULL),
  CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolution_note IS NOT NULL))
);
CREATE INDEX incidents_status_created ON incidents (status, created_at DESC);
CREATE INDEX incidents_run ON incidents (run_id);

CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity_type text NOT NULL CHECK (entity_type IN ('RUN','INCIDENT','INVESTIGATION','SCHEDULE','SESSION')),
  entity_id uuid NOT NULL,
  summary text NOT NULL,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX audit_created ON audit_events (created_at DESC, id);
CREATE INDEX audit_entity ON audit_events (entity_type, entity_id);

CREATE TABLE investigations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id),
  requested_by uuid NOT NULL REFERENCES users(id),
  origin text NOT NULL CHECK (origin IN ('AI','DETERMINISTIC')),
  validated_plan_json jsonb NOT NULL,
  rationale text NOT NULL,
  evidence_refs uuid[] NOT NULL,
  provider text,
  model text,
  state text NOT NULL DEFAULT 'PROPOSED' CHECK (state IN ('PROPOSED','REJECTED','APPROVED','EXECUTED','FAILED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  execution_token uuid,
  execution_lease_until timestamptz,
  executed_at timestamptz,
  result_summary jsonb,
  CHECK (origin = 'AI' OR (provider IS NULL AND model IS NULL)),
  CHECK (state NOT IN ('APPROVED','EXECUTED','FAILED') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK ((state IN ('EXECUTED','FAILED')) = (executed_at IS NOT NULL AND result_summary IS NOT NULL))
);
CREATE INDEX investigations_incident ON investigations (incident_id, created_at DESC);

CREATE TABLE worker_heartbeats (
  worker_id text PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

-- Least privilege for the running application. Catalog tables are written only by the migration/seed owner.
GRANT USAGE ON SCHEMA public TO dataguard_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dataguard_app;
GRANT INSERT ON runs, check_results, incidents, audit_events, investigations, schema_snapshots, worker_heartbeats TO dataguard_app;
GRANT UPDATE ON runs, incidents, investigations, worker_heartbeats TO dataguard_app;
GRANT UPDATE (last_health) ON sources TO dataguard_app;
GRANT UPDATE (enabled, interval_seconds, next_due_at) ON schedules TO dataguard_app;
