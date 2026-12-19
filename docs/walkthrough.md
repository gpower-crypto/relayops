# Product walkthrough

All screenshots are actual browser captures from [capture run 50513027997](https://github.com/gpower-crypto/relayops/actions/runs/50513027997), with the same application source as the final passing verification run. The capture uses synthetic fixture data. Start the local stack using the README.

## 1. Locate the failed workflow

Sign in as `operator` using the generated `DEMO_OPERATOR_PASSWORD`. Select **example/acme-web**. The Runs page defaults to failed runs; choose **CI #1842**.

![Run discovery](screenshots/01-workflow-runs.png)

## 2. Diagnose the failed attempt

Select attempt 1 and **Unit tests**. Wait for the completed-job log to be acquired through the worker and simulator. Search for `ETIMEDOUT`. The server searches the entire retained log and returns line 73,421; the virtual list navigates to that line. Try Go to line, Expand line and the accessible paged view. The truncation notice refers to a capped long line, not a missing 100,000-line history.

![Investigation and log search](screenshots/02-log-investigation.png)

## 3. Request and observe recovery

Click **Rerun failed jobs**, read the confirmation, enter a reason (for example, "Transient registry failure in local fixture") and confirm. The request is recorded before external dispatch. Wait for the observed provider attempt to finish. Choose **View latest attempt** to see attempt 2; attempt 1 remains available. Inspect Recoveries for the persisted audit. Acknowledgement and provider observation are separate fields.

[![Resolved recovery, complete page](screenshots/03-recovery.png)](screenshots/03-recovery.png)

## 4. Demonstrate the uncertain outcome

Use a fresh fixture or a different failed run, **API checks #1839** (run 81039). For this local simulator only, configure a lost acknowledgement before making the request:

```bash
set -a; . ./.env; set +a
curl -fsS -X POST "$SIMULATOR_URL/__control" \
  -H "x-simulator-control: $SIMULATOR_CONTROL_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"repoId":"501","fault":"timeout_after_effect"}'
```

Request recovery for the latest failed attempt. The simulator applies the effect but drops the response. RelayOps may show uncertainty briefly, then observes a newer attempt without another POST. The final panel has no provider acknowledgement but may show a successful observed attempt. To demonstrate a persistently unknown outcome instead, use a fresh failed run with fault `timeout_no_effect`; after bounded read-back checks it stays blocked and offers read-only recheck. Never force a second mutation.

Restore the simulator fault to normal after this exercise using the same local control endpoint with `{"repoId":"501","fault":"normal"}`. Do not use a real provider URL or share the generated control secret.

## 5. Verify access and reconnect

Sign out and sign in as viewer: the same repository can be investigated, but rerun is disabled. Direct access to another installation's run list returns 404. Disconnect/reconnect browser network via developer tools; stale controls are disabled and the stream replays or resets to a fresh snapshot. The automated [browser tests](../tests/e2e/investigation.spec.ts) repeat normal, lost-ack and viewer scenarios.

## Screenshot provenance

| Capture | SHA-256 |
| --- | --- |
| 01-workflow-runs.png | b622f9fd8f3b787411eb6b60ac610ce405c0f9c439f32f86e94cc90bf4a14a42 |
| 02-log-investigation.png | c0fd437eef95ca5f4cbbee699d9a661c2d97b3e80b288977e17deda9312e424e |
| 03-recovery.png | ce91973e01d22e15947e3f90a0abe878cae2f182aa261f384ccdf6cdd026df4a |

The capture-only branch and temporary script are not part of the consolidated product.
