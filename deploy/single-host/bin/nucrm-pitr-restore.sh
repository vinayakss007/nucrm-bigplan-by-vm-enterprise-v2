#!/bin/bash
# Recover the database to a point in time INTO A SEPARATE SCRATCH CLUSTER (never touches production).
#   nucrm-pitr-restore.sh "2026-12-29 03:39:54+00"     -> scratch cluster on port 5499, socket /srv/nucrm/pitr/sock
# Then inspect / copy rows back, e.g.:
#   sudo -u postgres psql -h /srv/nucrm/pitr/sock -p 5499 -d nucrm
#   sudo -u postgres pg_dump -h /srv/nucrm/pitr/sock -p 5499 -d nucrm -t contacts --data-only > rescued.sql
# Stop it with:  nucrm-pitr-restore.sh --stop
set -euo pipefail
D=/srv/nucrm/pitr; PGBIN=/usr/lib/postgresql/18/bin
if [ "${1:-}" = "--stop" ]; then sudo -u postgres $PGBIN/pg_ctl -D $D/data -m fast -w stop || true; rm -rf "$D"; echo "scratch cluster removed"; exit 0; fi
TARGET="${1:?usage: nucrm-pitr-restore.sh '<timestamp with time zone>' | --stop}"
sudo -u postgres psql -Atqc "select '$TARGET'::timestamptz" >/dev/null || { echo "not a valid timestamp: $TARGET" >&2; exit 2; }
[ -e "$D/data" ] && { echo "a scratch cluster already exists in $D (run --stop first)" >&2; exit 3; }
# newest base backup taken BEFORE the target
BB=""; for b in $(ls -1d /srv/nucrm/basebackup/20* | sort -r); do
  started=$(tar -xzOf "$b/base.tar.gz" backup_label | sed -n 's/^START TIME: //p')
  if sudo -u postgres psql -Atqc "select '$started'::timestamptz <= '$TARGET'::timestamptz" | grep -q t; then BB=$b; break; fi
done
[ -n "$BB" ] || { echo "no base backup older than $TARGET (oldest: $(ls -1d /srv/nucrm/basebackup/20* | sort | head -1))" >&2; exit 4; }
echo "base backup: $BB"
# Make "a minute ago" reachable: close and archive production's current WAL segment, then wait for it.
if sudo -u postgres psql -Atqc "select 1" >/dev/null 2>&1; then
  # -1 byte: on an idle cluster pg_switch_wal() returns the START of the next (empty) segment
  SEG=$(sudo -u postgres psql -Atqc "select pg_walfile_name(pg_switch_wal() - 1)")
  for i in $(seq 1 60); do [ -f "/srv/nucrm/wal/$SEG.gz" ] && break; sleep 1; done
  [ -f "/srv/nucrm/wal/$SEG.gz" ] && echo "production WAL archived up to $SEG" || echo "WARNING: $SEG not archived after 60s; recovery may stop earlier than the target" >&2
fi
install -d -o postgres -g postgres -m 700 "$D" "$D/data" "$D/sock"
sudo -u postgres tar -xzf "$BB/base.tar.gz" -C "$D/data"; sudo -u postgres tar -xzf "$BB/pg_wal.tar.gz" -C "$D/data/pg_wal"
sudo -u postgres tee -a "$D/data/postgresql.auto.conf" >/dev/null <<C
# --- scratch PITR cluster: never archives into, or listens like, production ---
archive_mode = 'off'
port = 5499
listen_addresses = ''
unix_socket_directories = '$D/sock'
restore_command = '/usr/local/bin/nucrm-wal-restore.sh %f %p'
recovery_target_time = '$TARGET'
recovery_target_action = 'promote'
C
for f in pg_hba.conf pg_ident.conf postgresql.conf; do [ -f "$D/data/$f" ] || sudo -u postgres touch "$D/data/$f"; done
grep -q '^local' "$D/data/pg_hba.conf" || echo 'local all postgres peer' | sudo -u postgres tee -a "$D/data/pg_hba.conf" >/dev/null
sudo -u postgres touch "$D/data/recovery.signal"
# Start and wait for the OUTCOME of recovery. The scratch server accepts read-only connections while it is still
# recovering, so pg_ctl's "started" means nothing here: success is "promoted", failure is a FATAL or exit.
recover() {
  rm -f "$D/recovery.log"
  sudo -u postgres $PGBIN/pg_ctl -D "$D/data" -l "$D/recovery.log" -t 300 start >/dev/null 2>&1 || true
  for i in $(seq 1 600); do
    if [ "$(sudo -u postgres psql -h $D/sock -p 5499 -Atqc 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; then return 0; fi
    if grep -q "recovery ended before configured recovery target was reached" "$D/recovery.log" 2>/dev/null; then sleep 2; return 2; fi
    if grep -qE "FATAL|PANIC" "$D/recovery.log" 2>/dev/null && [ ! -f "$D/data/postmaster.pid" ]; then return 1; fi
    sleep 1
  done
  return 1
}
set +e; recover; rc=$?; set -e
if [ $rc = 2 ]; then
  LAST=$(sed -n 's/.*last completed transaction was at log time //p' "$D/recovery.log" | tail -1)
  echo "NOTE: $TARGET is later than the newest archived transaction ($LAST)."
  echo "      Recovering to the END of the archive instead (everything up to $LAST)."
  sudo -u postgres sed -i "/^recovery_target_time = /d" "$D/data/postgresql.auto.conf"
  sudo -u postgres touch "$D/data/recovery.signal"
  set +e; recover; rc=$?; set -e
fi
if [ $rc != 0 ]; then echo "FAILED: scratch cluster did not finish recovery; recovery log:" >&2; tail -20 "$D/recovery.log" >&2; exit 5; fi
grep -E "recovery stopping|archive recovery complete|last completed transaction" "$D/recovery.log" | sed 's/^.*LOG: *//'
echo "READY: sudo -u postgres psql -h $D/sock -p 5499 -d nucrm"
