#!/bin/bash
# PostgreSQL archive_command for the production host (deploy/postgres/postgresql.conf).
# Install as /usr/local/bin/nucrm-wal-archive (root:root, 0755). Postgres calls it as:
#   nucrm-wal-archive %p %f [archive_dir] [min_free_pct]
#
# Copies one WAL segment, gzip-compressed, into the archive directory atomically
# (tmp + fsync + rename). Same segment already archived with the same content ->
# success, so a retry after a crash is harmless. A DIFFERENT file under the same
# name is never overwritten, because that would silently break recovery.
#
# Exit 0 tells Postgres the segment is safe to recycle; anything else makes it
# keep the segment in pg_wal and retry. Every failure is written to stderr, which
# lands in the PostgreSQL server log, and counts in pg_stat_archiver.failed_count.
#
# Safety valve: while copies fail, pg_wal grows. If the filesystem holding pg_wal
# has less than min_free_pct (default 10) percent free, the segment is DROPPED with
# a warning and the script exits 0, so PostgreSQL keeps running instead of stopping
# on a full disk. PITR is then broken from that segment until the next base backup.
set -uo pipefail

SRC="${1:?usage: nucrm-wal-archive %p %f [archive_dir] [min_free_pct]}"
NAME="${2:?usage: nucrm-wal-archive %p %f [archive_dir] [min_free_pct]}"
DIR="${3:-/var/lib/postgresql/wal-archive}"
MIN_FREE_PCT="${4:-10}"
DST="$DIR/$NAME.gz"
TMP="$DIR/.$NAME.gz.tmp.$$"

log() { echo "nucrm-wal-archive: $*" >&2; }

fail() {
  rm -f "$TMP" 2>/dev/null
  log "FAILED to archive $NAME: $1"
  used=$(df -P "$SRC" 2>/dev/null | awk 'NR == 2 { sub("%", "", $5); print $5 }')
  if [ -n "$used" ] && [ $((100 - used)) -lt "$MIN_FREE_PCT" ]; then
    log "WARNING: the pg_wal filesystem has $((100 - used))% free (< ${MIN_FREE_PCT}%). DROPPING $NAME so PostgreSQL does not stop on a full disk. Point-in-time recovery is broken from this segment until the next base backup. Fix the archive and take a base backup."
    exit 0
  fi
  exit 1
}

[ -d "$DIR" ] || fail "archive directory $DIR does not exist (is the archive filesystem mounted?)"
[ -f "$SRC" ] || fail "source segment $SRC does not exist"

if [ -f "$DST" ]; then
  if gzip -dc "$DST" 2>/dev/null | cmp -s - "$SRC"; then exit 0; fi
  fail "$DST already exists with DIFFERENT content; refusing to overwrite"
fi

gzip -c "$SRC" > "$TMP" || fail "could not write $TMP (archive disk full or not writable?)"
sync "$TMP" || fail "fsync of $TMP failed"
mv "$TMP" "$DST" || fail "rename to $DST failed"
sync "$DIR" || log "warning: fsync of $DIR failed after archiving $NAME"
exit 0
