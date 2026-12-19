# Engineering interview guide

## 60-second explanation

RelayOps is an engineering operations application for investigating failed GitHub Actions runs and safely requesting recovery. It combines attempt-specific workflow data, searchable virtualized logs and a live audit timeline. The central reliability problem is not merely invoking a rerun; it is handling the case in which a remote mutation may have succeeded but the response was lost. I persist a local recovery intent and dispatch marker, reconcile by read-only observations, and refuse to treat an unknown result as permission to send another mutation. I verified this against a real local HTTP provider simulator, PostgreSQL, a worker and Chromium. I have not registered a live GitHub App or deployed the service.

## Code tour

| What to open | What to explain |
| --- | --- |
| [apps/api/src/webhook.ts](../apps/api/src/webhook.ts) | HMAC over raw bytes, GUID/hash dedupe, transactional receipt + work item, 202 after commit |
| [packages/db/migrations/001_initial.sql](../packages/db/migrations/001_initial.sql) | Composite identities, active-intent and dispatch uniqueness, work queue, repository feed |
| [packages/domain/src/policy.ts](../packages/domain/src/policy.ts), [projection.ts](../packages/domain/src/projection.ts) | Explicit eligibility and observation rules; stale and contradictory events |
| [packages/domain/src/recoveries.ts](../packages/domain/src/recoveries.ts) | Idempotency key/body hash, transaction admission, role/version checks |
| [apps/worker/src/queue.ts](../apps/worker/src/queue.ts), [recovery.ts](../apps/worker/src/recovery.ts) | Lease fencing, preflight, marker, single mutation path, read budget and blocked state |
| [packages/github/src/adapter.ts](../packages/github/src/adapter.ts) | Exact scoped tokens/IDs, explicit HTTP, ambiguity, rate limit and redirect rules |
| [apps/api/src/auth.ts](../apps/api/src/auth.ts), [scoped-queries.ts](../packages/db/src/scoped-queries.ts) | Argon2id, hashed sessions, CSRF, role and freshness enforcement at server |
| [packages/domain/src/feed.ts](../packages/domain/src/feed.ts), [stream.ts](../apps/api/src/stream.ts), [scope.tsx](../apps/web/src/lib/scope.tsx) | Commit-ordered SSE invalidation and scoped client cache, reconnect/reset |
| [LogViewer.tsx](../apps/web/src/components/LogViewer.tsx), [apps/api/src/logs.ts](../apps/api/src/logs.ts), [apps/worker/src/logs.ts](../apps/worker/src/logs.ts) | Retained revisions, full literal search, bounded data windows, virtualization and paged fallback |
| [tests/integration/relayops.test.ts](../tests/integration/relayops.test.ts), [tests/perf/logs.spec.ts](../tests/perf/logs.spec.ts) | Process crash injection, actual DB/HTTP, simulator ledger, backup/restore, raw benchmark |

## Questions worth practicing

**Why not simply retry an HTTP timeout?** A timeout says nothing about whether GitHub executed the request. A committed local marker prevents another mutation after ambiguous dispatch. If the worker dies before sending, there may be zero calls; after sending, the result is uncertain. A newer attempt is provider evidence, not proof of attribution. External exact-once is not guaranteed.

**How do you prevent two operators racing?** The request key binds its payload, scope/run are locked in a transaction, and partial unique indexes protect one active intent and one dispatch marker for each source attempt. Preflight rechecks the current version, permission and provider state. There is still a provider-side race between the final check and a run-ID-only REST mutation.

**Why PostgreSQL instead of a queue service?** Receipt, projection and publication must be consistent with relational state. A DB-backed leased queue allows that in one transactional system. The trade-off is competing read/write work; the workload benchmark revealed initial backfill contention. The worker yields between low-priority hydration jobs and session writes are coalesced. For higher volume, partition or separate workloads only with measured need.

**What happens when an old webhook arrives?** Delivery and logical observation dedupe are separate. Attempt identities persist historically, and status cannot regress from terminal to active. Contradictory completion is marked and checked with a provider read instead of blindly replacing it.

**How does reconnect avoid lost updates?** A snapshot includes a scoped cursor. Transactional sequence increments commit in repository order; SSE replays later hints or emits reset for invalid/expired cursors. The client fetches authoritative REST state and disables mutation until connected and fresh. Cached data is scoped by session/install/repository, not display name.

**How does log search scale?** Full search runs on retained data in PostgreSQL, not the viewport. Log content is bounded and revisioned; the client fetches 200-line windows and mounts only visible rows with overscan. The verified 100k fixture mounted 39 rows versus 100k in a diagnostic nonvirtual DOM. The trade-off is capped historical retention and database substring-scan cost; no claim of arbitrary terabyte-scale search.

**How was this tested?** Node pure tests, real local HTTP adapter tests, React component tests, PostgreSQL integration with actual process death and a simulator invocation ledger, browser recovery journeys, axe/keyboard/320px checks and a reproducible benchmark. In final CI, normal and lost-ack cases recorded one POST each, a marker-before-send crash zero; backup restored unresolved state and reconciled read-only. Avoid claiming every theoretical state or full accessibility certification.

**What defects did verification uncover?** Offline→online SSE originally stayed reconnecting. Explicit cursor-based reconnection and resource-specific invalidation fixed it. Initial hydration contention caused tail-latency misses; the earlier measurements remain recorded separately. Audit findings prompted React Router and Zod updates and a genuine lockfile regeneration. Compose port isolation and a UUID cast in a test fixture were fixed; the final required CI job passed.

## Evidence-based résumé wording

Choose bullets that fit the role and your ability to explain the implementation. This project used AI-assisted implementation; accurately describe your own design, development and review involvement. Do not say a live App was installed or that this served production users.

- Implemented a repository-scoped GitHub Actions REST adapter with signature-verified webhook ingestion, transactional deduplication, durable work leases and persisted execution attempts; verified against a local HTTP simulator and PostgreSQL.
- Built React workflow history, attempt timelines and a server-backed virtual log viewer for 100,000 retained lines, mounting at most 39 rows; measured 444 ms p95 retained-log search and 695 ms p95 initial view on a two-core CI runner.
- Designed conservative recovery admission and read-only reconciliation after ambiguous rerun responses; exercised actual worker crashes, lease fencing, backup/restore and provider invocation counts in automated integration tests.
- Implemented scoped SSE replay/reset, query invalidation and access checks; verified reconnect, viewer restrictions and normal/lost-ack recovery through Playwright and CI.

Frontend emphasis: TanStack Table/Query/Virtual, URL-pinned attempts, scoped state and rendering measurements. Full-stack emphasis: transactional invariants, external uncertainty, authorization, crash/restore. These are simulator-based verification claims. No cloud-deployed, real customer, production uptime, external exactly-once or comprehensive security certification language.

See [actual verification evidence](evidence/release-status.md) and [architecture](architecture.md).
