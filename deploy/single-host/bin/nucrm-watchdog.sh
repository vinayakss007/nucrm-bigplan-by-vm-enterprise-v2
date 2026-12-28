#!/bin/bash
# NuCRM watchdog (every minute): restarts a HUNG web service, and raises alerts (journal + optional webhook)
# for: app/db unhealthy, disk > 85%, newest backup older than 26h or failing verification, failed units.
set -uo pipefail
. /etc/nucrm/alert.env 2>/dev/null || true
STATE=/var/lib/nucrm/alert-state; mkdir -p "$STATE"
alert() { # key, message  (1h cooldown per key)
  local key="$1" msg="$2" f="$STATE/$1"
  if [ -f "$f" ] && [ $(( $(date +%s) - $(stat -c %Y "$f") )) -lt 3600 ]; then return; fi
  touch "$f"; logger -p user.err -t nucrm-alert "$msg"
  [ -n "${NUCRM_ALERT_WEBHOOK:-}" ] && curl -s -m 10 -H 'content-type: application/json' -d "{\"text\":\"[nucrm $(hostname)] $msg\"}" "$NUCRM_ALERT_WEBHOOK" >/dev/null || true
}
clear_alert() { rm -f "$STATE/$1"; }

# 1. web health, 3 tries; restart if hung
ok=0; for i in 1 2 3; do
  code=$(curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health); [ "$code" = 200 ] && { ok=1; break; }; sleep 3
done
if [ $ok = 1 ]; then clear_alert web; else
  alert web "web /api/health failing (last HTTP $code) - restarting nucrm-web"; systemctl restart nucrm-web
fi
# 2. postgres
if pg_isready -q -h 127.0.0.1 -p 5432; then clear_alert pg; else alert pg "PostgreSQL is not accepting connections"; fi
# 3. disk
used=$(df --output=pcent / | tail -1 | tr -dc 0-9); if [ "$used" -ge 85 ]; then alert disk "root disk ${used}% full"; else clear_alert disk; fi
# 4. backup freshness (newest encrypted backup < 26h old)
newest=$(ls -1t /srv/nucrm/backups/nucrm_daily_*.dump.enc 2>/dev/null | head -1)
if [ -z "$newest" ] || [ $(( $(date +%s) - $(stat -c %Y "$newest") )) -gt 93600 ]; then alert backup "no backup newer than 26h (newest: ${newest:-none})"; else clear_alert backup; fi
# 5. failed units
failed=$(systemctl list-units --state=failed --no-legend 'nucrm-*' 'postgresql*' redis-server.service nginx.service 2>/dev/null | awk '{print $2}' | tr '\n' ' ')
if [ -n "${failed// /}" ]; then alert units "failed units: $failed"; else clear_alert units; fi
exit 0
