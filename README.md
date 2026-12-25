# BeaconSRE

A unified observability & incident-response lab: modern metrics/traces/logs
(Prometheus, OpenTelemetry, Tempo, Loki, Vector) sitting next to classic
host/service liveness (Nagios NRPE), Grafana RED/USE dashboards, SLO
burn-rate alerting with noise suppression, and a dark-mode Operations
Console that ties it all together for demos and triage.

## What it solves

In a real estate of mixed-era services (containers + VMs + external
dependencies) you end up with three problems:

1. **Fragmented signals.** Metrics in one place, logs in another, traces
   in a third — correlating a 5xx spike across all three is slow.
2. **Noisy alerting.** Raw threshold alerts page people for symptoms of
   symptoms. One dead node should not generate forty pages.
3. **No shared picture.** Who owns this? Which deploy? Which runbook?

BeaconSRE addresses each directly: a single collector pipeline tags every
signal with service, deploy SHA, and owner; Alertmanager does grouping
and inhibition so people page on symptoms and get tickets for causes;
every alert carries a runbook link, and the frontend console shows
health, alerts, and runbooks in one screen.

## Architecture

```
                        +-----------------------------+
  apps / hosts ------>  | OTel Collector              |
  (OTLP :4317/:4318)    |  hostmetrics + self-scrape  |
          |             +--+--------+--------+--------+
          |                |        |        |
          |   remote_write |        | OTLP   | Loki push
          v                v        v        v
     +-----------+   +-----------+  +-----+  +--------+
     | Prometheus|   |   Tempo   |  | Loki|  | Vector | <-- docker/syslog
     | scrape +  |   +-----+-----+  +--+--+  +---+----+
     |  rules    |         |          |         |
     +-----+-----+         +----+-----+---------+
           |                    |
           | firing alerts      | all signals
           v                    v
     +-----------+        +-----------+
     |Alertmgr   |        |  Grafana  |  RED / USE dashboards
     |group+inhibt        | (linked logs & traces)
     +-----------+        +-----------+

  Nagios (active + NRPE) -- CPU/disk/load/TCP/TLS --> same hosts
  Frontend console ----> /api/prometheus, /api/alertmanager (nginx proxy)
```

Signal flow, briefly:

- **Metrics:** Prometheus scrapes node-exporter, the collector's
  self-metrics, the demo app, and blackbox probes; the collector also
  remote-writes OTLP metrics so instrumented apps don't need a scrape.
- **Traces:** apps send OTLP to the collector, which forwards to Tempo
  (health-check spans filtered out before they cost ingestion).
- **Logs:** Vector parses container/syslog output into structured JSON
  and ships to Loki; the collector's own OTLP logs land in Loki too.
- **Liveness:** Nagios active checks + NRPE passive checks cover the
  things metrics miss (daemon present? port open? cert expiring?).
- **Alerting:** Prometheus evaluates SLO burn-rate and saturation rules;
  Alertmanager groups by service/severity and inhibits child alerts
  when the node itself is down.

## Repository layout

```
beaconSRE/
├── app/                       demo payments-api (python stdlib, /metrics + /fail-mode)
├── collectors/
│   ├── otel-collector.yaml    OTLP in → Prometheus RW / Tempo / Loki out
│   └── vector.toml            docker + syslog → parsed JSON → Loki
├── prometheus/
│   ├── prometheus.yml         scrape configs + rule files
│   ├── blackbox.yml           http_2xx / https_tls probe modules
│   ├── rules/alerts.yml       SLO burn-rate, saturation, liveness rules
│   └── alertmanager.yml       severity routing, grouping, inhibition
├── nagios/
│   ├── commands.cfg           active + NRPE command definitions
│   └── hosts-services.cfg     host/service checks, flap detection on
├── grafana/
│   ├── provisioning/          datasource + dashboard providers (auto-loaded)
│   └── dashboards/            RED (payments-api) and USE (node) JSON
├── runbooks/
│   ├── high-error-rate.md     5xx triage
│   ├── node-saturation.md     CPU / memory / disk remediation
│   └── postmortem-template.md blameless RCA (MTTD / MTTR)
├── frontend/                  dark-mode Ops Console
│   ├── index.html / styles.css / app.js
│   └── nginx.conf             static host + /api/* live-data proxy
├── tempo/tempo.yaml           trace storage config
├── docker-compose.yml         the whole lab, one command
└── README.md                  you are here
```

## Prerequisites

- Docker Engine + Compose v2 (`docker --version`, `docker compose version`)
- ~2 GB RAM free for the full lab (the core stack is small; Tempo/Loki
  are the hungry ones)
- Ports free: 3000, 9090, 9093, 3100, 3200, 4317, 4318, 8080, 8082, 9100

Nothing else. The demo app is pure Python stdlib; the frontend is
vanilla HTML/CSS/JS. No Node toolchain required.

## Local setup

```bash
git clone https://github.com/mahasubramanyam/beaconSRE.git
cd beaconSRE
docker compose up -d
docker compose ps        # everything should be Up / healthy
```

That's it — Grafana datasources and both dashboards are provisioned from
`grafana/provisioning/`, Prometheus loads its rules from
`prometheus/rules/`, and Nagios mounts the configs in `nagios/`.

Optional load generator (makes the RED dashboard move for real):

```bash
docker compose --profile full up -d
```

Stop everything with `docker compose down` (add `-v` to wipe Grafana's
data volume too).

### Just the frontend (no Docker)

The console works standalone — useful for a quick look:

```bash
# from the repo root, any static server works, e.g.:
python -m http.server 8000 --directory frontend
# or simply open frontend/index.html in a browser
```

In this mode it runs on **simulated data** (badge in the top bar) and the
*Simulate incident* button walks a bad-deploy scenario locally. Under
`docker compose`, the console is served by nginx, which proxies
`/api/prometheus` and `/api/alertmanager` to the real stack — the badge
flips to **Live stack connected** and real firing alerts appear in the
feed alongside the simulated scenario.

## Access

| UI | URL | Notes |
|---|---|---|
| **BeaconSRE Console** | http://localhost:8080 | start here — health, alerts, runbooks, timeline |
| Grafana | http://localhost:3000 | admin / `admin` (or `$GRAFANA_PASSWORD`) · folder **BeaconSRE** |
| Prometheus | http://localhost:9090 | Status → Targets / Rules shows what's firing |
| Alertmanager | http://localhost:9093 | silences, grouping, inhibition in effect |
| Nagios | http://localhost:8082/nagios | nagiosadmin / `$NAGIOS_PASSWORD` (default `nagios`) |
| Demo app | http://localhost:8081/pay | payments-api stand-in, metrics at `/metrics` |
| Tempo / Loki APIs | http://localhost:3200 · http://localhost:3100 | trace/log backends behind Grafana |

## Simulate an incident

Two ways, same story: a bad deploy causes a 5xx spike, the burn-rate
rule pages, and the runbook tells you what to do.

### Option A — frontend demo (30 seconds, no stack needed)

1. Open the console (http://localhost:8080, or the standalone server).
2. Click **Simulate incident**. The payments-api card goes red, a
   `HighErrorRateBurnFast` **page** and a `NodeCpuSaturation` **ticket**
   appear in the alert feed, Nagios flips to CRITICAL, and the timeline
   narrates each beat.
3. Click the page alert → the runbook drawer opens with the triage
   steps, the deploy SHA (`a1b2c3d`), and links out to Grafana.
4. Use the severity chips / search to filter, **Acknowledge** from the
   drawer, then **Resolve incident** to watch everything settle. The
   pre-existing TLS-expiry ticket stays — realistic; certs don't care
   about your deploy schedule.

### Option B — real stack (end to end)

```bash
# 1. Start generating traffic (if not already running)
docker compose --profile full up -d

# 2. Flip the demo app into fail mode (~60% 5xx, slow responses)
curl -X POST http://localhost:8081/fail-mode -d '{"enabled": true}'

# 3. Watch it propagate
#    - Prometheus: http://localhost:9090/alerts  → HighErrorRateBurnFast
#    - Alertmanager: http://localhost:9093       → grouped under payments-api
#    - Grafana RED dashboard                     → error ratio + p95 climb
#    - Console: http://localhost:8080            → badge turns "Live", alert appears

# 4. Follow the runbook (runbooks/high-error-rate.md), then recover:
curl -X POST http://localhost:8081/fail-mode -d '{"enabled": false}'
```

To see **inhibition** in action: stop a node target
(`docker compose stop node-exporter`) — `InstanceDown` fires on the
node job and Alertmanager silences the payments-api alerts for that
instance, so you get one page instead of a storm. Check
`prometheus/alertmanager.yml` for the rule.

To see **grouping**: fail-mode on the app fires both the fast and slow
burn alerts; they group by `alertname/service` into a single
notification (and the fast burn inhibits the slow one).

## Alert → runbook mapping

Every alerting rule carries `owner`, `service`, and a `runbook` label:

| Alert | Severity | Runbook |
|---|---|---|
| HighErrorRateBurnFast / BurnSlow | page / ticket | `runbooks/high-error-rate.md` |
| NodeCpuSaturation, NodeMemoryPressure, DiskFillingUp | ticket / page | `runbooks/node-saturation.md` |
| TlsCertExpiringSoon | ticket | node-saturation runbook (TLS section) in the console drawer |
| InstanceDown, TargetMissing | page | node-saturation runbook |

## Troubleshooting

- **Console says "Simulated demo data" but the stack is up.**
  You're on the standalone server, not the compose nginx. Open
  http://localhost:8080 instead. If the badge still won't flip, check
  `docker compose logs frontend prometheus alertmanager`.
- **Grafana dashboards missing.** Check
  `docker compose logs grafana` for provisioning errors; dashboards
  live under the *BeaconSRE* folder and auto-refresh within ~10s of a
  file change (the provider watches the mounted directory).
- **No metrics for payments-api.** The app exposes `/metrics` and
  Prometheus scrapes it directly *and* receives OTel remote-write —
  check Prometheus → Status → Targets. If `app` is down,
  `docker compose logs app` usually says why (it's one file:
  `app/main.py`).
- **Nagios checks UNKNOWN.** The NRPE-based checks need the NRPE agent
  on the target host; the demo definitions point at lab IPs. Active
  checks (HTTP/TCP/ping) work as-is against reachable hosts. See
  `nagios/hosts-services.cfg` notes.
- **Port already in use.** `8080` is the console, `8082` Nagios,
  `8081` the demo app (loopback only). Remap in `docker-compose.yml`
  if your machine disagrees.
- **Vector can't read Docker logs** on some platforms (rootless
  Docker, Docker Desktop on Windows). The socket/log volume mounts in
  `docker-compose.yml` are the first place to look; the collector's
  OTLP log pipeline still lands in Loki either way.

## Next steps (realistic)

- **Wire real notifications.** The Alertmanager receivers
  (`pagerduty-sre`, `slack-payments` in `prometheus/alertmanager.yml`)
  are stubs — point them at a real webhook/PagerDuty integration and
  keep the grouping/inhibition rules exactly as-is.
- **Record burn-rate rules.** The `job:error_budget_burn_rate:*`
  series are assumed precomputed recording rules; add them to
  `prometheus/rules/` if your Prometheus doesn't already produce them
  (the 5xx-ratio fallback in `HighErrorRateBurnFast` covers the demo).
- **Real tracing + exemplars.** Instrument a service with OTLP tracing
  and Grafana will link error panels straight to Tempo traces
  (datasources are pre-wired in `grafana/provisioning/`).
- **Centralise the Nagios side.** Only two lab hosts are defined;
  generate `hosts-services.cfg` from your CMDB/Ansible inventory
  rather than hand-editing it.
- **SLOs beyond availability.** Add latency/throughput recording
  rules and multi-window burn alerts per service owner.
- **Frontend → product.** The console already consumes the live
  Prometheus/Alertmanager APIs through a proxy; swapping the demo
  engine for an API-backed incident store (ack state, postmortems) is
  the natural graduation path.

## Design notes

- **Page on symptoms, ticket on causes.** Burn-rate (user-facing) =
  page; CPU/memory/disk (causes) = ticket, except where the cause
  becomes user-facing imminently (memory <10%, disk <10%).
- **Inhibition is alert hygiene, not cleverness.** One dead node =
  one page. Everything downstream of it is noise until the node is back.
- **Same thresholds, two systems.** Nagios warn/crit values mirror the
  Prometheus rules (CPU 80/95, TLS 14d/7d) so the console, Grafana,
  and Nagios mostly agree — when they don't, whichever has fresher
  data wins, and the runbooks say so.
- **Keep the demo honest.** Simulated data is labelled in the UI; the
  frontend falls back to it only when the live proxy is unreachable.
