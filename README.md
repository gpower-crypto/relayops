# RelayOps
Repository-scoped GitHub Actions investigation and controlled recovery workspace.

**Status: runnable R1 integrated candidate; configured CI checks passed.** The exact validated source commit is `0e183038f6451d1e6f1483a815a5faeff21133f5` ([successful run](https://github.com/gpower-crypto/relayops/actions/runs/50509259091)). The candidate is staged on `impl/w5-verification` in [draft PR #13](https://github.com/gpower-crypto/relayops/pull/13). Remaining acceptance coverage and independent review are tracked separately. No real GitHub App, live provider mutation or deployment has been performed.

## Product
Discover and filter runs, investigate a pinned attempt, inspect job steps, timeline and bounded searchable logs, request a failed-job rerun after explicit confirmation, and observe recovery without equating an HTTP acknowledgement with provider execution. Server-side installation/repository grants, raw signed durable inbox, monotonic attempt projection, transactional dispatch marker, read-only uncertainty reconciliation, SSE replay/reset, and virtualized log windows.

## Start here
- [Approved architecture](docs/architecture.md)
- [Product and design](docs/product.md)
- [Contracts](docs/contracts/)
- [Acceptance gates](docs/acceptance.md)
- [Local setup and verification](docs/verification.md)
- [Release evidence and remaining acceptance coverage](docs/evidence/release-status.md)

## Local setup
Use Node 22.16.0 and pnpm 10.11.0. Install from the committed runner-generated lockfile with `pnpm install --frozen-lockfile`. See the verification runbook for exact commands. Docker Compose defines PostgreSQL, an isolated synthetic HTTP GitHub simulator, API and worker. Generated .env secrets and fixture accounts stay local. CI ran these real services separately against PostgreSQL 16; the Compose image build is not yet independently verified.

## Measured verification
Clean frozen install, lint, typecheck, 12 Node tests, one React component test, production build, migrations/seed, actual HTTP simulator and PostgreSQL worker-crash integration, smoke, three Playwright journeys and the populated 500-run/100k-line performance test passed. Seven benchmark targets passed after initial hydration drained; earlier startup-load misses are retained. See [benchmark](docs/evidence/perf-populated-fixture.json) and [startup-load benchmark](docs/evidence/perf-startup-load.json).

Hosting targets: GCP, Vercel, Supabase. Actual provider setup and hosted deployment remain deferred. No production release certification or merge until required review and remaining coverage are complete.
