-- Up Migration
ALTER TABLE schema_snapshots ADD COLUMN batch_id uuid REFERENCES batches(id);
COMMENT ON COLUMN schema_snapshots.batch_id IS 'NULL: whole relation or collection. Set: sample restricted to that batch.';
DROP INDEX schema_snapshots_latest;
CREATE INDEX schema_snapshots_latest ON schema_snapshots (source_id, dataset_id, batch_id, observed_at DESC);
