#!/usr/bin/env python3
"""
NuCRM Dev-Phase Fault, Error & Anomaly Catcher.

Discovers every Next.js page and API route in this repository, probes the live
server, inspects log files for errors/DB faults, checks local infra ports,
memory, disk, and env coverage, and writes a GitHub-ready issue report to
`tmp/fault-report.md` and `tmp/fault-report.json`.

Usage:
  python3 scripts/dev-fault-catcher.py --base-url http://127.0.0.1:3000
  python3 scripts/dev-fault-catcher.py --base-url http://127.0.0.1:3000 --email ... --password ...
  python3 scripts/dev-fault-catcher.py --watch --interval 30 --alert
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import os
import re
import shutil
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from http.cookiejar import CookieJar
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
APP_DIR = REPO_ROOT / "app"
DEFAULT_OUTPUT_MD = REPO_ROOT / "tmp" / "fault-report.md"
DEFAULT_OUTPUT_JSON = REPO_ROOT / "tmp" / "fault-report.json"

SLOW_WARN_MS = 2000.0
SLOW_FAULT_MS = 5000.0

INFRA_PORTS = [
    ("nginx_http", "127.0.0.1", 80, False),
    ("nginx_proxy_3000", "127.0.0.1", 3000, True),
    ("next_app_3001", "127.0.0.1", 3001, True),
    ("postgres", "127.0.0.1", 5432, True),
    ("redis", "127.0.0.1", 6379, False),
    ("realtime_socketio", "127.0.0.1", 4001, False),
    ("minio_s3", "127.0.0.1", 9000, False),
]

OBSERVABILITY_ENV_KEYS = [
    "DATABASE_URL",
    "REDIS_URL",
    "SENTRY_DSN",
    "NEXT_PUBLIC_SENTRY_DSN",
    "SENTRY_AUTH_TOKEN",
    "LOKI_URL",
    "CRITICAL_ERROR_WEBHOOK_URL",
    "SLACK_WEBHOOK_URL",
    "DISCORD_WEBHOOK_URL",
    "PAGERDUTY_ROUTING_KEY",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "RESEND_API_KEY",
    "SMTP_HOST",
    "S3_ENDPOINT",
    "METRICS_SECRET",
    "CRON_SECRET",
    "TRUST_PROXY",
]

HTML_ERROR_MARKERS = [
    "Application error: a client-side exception",
    "Application error: a server-side exception",
    "Internal Server Error",
    "__next_error__",
    "NEXT_NOT_FOUND",
    "Something went wrong!",
]

LOG_FAULT_PATTERNS = [
    ("rls_denied", re.compile(r"\b42501\b|row-level security policy", re.I)),
    ("db_not_null", re.compile(r"\b23502\b|violates not-null constraint", re.I)),
    ("db_fk_violation", re.compile(r"\b23503\b|violates foreign key constraint", re.I)),
    ("db_unique_violation", re.compile(r"\b23505\b|duplicate key value", re.I)),
    ("db_check_violation", re.compile(r"\b23514\b|violates check constraint", re.I)),
    ("failed_query", re.compile(r"Failed query:", re.I)),
    ("conn_refused", re.compile(r"ECONNREFUSED|ECONNRESET|ETIMEDOUT|db timeout", re.I)),
    ("unhandled_js", re.compile(r"Unhandled|TypeError:|ReferenceError:|SyntaxError:|RangeError:", re.I)),
    ("memory_oom", re.compile(r"JavaScript heap out of memory|ENOMEM", re.I)),
]


@dataclass
class ProbeResult:
    """Result of probing a single HTTP route or page."""

    path: str
    kind: str
    status: int
    latency_ms: float
    outcome: str  # ok | redirect | auth_required | warn | fault
    detail: str = ""
    request_id: str = ""


@dataclass
class Anomaly:
    """Normalized fault or anomaly suitable for GitHub issue tracking."""

    severity: str  # critical | high | medium | info
    category: str
    signature: str
    title: str
    detail: str
    evidence: list[str] = field(default_factory=list)


def utc_now() -> str:
    """Return current UTC ISO timestamp."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def route_from_file(path: Path, base: Path) -> str:
    """Convert a Next.js App Router file path into a URL path."""
    rel = path.relative_to(base).parent
    parts = [
        p
        for p in rel.parts
        if not (p.startswith("(") and p.endswith(")"))
    ]
    return "/" + "/".join(parts) if parts else "/"


def discover_routes() -> tuple[list[str], list[str], list[str]]:
    """Discover static pages, dynamic pages, and static GET-safe API paths."""
    static_pages: list[str] = []
    dynamic_pages: list[str] = []
    api_routes: list[str] = []

    for page_file in sorted(APP_DIR.rglob("page.tsx")):
        url = route_from_file(page_file, APP_DIR)
        if "[" in url:
            dynamic_pages.append(url)
        else:
            static_pages.append(url)

    api_root = APP_DIR / "api"
    if api_root.exists():
        for route_file in sorted(api_root.rglob("route.ts")):
            url = "/api" + route_from_file(route_file, api_root)
            if url == "/api/":
                url = "/api"
            if "[" not in url:
                api_routes.append(url)

    return static_pages, dynamic_pages, api_routes


def check_ports() -> tuple[list[dict[str, Any]], list[Anomaly]]:
    """Check TCP reachability for core app and infra services."""
    statuses: list[dict[str, Any]] = []
    anomalies: list[Anomaly] = []

    for name, host, port, required in INFRA_PORTS:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(0.8)
        t0 = time.monotonic()
        err = sock.connect_ex((host, port))
        ms = round((time.monotonic() - t0) * 1000, 2)
        sock.close()
        is_open = err == 0
        statuses.append({"service": name, "host": host, "port": port, "open": is_open, "required": required, "ms": ms})
        if not is_open:
            sev = "critical" if required else "medium"
            anomalies.append(
                Anomaly(
                    severity=sev,
                    category="infra",
                    signature=f"port-closed:{name}:{port}",
                    title=f"Service port closed: {name} ({host}:{port})",
                    detail=f"TCP connect to {host}:{port} failed (required={required}).",
                )
            )
    return statuses, anomalies


def check_host_resources() -> tuple[dict[str, Any], list[Anomaly]]:
    """Inspect disk usage and /proc/meminfo without external binaries."""
    anomalies: list[Anomaly] = []
    disk = shutil.disk_usage(REPO_ROOT)
    disk_pct = round((disk.used / disk.total) * 100, 1) if disk.total else 0.0

    mem: dict[str, int] = {}
    try:
        for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                num = v.strip().split()[0]
                if num.isdigit():
                    mem[k] = int(num)
    except OSError:
        pass

    mem_total_mb = round(mem.get("MemTotal", 0) / 1024, 1)
    mem_avail_mb = round(mem.get("MemAvailable", 0) / 1024, 1)
    mem_avail_pct = round((mem_avail_mb / mem_total_mb) * 100, 1) if mem_total_mb else 0.0

    if disk_pct >= 85.0:
        anomalies.append(
            Anomaly(
                severity="high",
                category="host",
                signature="disk-high",
                title=f"High disk usage ({disk_pct}%)",
                detail=f"Free space on {REPO_ROOT}: {round(disk.free / (1024**3), 2)} GiB.",
            )
        )
    if mem_total_mb > 0 and mem_avail_pct < 15.0:
        anomalies.append(
            Anomaly(
                severity="high",
                category="host",
                signature="mem-low",
                title=f"Low available RAM ({mem_avail_mb} MiB / {mem_avail_pct}%)",
                detail="Risk of Node OOM or swap thrashing during builds/tests.",
            )
        )

    return {
        "disk_used_pct": disk_pct,
        "disk_free_gib": round(disk.free / (1024**3), 2),
        "mem_total_mib": mem_total_mb,
        "mem_available_mib": mem_avail_mb,
        "mem_available_pct": mem_avail_pct,
    }, anomalies


def check_env_coverage() -> tuple[dict[str, dict[str, bool]], list[Anomaly]]:
    """Report which observability/infra keys are set vs empty (never values)."""
    summary: dict[str, dict[str, bool]] = {}
    anomalies: list[Anomaly] = []

    for fname in [".env.production.local", ".env.local"]:
        fpath = REPO_ROOT / fname
        if not fpath.exists():
            continue
        parsed: dict[str, str] = {}
        for line in fpath.read_text(encoding="utf-8", errors="replace").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            parsed[k.strip()] = v.strip()
        summary[fname] = {k: bool(parsed.get(k)) for k in OBSERVABILITY_ENV_KEYS}

    prod_map = summary.get(".env.production.local") or summary.get(".env.local") or {}
    missing_obs = [k for k in ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN", "REDIS_URL", "LOKI_URL"] if not prod_map.get(k)]
    if missing_obs:
        anomalies.append(
            Anomaly(
                severity="medium",
                category="observability-gap",
                signature="missing-obs-env",
                title="Observability & worker env vars unset in production env",
                detail=f"Unset keys: {', '.join(missing_obs)}",
            )
        )
    return summary, anomalies


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Capture redirects directly instead of silently following them."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def build_opener(cookie_jar: CookieJar | None = None) -> urllib.request.OpenerDirector:
    """Create urllib opener that captures 3xx status codes and optional cookies."""
    handlers: list[Any] = [NoRedirectHandler()]
    if cookie_jar is not None:
        handlers.append(urllib.request.HTTPCookieProcessor(cookie_jar))
    return urllib.request.build_opener(*handlers)


def login_session(base_url: str, email: str, password: str) -> CookieJar | None:
    """Authenticate against /api/auth/login and return session cookies."""
    jar = CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    payload = json.dumps({"email": email, "password": password}).encode("utf-8")
    req = urllib.request.Request(
        f"{base_url}/api/auth/login",
        data=payload,
        method="POST",
        headers={"Content-Type": "application/json", "X-Forwarded-For": "127.0.0.1"},
    )
    try:
        with opener.open(req, timeout=15) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            if resp.status == 200 and '"ok":true' in body:
                return jar
    except Exception:
        return None
    return None


def probe_http(opener: urllib.request.OpenerDirector, base_url: str, path: str, kind: str) -> ProbeResult:
    """Probe a single path via GET and classify faults/warnings."""
    url = f"{base_url}{path}"
    req = urllib.request.Request(url, method="GET", headers={"X-Forwarded-For": "127.0.0.1"})
    t0 = time.monotonic()
    status = 0
    body = ""
    req_id = ""
    location = ""

    try:
        with opener.open(req, timeout=12) as resp:
            status = resp.status
            req_id = resp.headers.get("x-request-id", "")
            location = resp.headers.get("location", "")
            body = resp.read(65536).decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        status = e.code
        req_id = e.headers.get("x-request-id", "") if e.headers else ""
        location = e.headers.get("location", "") if e.headers else ""
        try:
            body = e.read(16384).decode("utf-8", errors="replace")
        except Exception:
            body = str(e.reason)
    except Exception as e:
        ms = round((time.monotonic() - t0) * 1000, 1)
        return ProbeResult(path=path, kind=kind, status=0, latency_ms=ms, outcome="fault", detail=f"Request failed: {e}")

    ms = round((time.monotonic() - t0) * 1000, 1)

    if status >= 500:
        return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="fault", detail=f"HTTP {status}", request_id=req_id)

    if status in (301, 302, 303, 307, 308):
        if "/auth/login" in location or "/auth/no-workspace" in location:
            return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="auth_required", detail=f"Redirects to {location}", request_id=req_id)
        return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="redirect", detail=f"Redirects to {location}", request_id=req_id)

    if status in (401, 403):
        return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="auth_required", detail=f"HTTP {status} (protected)", request_id=req_id)

    if status == 404:
        return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="fault", detail="HTTP 404 Not Found", request_id=req_id)

    if status >= 400:
        return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="warn", detail=f"HTTP {status}", request_id=req_id)

    for marker in HTML_ERROR_MARKERS:
        if marker in body:
            return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="fault", detail=f"HTML error marker: {marker}", request_id=req_id)

    if ms >= SLOW_FAULT_MS:
        return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="fault", detail=f"Very slow ({ms}ms)", request_id=req_id)
    if ms >= SLOW_WARN_MS:
        return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="warn", detail=f"Slow ({ms}ms)", request_id=req_id)

    return ProbeResult(path=path, kind=kind, status=status, latency_ms=ms, outcome="ok", request_id=req_id)


def check_health_endpoints(opener: urllib.request.OpenerDirector, base_url: str) -> tuple[dict[str, Any], list[Anomaly]]:
    """Query public readiness/health endpoints and inspect returned JSON."""
    endpoints = ["/api/health", "/api/health/live", "/api/system/ready"]
    out: dict[str, Any] = {}
    anomalies: list[Anomaly] = []

    for ep in endpoints:
        req = urllib.request.Request(f"{base_url}{ep}", method="GET", headers={"X-Forwarded-For": "127.0.0.1"})
        try:
            with opener.open(req, timeout=8) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                data = json.loads(raw)
                out[ep] = {"status": resp.status, "body": data}
                if ep == "/api/health" and data.get("sentry") == "not configured":
                    anomalies.append(
                        Anomaly(
                            severity="medium",
                            category="observability-gap",
                            signature="health:sentry-not-configured",
                            title="Sentry is not configured on live server (/api/health)",
                            detail=f"/api/health reports sentry='not configured' (version={data.get('version')}).",
                        )
                    )
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            out[ep] = {"status": e.code, "body": raw[:500]}
            anomalies.append(
                Anomaly(
                    severity="critical",
                    category="health",
                    signature=f"health-http-{e.code}:{ep}",
                    title=f"Health endpoint failing: {ep} returned {e.code}",
                    detail=raw[:300],
                )
            )
        except Exception as e:
            out[ep] = {"status": 0, "error": str(e)}
            anomalies.append(
                Anomaly(
                    severity="critical",
                    category="health",
                    signature=f"health-unreachable:{ep}",
                    title=f"Health endpoint unreachable: {ep}",
                    detail=str(e),
                )
            )
    return out, anomalies


def scan_logs() -> tuple[dict[str, Any], list[Anomaly]]:
    """Scan nucrm.log and logs/*.log for error clusters and SQL/runtime faults."""
    log_files: list[Path] = []
    if (REPO_ROOT / "nucrm.log").exists():
        log_files.append(REPO_ROOT / "nucrm.log")
    logs_dir = REPO_ROOT / "logs"
    if logs_dir.exists():
        log_files.extend(sorted(logs_dir.glob("*.log")))

    clusters: dict[str, dict[str, Any]] = {}
    level_counts: Counter[str] = Counter()
    total_lines = 0

    for lf in log_files:
        try:
            lines = lf.read_text(encoding="utf-8", errors="replace").splitlines()[-5000:]
        except OSError:
            continue

        for line in lines:
            total_lines += 1
            if not line.strip():
                continue
            level = "raw"
            msg = line
            status = None
            ts = ""

            if line.startswith("{"):
                try:
                    obj = json.loads(line)
                    level = str(obj.get("level", "info")).lower()
                    msg = str(obj.get("message") or obj.get("msg") or line)
                    status = obj.get("status")
                    ts = str(obj.get("ts") or "")
                except json.JSONDecodeError:
                    pass

            level_counts[level] += 1
            matched_tags = [tag for tag, rx in LOG_FAULT_PATTERNS if rx.search(line)]
            is_fault = level in ("error", "fatal") or (isinstance(status, int) and status >= 500) or bool(matched_tags)
            if not is_fault:
                continue

            normalized = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "<uuid>", msg, flags=re.I)
            normalized = re.sub(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?", "<ts>", normalized)
            sig_src = f"{lf.name}:{level}:{status}:{','.join(matched_tags)}:{normalized[:140]}"
            sig = hashlib.sha256(sig_src.encode("utf-8")).hexdigest()[:12]

            entry = clusters.setdefault(
                sig,
                {
                    "file": lf.name,
                    "level": level,
                    "status": status,
                    "tags": matched_tags,
                    "count": 0,
                    "last_ts": ts,
                    "sample": normalized[:240],
                },
            )
            entry["count"] += 1
            if ts:
                entry["last_ts"] = ts

    anomalies: list[Anomaly] = []
    sorted_clusters = sorted(clusters.values(), key=lambda c: c["count"], reverse=True)
    for c in sorted_clusters[:25]:
        sev = "high" if (c["level"] == "fatal" or (c["status"] or 0) >= 500 or "unhandled_js" in c["tags"] or "memory_oom" in c["tags"]) else "medium"
        anomalies.append(
            Anomaly(
                severity=sev,
                category="log-cluster",
                signature=f"log:{c['file']}:{c['status']}:{c['tags']}:{c['sample'][:60]}",
                title=f"Log error cluster ({c['count']}x in {c['file']}, status={c['status']}, tags={c['tags'] or ['error']})",
                detail=c["sample"],
                evidence=[f"last_seen={c['last_ts'] or 'n/a'}"],
            )
        )

    return {
        "files_scanned": [str(f.relative_to(REPO_ROOT)) for f in log_files],
        "lines_scanned": total_lines,
        "levels": dict(level_counts),
        "cluster_count": len(sorted_clusters),
        "top_clusters": sorted_clusters[:15],
    }, anomalies


def check_static_dev_gaps() -> list[Anomaly]:
    """Detect known codebase observability blind spots relevant to dev testing."""
    anomalies: list[Anomaly] = []
    stub_targets = [
        ("app/api/super-admin/errors/route.ts", "return NextResponse.json({ data: [], total: 0 })"),
        ("app/api/super-admin/monitoring/route.ts", "return NextResponse.json({ data: [], total: 0 })"),
    ]
    for rel_path, marker in stub_targets:
        fp = REPO_ROOT / rel_path
        if fp.exists() and marker in fp.read_text(encoding="utf-8", errors="replace"):
            anomalies.append(
                Anomaly(
                    severity="high",
                    category="stubbed-monitoring",
                    signature=f"stub:{rel_path}",
                    title=f"Monitoring API returns empty placeholder: {rel_path}",
                    detail=f"{rel_path} returns hardcoded empty `{marker}` instead of live DB/telemetry data.",
                )
            )
    return anomalies


def render_markdown(report: dict[str, Any]) -> str:
    """Format the full report as GitHub-issue-ready Markdown."""
    lines: list[str] = []
    lines.append("# NuCRM Dev Fault, Error & Anomaly Report")
    lines.append(f"- Generated: `{report['timestamp']}`")
    lines.append(f"- Target: `{report['base_url']}`")
    lines.append(f"- Authenticated sweep: `{report['authenticated']}`")
    lines.append("")

    summary = report["probe_summary"]
    lines.append("## 1. Endpoint & Page Probe Summary")
    lines.append(f"- Discovered static pages: **{summary['static_pages']}** (dynamic skipped: {summary['dynamic_pages']})")
    lines.append(f"- Discovered non-parameterized API routes: **{summary['api_routes']}**")
    lines.append(
        f"- Results: **{summary['ok']} ok**, **{summary['auth_required']} auth-gated (307/401/403)**, "
        f"**{summary['redirect']} other redirect**, **{summary['warn']} warnings**, **{summary['fault']} faults**"
    )
    lines.append("")

    fault_probes = [p for p in report["probes"] if p["outcome"] in ("fault", "warn")]
    if fault_probes:
        lines.append("### Faulty / Warning Endpoints")
        lines.append("| Kind | Path | Status | Latency (ms) | Outcome | Detail |")
        lines.append("|---|---|---:|---:|---|---|")
        for p in fault_probes[:100]:
            lines.append(f"| {p['kind']} | `{p['path']}` | {p['status']} | {p['latency_ms']} | {p['outcome']} | {p['detail']} |")
        lines.append("")

    lines.append("## 2. Infrastructure & Host Health")
    lines.append(
        f"- Disk used: **{report['host']['disk_used_pct']}%** ({report['host']['disk_free_gib']} GiB free) | "
        f"RAM available: **{report['host']['mem_available_mib']} MiB** / {report['host']['mem_total_mib']} MiB "
        f"({report['host']['mem_available_pct']}%)"
    )
    lines.append("| Service | Address | State | Required | Latency (ms) |")
    lines.append("|---|---|---|---|---:|")
    for p in report["ports"]:
        state = "OPEN" if p["open"] else "CLOSED"
        lines.append(f"| {p['service']} | `{p['host']}:{p['port']}` | {state} | {p['required']} | {p['ms']} |")
    lines.append("")

    lines.append("## 3. Log Scan Summary")
    logs = report["logs"]
    lines.append(f"- Files: `{', '.join(logs['files_scanned']) or 'none'}` ({logs['lines_scanned']} lines)")
    lines.append(f"- Levels: `{json.dumps(logs['levels'])}` | Error clusters: **{logs['cluster_count']}**")
    lines.append("")

    lines.append("## 4. GitHub Issues to File / Fix (`anomalies`)")
    if not report["anomalies"]:
        lines.append("No anomalies detected.")
    else:
        for idx, a in enumerate(report["anomalies"], 1):
            lines.append(f"### [{a['severity'].upper()}] {idx}. {a['title']}")
            lines.append(f"- **Category:** `{a['category']}` | **Signature:** `{a['signature']}`")
            lines.append(f"- **Detail:** {a['detail']}")
            if a["evidence"]:
                lines.append(f"- **Evidence:** `{'; '.join(a['evidence'])}`")
            lines.append("")

    return "\n".join(lines)


def _http_request(
    url: str,
    method: str = "GET",
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: int = 10,
) -> tuple[int, str]:
    """Perform an explicit http/https request via http.client."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError(f"Unsupported URL scheme or host: {url}")
    path = parts.path or "/"
    if parts.query:
        path = f"{path}?{parts.query}"
    conn_cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    conn = conn_cls(parts.netloc, timeout=timeout)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        resp = conn.getresponse()
        raw = resp.read().decode("utf-8", errors="replace")
        return resp.status, raw
    finally:
        conn.close()


def send_webhook_alert(webhook_url: str, report: dict[str, Any]) -> None:
    """Send a concise summary of critical/high anomalies to CRITICAL_ERROR_WEBHOOK_URL."""
    high_items = [a for a in report["anomalies"] if a["severity"] in ("critical", "high")]
    if not high_items:
        return
    payload = {
        "event": "dev_fault_catcher",
        "timestamp": report["timestamp"],
        "base_url": report["base_url"],
        "critical_or_high_count": len(high_items),
        "titles": [a["title"] for a in high_items[:10]],
    }
    try:
        _http_request(
            webhook_url,
            method="POST",
            body=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            timeout=5,
        )
    except Exception:
        pass


SEVERITY_ORDER = {"critical": 3, "high": 2, "medium": 1, "info": 0}


def load_env_value(key: str) -> str:
    """Read a key from process env, falling back to .env.production.local / .env.local."""
    if os.environ.get(key):
        return os.environ[key].strip()
    for fname in [".env.production.local", ".env.local"]:
        fpath = REPO_ROOT / fname
        if not fpath.exists():
            continue
        for line in fpath.read_text(encoding="utf-8", errors="replace").splitlines():
            s = line.strip()
            if s and not s.startswith("#") and "=" in s:
                k, v = s.split("=", 1)
                if k.strip() == key and v.strip():
                    return v.strip()
    return ""


def fetch_open_fault_signatures(repo: str, token: str) -> set[str]:
    """Read existing open GitHub issues to avoid creating duplicate anomaly issues."""
    sigs: set[str] = set()
    url = f"https://api.github.com/repos/{repo}/issues?state=open&per_page=100"
    try:
        status, raw = _http_request(
            url,
            method="GET",
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {token}",
                "User-Agent": "nucrm-dev-fault-catcher",
            },
            timeout=10,
        )
        if 200 <= status < 300:
            items = json.loads(raw)
            for item in items:
                body = item.get("body") or ""
                for m in re.finditer(r"<!-- nucrm-fault-sig:([^ ]+) -->", body):
                    sigs.add(m.group(1))
    except Exception as e:
        print(f"[github-issues] warning: could not list existing issues: {e}", file=sys.stderr)
    return sigs


def push_github_issues(report: dict[str, Any], min_severity: str, dry_run: bool) -> int:
    """Create deduplicated GitHub issues for detected anomalies."""
    repo = load_env_value("GITHUB_ISSUES_REPO") or "vinayakss007/nucrm-bigplan-by-vm-enterprise-v2"
    token = load_env_value("GITHUB_ISSUES_TOKEN") or load_env_value("GITHUB_TOKEN") or load_env_value("GH_TOKEN")
    floor = SEVERITY_ORDER.get(min_severity, 2)
    candidates = [a for a in report["anomalies"] if SEVERITY_ORDER.get(a["severity"], 0) >= floor]

    if not candidates:
        print(f"[github-issues] 0 anomalies at severity >= {min_severity}")
        return 0

    if dry_run:
        print(f"[github-issues] dry-run: {len(candidates)} issue(s) would be filed to {repo}:")
        for a in candidates:
            print(f"  - [{a['severity'].upper()}] {a['title']} (sig={a['signature']})")
        return 0

    if not token:
        print(
            "[github-issues] ERROR: GITHUB_ISSUES_TOKEN (or GITHUB_TOKEN/GH_TOKEN) is unset. "
            "Set a fine-grained PAT with Issues:write in .env.production.local or env.",
            file=sys.stderr,
        )
        return 2

    existing_sigs = fetch_open_fault_signatures(repo, token)
    created = 0
    skipped = 0
    for a in candidates:
        sig_hash = hashlib.sha256(a["signature"].encode("utf-8")).hexdigest()[:16]
        if sig_hash in existing_sigs:
            skipped += 1
            continue

        body_lines = [
            f"Automated finding from `scripts/dev-fault-catcher.py` against `{report['base_url']}` at `{report['timestamp']}`.",
            "",
            f"- **Severity:** `{a['severity']}`",
            f"- **Category:** `{a['category']}`",
            f"- **Signature:** `{a['signature']}`",
            "",
            "### Detail",
            a["detail"],
        ]
        if a["evidence"]:
            body_lines.extend(["", "### Evidence", *[f"- `{ev}`" for ev in a["evidence"]]])
        body_lines.extend(["", f"<!-- nucrm-fault-sig:{sig_hash} -->"])

        payload = {
            "title": f"[{a['severity'].upper()}] {a['title']}"[:240],
            "body": "\n".join(body_lines),
            "labels": ["automated-error", a["category"]],
        }
        try:
            status, raw = _http_request(
                f"https://api.github.com/repos/{repo}/issues",
                method="POST",
                body=json.dumps(payload).encode("utf-8"),
                headers={
                    "Accept": "application/vnd.github+json",
                    "Authorization": f"Bearer {token}",
                    "Content-Type": "application/json",
                    "User-Agent": "nucrm-dev-fault-catcher",
                },
                timeout=10,
            )
            if 200 <= status < 300:
                data = json.loads(raw)
                print(f"[github-issues] created #{data.get('number')}: {data.get('html_url')}")
                created += 1
            else:
                print(f"[github-issues] failed ({status}) for {a['title']}: {raw[:300]}", file=sys.stderr)
        except Exception as e:
            print(f"[github-issues] failed for {a['title']}: {e}", file=sys.stderr)

    print(f"[github-issues] done: created={created} deduped={skipped} repo={repo}")
    return 0


def run_sweep(args: argparse.Namespace) -> dict[str, Any]:
    """Execute one full sweep across infra, health, pages, APIs, and logs."""
    static_pages, dynamic_pages, api_routes = discover_routes()
    port_statuses, port_anomalies = check_ports()
    host_info, host_anomalies = check_host_resources()
    env_info, env_anomalies = check_env_coverage()
    log_info, log_anomalies = scan_logs()
    gap_anomalies = check_static_dev_gaps()

    cookie_jar = None
    if args.email and args.password:
        cookie_jar = login_session(args.base_url, args.email, args.password)

    opener = build_opener(cookie_jar)
    health_info, health_anomalies = check_health_endpoints(opener, args.base_url)

    probes: list[ProbeResult] = []
    for p in static_pages:
        probes.append(probe_http(opener, args.base_url, p, "page"))

    if args.include_api:
        # Only probe safe read-only system/health/public/auth-check GET routes
        safe_api_prefixes = ("/api/health", "/api/system", "/api/docs", "/api/auth/me", "/api/auth/session", "/api/super-admin", "/api/superadmin", "/api/dev", "/api/tenant")
        for r in api_routes:
            if r.startswith(safe_api_prefixes):
                probes.append(probe_http(opener, args.base_url, r, "api"))

    counts = Counter(p.outcome for p in probes)
    probe_anomalies: list[Anomaly] = []
    for p in probes:
        if p.outcome == "fault":
            probe_anomalies.append(
                Anomaly(
                    severity="high" if p.status >= 500 or p.status == 0 else "medium",
                    category="http-fault",
                    signature=f"http:{p.kind}:{p.path}:{p.status}",
                    title=f"{p.kind.upper()} fault on {p.path} ({p.detail})",
                    detail=f"GET {p.path} -> status={p.status}, latency={p.latency_ms}ms, detail={p.detail}",
                    evidence=[f"x-request-id={p.request_id}"] if p.request_id else [],
                )
            )

    all_anomalies = port_anomalies + host_anomalies + health_anomalies + gap_anomalies + probe_anomalies + log_anomalies + env_anomalies

    report = {
        "timestamp": utc_now(),
        "base_url": args.base_url,
        "authenticated": cookie_jar is not None,
        "probe_summary": {
            "static_pages": len(static_pages),
            "dynamic_pages": len(dynamic_pages),
            "api_routes": len(api_routes),
            "total_probed": len(probes),
            "ok": counts.get("ok", 0),
            "auth_required": counts.get("auth_required", 0),
            "redirect": counts.get("redirect", 0),
            "warn": counts.get("warn", 0),
            "fault": counts.get("fault", 0),
        },
        "ports": port_statuses,
        "host": host_info,
        "env": env_info,
        "health": health_info,
        "logs": log_info,
        "probes": [asdict(p) for p in probes],
        "anomalies": [asdict(a) for a in all_anomalies],
    }

    out_md = Path(args.out_md)
    out_json = Path(args.out_json)
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_md.write_text(render_markdown(report), encoding="utf-8")
    out_json.write_text(json.dumps(report, indent=2), encoding="utf-8")

    if args.alert and args.webhook:
        send_webhook_alert(args.webhook, report)

    return report


def parse_args(argv: list[str]) -> argparse.Namespace:
    """Parse CLI flags."""
    p = argparse.ArgumentParser(description="NuCRM Dev Fault & Anomaly Catcher")
    p.add_argument("--base-url", default="http://127.0.0.1:3000")
    p.add_argument("--email", default=os.environ.get("SMOKE_LOGIN_EMAIL", ""))
    p.add_argument("--password", default=os.environ.get("SMOKE_LOGIN_PASSWORD", ""))
    p.add_argument("--include-api", action="store_true", default=True)
    p.add_argument("--no-api", dest="include_api", action="store_false")
    p.add_argument("--watch", action="store_true")
    p.add_argument("--interval", type=int, default=30)
    p.add_argument("--alert", action="store_true")
    p.add_argument("--webhook", default=os.environ.get("CRITICAL_ERROR_WEBHOOK_URL", ""))
    p.add_argument("--out-md", default=str(DEFAULT_OUTPUT_MD))
    p.add_argument("--out-json", default=str(DEFAULT_OUTPUT_JSON))
    p.add_argument("--push-issues", action="store_true", help="Create deduplicated GitHub issues for anomalies")
    p.add_argument("--dry-run-issues", action="store_true", help="Preview GitHub issues without calling GitHub API")
    p.add_argument("--min-severity", default="high", choices=["critical", "high", "medium", "info"])
    return p.parse_args(argv)


def main(argv: list[str]) -> int:
    """Run one sweep or continuous watch loop."""
    args = parse_args(argv)
    while True:
        report = run_sweep(args)
        s = report["probe_summary"]
        print(
            f"[{report['timestamp']}] probed={s['total_probed']} ok={s['ok']} "
            f"auth_gated={s['auth_required']} warn={s['warn']} fault={s['fault']} "
            f"anomalies={len(report['anomalies'])} -> {args.out_md}"
        )
        if args.push_issues or args.dry_run_issues:
            issue_rc = push_github_issues(report, args.min_severity, args.dry_run_issues)
            if issue_rc != 0 and not args.watch:
                return issue_rc
        if not args.watch:
            return 1 if s["fault"] > 0 else 0
        time.sleep(max(5, args.interval))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
