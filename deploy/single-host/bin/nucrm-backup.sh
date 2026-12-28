#!/bin/bash
# NuCRM nightly backup: dump -> verify -> encrypt -> checksum -> prune. Fails loudly (non-zero) on ANY problem.
set -euo pipefail
ENVF=/srv/nucrm/app/.env.production.local
set -a; . "$ENVF"; set +a
DIR=${BACKUP_LOCAL_DIR:-/srv/nucrm/backups}; KEEP_DAYS=${KEEP_DAYS:-14}
TS=$(date -u +%Y-%m-%dT%H-%M-%SZ); RAW=$DIR/.nucrm_$TS.dump; OUT=$DIR/nucrm_daily_$TS.dump.enc
umask 077; install -d -m 700 "$DIR"; trap 'rm -f "$RAW"' EXIT
# 1. pre-flight: backup role must be able to read EVERY table (new migrations can add tables it cannot read)
MISSING=$(psql "$BACKUP_DATABASE_URL" -Atc "select count(*) from pg_class c where relkind in ('r','p') and relnamespace in ('public'::regnamespace,'drizzle'::regnamespace) and not has_table_privilege(c.oid,'SELECT')")
[ "$MISSING" = 0 ] || { echo "FATAL: backup role cannot read $MISSING table(s)" >&2; exit 2; }
# 2. dump + structural verification
pg_dump "$BACKUP_DATABASE_URL" -Fc -Z6 --no-owner -f "$RAW"
N=$(pg_restore -l "$RAW" | wc -l); [ "$N" -gt 1000 ] || { echo "FATAL: dump has only $N entries" >&2; exit 3; }
# 3. row-count manifest of the live DB (compared during restore drill)
psql "$BACKUP_DATABASE_URL" -Atc "select 'tenants',count(*) from tenants" > "$OUT.manifest"
# 4. encrypt (AES-256, PBKDF2) + checksum
BACKUP_ENCRYPTION_KEY=${BACKUP_ENCRYPTION_KEY:-$(cat /etc/nucrm/backup.key)}; export BACKUP_ENCRYPTION_KEY
[ -n "${BACKUP_ENCRYPTION_KEY:-}" ] || { echo "FATAL: BACKUP_ENCRYPTION_KEY not set" >&2; exit 4; }
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_ENCRYPTION_KEY -in "$RAW" -out "$OUT"
(cd "$DIR" && sha256sum "$(basename "$OUT")" > "$OUT.sha256")
# 5. prune old
find "$DIR" -name 'nucrm_daily_*' -mtime +"$KEEP_DAYS" -delete
# 6. off-site hook (enabled when BACKUP_OFFSITE_CMD is configured)
[ -z "${BACKUP_OFFSITE_CMD:-}" ] || eval "$BACKUP_OFFSITE_CMD \"$OUT\" \"$OUT.sha256\""
echo "OK backup $OUT entries=$N size=$(stat -c %s "$OUT")"
