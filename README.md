# RelayOps
Repository-scoped GitHub Actions investigation and controlled recovery workspace.

**Status: owner-approved R1 implementation candidate — not a validated release.** Source code, migrations, local HTTP simulator, React workbench, and verification harnesses are on stacked draft branches. W0–W4 candidates exist; full runtime, independent review and merge remain pending. No real GitHub App, external workflow mutation, deployment or paid infrastructure has been used.

## Product
Discover and filter runs, investigate a pinned attempt, inspect job steps, timeline and bounded searchable logs, request a failed-job rerun after explicit confirmation, and observe recovery without equating an HTTP acknowledgement with provider execution. Server-side installation/repository grants, raw signed durable inbox, monotonic attempt projection, transactional dispatch marker, read-only uncertainty reconciliation, SSE replay/reset, and virtualized log windows are the intended engineering core.

## Start here
- [Approved architecture](docs/architecture.md)
- [Product and design](docs/product.md)
- [Contracts](docs/contracts/)
- [Acceptance gates](docs/acceptance.md)
- [Local setup and verification](docs/verification.md)
- [Evidence records](docs/evidence/)

## Local setup
Use Node 22.16.0 and pnpm 10.11.0. Generate/review the missing lockfile in a network-enabled checkout first, then frozen install. See the verification runbook for exact commands. Local Docker Compose starts PostgreSQL, a synthetic HTTP GitHub simulator, API and worker. Generated .env secrets and fixture accounts stay local. The browser uses actual authenticated API responses.

## Known verification limit
12 dependency-free Node tests passed on matching source blobs (including 4 actual local HTTP adapter tests and 2 deterministic log-content tests). The complete application has not been built or run here: network dependency resolution, pnpm, PostgreSQL and Docker unavailable. Auth/DB/worker crash/SSE/browser/performance harnesses are authored, not executed. Do not assert any unmeasured acceptance result, deployability, production use, or independent review. No merge until authorized review.

## Integrated candidate status
See [release evidence and remaining acceptance gates](docs/evidence/release-status.md). Source implementation is staged, not yet an accepted release.
