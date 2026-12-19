-- Up Migration
CREATE TABLE recovery_rechecks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),recovery_id uuid NOT NULL REFERENCES recoveries(id),
 requested_by uuid NOT NULL REFERENCES users(id),requested_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_rechecks_recent ON recovery_rechecks(recovery_id,requested_at DESC);
CREATE INDEX sessions_expiry ON sessions(expires_at,idle_at);
CREATE INDEX log_manifests_expiry ON log_manifests(expires_at) WHERE state IN ('ready','truncated');
-- Down Migration
-- Forward-only. See docs/runbook.md.
