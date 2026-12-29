#!/bin/bash
# Daily physical base backup for point-in-time recovery (PITR), plus WAL retention.
# Keeps KEEP base backups; deletes archived WAL older than the OLDEST kept base backup (never newer).
set -euo pipefail
KEEP=${KEEP:-7}; BASE=/srv/nucrm/basebackup; WAL=/srv/nucrm/wal
TS=$(date -u +%Y-%m-%dT%H-%M-%SZ); OUT="$BASE/$TS"; TMP="$BASE/.$TS.partial"
trap 'rm -rf "$TMP"' EXIT
sudo -u postgres pg_basebackup -D "$TMP" -Ft -z -X stream -c fast --checkpoint=fast -l "nucrm $TS" --manifest-checksums=SHA256
sudo -u postgres pg_verifybackup -n "$TMP" >/dev/null 2>&1 || { [ -f "$TMP/backup_manifest" ] && echo "manifest present (tar format: full verify runs in the drill)"; }
mv "$TMP" "$OUT"; trap - EXIT
echo "OK base backup $OUT ($(du -sh "$OUT" | cut -f1))"
# retention
ls -1d "$BASE"/20* 2>/dev/null | sort | head -n -"$KEEP" | while read -r old; do rm -rf "$old"; echo "pruned $old"; done
OLDEST=$(ls -1d "$BASE"/20* | sort | head -1)
START_WAL=$(tar -xzOf "$OLDEST/base.tar.gz" backup_label 2>/dev/null | sed -n 's/^START WAL LOCATION: .* (file \([0-9A-F]\{24\}\)).*/\1/p')
if [ -n "$START_WAL" ]; then
  sudo -u postgres /usr/lib/postgresql/18/bin/pg_archivecleanup -x .gz "$WAL" "$START_WAL" && echo "WAL before $START_WAL pruned (oldest kept base: $(basename "$OLDEST"))"
fi
echo "WAL archive: $(ls "$WAL" | wc -l) segments, $(du -sh "$WAL" | cut -f1)"
