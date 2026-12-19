# Local verification runbook (CI-verified runnable candidate)
## Prerequisites
Node 22.16.0, pnpm 10.11.0, Docker Compose with PostgreSQL 16, network access to download pinned dependencies and approved local images/browser. Genuine pnpm-lock.yaml is committed, checksum verified in CI. In a clean checkout run:
~~~
corepack enable
corepack prepare pnpm@10.11.0 --activate
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
~~~
Do not regenerate the lockfile during normal verification. No live provider use; do not add paid services. The exact tested source SHA is 0e183038f6451d1e6f1483a815a5faeff21133f5; see [CI evidence](evidence/ci-continuation.md).
## Local app
~~~
node scripts/init-local.mjs
docker compose up -d --build
set -a; . ./.env; set +a
pnpm smoke
~~~
Read the locally generated DEMO_OPERATOR_PASSWORD, DEMO_VIEWER_PASSWORD or DEMO_OTHER_PASSWORD from .env; logins operator/viewer/other. Open http://localhost:3000. Worker validates scopes and imports simulator runs; initial data/authorization may take time. Only loopback ports published; do not share .env. Simulator is a real local HTTP service, never a UI mock. The app uses the same REST transport and persistence path, except the local simulator's App JWT is synthetic. Do not run real provisioning or external calls.
## Verification
~~~
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate:test
ALLOW_TEST_DB_RESET=1 pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
~~~
Integration resets only the explicitly allowed loopback database named relayops_test; never a real or main database. It spawns an independent local API, simulator and worker. It kills actual worker processes at the inbox/dispatch crash points and explicitly expires their leases in the disposable DB to speed deterministic reclaim. It advances the reconciliation deadline for the no-send crash only in that test DB. No test-only controls are available in real mode. It asserts provider ledger counts, persisted dispatch marker, local recheck, scoped denial and cursor replay, not actual GitHub behavior.
Browser tests mutate local fixture runs. Use a fresh disposable Compose volume for repeatable E2E runs; docker compose down -v destroys ONLY this project’s local data; do not use it to clear an existing database with needed records. Login credentials persist with the volume; regenerating .env without recreating users will mismatch. The simulator state is in memory; if it restarts while DB survives, reset local fixtures rather than claiming reconciliation evidence from inconsistent data.
## Performance
Use fresh 500-run/100k-line fixture and production Vite build served by Express. Run before E2E or use separate clean Compose state:
~~~
RELAYOPS_COMMIT="$(git rev-parse HEAD)" pnpm test:perf
# Optional expensive comparative baseline on the same retained lines:
PERF_COMPARE_BASELINE=1 RELAYOPS_COMMIT="$(git rev-parse HEAD)" pnpm test:perf
~~~
The benchmark checks all 500 runs, retained 100k lines, revision, five fresh browser-context view measurements, ten warm loopback API samples, ten next-match interactions and five seconds scroll frame sampling, mounted DOM counts. Cold browser contexts are not cold PostgreSQL. The current populated-fixture benchmark waits for initial hydration/sync work to drain in the real database, without stopping the worker; reports backlog and settling duration. Preserve startup-load measurements separately rather than claiming equivalent conditions. Record machine, browser, Node, exact SHA, fixture SHA, retained revision, all raw samples and p95 in perf-results benchmark.json; save traces and screenshots on failure. Optional nonvirtual DOM baseline is diagnostic only and not shipped. All seven populated-fixture thresholds passed in run 50509259091. Raw measurements: evidence/perf-populated-fixture.json. Earlier startup-load misses: evidence/perf-startup-load.json. Independent review and profiling/SQL-plan evidence remain pending.
## Accessibility and security
Run axe via E2E, plus manually verify keyboard-only navigation, visible focus, modal close/restore, no hidden focusable mobile duplicate, log search, next/previous, paged view, truncation, offline-disabled mutation, status text, 200% zoom and mobile layout. The automated axe scan in the successful Playwright normal journey found no serious/critical violations in that tested state; the complete manual accessibility review remains pending. Verify expired session and repository revocation hide protected data; viewer cannot mutate; cross-tenant IDs fail without existence disclosure. Independently review scoped SQL/transactions, worker lock order, session security, webhook size and signature, rate limits, log redirection and quotas. Log content may include secrets from providers; do not send real logs outside approved scope. Deployment and real provider SSRF/egress configuration remain deferred.
## CI and recovery
Branch-scoped push or manual workflow runs on standard ubuntu-24.04, PostgreSQL 16 service, read-only permissions, 15-minute timeout, cancel superseded runs, three-day artifact retention. CI runs the actual performance test and E2E, independently attempts both, and requires every configured check outcome to succeed. Run 50509259091 passed. Keep within existing included allowance; do not upgrade quota or authorize spending. Local commands remain available if hosted CI is unavailable. Do not mark skipped CI as success. Production credentials, public infrastructure and real mutation remain deferred. Before any authorized deployment, use reviewed lockfile, migration backup/restore test, TLS, exact log-download host allowlist and network egress restriction, secure session settings, allowlisted workflow IDs, explicit write enablement, and read-only initial rollout. Rollback must not erase dispatch markers; stop new dispatch before restore and reconcile uncertain effects before reopening. See architecture and operational acceptance gates.

## Extended checks
CI supplies RELAYOPS_TEST_PG_CONTAINER for pg_dump/pg_restore into a newly created disposable database inside its PostgreSQL service. The test runs the restored worker with writes disabled against the still-live simulator and verifies the original unresolved marker and invocation ledger; backups remain in memory and are not uploaded. Without the explicit container ID, backup restore reports NOT RUN. CI also checks tracked credential patterns (not a comprehensive secret scan), runs pnpm audit --prod --audit-level high, and builds/smokes a separate Compose project with POSTGRES_HOST_PORT=5433; teardown removes only its own temporary volume. Production audit, browser and Compose must report actual outcomes.
