# RelayOps R1 integrated candidate — acceptance disposition

Owner-approved R1 and D01–D06. Owner reported reviewing earlier integrated candidate and authorized continuation on standard included Actions runners. Configured verification passed; runnable local-simulator product, not a certified production release. New fixes require independent review; no self-approval or authorized merge occurred. Main remains unchanged. No actual GitHub App registration, live rerun, hosted deployment, billing upgrade or additional spending authorization. Intended hosting: GCP, Vercel, Supabase; actual account allowance and billing balance not directly inspected.

## Recoverable state

| Work order | Issue | Draft PR | Candidate SHA |
|---|---:|---:|---|
| Design and owner approval | — | #1 | b6a4d3ddae032c00bf1f6e2d1fde825d294707b6 |
| W0 | #2 | #3 | 588b920627ae434b7534cb04acebdaf9de8197b1 |
| W1 | #4 | #5 | 0c8b298acc6acb7340a39e507dc15195fc9f2da2 |
| W2 | #6 | #7 | 057e22dad7d541dc8e6b3a0031204c3d1f0a84b0 |
| W3 | #8 | #9 | 011a4a10f88e5d632304cdc8f87a0c461e02a5bf |
| W4 | #10 | #11 | 89f0393ef7232f5ddf17227533b6646e03a71300 |
| W5 | #12 | #13 | 0e183038f6451d1e6f1483a815a5faeff21133f5 (validated source; later documentation-only commit) |

## Executed evidence

- Exact source SHA: 0e183038f6451d1e6f1483a815a5faeff21133f5. [CI run 50509259091](https://github.com/gpower-crypto/relayops/actions/runs/50509259091), job 155849671336, success; all seven required outcome checks passed. Standard Ubuntu 24.04, Node 22.16.0, pnpm 10.11.0, PostgreSQL 16, Chromium 136.0.7103.25; 2 logical CPU cores, approximately 8.3 GB memory.
- Genuine lockfile resolution run 50506412857; SHA-256 8e5bb2224b705dd9746e0b57fa645d4dc8975ed8860c8f6d77bec7ae5b103d5c. Clean frozen install, checksum and no lock diff. Lint, full types, 12 Node + one React component test, production Vite build, migrations twice (no pending migration on rerun), disposable test DB migration and seed passed.
- Real PostgreSQL + Express + worker process + HTTP simulator integration passed. Normal provider POSTs=1, lost-ack POSTs=1, crash after marker before send POSTs=0, retained lines=100000. Signed durable inbox, duplicate GUID and conflicting hash, stale event, process death/reclaim, scoped denials, idempotency/competing intent, blocked unknown + read-only recheck and SSE catch-up/reset exercised. Lease expiry and reconciliation deadline adjusted only inside disposable test DB to expedite deterministic crash tests.
- Local smoke passed with providerWrites=0. Three Playwright journeys passed including authenticated investigation/log search, offline/online reconnect, recovery observation, lost acknowledgement and viewer isolation. Tested normal-journey axe scan passed; no full WCAG claim.
- [Populated benchmark](perf-populated-fixture.json): 500 runs; 100000 retained lines; raw fixture 12055763 bytes; known line 73421; five fresh browser contexts, ten warm API samples per endpoint, ten match jumps, five seconds frame sampling. Worker stayed running, initial 2938 pending hydration/sync jobs drained in 79.18s. All seven thresholds passed: list 31.68ms p95, first window 11.36ms, literal search 426.54ms, first usable log view 682.00ms, next match 99.67ms, scroll frame 16.70ms, max mounted 39. Isolated nonvirtual baseline 100000 DOM lines and 1865.8ms mount/paint (different metric from full cold view).
- [Startup-load benchmark](perf-startup-load.json): actual earlier run during hydration, list 491.89ms and first usable log view 2242.71ms missed. Five other targets passed. Different workload, no equivalent-workload speedup claim. No thresholds relaxed. Both sets of raw samples preserved.
- [CI history and defect fixes](ci-continuation.md). Final artifact 17318144736, expires 2026-12-22T16:16:21Z: test results, benchmark, synthetic service logs. Raw benchmark permanently committed separately.

## Gate disposition (coverage, not independent certification)

| Gate | State | Executed evidence and remaining coverage |
|---|---|---|
| G01 | PARTIAL | Clean pinned install, build, migration/seed and real-process smoke passed. Compose image build and migration upgrade from prior schema not separately verified. |
| G02 | PARTIAL | Actual signed HTTP receipt, wrong signature, persisted raw bytes and pending before projection tested; full malformed/oversize/unknown scope/DB outage and latency matrix outstanding. |
| G03 | PARTIAL | Duplicate GUID/conflicting bytes and stale signed completion order tested in PG; concurrent receipt and all logical/contradictory event variants outstanding. |
| G04 | PARTIAL | Actual inbox process death before commit/reclaim and dispatch crash cases passed. Remaining crash-point/fence/dead-letter matrix outstanding. |
| G05 | PARTIAL | Two installations, restricted repo, viewer, outsider, wrong CSRF and cross-scope log/recovery reads tested. Full direct-ID, expiry, stale-grant and revocation matrix outstanding. |
| G06 | PARTIAL | Eligibility, same-key replay, competing intent rejection, scope/CSRF/viewer checks passed. True concurrent races, changed-body idempotency and full preflight/eligibility matrix outstanding. |
| G07 | CONFIGURED TEST PASSED | Real normal browser/API/PG/worker/simulator journey and one POST observed; independent acceptance review pending. |
| G08 | PARTIAL | Lost ack and actual marker-before-send / after-POST-before-ack worker deaths passed, zero/one POST ledger, blocked unknown and read-only recheck. Remaining after-ack crash and full provider fault matrix pending. |
| G09 | PARTIAL | Real SSE cursor replay/wrong-scope reset and browser offline/online reconnect passed after fixes; concurrent sequence, revocation, stale scope and remaining fallback matrix outstanding. |
| G10 | PARTIAL | Actual 100k retained log acquisition, scoped line window/search, known match, virtualization/paged browser controls and adapter/sanitization tests passed; complete expiry/truncation/fault/retention matrix outstanding. |
| G11 | PARTIAL | Automated axe in tested journey passed; full manual keyboard/focus/contrast/zoom/mobile review outstanding. |
| G12 | MEASURED TARGETS PASSED (POPULATED) | Seven thresholds, actual baseline and raw measurements passed; startup-load misses retained. React profiling/SQL plans and independent acceptance review outstanding. |
| G13 | PARTIAL | Smoke, worker crash/reconciliation, synthetic service logs and correlation implementation; full operational pause/restart, isolated backup/restore and leak review outstanding. |
| G14 | PARTIAL | Actual CI all configured checks passed, pinned lockfile and read-only permissions. Remaining dependency/secret/security review, rollback/backup smoke and independent release review pending. |
| G15 | DEFERRED | Real provider registration/execution and GCP/Vercel/Supabase deployment not authorized. |

## Disposition

RUNNABLE_CANDIDATE_CI_VERIFIED_REVIEW_PENDING. Previous shell package/network and CI-variable blockers resolved through standard Actions. Do not describe this as live-provider verified, fully release-certified, deployed, or externally exactly-once. Continue remaining acceptance coverage and review under the approved boundary. No further routine owner approval needed for already authorized local verification; no merge without required review and authorization.

## Extended acceptance continuation
Owner authorized completing remaining internally executable checks. Added actual negative HTTP/webhook/scope cases, simultaneous admission, duplicate and post-commit crash, contradictory provider completion/readback, requester revocation, post-ack crash, rate-limit reconciliation, stale lease fencing, expired session and log revision/expiry, production config fail-closed, isolated backup/restore with read-only reconciliation, keyboard focus/escape and 320px viewport, tracked credential-pattern scan, production dependency audit and isolated Compose build/smoke. These added tests are awaiting execution, not certified. Previous green run and raw benchmark remain unchanged. No live GitHub App or deployment; standard included runner only, no budget upgrade. Formal independent review remains mandatory.

### Security and delivery iteration
Extended run 50510353362 (35d0c1149a2676811fb8200ad0b13f33a3366c1f) passed compile, 13 Node + one React tests, and all three browser journeys, but failed dependency audit (11 high, 7 moderate advisories), new integration fence fixture SQL cast, next-match p95 161.249ms (target 150), and Compose simulator host-port conflict. Backup restore was not reached. All four findings corrected in candidate 6c0a6d7979d6639ebb0840c371b7533a5a210713. Patched dependency resolution 50511359610 passed frozen install, full types and production audit (no known vulnerabilities reported); React Router DOM 7.18.5, Zod 4.6.6. Genuine new lock SHA-256 24cd7c77f6cde42596f5ce41cf209268f31ec75ae6748e5d008f1caa0ab65eff. Full revalidation run 50511497392 started, final outcome not yet recorded. Original green run and later misses preserved separately; no equivalent-workload speedup or independent certification claimed.
