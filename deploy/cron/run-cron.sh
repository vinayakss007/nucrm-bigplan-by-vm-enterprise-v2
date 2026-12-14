#!/bin/sh
# NuCRM — Cron job runner (calls app API with secret header)
JOB="$1"
APP_URL="${APP_URL:-http://app:3000}"

OUT_FILE="/tmp/nucrm-cron-${JOB}-$$.out"
trap 'rm -f "$OUT_FILE"' EXIT

# A route can answer HTTP 200 with {ok:false} (a tenant failed) — wget exits
# 0 on any 2xx, so the body's leading ok flag is checked too, and either
# failure shape exits non-zero instead of being masked behind an echo.
report_result() {
  if [ "$1" -ne 0 ]; then
    echo "[$(date)] CRON FAILED: ${JOB}" >&2
    exit 1
  fi
  if [ "$(head -c 11 "$OUT_FILE" 2>/dev/null)" = '{"ok":false' ]; then
    echo "[$(date)] CRON FAILED (body ok:false): ${JOB} — $(head -c 200 "$OUT_FILE" 2>/dev/null)" >&2
    exit 1
  fi
}

# #3298: every cron route now verifies x-cron-signature when CRON_SIGNING_KEY is set,
# so this caller has to produce it. The signed payload is the empty string — that is
# what --post-data="" sends, and no cron route reads a body. lib/cron/signature.ts is
# the Node side of the same recipe; tests/unit/cron-auth-uniform-3298.test.ts pins the
# two digests equal, because a scheduler that signs differently fails closed silently.
if [ -n "${CRON_SIGNING_KEY:-}" ]; then
  SIG=$(printf '' | openssl dgst -sha256 -hmac "$CRON_SIGNING_KEY" 2>/dev/null | awk '{print $NF}')
  if [ -z "$SIG" ]; then
    # Refuse to fire unsigned rather than 401 against every route and hide it in one
    # log line: that failure would read exactly like a wrong secret.
    echo "[$(date)] CRON NOT FIRED: ${JOB} — CRON_SIGNING_KEY is set but openssl dgst produced no signature (is openssl installed?)" >&2
    exit 1
  fi
  wget -q -O "$OUT_FILE" \
    --header="x-cron-secret: ${CRON_SECRET}" \
    --header="x-cron-signature: sha256=${SIG}" \
    --post-data="" "${APP_URL}/api/cron/${JOB}" 2>&1
  report_result $?
else
  wget -q -O "$OUT_FILE" \
    --header="x-cron-secret: ${CRON_SECRET}" \
    --post-data="" "${APP_URL}/api/cron/${JOB}" 2>&1
  report_result $?
fi
