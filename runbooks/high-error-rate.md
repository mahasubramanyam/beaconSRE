# Runbook: High error rate (5xx spike)

**Alert:** `HighErrorRateBurnFast` / `HighErrorRateBurnSlow`
**Service:** payments-api · **Owner:** payments team · **Severity:** page (fast) / ticket (slow)

## Triage (first 10 minutes)

1. **Confirm it's real.** Open the RED dashboard
   (`Grafana → BeaconSRE → payments-api RED`). Check the error-ratio stat
   and the "Request rate by status" panel. A dip in total traffic with a
   spike in ratio usually means something upstream broke, not the app.
2. **When did it start?** Note the inflection time. Correlate with:
   - Deploy SHA on the alert labels (`deploy_sha`) — check the last deploy.
   - Recent config changes (feature flags, env vars, dependency bumps).
3. **Which errors?** Filter Loki:
   `{service="payments-api"} | json | level="error"`
   Group by error message — one dominant error is a bug, many scattered
   errors is usually infrastructure (DB, downstream, network).
4. **Check dependencies.** DB connections, downstream APIs, queue depth.
   A saturated DB shows up as latency first, errors second.

## Common causes

| Signal | Likely cause | First move |
|---|---|---|
| Errors started right at a deploy | Bad release | Roll back to previous SHA |
| Errors + p95 latency both up | DB / downstream saturation | Check node USE dashboard, DB metrics |
| Single error message dominates | Code path / bad input | Hotfix or feature-flag off |
| Errors only on one instance/pod | Bad node or stuck pod | Drain/restart that instance |

## Mitigate

- **Bad deploy:** roll back. `kubectl rollout undo` (or your platform's
  equivalent). Verify error ratio falls within ~2 minutes.
- **Downstream down:** enable the circuit breaker / fallback path if one
  exists; otherwise fail fast rather than retry-storming.
- **Saturation:** shed non-critical traffic (retries, background jobs)
  before touching the user-facing path.

## Verify recovery

- Error ratio back under 1% for 5 minutes.
- Burn rate (1h) trending down.
- No new alert firings for the same alertname.

## After

- File a postmortem from `postmortem-template.md`.
- If a deploy caused it, add a guardrail: canary analysis on 5xx ratio,
  or a slow-burn ticket that would have caught it earlier.
