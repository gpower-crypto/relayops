-- Up Migration
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), login text UNIQUE NOT NULL, password_hash text NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE sessions (
 id_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), csrf_hash text NOT NULL,
 csrf_token text NOT NULL, epoch uuid NOT NULL DEFAULT gen_random_uuid(),
 expires_at timestamptz NOT NULL, idle_at timestamptz NOT NULL
);
CREATE TABLE installations (
 id bigint PRIMARY KEY CHECK(id>0), name text NOT NULL, active boolean NOT NULL DEFAULT true, last_validated_at timestamptz
);
CREATE TABLE repositories (
 installation_id bigint REFERENCES installations(id), repo_id bigint CHECK(repo_id>0), full_name text NOT NULL,
 active boolean NOT NULL DEFAULT true, scope_checked_at timestamptz, scope_epoch bigint NOT NULL DEFAULT 1 CHECK(scope_epoch>0),
 last_sync_at timestamptz, coverage text NOT NULL DEFAULT 'not_synced',
 PRIMARY KEY(installation_id,repo_id)
);
CREATE UNIQUE INDEX repository_active_binding ON repositories(repo_id) WHERE active;
CREATE TABLE repo_grants (
 user_id uuid REFERENCES users(id), installation_id bigint, repo_id bigint,
 role text NOT NULL CHECK(role IN ('viewer','operator')), active boolean NOT NULL DEFAULT true,
 changed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,installation_id,repo_id),
 FOREIGN KEY(installation_id,repo_id) REFERENCES repositories
);
CREATE TABLE workflow_allowlist (
 installation_id bigint,repo_id bigint,workflow_id bigint CHECK(workflow_id>0),active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(installation_id,repo_id,workflow_id), FOREIGN KEY(installation_id,repo_id) REFERENCES repositories
);
CREATE TABLE repo_seq (
 installation_id bigint,repo_id bigint,epoch bigint NOT NULL DEFAULT 1 CHECK(epoch>0),last_seq bigint NOT NULL DEFAULT 0 CHECK(last_seq>=0),
 PRIMARY KEY(installation_id,repo_id), FOREIGN KEY(installation_id,repo_id) REFERENCES repositories
);
CREATE TABLE runs (
 installation_id bigint,repo_id bigint,run_id bigint CHECK(run_id>0),workflow_id bigint NOT NULL CHECK(workflow_id>0),
 workflow_name text NOT NULL,run_number bigint NOT NULL CHECK(run_number>0 AND run_number<=9007199254740991),head_sha text NOT NULL,
 branch text,actor text,trigger text NOT NULL,created_at timestamptz NOT NULL,
 latest_attempt integer NOT NULL CHECK(latest_attempt>0),version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 observed_at timestamptz NOT NULL,conflict boolean NOT NULL DEFAULT false,
 PRIMARY KEY(installation_id,repo_id,run_id), FOREIGN KEY(installation_id,repo_id) REFERENCES repositories
);
CREATE TABLE attempts (
 installation_id bigint,repo_id bigint,run_id bigint,attempt_no integer CHECK(attempt_no>0),
 status text NOT NULL CHECK(status IN ('queued','requested','waiting','pending','in_progress','completed','unknown')),
 conclusion text CHECK(conclusion IN ('success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure','unknown')),
 provider_updated_at timestamptz,observed_at timestamptz NOT NULL,started_at timestamptz,completed_at timestamptz,
 source text NOT NULL CHECK(source IN ('webhook','readback','sync')),coverage text NOT NULL DEFAULT 'unknown',
 PRIMARY KEY(installation_id,repo_id,run_id,attempt_no), FOREIGN KEY(installation_id,repo_id,run_id) REFERENCES runs ON DELETE CASCADE,
 CHECK(status='completed' OR conclusion IS NULL)
);
ALTER TABLE runs ADD CONSTRAINT run_latest_attempt_fk FOREIGN KEY(installation_id,repo_id,run_id,latest_attempt) REFERENCES attempts DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX runs_recent ON runs(installation_id,repo_id,created_at DESC,run_id DESC);
CREATE TABLE jobs (
 installation_id bigint,repo_id bigint,run_id bigint,attempt_no integer,job_id bigint CHECK(job_id>0),name text NOT NULL,
 status text NOT NULL CHECK(status IN ('queued','requested','waiting','pending','in_progress','completed','unknown')),
 conclusion text CHECK(conclusion IN ('success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure','unknown')),
 started_at timestamptz,completed_at timestamptz,steps jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(steps)='array'),
 PRIMARY KEY(installation_id,repo_id,run_id,attempt_no,job_id),
 UNIQUE(installation_id,repo_id,job_id), FOREIGN KEY(installation_id,repo_id,run_id,attempt_no) REFERENCES attempts ON DELETE CASCADE
);
CREATE TABLE deliveries (
 app_id bigint CHECK(app_id>0),delivery_guid uuid,body_hash text NOT NULL,raw_body bytea,event_type text NOT NULL,action text,
 installation_id bigint,repo_id bigint,received_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL CHECK(state IN ('pending','processed','ignored','quarantined','dead')),error_code text,
 PRIMARY KEY(app_id,delivery_guid),FOREIGN KEY(installation_id,repo_id) REFERENCES repositories MATCH FULL,
 CHECK(state<>'pending' OR raw_body IS NOT NULL),CHECK(octet_length(raw_body)<=2097152)
);
CREATE INDEX deliveries_pending ON deliveries(received_at) WHERE state='pending';
CREATE TABLE timeline (
 installation_id bigint,repo_id bigint,run_id bigint,id uuid DEFAULT gen_random_uuid(),attempt_no integer,
 source text NOT NULL CHECK(source IN ('github','relayops')),kind text NOT NULL,event_at timestamptz NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),source_key text NOT NULL,label text NOT NULL,details jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(installation_id,repo_id,run_id,id), UNIQUE(installation_id,repo_id,run_id,source_key),
 FOREIGN KEY(installation_id,repo_id,run_id) REFERENCES runs ON DELETE CASCADE
);
CREATE INDEX timeline_recent ON timeline(installation_id,repo_id,run_id,event_at DESC,id DESC);
CREATE TABLE log_manifests (
 installation_id bigint,repo_id bigint,run_id bigint,attempt_no integer,job_id bigint,
 revision text,state text NOT NULL CHECK(state IN ('pending','ready','truncated','unavailable','expired','error')),
 line_count integer NOT NULL DEFAULT 0 CHECK(line_count BETWEEN 0 AND 100000),
 byte_count integer NOT NULL DEFAULT 0 CHECK(byte_count BETWEEN 0 AND 20971520),
 stored_at timestamptz,expires_at timestamptz,truncation_reason text,error_code text,
 PRIMARY KEY(installation_id,repo_id,run_id,attempt_no,job_id),
 UNIQUE(installation_id,repo_id,run_id,attempt_no,job_id,revision),
 FOREIGN KEY(installation_id,repo_id,run_id,attempt_no,job_id) REFERENCES jobs ON DELETE CASCADE,
 CHECK(state NOT IN ('ready','truncated') OR (revision IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE TABLE log_lines (
 installation_id bigint,repo_id bigint,run_id bigint,attempt_no integer,job_id bigint,revision text,line_no integer CHECK(line_no BETWEEN 1 AND 100000),
 text text NOT NULL CHECK(octet_length(text)<=16384),
 PRIMARY KEY(installation_id,repo_id,run_id,attempt_no,job_id,revision,line_no),
 FOREIGN KEY(installation_id,repo_id,run_id,attempt_no,job_id,revision) REFERENCES log_manifests(installation_id,repo_id,run_id,attempt_no,job_id,revision) ON DELETE CASCADE
);
CREATE TABLE recoveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),installation_id bigint NOT NULL,repo_id bigint NOT NULL,run_id bigint NOT NULL,source_attempt integer NOT NULL,
 expected_version bigint NOT NULL,requested_by uuid NOT NULL REFERENCES users(id),reason text CHECK(char_length(reason) BETWEEN 3 AND 280),
 request_key uuid NOT NULL,request_hash text NOT NULL,
 state text NOT NULL CHECK(state IN ('queued','preflight','rejected_no_send','dispatching','acknowledged','uncertain','observing','blocked_unknown','resolved_success','resolved_failure')),
 dispatch_started_at timestamptz,ack_at timestamptz,observed_attempt integer,observation_source text,
 last_check_at timestamptz,next_check_at timestamptz,deadline timestamptz,read_count integer NOT NULL DEFAULT 0 CHECK(read_count>=0),
 observed_deadline timestamptz,last_recheck_at timestamptz,error_code text,version bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(requested_by,request_key),FOREIGN KEY(installation_id,repo_id,run_id,source_attempt) REFERENCES attempts,
 FOREIGN KEY(installation_id,repo_id,run_id,observed_attempt) REFERENCES attempts,
 CHECK(observed_attempt IS NULL OR observed_attempt>source_attempt),
 CHECK(state IN ('queued','preflight','rejected_no_send') OR dispatch_started_at IS NOT NULL),
 CHECK(state NOT IN ('queued','preflight','rejected_no_send') OR dispatch_started_at IS NULL),
 CHECK(ack_at IS NULL OR dispatch_started_at IS NOT NULL),
 CHECK(state NOT IN ('observing','resolved_success','resolved_failure') OR observed_attempt IS NOT NULL)
);
CREATE UNIQUE INDEX recovery_active_run ON recoveries(installation_id,repo_id,run_id)
 WHERE state IN ('queued','preflight','dispatching','acknowledged','uncertain','observing','blocked_unknown');
CREATE UNIQUE INDEX recovery_single_dispatch ON recoveries(installation_id,repo_id,run_id,source_attempt) WHERE dispatch_started_at IS NOT NULL;
CREATE INDEX recovery_due ON recoveries(state,next_check_at);
CREATE TABLE work_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),kind text NOT NULL CHECK(kind IN ('inbox','sync','scope','hydrate','log','recovery','retention')),
 installation_id bigint NOT NULL,repo_id bigint NOT NULL,subject_key text NOT NULL,payload jsonb NOT NULL DEFAULT '{}',
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','done','dead')),next_at timestamptz NOT NULL DEFAULT now(),
 lease_until timestamptz,lease_fence bigint NOT NULL DEFAULT 0,tries integer NOT NULL DEFAULT 0,last_error text,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(installation_id,repo_id) REFERENCES repositories
);
CREATE UNIQUE INDEX work_active_subject ON work_items(kind,installation_id,repo_id,subject_key) WHERE state IN ('pending','leased');
CREATE INDEX work_due ON work_items(next_at,created_at) WHERE state IN ('pending','leased');
CREATE TABLE repo_feed (
 installation_id bigint,repo_id bigint,seq bigint CHECK(seq>0),kind text NOT NULL,run_id bigint,resource_id text NOT NULL,
 resource_version bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(installation_id,repo_id,seq),FOREIGN KEY(installation_id,repo_id) REFERENCES repositories
);
CREATE TABLE worker_heartbeat (
 worker_id text PRIMARY KEY,seen_at timestamptz NOT NULL
);
-- Down Migration
-- Intentional no destructive down migration. Restore an isolated backup and disable reruns
-- until prior dispatches have been reconciled. See docs/runbook.md.
