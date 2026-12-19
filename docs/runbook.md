# Local operations and recovery

## Start, inspect and stop

Follow [local startup](../README.md#run-locally). `/health/live` checks process availability; `/health/ready` checks database/schema readiness. Connection shows scoped provider freshness, sync coverage and oldest due work. Worker heartbeat logs report pending/dead/unknown counts and lag. Check by IDs and outcomes, not raw webhook/log bodies or secrets.

```bash
docker compose ps
docker compose logs --tail=100 worker
docker compose logs --tail=100 api
docker compose down
```

## Incident handling

| Condition | Action |
| --- | --- |
| Webhook DB outage | Receipt must fail rather than acknowledge lost data. Restore DB/API; process retained inbox and reconcile bounded provider history. |
| Worker interrupted | Restart worker; expired leases are reclaimed with a new fence. Never clear a committed dispatch marker. |
| Rerun outcome unknown | Read-only reconciliation; after automatic budget exhausted use operator read-only recheck, never a forced resend. |
| Provider rate limit | Honor Retry-After, mark stale if needed, disable new mutations until fresh. |
| Access revoked | Deny scoped data/actions, invalidate provider token/cache and revalidate before any restored access. |
| Log unavailable/expired | Show exact retained state; no fabricated output. Use provider link if appropriately authorized. |

## Backup and restore

Before a migration/rollback disable new dispatch and stop affected workers. Preserve durable recovery markers and feed state. Restore into an isolated DB first, with recovery writes disabled, and verify read-only reconciliation. The [integration test](../tests/integration/relayops.test.ts) performs pg_dump/pg_restore with a disposable PostgreSQL container, retaining a blocked_unknown marker and confirming no additional POST. Do not upload backups or real log content.

If a restore point predates a potentially sent request, disable reruns for the affected scope until provider evidence and authorized reconciliation are complete. Do not recreate eligibility from a missing marker. A compatible application rollback is not permission to lose a dispatch guard. Production backup schedule, TLS, egress controls and cloud rollout remain deployment decisions, not completed work.

For local synthetic fixtures only, `docker compose down -v` removes the project's DB volume; repeat setup with the same generated .env. Never use this as an incident recovery method for real records.
