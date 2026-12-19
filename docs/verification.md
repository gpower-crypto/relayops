# Reproduce verification

The latest full verified application SHA is `6c0a6d7979d6639ebb0840c371b7533a5a210713` ([CI run 50511497392](https://github.com/gpower-crypto/relayops/actions/runs/50511497392)). The consolidated handoff preserves its app, packages, scripts, test code and lockfile. Use Node 22.16.0, pnpm 10.11.0, Docker Compose and a supported local browser.

## Build and tests

```bash
corepack enable
corepack prepare pnpm@10.11.0 --activate
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Start and smoke

From a clean root without .env:

```bash
node scripts/init-local.mjs
docker compose up -d --build
set -a; . ./.env; set +a
curl -fsS "$APP_ORIGIN/health/ready"
pnpm smoke
```

Wait for the readiness endpoint before smoke. See README for generated fixture accounts. If .env already exists, keep it; the script deliberately refuses to overwrite it. Inspect `docker compose ps` and `docker compose logs --tail=50 worker api` for startup. Only loopback ports are published by default.

## PostgreSQL integration

The Compose init script creates the separate `relayops_test` DB on first volume setup. The integration test resets only an explicitly permitted loopback database named relayops_test. **Never use a real database.** The optional restore test uses the existing disposable local Compose PostgreSQL service container and creates/drops a separate random database.

```bash
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate:test
RELAYOPS_TEST_PG_CONTAINER="$(docker compose ps -q db)" \
  ALLOW_TEST_DB_RESET=1 pnpm test:integration
```

This spawns a real local API, worker and simulator on independent ports; kills actual processes at inbox and dispatch crash points; and explicitly advances leases/deadlines in the disposable DB for deterministic verification. Backup bytes stay in memory. With no container ID the backup subscenario reports NOT RUN.

## Browser and performance

```bash
pnpm exec playwright install chromium
# Linux if system dependencies are missing:
# pnpm exec playwright install --with-deps chromium
RELAYOPS_COMMIT="$(git rev-parse HEAD)" pnpm test:perf
pnpm test:e2e
```

Run the performance test before E2E or use separate fresh disposable state; E2E mutates fixture runs. Use `PERF_COMPARE_BASELINE=1` for the diagnostic nonvirtual DOM comparison. Both tests require local-simulated mode, exported .env and running app/simulator. To reset the disposable fixture use `docker compose down -v` only when its data may be destroyed. Never reset a database with needed records.

Performance checks 500 runs and 100k retained lines, five fresh browser contexts, ten warm loopback API samples, ten next-match interactions, five seconds scroll frame sampling, and mounted rows; records CPU, browser, raw samples, median/p95 and fixture identity. The initial hydration backlog drains with the worker active; cold browser is not cold PostgreSQL. Results live in `perf-results`; browser artifacts in `test-results` and `playwright-report`. Preserve startup-load misses separately. Final all seven thresholds passed, not a production latency guarantee.

The browser suite checks an axe scan for serious/critical violations in the tested state, modal keyboard/focus behavior, 320px layout, reconnect and operator/viewer journeys. Full manual accessibility review, 200% zoom and comprehensive certification are not established.

## CI and security

The workflow uses the pinned Ubuntu 24.04 runner, PostgreSQL service, 15-minute cap, read-only repository permissions, cancellation of superseded jobs, three-day artifacts and required actual step outcomes. Runs on candidate/main code pushes and manual dispatch; no new infrastructure or budget increase. The final run passed `pnpm audit --prod --audit-level high`, tracked credential-pattern checks, build, migrations, database integration, smoke, performance, E2E and Compose smoke. A dependency audit is point-in-time, not a full security assessment.

See [release evidence](evidence/release-status.md) for exact results and [runbook](runbook.md) for recovery/restore. Actual GitHub App setup and hosted deployment remain deferred.
