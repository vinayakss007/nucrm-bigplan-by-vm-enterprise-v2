#!/bin/bash
# Restore the newest encrypted backup into a throwaway DB and compare. Exit non-zero if not restorable.
set -euo pipefail
set -a; . /srv/nucrm/app/.env.production.local; set +a
BACKUP_ENCRYPTION_KEY=${BACKUP_ENCRYPTION_KEY:-$(cat /etc/nucrm/backup.key)}; export BACKUP_ENCRYPTION_KEY
DIR=${BACKUP_LOCAL_DIR:-/srv/nucrm/backups}; F=$(ls -1t $DIR/nucrm_daily_*.dump.enc | head -1); umask 077
(cd $DIR && sha256sum -c "$(basename $F).sha256")
T=$(mktemp); trap 'rm -f $T; sudo -u postgres psql -qc "drop database if exists nucrm_verify" >/dev/null' EXIT
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_KEY -in "$F" -out $T
sudo -u postgres psql -qc "drop database if exists nucrm_verify" -c "create database nucrm_verify owner nucrm"
sudo -u postgres pg_restore --no-owner --role=nucrm -d nucrm_verify < $T 2>/dev/null || true
LIVE=$(psql "$BACKUP_DATABASE_URL" -Atc "select count(*) from pg_class where relkind='r' and relnamespace='public'::regnamespace")
GOT=$(sudo -u postgres psql -d nucrm_verify -Atc "select count(*) from pg_class where relkind='r' and relnamespace='public'::regnamespace")
MIG=$(sudo -u postgres psql -d nucrm_verify -Atc "select count(*) from drizzle.__drizzle_migrations")
[ "$LIVE" = "$GOT" ] || { echo "FATAL: tables live=$LIVE restored=$GOT" >&2; exit 5; }
echo "OK restore-verified $(basename $F): tables=$GOT migrations=$MIG"
