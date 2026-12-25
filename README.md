<div align="center">

# 🔭 BeaconSRE

**Unified Observability & Incident Response**

[![Live Console](https://img.shields.io/badge/🌐_Live_Console-beaconsre--console.vercel.app-34d399?style=for-the-badge)](https://beaconsre-console.vercel.app)
[![Stack](https://img.shields.io/badge/Prometheus%20·%20Grafana%20·%20Tempo%20·%20Loki-2b3440?style=for-the-badge)](#-run-the-lab)
[![License](https://img.shields.io/badge/license-MIT-blue?style=for-the-badge)](#)

| | |
|---|---|
| **▶ Try it** | [beaconsre-console.vercel.app](https://beaconsre-console.vercel.app) — no install, click **Simulate incident** |
| **🐳 Full lab** | `docker compose up -d` → console + Grafana + Prometheus + Nagios |
| **🎯 Demo flow** | Bad deploy → 5xx spike → page alert → runbook → resolve |

</div>

## 🗺️ How it fits

```
 apps/hosts ──OTLP──▶ OTel Collector ──┬─▶ Prometheus ──▶ Alertmanager (group + inhibit)
 docker/syslog ──▶ Vector ──▶ Loki     ├─▶ Tempo
 Nagios NRPE ──────▶ classic checks ───┴─▶ Grafana (RED / USE, linked logs+traces)
 Console ──/api──▶ Prometheus · Alertmanager
```

## 🧩 Stack

| Layer | Tools |
|---|---|
| 📈 Metrics | Prometheus · node-exporter · blackbox |
| 🧵 Traces | OpenTelemetry Collector → Tempo |
| 📜 Logs | Vector → Loki |
| 🩺 Liveness | Nagios (active + NRPE) |
| 🚨 Alerting | SLO burn-rate · saturation · Alertmanager inhibition |
| 🖥️ Console | dark-mode Ops Console (`frontend/`) |

## 👀 See it work

| Step | Do this | Watch |
|---|---|---|
| 1️⃣ | Open the [live console](https://beaconsre-console.vercel.app) | health strip + services |
| 2️⃣ | **Simulate incident** | 🔴 page alert · Nagios CRITICAL · timeline narrates |
| 3️⃣ | Click the alert | runbook drawer (triage steps + deploy SHA) |
| 4️⃣ | Filter / search / ack | severity chips · acknowledged stays visible |
| 5️⃣ | **Resolve incident** | everything settles (TLS ticket stays — realistic) |

<details>
<summary><b>🔥 Real-stack version — fire the actual Prometheus alert</b></summary>

```bash
docker compose --profile full up -d
curl -X POST http://localhost:8081/fail-mode -d '{"enabled": true}'   # ~60% 5xx
# → Prometheus :9090/alerts · Alertmanager :9093 · Grafana RED · console badge → "Live"
curl -X POST http://localhost:8081/fail-mode -d '{"enabled": false}'  # recover
```

**Inhibition check:** `docker compose stop node-exporter` → node-down page silences child app alerts.

</details>

## 🚀 Run the lab

<details open>
<summary><b>🐳 Docker (full stack)</b></summary>

```bash
git clone https://github.com/mahasubramanyam/beaconSRE.git && cd beaconSRE
docker compose up -d            # add --profile full for load gen
```

| UI | URL | Login |
|---|---|---|
| 🖥️ Console | http://localhost:8080 | — |
| 📊 Grafana | http://localhost:3000 | admin / admin |
| 📈 Prometheus | http://localhost:9090 | — |
| 🚨 Alertmanager | http://localhost:9093 | — |
| 🩺 Nagios | http://localhost:8082/nagios | nagiosadmin / nagios |
| 💳 Demo app | http://localhost:8081 | `/pay`, `/metrics`, `/fail-mode` |

</details>

<details>
<summary><b>⚡ Frontend only (no Docker)</b></summary>

```bash
python -m http.server 8000 --directory frontend
# → simulated data, labelled in the UI; simulation button still works
```

</details>

## 📂 Layout

```
app/            demo payments-api (/fail-mode fires real 5xx)
collectors/     otel-collector.yaml · vector.toml
prometheus/     scrape · rules/ (burn-rate+ saturation) · alertmanager.yml
nagios/         NRPE commands · host/service checks (flap detection on)
grafana/        provisioned RED + USE dashboards
runbooks/       high-error-rate · node-saturation · postmortem template
frontend/       console (index.html · styles.css · app.js · nginx proxy)
tempo/          trace storage config
```

## 🚨 Alerts → runbooks

| Alert | Sev | Runbook |
|---|---|---|
| `HighErrorRateBurnFast/Slow` | 🔴 page / 🟡 ticket | `runbooks/high-error-rate.md` |
| `NodeCpuSaturation` · `MemoryPressure` · `DiskFillingUp` | 🟡 / 🔴 | `runbooks/node-saturation.md` |
| `TlsCertExpiringSoon` | 🟡 | drawer runbook in console |
| `InstanceDown` / `TargetMissing` | 🔴 | node-saturation |

## 🧭 Design rules

- **Page on symptoms, ticket on causes** — burn-rate pages; CPU/disk/memory ticket.
- **One dead node = one page** — inhibition silences everything downstream.
- **Same thresholds everywhere** — Nagios warn/crit ≈ Prometheus rules (CPU 80/95 · TLS 14d/7d).
- **Honest data** — simulated mode is labelled; live mode shows real alerts via the proxy.

<details>
<summary><b>🔧 Troubleshooting</b></summary>

| Symptom | Fix |
|---|---|
| Console stuck on “Simulated” | You're on the standalone server — use http://localhost:8080 (compose/nginx proxy) |
| Grafana dashboards missing | `docker compose logs grafana` — they live in the **BeaconSRE** folder, refresh ~10s |
| No app metrics | Prometheus → Status → Targets; `docker compose logs app` |
| Nagios UNKNOWN | NRPE agent needed on target host; active HTTP/TCP/ping checks work as-is |
| Port busy | console 8080 · app 8081 · Nagios 8082 — remap in `docker-compose.yml` |

</details>

<details>
<summary><b>➡️ Next steps</b></summary>

- Real PagerDuty/Slack receivers (stubs in `alertmanager.yml`)
- Recording rules for `job:error_budget_burn_rate:*` series
- OTLP tracing in a real service → exemplar links panel→trace
- Generate Nagios hosts from inventory instead of hand-editing
- Console API backend (persist acks, postmortems)

</details>

<div align="center">

**[▶ Live console](https://beaconsre-console.vercel.app)** · Prometheus · Grafana · Tempo · Loki · Vector · Nagios · OTel

</div>
