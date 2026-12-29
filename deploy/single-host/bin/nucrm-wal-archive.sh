#!/bin/bash
# PostgreSQL archive_command: nucrm-wal-archive.sh %p %f
# Compresses one WAL segment into /srv/nucrm/wal atomically (tmp + fsync + rename).
# Never overwrites a DIFFERENT segment of the same name (that would silently break recovery):
#   same content already archived -> success (retry after a crash); different content -> fail loudly.
set -euo pipefail
SRC="$1"; NAME="$2"; DIR=/srv/nucrm/wal; DST="$DIR/$NAME.gz"
if [ -f "$DST" ]; then
  if gzip -dc "$DST" | cmp -s - "$SRC"; then exit 0; fi
  echo "nucrm-wal-archive: $DST exists with DIFFERENT content, refusing to overwrite" >&2; exit 1
fi
TMP="$DIR/.$NAME.gz.tmp.$$"
gzip -c "$SRC" > "$TMP"
sync "$TMP"
mv "$TMP" "$DST"
sync "$DIR"
