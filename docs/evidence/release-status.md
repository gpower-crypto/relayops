# Verified release evidence

**Final application verification: PASS** — [run 50511497392](https://github.com/gpower-crypto/relayops/actions/runs/50511497392), job 155856582047, source SHA `6c0a6d7979d6639ebb0840c371b7533a5a210713`, 2026-12-19. Full job completed successfully, including its required-outcomes check. The handoff retains identical application/test/lockfile blobs; documentation and screenshot assets are consolidated separately.

## Executed results

| Check | Actual outcome |
| --- | --- |
| Lockfile | SHA-256 24cd7c77f6cde42596f5ce41cf209268f31ec75ae6748e5d008f1caa0ab65eff; frozen install, no diff |
| Static checks | ESLint, TypeScript and Vite production build passed |
| Unit/component | 13 Node tests, 1 React component test passed |
| PostgreSQL | Fresh migrations, repeat migrations, seed and expanded actual HTTP/worker integration passed |
| Recovery invocation ledger | normalPosts=1; lostAckPosts=1; beforeSendCrashPosts=0; postAckCrashPosts=1; revokedPreflightPosts=0; rateLimitedPosts=1 |
| Safety checks | staleFenceRejected=true; sessionExpiry=true; providerRevocation=true; logExpiry=true |
| Backup/restore | passed; restoredGuard=blocked_unknown; reconciliation=read_only; beforeSendPosts=0 |
| Browser | three Playwright journeys passed, including normal/reconnect, lost ack, viewer isolation; keyboard/focus/320px and tested axe serious/critical check |
| Performance | one benchmark passed all 7 original thresholds |
| Security | tracked credential-pattern check passed; pnpm production audit exit 0, 125 dependencies, zero reported advisories |
| Delivery | isolated Compose build and smoke passed; smoke providerWrites=0 |

## Final performance

See [perf-final.json](perf-final.json) for raw samples, environment, fixture checksum, retained revision, medians, p95, baseline and workload. Ubuntu 24.04, Node 22.16.0, Chromium 136.0.7103.25, two logical cores, ~8.3 GB RAM. 500 runs and 100,000 lines (12,055,763 raw bytes). Initial 2,944 hydration jobs drained in 81.17 s with worker active. List 19.680ms p95; first 200 lines 12.723ms; search 443.686ms; first usable log 695.039ms; next match 102.886ms; scroll 16.8ms; max 39 mounted lines. Isolated nonvirtual baseline mounted 100,000 lines and took 1789.3ms for mount/paint, not an equivalent end-to-end comparison. Previous [startup-load](perf-startup-load.json) and [intermittent next-match miss](perf-extended-before-security-fix.json) preserved. No unmeasured production claim.

## Operational and security evidence

Production dependency audit [raw summary](dependency-audit-final.json); [previous findings](dependency-audit-before-fix.json) retained (React Router and Zod subsequently patched). See [operational log review](operational-log-review.md) for inspected earlier run; not a general secret scan. Final artifact 17319228472, SHA-256 b2fdd8b9cb73912c6aed8b377fcb7dee2cb75172ec1bbb8eafa475d0d7aadaba, expires after three days. Durable selected evidence is committed here rather than relying on expiring reports. Actual screenshots captured in [run 50513027997](https://github.com/gpower-crypto/relayops/actions/runs/50513027997) from same application code; see [walkthrough](../walkthrough.md).

## Release boundaries

Automated core and extended configured checks passed. Remaining nonblocking portfolio limitations: independent review and authorized merge; complete manual accessibility/200% zoom and deeper profiler/SQL plan documentation not certified; no live App registration, external GitHub mutation, actual hosted deployment, or external exactly-once guarantee. No additional infrastructure spending authorized. [Acceptance disposition](../acceptance.md) distinguishes verified coverage from unexecuted combinations. [Public visibility review](public-visibility.md) describes historical private metadata; do not expose the repository yet.
