# Local verification runbook (candidate, not a passing release)
## Prerequisites and current blocker
Node 22.16.0, pnpm 10.11.0, Docker Compose with PostgreSQL 16, network access to resolve dependencies and download approved free local images/browser. Direct dependencies pinned in package.json. No resolved transitive lockfile exists: the execution sandbox cannot resolve npm/GitHub, and PostgreSQL/Docker/pnpm are absent. Do not bypass the lockfile gate or mark the release passed. In an authorized network-enabled checkout, run:
~~~
corepack enable
corepack prepare pnpm@10.11.0 --activate
pnpm install --lockfile-only
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
~~~
Review and commit the generated pnpm-lock.yaml as a W0 completion change. Resolve any actual dependency/type/lint/build failures before proceeding. No live provider use; do not add paid services.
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
The benchmark checks all 500 runs, retained 100k lines, revision, five fresh browser-context view measurements, ten warm loopback API samples, ten next-match interactions and five seconds scroll frame sampling, mounted DOM counts. Cold browser contexts are not cold PostgreSQL. Record machine, browser, Node, exact SHA, fixture SHA, retained revision, all raw samples and p95 in test-results benchmark.json; save traces and screenshots on failure. Optional nonvirtual DOM baseline is diagnostic only and not shipped. Thresholds in docs/acceptance.md are targets, not measured claims. Do not report performance until the actual harness runs and results are independently reviewed.
## Accessibility and security
Run axe via E2E, plus manually verify keyboard-only navigation, visible focus, modal close/restore, no hidden focusable mobile duplicate, log search, next/previous, paged view, truncation, offline-disabled mutation, status text, 200% zoom and mobile layout. No accessibility pass yet. Verify expired session and repository revocation hide protected data; viewer cannot mutate; cross-tenant IDs fail without existence disclosure. Independently review scoped SQL/transactions, worker lock order, session security, webhook size and signature, rate limits, log redirection and quotas. Log content may include secrets from providers; do not send real logs outside approved scope. Deployment and real provider SSRF/egress configuration remain deferred.
## CI and recovery
Manual/PR workflow is gated by RELAYOPS_CI_ENABLED=true; not enabled or triggered here. Only enable if existing free allowance is confirmed. Local commands are the authoritative verification path if hosted CI unavailable. CI does not run performance by default. Do not mark skipped CI as success. Production credentials, public infrastructure and real mutation remain deferred. Before any authorized deployment, use reviewed lockfile, migration backup/restore test, TLS, exact log-download host allowlist and network egress restriction, secure session settings, allowlisted workflow IDs, explicit write enablement, and read-only initial rollout. Rollback must not erase dispatch markers; stop new dispatch before restore and reconcile uncertain effects before reopening. See architecture and operational acceptance gates.
