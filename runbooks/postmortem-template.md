# Postmortem: <short title>

- **Incident date:** YYYY-MM-DD
- **Severity:** SEV1 / SEV2 / SEV3
- **Owner:** <name/team>
- **Status:** draft / reviewed / closed

## Summary

One or two plain sentences: what broke, who noticed, what users saw.

## Impact

- Services affected:
- Users / traffic affected:
- Data loss or corruption: none / describe

## Timeline

All times UTC. Be honest about gaps — "detected by alert at 14:03, acked 14:11"
tells the next person where the delay was.

| Time | Event |
|---|---|
| HH:MM | <what happened / what we did> |
| HH:MM | <..> |

## Metrics

- **MTTD** (mean time to detect): <minutes> — from start of impact to first detection
- **MTTR** (mean time to resolve): <minutes> — from detection to mitigation in place
- Error budget burned: <% of monthly budget>

## Root cause

The actual mechanism, not "human error". If a person made a reasonable
decision with the information available, say so — the system failed them,
not the other way round.

## What went well

- <alert fired promptly, runbook was accurate, rollback was clean, ...>

## What went badly

- <detection gap, unclear ownership, missing dashboard, stale runbook, ...>

## Action items

| Action | Owner | Due | Status |
|---|---|---|---|
| <concrete fix> | <name> | <date> | open |

## Lessons

One paragraph max. If the same lesson appears in the last three
postmortems, it isn't a lesson — it's an unfixed bug. Link the action item.
