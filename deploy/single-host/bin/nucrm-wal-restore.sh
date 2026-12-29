#!/bin/bash
# PostgreSQL restore_command: nucrm-wal-restore.sh %f %p   (exit 1 = segment not archived, which ends recovery)
set -euo pipefail
SRC=/srv/nucrm/wal/$1.gz
[ -f "$SRC" ] || exit 1
gzip -dc "$SRC" > "$2"
