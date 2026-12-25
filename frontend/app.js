/* BeaconSRE Ops Console
 *
 * Two data modes:
 *  - Live: when served through docker-compose, nginx proxies
 *    /api/prometheus and /api/alertmanager to the real stack and this
 *    console shows actual `up` targets and firing alerts.
 *  - Simulated (default): a self-contained demo engine so the console
 *    works standalone (just open index.html). "Simulate incident"
 *    walks a bad-deploy scenario through the same UI a real page uses.
 *
 * The demo app (app/) can generate real 5xx load to fire the real
 * HighErrorRateBurnFast alert — see README "Simulate an incident".
 */
'use strict';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */
const $ = (s) => document.querySelector(s);
const now = () => Date.now();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const jitter = (base, spread) => base + (Math.random() - 0.5) * 2 * spread;
const pad = (n) => String(n).padStart(2, '0');

function fmtClock(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function ago(ts) {
  const s = Math.max(0, Math.floor((now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ------------------------------------------------------------------ */
/* runbooks (mirrors the markdown in ../runbooks, rendered in-drawer) */
/* ------------------------------------------------------------------ */
const RUNBOOKS = {
  'high-error-rate': `# High error rate (5xx spike)

## Triage (first 10 minutes)

1. **Confirm it is real.** Open Grafana -> BeaconSRE -> payments-api RED. A traffic dip with a ratio spike usually means something upstream broke, not the app.
2. **When did it start?** Note the inflection time and line it up with the deploy SHA on the alert and any config changes.
3. **Which errors?** In Loki: \`{service="payments-api"} | json | level="error"\`. One dominant message = bug; many scattered = infrastructure.
4. **Check dependencies.** DB connections, downstream APIs, queue depth. Saturation shows up as latency first, errors second.

## Common causes

| Signal | Likely cause | First move |
| --- | --- | --- |
| Errors at deploy time | Bad release | Roll back to previous SHA |
| Errors + p95 latency up | DB / downstream saturation | Check Node USE dashboard |
| One error dominates | Code path / bad input | Hotfix or feature-flag off |
| One instance only | Stuck pod / bad node | Drain and restart it |

## Mitigate

- **Bad deploy:** roll back and verify the error ratio falls within ~2 minutes.
- **Downstream down:** use the fallback path if one exists; fail fast rather than retry-storming.
- **Saturation:** shed retries and background jobs before touching the user path.

## Verify recovery

- Error ratio under 1% for 5 minutes, burn rate trending down, no new firings.

## After

File a postmortem from the template in \`runbooks/postmortem-template.md\`.`,

  'node-saturation': `# Node saturation (CPU / memory / disk)

**Alerts:** NodeCpuSaturation, NodeMemoryPressure, DiskFillingUp
**Owner:** platform-sre

Saturation means a resource is used up. Find *which* resource and *who* is consuming it before adding hardware.

## Triage

1. Which resource, on which node? The alert labels carry \`instance\`. Open Grafana -> BeaconSRE -> Node USE.
2. Who is the consumer? \`top\` / \`pidstat 1\` for CPU, RSS sorted descending for memory, \`df -h\` then \`du\` for disk.
3. Leak or spike? Still rising after 15 minutes usually means a leak or runaway loop; a brief spike that settles is often a batch job.

## CPU saturation

- Known batch job competing with traffic: reschedule it or \`renice\` it.
- Service spinning at 100% CPU: capture a stack/pprof *before* restarting — you will want it for the postmortem.
- Last resort: scale out or restart the offender, then add CPU limits so one tenant cannot starve the node.

## Memory pressure

- Under 10% available is page-worthy: the OOM killer picks victims arbitrarily.
- Monotonically growing RSS = leak. Restart it, attach the RSS graph to a bug. Raising limits only postpones the crash.

## Disk filling up

Usual suspects, in order: unrotated app logs, Docker images/build cache (\`docker system df\` first), core dumps in \`/var/tmp\`, DB/WAL growth. Clean up first, expand second.

## Verify recovery

Resource back under threshold for 10+ minutes and the matching Nagios check is OK again.`,

  'tls-expiry': `# TLS certificate expiring soon

**Alert:** TlsCertExpiringSoon (also watched by the Nagios TLS check)

## Triage

1. Confirm the expiry date and hostname on the certificate:
   \`openssl s_client -connect HOST:443 -servername HOST </dev/null 2>/dev/null | openssl x509 -noout -dates\`
2. Identify who owns renewal (usually cert-manager / ACME, sometimes a manual vendor cert).

## Fix

- ACME: check the cert-manager logs for the \`CertificateRequest\` status — clock skew and DNS-01 failures are the usual blockers.
- Manual: renew with the CA, deploy the new chain, reload/restart the serving process, then re-probe.

## Verify

- \`probe_ssl_earliest_cert_expiry\` back above 14 days in Prometheus.
- Nagios "TLS Certificate Expiry" returns OK.`
};

/* Tiny markdown renderer for the runbook drawer (headings, lists,
   tables, inline code/bold). Runbook source is ours, but escape first. */
function renderMarkdown(src) {
  const inline = (t) => escapeHtml(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  const out = [];
  const lines = src.split('\n');
  let inList = null, inTable = null;
  const close = () => {
    if (inList) { out.push(`</${inList}>`); inList = null; }
    if (inTable) { out.push('</tbody></table>'); inTable = null; }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('|')) {
      if (!inTable) {
        if (inList) { out.push(`</${inList}>`); inList = null; }
        out.push('<table><tbody>'); inTable = true;
      }
      if (/^\|[\s:|-]+\|$/.test(line)) continue;
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      const tag = out[out.length - 1].includes('<table>') && !out.some((l) => l.includes('<tr>')) ? 'th' : 'td';
      out.push(`<tr>${cells.map((c) => `<${tag}>${inline(c)}</${tag}>`).join('')}</tr>`);
      continue;
    }
    close();
    if (!line) continue;
    if (line.startsWith('## ')) out.push(`<h4>${inline(line.slice(3))}</h4>`);
    else if (line.startsWith('# ')) out.push(`<h4>${inline(line.slice(2))}</h4>`);
    else if (line.startsWith('- ')) {
      if (inList !== 'ul') { if (inList) out.push('</ol>'); out.push('<ul>'); inList = 'ul'; }
      out.push(`<li>${inline(line.slice(2))}</li>`);
    } else if (/^\d+\.\s/.test(line)) {
      if (inList !== 'ol') { if (inList) out.push('</ul>'); out.push('<ol>'); inList = 'ol'; }
      out.push(`<li>${inline(line.replace(/^\d+\.\s/, ''))}</li>`);
    } else out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return out.join('\n');
}

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */
const state = {
  live: false,
  incident: false,           // simulated bad-deploy scenario on/off
  filter: 'all',
  search: '',
  selectedService: 'payments-api',
  drawerAlertId: null,
  alerts: [],
  timeline: [],
  services: {},
  nagios: [],
  history: {},               // serviceId -> { a: [], b: [] } chart series
};

const RUNBOOK_URL = (name) =>
  `https://github.com/mahasubramanyam/beaconSRE/blob/main/runbooks/${name}.md`;
const GRAFANA = 'http://localhost:3000';

function seedServices() {
  state.services = {
    'payments-api': {
      id: 'payments-api', name: 'payments-api', kind: 'app · RED',
      owner: 'payments team', deploySha: 'a1b2c3d',
      status: 'ok', err: 0.12, latMs: 84, rps: 142, cpu: 24,
      aLabel: 'Error ratio %', bLabel: 'p95 latency (×100ms)',
    },
    'node-prod-01': {
      id: 'node-prod-01', name: 'node-prod-01', kind: 'host · USE',
      owner: 'platform-sre', deploySha: '—',
      status: 'ok', cpu: 31, memUsed: 54, diskFree: 42, load: 1.8,
      aLabel: 'CPU %', bLabel: 'Memory used %',
    },
    'otel-collector': {
      id: 'otel-collector', name: 'otel-collector', kind: 'infra',
      owner: 'platform-sre', deploySha: '—',
      status: 'ok', cpu: 9, queue: 3, dropped: 0,
      aLabel: 'CPU %', bLabel: 'Batch queue (spans)',
    },
    'external-web': {
      id: 'external-web', name: 'external-web', kind: 'external probe',
      owner: 'platform-sre', deploySha: '—',
      status: 'warn', probeMs: 212, certDays: 12, code: 200,
      aLabel: 'TLS days left', bLabel: 'Probe latency (×100ms)',
    },
  };
  for (const id of Object.keys(state.services)) state.history[id] = { a: [], b: [] };

  state.nagios = [
    { host: 'node-prod-01', name: 'CPU Load', state: 'OK', detail: '31% (warn 80 / crit 95)' },
    { host: 'node-prod-01', name: 'Disk Space /', state: 'OK', detail: '42% free (warn <10%)' },
    { host: 'node-prod-01', name: 'Load Average', state: 'OK', detail: '1.8 (warn 4.0)' },
    { host: 'node-prod-01', name: 'SSH TCP/22', state: 'OK', detail: 'connection ok' },
    { host: 'payments-api-01', name: 'HTTP /healthz', state: 'OK', detail: '200 in 12ms' },
    { host: 'payments-api-01', name: 'App TCP/8080', state: 'OK', detail: 'connection ok' },
    { host: 'external-web', name: 'TLS Certificate Expiry', state: 'WARNING', detail: '12d left (warn <14d)' },
  ];
}

function seedAlerts() {
  state.alerts = [{
    id: 'tls-cert',
    name: 'TlsCertExpiringSoon',
    severity: 'ticket',
    service: 'external-tls',
    owner: 'platform-sre',
    summary: 'TLS certificate for example.com expires in 12 days. Renew now while it is still boring.',
    startedAt: now() - 2 * 3600_000,
    runbook: 'tls-expiry',
    runbookUrl: RUNBOOK_URL('node-saturation'),
    labels: { severity: 'ticket', service: 'external-tls', owner: 'platform-sre', instance: 'https://example.com' },
    acked: false, demo: false,
  }];
}

function seedTimeline() {
  const t = now();
  state.timeline = [
    { ts: t - 2 * 3600_000, kind: 'ticket', text: 'TlsCertExpiringSoon fired (ticket)', sub: 'external-tls · cert expires in 12 days · routed to platform-sre' },
    { ts: t - 2 * 3600_000 + 4000, kind: 'info', text: 'Nagios TLS check entered WARNING', sub: 'external-web / TLS Certificate Expiry — same target as the Prometheus rule' },
    { ts: t - 35 * 60_000, kind: 'ok', text: 'Nightly log rotation completed', sub: 'Vector shipping healthy, Loki ingestion nominal' },
  ];
}

function pushEvent(kind, text, sub) {
  state.timeline.unshift({ ts: now(), kind, text, sub: sub || '' });
  state.timeline = state.timeline.slice(0, 60);
}

/* ------------------------------------------------------------------ */
/* simulated engine                                                    */
/* ------------------------------------------------------------------ */
let simStep = 0;

function tickSim() {
  const s = state.services;
  const inc = state.incident;

  // payments-api: healthy baseline wobbles around SLO-friendly numbers;
  // during the incident the 5xx ratio and p95 climb and stay ugly.
  const pay = s['payments-api'];
  pay.err = inc ? clamp(jitter(7.4, 1.8), 3.5, 12) : clamp(jitter(0.14, 0.09), 0.02, 0.6);
  pay.latMs = Math.round(inc ? clamp(jitter(640, 140), 380, 1100) : clamp(jitter(88, 16), 55, 140));
  pay.rps = Math.round(inc ? jitter(118, 22) : jitter(142, 14));
  pay.cpu = Math.round(inc ? clamp(jitter(71, 6), 58, 86) : clamp(jitter(24, 4), 15, 38));
  pay.status = inc ? 'bad' : 'ok';

  const node = s['node-prod-01'];
  node.cpu = Math.round(inc ? clamp(jitter(93, 3), 87, 99) : clamp(jitter(31, 7), 18, 48));
  node.memUsed = Math.round(inc ? clamp(jitter(78, 4), 68, 88) : clamp(jitter(54, 3), 46, 63));
  node.load = +(inc ? jitter(6.4, 0.7) : jitter(1.8, 0.5)).toFixed(1);
  node.diskFree = Math.max(38, node.diskFree - (inc ? 0.4 : 0));
  node.status = inc ? 'warn' : 'ok';

  const col = s['otel-collector'];
  col.cpu = Math.round(inc ? jitter(38, 6) : jitter(9, 3));
  col.queue = Math.round(inc ? clamp(jitter(640, 150), 200, 1200) : clamp(jitter(24, 12), 2, 80));
  col.status = inc ? 'warn' : 'ok';

  const ext = s['external-web'];
  ext.probeMs = Math.round(clamp(jitter(215, 30), 150, 320));
  ext.code = 200;
  ext.status = 'warn'; // TLS expiry ticket is always brewing in the demo

  // Nagios mirrors the same thresholds as Prometheus, so it moves too.
  const nag = Object.fromEntries(state.nagios.map((n) => [`${n.host}/${n.name}`, n]));
  const setNag = (key, st, detail) => { const r = nag[key]; if (r) { r.state = st; r.detail = detail; } };
  setNag('node-prod-01/CPU Load', inc ? 'CRITICAL' : 'OK',
    inc ? `${node.cpu}% (crit >95, warn >80)` : `${node.cpu}% (warn 80 / crit 95)`);
  setNag('node-prod-01/Load Average', inc ? 'WARNING' : 'OK',
    inc ? `${node.load} (warn 4.0)` : `${node.load} (warn 4.0)`);
  setNag('payments-api-01/HTTP /healthz', inc ? 'WARNING' : 'OK',
    inc ? '200 in 480ms — slow but alive' : '200 in 12ms');

  // Scenario beats: the first ticks after "Simulate" narrate the incident.
  if (inc) {
    simStep += 1;
    if (simStep === 2) {
      pushEvent('page', 'HighErrorRateBurnFast fired (page)', 'payments-api · 5xx > 5% · deploy a1b2c3d · paged payments on-call');
      toast('Page fired: HighErrorRateBurnFast on payments-api', true);
    }
    if (simStep === 4) {
      pushEvent('ticket', 'NodeCpuSaturation fired (ticket)', 'node-prod-01 · CPU > 90% — likely the error-path retry storm');
      toast('Ticket fired: NodeCpuSaturation on node-prod-01');
    }
    if (simStep === 7) {
      pushEvent('info', 'Alertmanager grouping active', 'page + ticket grouped by alertname/service — no duplicate pages');
    }
  }

  recordHistory();
}

function recordHistory() {
  for (const svc of Object.values(state.services)) {
    const h = state.history[svc.id];
    let a, b;
    switch (svc.id) {
      case 'payments-api': a = svc.err; b = svc.latMs / 100; break;
      case 'node-prod-01': a = svc.cpu; b = svc.memUsed; break;
      case 'otel-collector': a = svc.cpu; b = svc.queue / 10; break;
      default: a = svc.certDays; b = svc.probeMs / 100;
    }
    h.a.push(a); h.b.push(b);
    if (h.a.length > 90) { h.a.shift(); h.b.shift(); }
  }
}

/* ------------------------------------------------------------------ */
/* simulate / resolve                                                  */
/* ------------------------------------------------------------------ */
function simulateIncident() {
  if (state.incident) return;
  state.incident = true;
  simStep = 0;
  const t = now();
  state.alerts = state.alerts.filter((a) => !a.demo);
  state.alerts.unshift(
    {
      id: 'demo-burn-fast', name: 'HighErrorRateBurnFast', severity: 'page',
      service: 'payments-api', owner: 'payments',
      summary: 'Fast burn on payments-api — 5xx above 5%. Check recent deploy a1b2c3d and open the runbook.',
      startedAt: t, runbook: 'high-error-rate', runbookUrl: RUNBOOK_URL('high-error-rate'),
      labels: { severity: 'page', service: 'payments-api', owner: 'payments', deploy_sha: 'a1b2c3d', burn_rate_1h: '14.4' },
      acked: false, demo: true,
    },
    {
      id: 'demo-node-cpu', name: 'NodeCpuSaturation', severity: 'ticket',
      service: 'node', owner: 'platform-sre',
      summary: 'CPU saturation on node-prod-01 — averaged >90% for 5 minutes. See the node-saturation runbook.',
      startedAt: t + 8000, runbook: 'node-saturation', runbookUrl: RUNBOOK_URL('node-saturation'),
      labels: { severity: 'ticket', service: 'node', owner: 'platform-sre', instance: 'node-prod-01' },
      acked: false, demo: true,
    },
  );
  pushEvent('ticket', 'DEMO: bad deploy a1b2c3d suspected', 'error-path change shipped 10 minutes ago — watching burn rate');
  $('#simulateBtn').disabled = true;
  $('#resolveBtn').disabled = false;
  tickSim();
  renderAll();
  toast('Incident simulated — watch the alerts, timeline and metrics move.');
}

function resolveIncident() {
  if (!state.incident) return;
  state.incident = false;
  state.alerts = state.alerts.filter((a) => !a.demo);
  const pay = state.services['payments-api'];
  pay.status = 'ok';
  pushEvent('ok', 'Incident resolved — rollback to previous SHA', '5xx ratio falling back under 1%, burn rate decaying. The pre-existing TLS ticket remains open.');
  state.nagios.forEach((n) => {
    if (n.state === 'CRITICAL') n.state = 'OK';
    if (n.name === 'Load Average') n.state = 'OK';
    if (n.name === 'HTTP /healthz') n.state = 'OK';
  });
  $('#simulateBtn').disabled = false;
  $('#resolveBtn').disabled = true;
  if (state.drawerAlertId && state.drawerAlertId.startsWith('demo-')) closeDrawer();
  tickSim();
  renderAll();
  toast('Incident resolved. One unrelated TLS ticket remains — that is realistic.');
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */
const svcDot = (status) => `<span class="svc-dot ${status}"></span>`;

function serviceMetricsHtml(svc) {
  switch (svc.id) {
    case 'payments-api':
      return `req/s <b>${svc.rps}</b> · 5xx <b>${svc.err.toFixed(2)}%</b><br>p95 <b>${svc.latMs}ms</b> · cpu <b>${svc.cpu}%</b>`;
    case 'node-prod-01':
      return `cpu <b>${svc.cpu}%</b> · mem <b>${svc.memUsed}%</b> used<br>load <b>${svc.load}</b> · disk <b>${Math.round(svc.diskFree)}%</b> free`;
    case 'otel-collector':
      return `cpu <b>${svc.cpu}%</b> · spans queued <b>${svc.queue}</b><br>dropped <b>${svc.dropped}</b> · exporter <b>prometheus-rw</b>`;
    default:
      return `probe <b>${svc.probeMs}ms</b> · http <b>${svc.code}</b><br>tls expires in <b>${svc.certDays}d</b>`;
  }
}

function renderServices() {
  const grid = $('#serviceGrid');
  grid.innerHTML = Object.values(state.services).map((svc) => `
    <button type="button" class="service-card ${state.selectedService === svc.id ? 'selected' : ''}"
      data-service="${svc.id}" aria-pressed="${state.selectedService === svc.id}">
      <span class="svc-top">${svcDot(svc.status)}<span class="svc-name">${escapeHtml(svc.name)}</span><span class="svc-kind">${escapeHtml(svc.kind)}</span></span>
      <span class="svc-metrics">${serviceMetricsHtml(svc)}</span>
      <span class="svc-owner">owner: ${escapeHtml(svc.owner)}${svc.deploySha !== '—' ? ` · deploy ${escapeHtml(svc.deploySha)}` : ''}</span>
    </button>`).join('');
  grid.querySelectorAll('[data-service]').forEach((el) =>
    el.addEventListener('click', () => {
      state.selectedService = el.dataset.service;
      renderServices(); renderMetrics();
    }));

  $('#nagiosList').innerHTML = state.nagios.map((n) => `
    <div class="nagios-row">
      <span class="svc-dot ${n.state === 'OK' ? 'ok' : n.state === 'WARNING' ? 'warn' : 'bad'}"></span>
      <span class="n-host">${escapeHtml(n.host)}</span>
      <span class="n-name">${escapeHtml(n.name)}</span>
      <span class="panel-sub">${escapeHtml(n.detail)}</span>
      <span class="state-pill ${n.state}">${n.state}</span>
    </div>`).join('');
}

function visibleAlerts() {
  const q = state.search.trim().toLowerCase();
  return state.alerts.filter((a) => {
    if (state.filter === 'page' && a.severity !== 'page') return false;
    if (state.filter === 'ticket' && a.severity !== 'ticket') return false;
    if (state.filter === 'acked' && !a.acked) return false;
    if (!q) return true;
    const hay = `${a.name} ${a.service} ${a.owner} ${a.summary}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderAlerts() {
  const list = $('#alertList');
  const vis = visibleAlerts();
  list.innerHTML = vis.map((a) => `
    <button type="button" class="alert-card sev-${a.severity} ${a.acked ? 'acked' : ''}" data-alert="${a.id}">
      <span class="alert-top">
        <span class="sev-badge ${a.severity}">${a.severity}</span>
        <span class="alert-name">${escapeHtml(a.name)}</span>
        <span class="alert-age">${ago(a.startedAt)}</span>
      </span>
      <span class="alert-summary">${escapeHtml(a.summary)}</span>
      <span class="alert-meta">
        <span>svc ${escapeHtml(a.service)}</span><span>owner ${escapeHtml(a.owner)}</span>
        ${a.acked ? '<span class="ack-tag">ACKED</span>' : ''}${a.demo ? '<span>simulated</span>' : ''}
      </span>
    </button>`).join('');
  $('#alertEmpty').hidden = vis.length > 0;
  list.querySelectorAll('[data-alert]').forEach((el) =>
    el.addEventListener('click', () => openDrawer(el.dataset.alert)));

  const firing = state.alerts.length;
  const pages = state.alerts.filter((a) => a.severity === 'page').length;
  $('#alertCount').textContent = firing;
  $('#alertCount').className = 'count-pill' + (pages ? ' has-page' : firing ? ' has-ticket' : '');
  $('#statFiring').textContent = firing;
  $('#statPage').textContent = pages;
}

function renderHealth() {
  const pages = state.alerts.filter((a) => a.severity === 'page').length;
  const tickets = state.alerts.filter((a) => a.severity === 'ticket').length;
  const dot = $('#overallDot'), title = $('#overallTitle'), sub = $('#overallSub');
  const up = Object.values(state.services).filter((s) => s.status !== 'bad').length;
  $('#statServices').textContent = `${up}/${Object.keys(state.services).length}`;
  $('#statBurn').textContent = state.incident ? '14.4× (1h)' : '0.3× (1h)';
  if (pages) {
    dot.className = 'status-dot bad'; title.textContent = 'Incident in progress';
    sub.textContent = `${pages} page-severity alert${pages > 1 ? 's' : ''} firing — see the runbook in the alert drawer`;
  } else if (tickets) {
    dot.className = 'status-dot warn'; title.textContent = 'Degraded — tickets open';
    sub.textContent = `${tickets} ticket-severity alert${tickets > 1 ? 's' : ''} firing · no pages`;
  } else {
    dot.className = 'status-dot ok'; title.textContent = 'All systems operational';
    sub.textContent = 'Prometheus · Alertmanager · Nagios checks nominal';
  }
}

function renderMetrics() {
  const svc = state.services[state.selectedService];
  $('#metricsServiceLabel').textContent = `${svc.name} — ${svc.aLabel} / ${svc.bLabel}`;
  const pay = state.services['payments-api'];
  const node = state.services['node-prod-01'];
  $('#mErr').textContent = `${pay.err.toFixed(2)}%`;
  $('#mErr').style.color = pay.err > 5 ? 'var(--page)' : pay.err > 1 ? 'var(--ticket)' : '';
  $('#mLat').textContent = `${pay.latMs} ms`;
  $('#mLat').style.color = pay.latMs > 500 ? 'var(--page)' : pay.latMs > 250 ? 'var(--ticket)' : '';
  $('#mRps').textContent = pay.rps;
  $('#mCpu').textContent = `${node.cpu}%`;
  $('#mCpu').style.color = node.cpu > 90 ? 'var(--page)' : node.cpu > 80 ? 'var(--ticket)' : '';
  drawChart();
}

function renderTimeline() {
  $('#timeline').innerHTML = state.timeline.map((e) => `
    <li class="ev-${e.kind}">
      <div class="tl-time">${fmtClock(e.ts)} · ${ago(e.ts)}</div>
      <div class="tl-text">${escapeHtml(e.text)}${e.sub ? `<span class="tl-sub">${escapeHtml(e.sub)}</span>` : ''}</div>
    </li>`).join('');
}

function renderAll() {
  renderServices();
  renderAlerts();
  renderHealth();
  renderMetrics();
  renderTimeline();
}

/* ------------------------------------------------------------------ */
/* chart (canvas, no deps)                                             */
/* ------------------------------------------------------------------ */
function drawChart() {
  const canvas = $('#metricChart');
  const host = canvas.parentElement;
  const w = Math.max(260, host.clientWidth - 32);
  const h = 120;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr; canvas.height = h * dpr;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const hist = state.history[state.selectedService];
  if (!hist || hist.a.length < 2) return;
  const all = [...hist.a, ...hist.b];
  let max = Math.max(...all) * 1.15;
  if (!isFinite(max) || max <= 0) max = 1;

  // grid
  ctx.strokeStyle = 'rgba(143,163,168,0.12)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = (h / 4) * i;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
  const plot = (series, color, width) => {
    ctx.beginPath();
    series.forEach((v, i) => {
      const x = (i / (series.length - 1)) * w;
      const y = h - (clamp(v, 0, max) / max) * (h - 12) - 4;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
  };
  plot(hist.b, '#34d399', 1.6);
  plot(hist.a, '#f87171', 2);
}

/* ------------------------------------------------------------------ */
/* drawer                                                              */
/* ------------------------------------------------------------------ */
function openDrawer(id) {
  const a = state.alerts.find((x) => x.id === id);
  if (!a) return;
  state.drawerAlertId = id;
  $('#drawerTitle').textContent = a.name;
  $('#drawerSeverity').textContent = a.severity;
  $('#drawerSeverity').className = `sev-badge ${a.severity}`;
  $('#drawerMeta').textContent = `${a.service} · owner ${a.owner} · firing ${ago(a.startedAt)}`;
  $('#drawerSummary').textContent = a.summary;
  $('#drawerRunbook').innerHTML = renderMarkdown(RUNBOOKS[a.runbook] || RUNBOOKS['high-error-rate']);
  $('#drawerLabels').innerHTML = Object.entries(a.labels)
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');
  $('#drawerGrafana').href = GRAFANA;
  $('#drawerRunbookLink').href = a.runbookUrl;
  const ackBtn = $('#drawerAck');
  ackBtn.textContent = a.acked ? 'Acknowledged ✓' : 'Acknowledge';
  ackBtn.disabled = a.acked;
  $('#drawerBackdrop').hidden = false;
  const d = $('#runbookDrawer');
  d.classList.add('open');
  d.setAttribute('aria-hidden', 'false');
}
function closeDrawer() {
  state.drawerAlertId = null;
  $('#drawerBackdrop').hidden = true;
  const d = $('#runbookDrawer');
  d.classList.remove('open');
  d.setAttribute('aria-hidden', 'true');
}

/* ------------------------------------------------------------------ */
/* live probe (real stack via compose nginx proxy, best-effort)       */
/* ------------------------------------------------------------------ */
async function probeLive() {
  const foot = $('#footerProbe');
  const ctrl = (ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };
  try {
    const [upRes, amRes] = await Promise.allSettled([
      fetch('/api/prometheus/api/v1/query?query=up', { signal: ctrl(3000) }),
      fetch('/api/alertmanager/api/v2/alerts', { signal: ctrl(3000) }),
    ]);
    const liveUp = upRes.status === 'fulfilled' && upRes.value.ok;
    const liveAm = amRes.status === 'fulfilled' && amRes.value.ok;
    if (!liveUp && !liveAm) throw new Error('unreachable');

    state.live = true;
    const badge = $('#dataMode');
    badge.classList.add('mode-live');
    $('#dataModeText').textContent = 'Live stack connected';

    if (liveUp) {
      const data = await upRes.value.json();
      const results = data?.data?.result || [];
      const upCount = results.filter((r) => r.value?.[1] === '1').length;
      foot.textContent = `Live: Prometheus reports ${upCount}/${results.length} targets up.`;
      const pay = state.services['payments-api'];
      if (upCount > 0) pay.status = state.incident ? 'bad' : 'ok';
    }
    if (liveAm) {
      const amAlerts = await amRes.value.json();
      const mapped = (Array.isArray(amAlerts) ? amAlerts : [])
        .filter((x) => x.status?.state === 'active')
        .map((x, i) => ({
          id: `live-${i}-${x.labels?.alertname || 'alert'}`,
          name: x.labels?.alertname || 'Alert',
          severity: x.labels?.severity === 'page' ? 'page' : 'ticket',
          service: x.labels?.service || 'unknown',
          owner: x.labels?.owner || 'platform-sre',
          summary: x.annotations?.description || x.annotations?.summary || 'Firing in Alertmanager.',
          startedAt: x.startsAt ? Date.parse(x.startsAt) : now(),
          runbook: (x.labels?.service === 'node' || x.labels?.service === 'external-tls') ? 'node-saturation' : 'high-error-rate',
          runbookUrl: x.annotations?.runbook || x.labels?.runbook || RUNBOOK_URL('high-error-rate'),
          labels: x.labels || {},
          acked: false, demo: false,
        }));
      // Real alerts replace the seeded demo set (keep simulated ones on top).
      state.alerts = [...state.alerts.filter((a) => a.demo), ...mapped];
      const seeded = state.alerts.find((a) => a.id === 'tls-cert');
      if (seeded && mapped.some((m) => m.name === 'TlsCertExpiringSoon')) {
        state.alerts = state.alerts.filter((a) => a.id !== 'tls-cert');
      }
    }
    renderAll();
  } catch {
    state.live = false;
    $('#dataMode').classList.remove('mode-live');
    $('#dataModeText').textContent = 'Simulated demo data';
    foot.textContent = 'Live stack not reachable through the console proxy — showing simulated data. Run the full stack with docker compose up (see README).';
  }
}

/* ------------------------------------------------------------------ */
/* toast                                                               */
/* ------------------------------------------------------------------ */
let toastTimer = null;
function toast(msg, warn) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (warn ? ' warn' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */
function updateClock() {
  const d = new Date();
  $('#clock').textContent = fmtClock(now());
  $('#datestamp').textContent = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function boot() {
  seedServices();
  seedAlerts();
  seedTimeline();
  // Pre-fill history so the chart is never empty on first paint.
  for (let i = 0; i < 40; i++) tickSim();
  simStep = 0;
  renderAll();
  updateClock();
  setInterval(updateClock, 1000);
  setInterval(() => { tickSim(); renderAll(); }, 2000);
  setInterval(renderAlerts, 30000);
  probeLive();
  setInterval(probeLive, 20000);

  $('#simulateBtn').addEventListener('click', simulateIncident);
  $('#resolveBtn').addEventListener('click', resolveIncident);
  $('#clearTimeline').addEventListener('click', () => { state.timeline = []; renderTimeline(); });
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#drawerBackdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  $('#drawerAck').addEventListener('click', () => {
    const a = state.alerts.find((x) => x.id === state.drawerAlertId);
    if (!a || a.acked) return;
    a.acked = true;
    pushEvent('info', `${a.name} acknowledged`, `${a.service} · owned by ${a.owner}`);
    renderAll(); openDrawer(a.id);
    toast(`Acknowledged ${a.name} — it stays visible under the Acknowledged filter.`);
  });

  document.querySelectorAll('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-filter]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.filter = chip.dataset.filter;
      renderAlerts();
    });
  });
  $('#alertSearch').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderAlerts();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawChart, 120);
  });
}

document.addEventListener('DOMContentLoaded', boot);
