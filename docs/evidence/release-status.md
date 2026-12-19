# RelayOps R1 integrated candidate — acceptance disposition

Owner-approved architecture and D01–D06; no additional product approval required. W0–W4 staged as stacked drafts, W5 integration candidate. No authorized merge or independent review has occurred. No live provider registration/execution, deployment, paid infrastructure or CI dispatch. All work was sequential in this session, not independent parallel agents. Main unchanged at 154655956c28813910767cc269739082109d1b81.

## Recoverable state

| Work order | Issue | Draft PR | Candidate SHA |
|---|---:|---:|---|
| Design and owner approval | — | #1 | b6a4d3ddae032c00bf1f6e2d1fde825d294707b6 |
| W0 | #2 | #3 | 588b920627ae434b7534cb04acebdaf9de8197b1 |
| W1 | #4 | #5 | 0c8b298acc6acb7340a39e507dc15195fc9f2da2 |
| W2 | #6 | #7 | 057e22dad7d541dc8e6b3a0031204c3d1f0a84b0 |
| W3 | #8 | #9 | 011a4a10f88e5d632304cdc8f87a0c461e02a5bf |
| W4 | #10 | #11 | 89f0393ef7232f5ddf17227533b6646e03a71300 |
| W5 | #12 | W5 draft | impl/w5-verification (this commit; inspect Git head) |

## Executed evidence

Offline mirror of exact committed source blobs, Node 22.16.0 and global TypeScript 5.8.3. Re-executed:
- node --experimental-strip-types --disable-warning=ExperimentalWarning --test tests/unit/*.test.ts — 12 passed, 0 failed, 0 skipped.
- strict TypeScript check of the dependency-free HTTP adapter, simulator and unit tests — exit 0. This is not full project typecheck.
- Four tests make actual loopback HTTP calls through the adapter to the simulator: scoped read/write token and run/job identity; 201 path; lost acknowledgement with and without side effect; ambiguous 403/503/429; scoped log redirect strips auth; revoked and foreign scopes denied. One provider POST in exercised lost-ack sequences, not proof of durable worker single-dispatch across process crashes.
- Deterministic log fixture: 100,000 lines, raw 12,055,763 bytes, SHA-256 ab3da6b71b8dcff27152e9f7e65d3c93948f41173b86742373a43a25a49ddbca. Retained 100,000 lines / 12,054,111 bytes, revision 3a8b8427ad231f0303c0ebef08793d0e3ee8d8b0ca8038c22bcd0abdcdf11ed6; searchable error at line 73421 in pure fixture handling. No browser or database performance measurement.
- Pure signatures, lossless identifiers, eligibility, monotonic projection, cursor bounds, ambiguity policy, log sanitizer checks passed. See adapter-http.md, fixture.md and work-order evidence files.

## Gate disposition (no full gate certified)

| Gate | State | Actual evidence and remaining work |
|---|---|---|
| G01 | BLOCKED | Config and migrations authored; generate/review lockfile, install/build, fresh and upgrade migration, Compose and smoke not run. |
| G02 | PARTIAL | Raw-byte HMAC unit passed; real HTTP durable ingress, malformed/oversize, database outage, timing and receipt tests remain. |
| G03 | PARTIAL | Pure monotonic projection passed; duplicate/replay and contradiction ordering in PostgreSQL unrun, add remaining cases. |
| G04 | BLOCKED | Worker lease/crash harness authored; real worker death/reclaim and all fencing/dead-letter checks unrun. |
| G05 | PARTIAL | Adapter-scoped HTTP checks passed; app-level direct IDs, role, expiry, revocation, stale grants and mid-stream denial unrun; complete negative matrix. |
| G06 | PARTIAL | Eligibility pure tests and provider ambiguity checks passed; transaction races, same-key/different-body, all attempt/state/cap cases unrun. |
| G07 | BLOCKED | Normal adapter sequence exercised; browser→API→PG→worker→provider full flow not run. |
| G08 | PARTIAL | Adapter timeout/read-back tests passed, ambiguity policy unit passed; marker crash before/after POST and bounded worker read-back/recheck unrun. |
| G09 | PARTIAL | Scoped cursor unit passed; SSE replay/reset, concurrent sequence, revocation/reconnect and browser behavior unrun. |
| G10 | PARTIAL | HTTP redirect and log sanitization/fixture tests passed; SQL revision, search, retention, cross-scope, browser log controls unrun. |
| G11 | BLOCKED | Accessible controls/paged mode and axe harness authored; browser/keyboard/contrast/zoom/responsive review unrun. |
| G12 | BLOCKED | Reproducible fixture and benchmark harness authored; full API/browser measurements, baseline comparison, profiling and SQL plan evidence unrun. No latency or DOM-count claim. |
| G13 | BLOCKED | Structured status, worker heartbeat, recovery/retention source and runbook present; real health, correlation, operational restart, backup/restore verification incomplete. |
| G14 | BLOCKED | CI config gated off, lint/full types/build/security/dependency scan, complete OpenAPI schema and independent release review pending. |
| G15 | DEFERRED | Real GitHub App registration, external execution, cloud deployment intentionally not authorized. |

## Integration-owner static review

Corrected scope remount clearing unresolved request identity, log line number validation, misleading expired-log acquisition control, navigation/timeline/workspace styles, provider 404 revocation handling, retained recovery deletion with recheck references, Docker working-directory ownership, lint configuration and stale docs links. These changes are source-inspected, not runtime-tested. Independent review is still mandatory. The conservative policy is a local design invariant: durable marker before dispatch, uncertainty after interruption, no repeat mutation solely on unknown response; even a later provider attempt cannot establish attribution or exactly-once external execution. Do not market this as an externally verified guarantee.

## Blocker and next execution

Shell environment cannot resolve npm/GitHub; pnpm, PostgreSQL and Docker unavailable. Browser binary alone cannot run an unbuilt application. A real lockfile cannot be manufactured; Docker build deliberately refuses missing lockfile. No verified free hosted CI allowance, so CI remains gated off. Use an authorized network-enabled local checkout of impl/w5-verification. Follow docs/verification.md: generate/review pnpm-lock.yaml, frozen install, full lint/typecheck/test/build, migration and Compose, smoke, disposable-PG integration suite, Playwright/axe and benchmark (fresh state), add all remaining design-case tests, capture exact commit/raw output, fix failures, complete backup/restore and independent review, then merge stacked PRs only under authorized review. No new routine owner approval is required to perform these already approved local actions.

Status: implementation candidate; verification blocked. Not production-ready, deployed, or release-certified.
