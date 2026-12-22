# RelayOps

[Browse the application source](https://github.com/gpower-crypto/relayops/tree/portfolio/handoff) · [Run locally](#run-locally)

**Investigate failed GitHub Actions runs. Request recovery safely. Verify the outcome.**

RelayOps is a repository-scoped engineering operations workspace for developers and on-call engineers. It brings run history, attempt-specific jobs, searchable logs, execution timelines and controlled failed-job reruns into one interface. Acknowledging a request is deliberately different from observing a successful execution.

[Product walkthrough](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/walkthrough.md) · [Run locally](#run-locally) · [Architecture](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/architecture.md) · [Verification evidence](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/evidence/release-status.md)

![RelayOps failed-attempt investigation, showing the job, searchable 100,000-line log and timeline](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/screenshots/02-log-investigation.png?raw=true)

*Actual browser capture from the local HTTP simulator, using the validated application. All displayed repository names, run data and logs are synthetic.*

## What you can do

- **Find failures:** filter by workflow, branch, result and time; open an attempt without silently jumping to the latest one.
- **Investigate:** select a job, inspect steps, search the entire retained log and jump to an exact line. Only a small window of log rows is rendered; a paged alternative supports keyboard navigation.
- **Recover:** an authorized operator can request a failed-job rerun on an allowlisted workflow. RelayOps persists intent, checks eligibility again and records what the provider actually reports.
- **Stay informed:** live updates use replayable server-sent events, scoped query invalidation and reconnect handling. Stale authorization disables recovery.

| Discover runs | Observe recovery |
| --- | --- |
| [![Workflow run list](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/screenshots/01-workflow-runs.png?raw=true)](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/screenshots/01-workflow-runs.png?raw=true) | [![Recovery result](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/screenshots/03-recovery.png?raw=true)](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/screenshots/03-recovery.png?raw=true) |

## Run locally

Prerequisites: Node **22.16.0**, Docker with Compose v2, and network access for the pinned packages and local container images. No GitHub account configuration, cloud account or API key is needed. Use a shell from the repository root (Windows users may use WSL or Git Bash for the shell examples).

```bash
git clone --branch portfolio/handoff https://github.com/gpower-crypto/relayops.git
cd relayops
node scripts/init-local.mjs
docker compose up -d --build
```

Open **http://localhost:3000** after `curl -fsS http://localhost:3000/health/ready` succeeds. The migration and seed services exit after setup; the API, worker, simulator and PostgreSQL remain running. The worker validates scopes and imports data asynchronously; refresh the workspace list if initial authorization is still loading.

The setup script generates distinct random local passwords in the ignored `.env` file. Use the corresponding value from that file:

| Login | Password variable | Access |
| --- | --- | --- |
| `operator` | `DEMO_OPERATOR_PASSWORD` | example/acme-web; investigation and recovery |
| `viewer` | `DEMO_VIEWER_PASSWORD` | example/acme-web; read-only |
| `other` | `DEMO_OTHER_PASSWORD` | example/other-team; different installation |

The fixture has 500 runs per simulated repository, attempt history, completed jobs and a deterministic 100,000-line log. Open **CI #1842**, select **Unit tests**, search **ETIMEDOUT** (line **73,421**) and request a recovery as operator. The [walkthrough](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/walkthrough.md) also covers lost acknowledgements and access denial.

Stop services with `docker compose down`. To repeat from a fresh disposable fixture, use `docker compose down -v` **only if the local fixture data can be deleted**, then start again with the same .env. The simulator is in-memory; do not combine reset simulator history with a previously mutated persistent fixture database.

## Engineering design

```mermaid
flowchart LR
    UI["React / TanStack"] <-->|"REST + SSE"| API["Express API"]
    API <-->|"Scoped transactions"| PG[("PostgreSQL")]
    W["Leased worker"] <-->|"Inbox, jobs, recovery, feed"| PG
    W <-->|"Scoped REST"| P["GitHub adapter boundary"]
    P <-->|"Actual HTTP"| SIM["Local provider simulator"]
    SIM -. "Signed fixture deliveries" .-> API
```

React 19, TypeScript, Vite, TanStack Query/Table/Virtual, Express 5, PostgreSQL 16, Zod 4, Argon2id, Octokit App authentication, Docker Compose, Vitest and Playwright.

The main design choice is a **durable dispatch marker before the remote mutation**. An interrupted worker can reconcile but cannot simply resend. PostgreSQL provides transaction locks, uniqueness constraints, leased work and a committed repository event feed; Redis or a separate message broker would add unnecessary operational complexity at this scale. See [architecture and trade-offs](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/architecture.md).

## Verified engineering measurements

[Passing CI run 50511497392](https://github.com/gpower-crypto/relayops/actions/runs/50511497392) · [Raw benchmark](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/evidence/perf-final.json) · [Prior startup-load measurements](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/evidence/perf-startup-load.json)

| Metric | Observed | Target |
| --- | ---: | ---: |
| Run-list API p95 | 19.7 ms | <300 ms |
| First 200 log lines p95 | 12.7 ms | <500 ms |
| Full retained-log search p95 | 443.7 ms | <1,000 ms |
| Initial usable log view p95 | 695.0 ms | <1,500 ms |
| Next-match navigation p95 | 102.9 ms | <150 ms |
| Scroll frame p95 | 16.8 ms | <32 ms |
| Maximum mounted log rows | 39 | <200 |

Measured on a standard two-core Linux runner using Chromium, a production frontend build, real PostgreSQL and the local HTTP simulator. The fixture contained 500 runs and 100,000 retained log lines (~12.1 MB raw); initial hydration drained before measurement, with the worker still running. The isolated nonvirtual DOM comparison mounted 100,000 rows; it is not a direct end-to-end speed comparison. Earlier startup-load and intermittent tail-latency misses are preserved in the evidence.

The real integration suite exercised signed receipt, duplicate events, scope isolation, simultaneous admission, crash recovery, read-only reconciliation, rate limiting and restore. The simulator recorded **one POST** for normal recovery, **one** after lost acknowledgement, and **zero** following a crash before send. These are local guarantees in tested scenarios, not proof of exactly-once GitHub execution.

## Tests and code

```bash
corepack enable
corepack prepare pnpm@10.11.0 --activate
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

See [verification instructions](https://github.com/gpower-crypto/relayops/blob/portfolio/handoff/docs/verification.md) for the isolated integration database, browser setup, smoke, performance and backup/restore checks. The final CI run passed 13 Node tests, 1 React component test, the PostgreSQL integration scenario, the performance test and 3 Playwright journeys, as well as the production dependency audit and Compose smoke.

| Code location | Responsibility |
| --- | --- |
| `apps/web` | Investigation, recovery UX, scoped live queries |
| `apps/api` | Authentication, scoped HTTP routes, webhooks, SSE |
| `apps/worker` | Durable ingestion, hydration, retention, recovery |
| `packages/domain` | Projection, eligibility, recovery admission, event feed |
| `packages/db` | Schema, migrations and scoped queries |
| `packages/github` | HTTP transport, App auth, normalization, log sanitization |
| `tests` | HTTP simulator, failure injection, real integration and browser tests |

## Integration scope

The local stack uses a stateful HTTP GitHub simulator and synthetic repositories. The GitHub App transport is implemented; connecting a real installation requires App registration and credentials. Local accounts use delegated repository access rather than GitHub OAuth. The measurements above describe the local test environment, not a hosted service.
