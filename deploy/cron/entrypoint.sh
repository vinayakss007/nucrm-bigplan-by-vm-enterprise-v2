#!/bin/sh
# NuCRM cron container entrypoint (#5465).
#
# The compose file mounts the whole deploy/cron directory at /etc/nucrm-cron.
# It used to bind-mount crontab and run-cron.sh as single files, and a
# single-file bind mount pins the file's inode at container start: `git pull`
# writes a new file, so the container kept running the old schedule until it
# was recreated. A directory mount always shows the current file, so:
#   - run-cron.sh is reached through a symlink into the mounted directory;
#   - the crontab is installed at start and reinstalled within a minute of any
#     change (busybox `crontab FILE` makes crond re-read it).
set -eu
SRC=/etc/nucrm-cron

ln -sf "$SRC/run-cron.sh" /usr/local/bin/run-cron.sh

checksum() { md5sum "$SRC/crontab" | cut -d' ' -f1; }
install_crontab() {
  crontab "$SRC/crontab"
  INSTALLED=$(checksum)
  echo "[cron-entrypoint] crontab installed ($INSTALLED)"
}

install_crontab
crond -f -l 2 &
CROND=$!

while sleep 60; do
  if ! kill -0 "$CROND" 2>/dev/null; then
    echo "[cron-entrypoint] crond exited; stopping so the restart policy brings it back" >&2
    exit 1
  fi
  if [ "$(checksum)" != "$INSTALLED" ]; then
    echo "[cron-entrypoint] crontab changed on disk; reloading"
    install_crontab
  fi
done
