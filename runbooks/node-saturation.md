# Runbook: Node saturation (CPU / memory / disk)

**Alerts:** `NodeCpuSaturation`, `NodeMemoryPressure`, `DiskFillingUp`
**Owner:** platform-sre · **Severity:** ticket (CPU) / page (memory, disk)

Saturation = a resource is used up. The fix depends on *which* resource
and *who* is consuming it — don't just add hardware until you know.

## Triage

1. **Which resource, on which node?** The alert labels carry `instance`.
   Open `Grafana → BeaconSRE → Node USE` for that node.
2. **Who is the consumer?**
   - CPU: `top` / `pidstat 1`, or `kubectl top pods` in k8s.
   - Memory: `free -h`, then process RSS sorted descending.
   - Disk: `df -h`, then `du -sh /* | sort -h` / `docker system df`.
3. **Is it a leak or a spike?** A step-up that's still rising after 15
   minutes is usually a leak or a runaway loop. A brief spike that
   settles is usually a batch job — check cron / workload schedules.

## CPU saturation

- Identify the top process. If it's a known batch job competing with
  production traffic, reschedule or nice it (`renice`).
- If it's a service spinning (100% CPU, no progress), capture a stack
  / pprof before restarting — you'll want it for the postmortem.
- Mitigation: scale horizontally or restart the offender. Long-term:
  CPU limits/requests so one tenant can't starve the node.

## Memory pressure

- Below 10% available is page-worthy: the OOM killer picks victims
  arbitrarily and rarely picks the one you want.
- Look for a process whose RSS grows monotonically (leak) vs. a cache
  that legitimately uses free memory (check `MemAvailable`, not `used`).
- Mitigation: restart the leaking process, then file a bug with the
  RSS graph attached. Don't just raise limits — that postpones the crash.

## Disk filling up

Usual suspects, in order:

1. Application logs without rotation — check `logrotate` / Vector buffering.
2. Docker images and build cache — `docker system prune` (careful: this
   removes stopped containers and dangling images; confirm first).
3. Core dumps and temp files — `/var/tmp`, `/cores`.
4. Database / WAL growth — if the DB is on this host, check replication lag
   before deleting anything.

Expand the volume only after cleaning up; a bigger disk with the same
leak just fills up later.

## Verify recovery

- Resource back under threshold for 10+ minutes.
- Nagios check for the same resource returns OK again.
- No child service alerts firing (inhibition should have silenced them
  while the node alert was active).

## After

- Postmortem if this paged anyone (see `postmortem-template.md`).
- Add or tune an alert if the first signal was a page instead of a ticket.
