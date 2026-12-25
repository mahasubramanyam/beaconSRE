"""Tiny payments-api stand-in for the BeaconSRE lab.

Exposes the metrics the Prometheus rules and Grafana RED dashboard expect
(http_requests_total, http_request_duration_seconds_bucket) plus a knob
to inject errors, so HighErrorRateBurnFast can fire for real:

    curl -X POST localhost:8080/fail-mode -d '{"enabled": true}'
    curl -X POST localhost:8080/fail-mode -d '{"enabled": false}'
"""

import os
import random
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

_state = {"fail": False, "requests": 0, "errors": 0, "total_latency": 0.0}
_lock = threading.Lock()


def _metrics_text():
    with _lock:
        total = _state["requests"]
        errors = _state["errors"]
        avg = _state["total_latency"] / total if total else 0.0
    lines = [
        "# HELP http_requests_total Total HTTP requests by status",
        "# TYPE http_requests_total counter",
        f'http_requests_total{{service="payments-api",status="2xx"}} {total - errors}',
        f'http_requests_total{{service="payments-api",status="5xx"}} {errors}',
        "# HELP http_request_duration_seconds HTTP request latency by bucket",
        "# TYPE http_request_duration_seconds histogram",
        f'http_request_duration_seconds_bucket{{service="payments-api",le="0.1"}} {int(total * 0.7)}',
        f'http_request_duration_seconds_bucket{{service="payments-api",le="0.5"}} {int(total * 0.95)}',
        f'http_request_duration_seconds_bucket{{service="payments-api",le="+Inf"}} {total}',
        f'http_request_duration_seconds_sum{{service="payments-api"}} {avg * total}',
        f'http_request_duration_seconds_count{{service="payments-api"}} {total}',
    ]
    return "\n".join(lines) + "\n"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # keep stdout quiet-ish
        pass

    def _send(self, code, body, ctype="application/json"):
        payload = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path == "/healthz":
            self._send(200, '{"status":"ok"}')
        elif self.path == "/readyz":
            self._send(200, '{"status":"ready"}')
        elif self.path == "/metrics":
            self._send(200, _metrics_text(), "text/plain; version=0.0.4")
        elif self.path == "/pay":
            self._pay()
        else:
            self._send(404, '{"error":"not found"}')

    def do_POST(self):
        if self.path != "/fail-mode":
            self._send(404, '{"error":"not found"}')
            return
        length = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(length).decode() if length else ""
        enabled = "true" in raw.lower()
        with _lock:
            _state["fail"] = enabled
        self._send(200, f'{{"fail_mode":{str(enabled).lower()}}}')

    def _pay(self):
        start = time.time()
        with _lock:
            failing = _state["fail"]
        time.sleep(random.uniform(0.005, 0.05) if not failing else random.uniform(0.2, 0.6))
        latency = time.time() - start
        is_error = failing and random.random() < 0.6
        with _lock:
            _state["requests"] += 1
            _state["total_latency"] += latency
            if is_error:
                _state["errors"] += 1
        if is_error:
            self._send(502, '{"error":"upstream unavailable (simulated)"}')
        else:
            self._send(200, '{"status":"paid","amount":42.00}')


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    print(f"payments-api listening on :{port} (fail_mode=False)")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
