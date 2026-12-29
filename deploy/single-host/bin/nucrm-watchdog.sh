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

# 1. web health, 3 tries; restart if hung. Grace period: never judge (or restart) a web that started < 120 s ago,
#    otherwise a slow boot after a deploy is mistaken for a hang and restarted again (and could loop).
since=$(systemctl show -p ActiveEnterTimestampMonotonic --value nucrm-web 2>/dev/null || echo 0)
now_us=$(awk '{printf "%d", $1*1000000}' /proc/uptime)
if [ "$(systemctl is-active nucrm-web)" != active ] || [ $(( (now_us - since) / 1000000 )) -lt 120 ]; then SKIP_WEB=1; else SKIP_WEB=0; fi
if [ "$SKIP_WEB" = 1 ]; then ok=1; else ok=0; for i in 1 2 3; do
  code=$(curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health); [ "$code" = 200 ] && { ok=1; break; }; sleep 3
done; fi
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
failed=$(systemctl list-units --state=failed --no-legend 'nucrm-*' 'postgresql*' redis-server.service nginx.service 2>/dev/null | awk '{print $2}' | grep -v '^nucrm-sim-' | tr '\n' ' ')
if [ -n "${failed// /}" ]; then alert units "failed units: $failed"; else clear_alert units; fi
# 6. WAL archiving (point-in-time recovery): failures or a stalled archiver
arch=$(sudo -u postgres psql -Atqc "select failed_count, coalesce(extract(epoch from now()-last_failed_time)::int,999999), coalesce(extract(epoch from now()-last_archived_time)::int,999999) from pg_stat_archiver" 2>/dev/null)
if [ -n "$arch" ]; then
  IFS='|' read -r afail afail_age aok_age <<< "$arch"
  if [ "$afail_age" -lt 900 ] && [ "$afail_age" -lt "$aok_age" ]; then alert wal "WAL archiving is FAILING (last failure ${afail_age}s ago, last success ${aok_age}s ago) - PITR is broken and pg_wal will grow"; 
  elif [ "$aok_age" -gt 1200 ]; then alert wal "no WAL archived for ${aok_age}s (archive_timeout is 300s) - check archive_command"; else clear_alert wal; fi
fi
# 7. newest base backup (PITR starting point) younger than 26h
nb=$(ls -1d /srv/nucrm/basebackup/20* 2>/dev/null | sort | tail -1)
if [ -z "$nb" ] || [ $(( $(date +%s) - $(stat -c %Y "$nb") )) -gt 93600 ]; then alert basebackup "no base backup newer than 26h (newest: ${nb:-none})"; else clear_alert basebackup; fi
exit 0
