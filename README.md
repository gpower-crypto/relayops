# RelayOps
Developer-facing GitHub Actions investigation and recovery workspace.

**R1 design approved — implementation authorized, release verification pending.** No application code, tests, deployment or GitHub App registration exists yet. The approved release will provide repository-scoped run discovery, attempt history, searchable logs and a safe failed-job rerun journey, including uncertain outcomes.

Review in this order:
1. [Product and visual design](docs/product.md) — journeys, screens, [run list](docs/design/run-list.svg), [investigation](docs/design/investigation.svg), [uncertain recovery](docs/design/recovery.svg).
2. [Architecture and decisions](docs/architecture.md) — sources, boundaries, invariants, recovery, integration.
3. [V1 contracts and examples](docs/contracts/v1.md) and [fixture manifest](docs/contracts/fixtures-v1.json).
4. [Work orders, gates and evidence](docs/acceptance.md).
5. [Operations and release runbook](docs/runbook.md).
6. [Agent instructions](AGENTS.md).

Owner approval is recorded in docs/architecture.md and on PR #1. Independent review and authorized merge are still required. Local-first, zero expenditure. Live integration and deployment are separately deferred. No other portfolio repository is a dependency.
