# Architecture and engineering decisions

RelayOps is a modular monolith with two execution processes and a React client. The approved R1 scope is one provider, repository-scoped investigation, completed-job logs and a single controlled recovery action. No live GitHub or deployment configuration is necessary to run the product.

## System boundaries

```mermaid
flowchart TB
  Client["React workbench"] -->|"Session cookie + CSRF"| API["Express REST API"]
  Client <-->|"SSE hints / replay"| API
  Provider["GitHub-compatible HTTP provider"] -->|"Raw signed workflow_run"| Ingress["Webhook ingress"]
  Ingress -->|"Commit delivery + work item"| DB[("PostgreSQL")]
  API <-->|"Scope checks, transactions, snapshots"| DB
  Worker["Leased worker"] <-->|"Claim / fence / publish"| DB
  Worker --> Adapter["GitHub REST adapter"]
  Adapter <-->|"Repository-scoped token and HTTP"| Provider
```

In local mode the provider is a separate HTTP simulator with synthetic App JWT, scoped token issuance, runs, attempts, jobs, redirects and fault injection. The real adapter still makes HTTP calls and validates identities. Real mode uses Octokit App authentication and GitHub's REST origin; App configuration/live behavior are unverified. The simulator and crash controls are explicitly mode-gated.

## Data model and consistency

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : authenticates
  USERS ||--o{ REPO_GRANTS : holds
  INSTALLATIONS ||--o{ REPOSITORIES : contains
  REPOSITORIES ||--o{ REPO_GRANTS : authorizes
  REPOSITORIES ||--o{ RUNS : owns
  RUNS ||--o{ ATTEMPTS : versions
  ATTEMPTS ||--o{ JOBS : contains
  JOBS ||--o| LOG_MANIFESTS : retains
  LOG_MANIFESTS ||--o{ LOG_LINES : contains
  RUNS ||--o{ RECOVERIES : tracks
  RUNS ||--o{ TIMELINE : records
  REPOSITORIES ||--o{ WORK_ITEMS : schedules
  REPOSITORIES ||--o{ REPO_FEED : publishes
```

See [SQL migrations](../packages/db/migrations/) for exact keys, constraints and indexes. Installation/repository IDs, not names, scope run, attempt and job identity. External IDs remain decimal strings at TypeScript boundaries to avoid unsafe integer rounding. Scoped SQL and composite foreign keys prevent accidental parent mixing.

- Signed webhook bytes are checked before parsing. Delivery GUID and body hash distinguish identical replay from conflicting data. Authorized receipt and inbox work commit together before HTTP 202. Ignored scope stores no payload.
- A worker uses `FOR UPDATE SKIP LOCKED` and an expiring lease with a monotonically increasing fence. The transaction checks its fence before side effects; an obsolete worker cannot commit as a new claimant.
- Attempt projection is monotonic: older observations cannot regress a completed attempt or overwrite a later latest attempt. Contradictory completion triggers authoritative read-back. Delivery deduplication and logical event deduplication are different concerns.
- Domain changes and feed entries commit together. A per-repository sequence row serializes order; the SSE cursor includes scope, epoch and sequence. Snapshot + replay/reset avoids missing updates; events invalidate affected TanStack Query keys, rather than acting as an independent client database.

## Recovery: local at-most-once dispatch, not external exactly-once

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> preflight
  preflight --> rejected_no_send: eligibility changed
  preflight --> dispatching: durable marker committed
  dispatching --> acknowledged: HTTP 201
  dispatching --> uncertain: timeout or interrupted worker
  acknowledged --> observing: newer attempt observed
  uncertain --> observing: newer attempt observed
  acknowledged --> blocked_unknown: budget exhausted
  uncertain --> blocked_unknown: budget exhausted
  blocked_unknown --> blocked_unknown: read-only check inconclusive
  blocked_unknown --> observing: newer attempt observed
  observing --> resolved_success: provider success
  observing --> resolved_failure: provider terminal non-success
  observing --> blocked_unknown: observation deadline
```

Admission checks role, fresh scope/observation, workflow allowlist, latest completed failure, age/attempt bounds and expected version. An idempotency key binds the request body; partial unique indexes enforce one active intent per run and one dispatch marker per source attempt. Worker revalidates the requesting grant and provider run/workflow before marking. Only the lease that creates the marker has a mutation path. A crash before send may mean **zero** calls; a crash after send may mean **one**. Subsequent workers read only.

The provider API accepts a run ID, not a compare-and-swap attempt or a guaranteed idempotency key. External actors can race RelayOps, and a later provider attempt does not prove causation. Any ambiguous response remains unknown until observation; a deadline can stop automatic reads but cannot make another POST safe. Manual recheck is read-only. Prefer false negatives in automation over duplicate external execution.

## Logs and client performance

Completed-job logs are downloaded through the scoped adapter. Redirects are bounded, authorization is never forwarded to the download URL, unapproved locations denied; real-mode host/egress review remains deferred. UTF-8 text is sanitized, not executed, with 20 MiB/100k-line/16 KiB-line limits, a 100 MiB per-repository cap and 7-day retention. A content revision identifies atomically retained lines. Search uses PostgreSQL literal case-insensitive matching across retained text; the UI fetches only needed 200-line windows, keeps immutable revision keys and renders a small viewport with TanStack Virtual. Long lines have an expand control; paginated access remains available. Retention/truncation states are explicit.

SSE invalidations are coalesced and resource-scoped; browser reconnect uses the last observed cursor or requests a new snapshot. Repository/session identity is part of query keys and access is checked again on streams. Ordinary sync stays active during measurements. Low-priority hydration yields between jobs; session idle-expiry writes are coalesced without caching grant decisions.

## Security and deployment boundaries

Argon2id passwords, opaque hashed server sessions, HttpOnly cookies, origin and CSRF validation, bounded request size, input schemas, parameterized SQL, repository-role checks, rate limits and CSP. Scope validation is periodically refreshed; stale (>120 seconds) and revoked scopes fail closed. Locally provisioned operator authority is delegated App access, not a GitHub user's personal OAuth authorization. Real mode requires an explicit private key, HTTPS in production, allowlisted repositories/workflows and controlled log-download hosts. Never store real provider logs or credentials in fixture data.

## Decisions and trade-offs

| Decision | Rationale and trade-off |
| --- | --- |
| D01: TypeScript, React, Express, PostgreSQL; separate API and worker | Small, understandable system; shared typed contracts and real transactions. A DB queue shares capacity with reads, requiring bounded work and pacing. |
| D02: Selected-repository GitHub App adapter, signed workflow events and authoritative REST | Scope provider tokens to repository and read/write need; durable receipt and monotonic projection. Real HTTP boundary verified locally; bounded discovery cannot guarantee unbounded history. No live App registration. |
| D03: Local identity and explicit repository grants | Argon2id, hashed sessions, CSRF/origin checks and delegated operator authority; no OAuth or public signup. |
| D04: Marker-before-send, bounded read-only reconciliation | Conservative single-dispatch local policy; unresolved outcomes may remain blocked indefinitely. |
| D05: Retained completed-job log windows, SSE hints | Search all retained content without loading all lines into the browser; no live log tail or unlimited storage. |
| D06: Local-first delivery and observable worker | Reproducible Compose and CI without paid infrastructure. GCP, Vercel and Supabase are future hosting options, not deployed targets. |

Owner-approved scope and D01–D06 are unchanged from the original design. The governing source history remains in the private implementation branches. For measured evidence see [release verification](evidence/release-status.md), for exact API schema and examples see [contracts](contracts/v1.md) and the [partial OpenAPI manifest](contracts/openapi.yaml). No external production readiness claim.
