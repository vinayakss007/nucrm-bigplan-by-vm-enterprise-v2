# WAL archiving and point-in-time recovery (production host)

Without WAL archiving the nightly `pg_dump` (02:30) is the only recovery point, so a
failure late in the day loses up to 24 hours of data (database audit H2).
`deploy/postgres/postgresql.conf` turns archiving on. With `archive_timeout = 300`, the
data-loss window shrinks to about 5 minutes, as long as base backups and the archive are kept.

PostgreSQL runs on the host, not in Docker (see the header of
`deploy/docker-compose.production.yml`). The archive is therefore a host directory and has
no compose volume. The paths below assume Debian/Ubuntu with PostgreSQL 16. Adjust them
for your host.

## 1. One-time setup

```bash
# 1. Archive directory. Put it on a DIFFERENT filesystem from the data directory
#    if you can: then a full archive disk cannot also fill pg_wal.
sudo install -d -o postgres -g postgres -m 700 /var/lib/postgresql/wal-archive

# 2. The archiver script.
sudo install -o root -g root -m 755 deploy/postgres/nucrm-wal-archive.sh /usr/local/bin/nucrm-wal-archive

# 3. Apply deploy/postgres/postgresql.conf (or copy its "WAL archiving" block) and
#    restart. archive_mode only takes effect on restart.
sudo systemctl restart postgresql

# 4. Prove it: force a segment switch, then check that it arrived.
sudo -u postgres psql -c "SELECT pg_switch_wal();"
sleep 5
sudo -u postgres psql -c "SELECT archived_count, last_archived_wal, failed_count, last_failed_wal, last_failed_time FROM pg_stat_archiver;"
ls -lt /var/lib/postgresql/wal-archive | head
```

**Opt-out-safe default.** If step 2 is skipped, the `archive_command` logs
`nucrm-wal-archive is not installed; WAL segment … was NOT archived` to the server log
and reports success. WAL is then recycled as it was before, and nothing builds up in `pg_wal`.
To switch archiving off deliberately, set `archive_mode = off` and restart. Never set
`archive_command = ''` while `archive_mode = on`: PostgreSQL then keeps every segment until
a command is provided.

## 2. Base backups (required for PITR)

WAL replays on top of a physical base backup. A `pg_dump` file cannot be used for this.
Take a base backup daily, plus one right after step 1:

```bash
TS=$(date -u +%Y-%m-%dT%H-%M-%SZ)
sudo -u postgres pg_basebackup -D /var/lib/postgresql/basebackup/$TS -Ft -z -X stream \
  --checkpoint=fast -l "nucrm $TS" --manifest-checksums=SHA256
```

`deploy/single-host/bin/nucrm-basebackup.sh` does the same thing, plus retention, for the
single-host kit. Its paths are `/srv/nucrm/*`.

## 3. Retention and the disk-fill risk

The archive grows by your WAL volume every day, and nothing deletes it on its own. Keep
N base backups, then delete the WAL that is older than the oldest base backup you keep.
Never delete WAL that is newer than that backup.

```bash
KEEP=7; BASE=/var/lib/postgresql/basebackup; WAL=/var/lib/postgresql/wal-archive
ls -1d $BASE/20* | sort | head -n -$KEEP | xargs -r sudo rm -rf
OLDEST=$(ls -1d $BASE/20* | sort | head -1)
START=$(tar -xzOf "$OLDEST/base.tar.gz" backup_label | sed -n 's/^START WAL LOCATION: .* (file \([0-9A-F]\{24\}\)).*/\1/p')
[ -n "$START" ] && sudo -u postgres /usr/lib/postgresql/16/bin/pg_archivecleanup -x .gz "$WAL" "$START"
```

Run this after each base backup, for example from the same cron entry.

What happens when the archive cannot be written (disk full, unmounted, wrong owner):

- PostgreSQL keeps the segment in `pg_wal` and retries. Each failure is in the server log
  (`nucrm-wal-archive: FAILED …` and `archive command failed`) and in
  `pg_stat_archiver.failed_count`.
- `pg_wal` grows. If its filesystem drops below 10% free, the script **drops** segments
  with a `WARNING … DROPPING` line, and PostgreSQL keeps running. PITR is then broken from
  that segment until the next base backup. The fourth script argument sets the threshold.
- Watch `failed_count` and `last_failed_time` in `pg_stat_archiver`, the size of `pg_wal`,
  and the archive filesystem's free space. Treat any failure as an incident.

The archive is on the same host as the database, so it protects against bad writes and
deletes but not against losing the host. Section 3a copies it off the host.

## 3a. Off-host copy of the archive (#5307)

This is a documented procedure, not shipped automation: it needs object-storage
credentials and a second host to test, and neither exists in CI. Follow it by hand.

Why neither of the obvious places is used:

- **Not inside `archive_command`.** An upload in the archiver would make every segment
  wait on the network and put bucket credentials in the `postgres` user's environment.
  A slow or failing bucket would then fill `pg_wal` (section 3). The archiver stays local
  and fast; the copy runs beside it.
- **Not in the app's backup worker.** The worker runs in Docker and cannot see
  `/var/lib/postgresql/wal-archive` on the host. `lib/backups/offsite.ts`
  (`uploadBackupArtifact`) uploads one file the worker can read; it cannot read these.

The copy uses [rclone](https://rclone.org), which talks to AWS S3, Cloudflare R2 and MinIO
with the same settings the app reads (`S3_ENDPOINT`, `S3_REGION`, `BACKUP_BUCKET`).
Use a **separate access key** that can write and read the bucket but not delete objects,
and turn on bucket versioning (or Object Lock) so a compromised host cannot erase its own
off-site history. Put the bucket in a different account or provider from the host if you
can.

1. Install rclone: `sudo apt-get install -y rclone`.

2. Write the credentials to `/etc/nucrm/wal-offsite.env` (directory mode 700, file mode
   600, owner root). rclone reads remote settings from `RCLONE_CONFIG_<REMOTE>_<KEY>`
   variables; the remote is called `NUCRMOFF` here.

   ```ini
   RCLONE_CONFIG_NUCRMOFF_TYPE=s3
   # AWS, Cloudflare or Minio
   RCLONE_CONFIG_NUCRMOFF_PROVIDER=AWS
   RCLONE_CONFIG_NUCRMOFF_ACCESS_KEY_ID=<write-only key id>
   RCLONE_CONFIG_NUCRMOFF_SECRET_ACCESS_KEY=<secret>
   # Same values as S3_ENDPOINT and S3_REGION in the app env. Leave ENDPOINT empty for AWS.
   RCLONE_CONFIG_NUCRMOFF_ENDPOINT=
   RCLONE_CONFIG_NUCRMOFF_REGION=us-east-1
   # Do not try to create the bucket: the key has no right to, and should not.
   RCLONE_CONFIG_NUCRMOFF_NO_CHECK_BUCKET=true
   # BACKUP_BUCKET from the app env, plus a per-host prefix.
   WAL_OFFSITE_DEST=NUCRMOFF:<backup-bucket>/pg/<hostname>
   ```

3. Create `/etc/systemd/system/nucrm-wal-offsite.service`. It uses `copy`, never `sync`:
   a segment that section 3's cleanup deletes locally must stay off-site. `--immutable`
   refuses to overwrite an object whose content differs, the same rule
   `nucrm-wal-archive` applies locally. The exclude skips the archiver's in-flight
   `.<name>.gz.tmp.<pid>` files.

   ```ini
   [Unit]
   Description=Copy the PostgreSQL WAL archive and base backups off the host
   After=network-online.target
   Wants=network-online.target

   [Service]
   Type=oneshot
   EnvironmentFile=/etc/nucrm/wal-offsite.env
   ExecStart=/usr/bin/rclone copy --immutable --exclude '.*' --no-traverse /var/lib/postgresql/wal-archive ${WAL_OFFSITE_DEST}/wal-archive
   ExecStart=/usr/bin/rclone copy --immutable --exclude '.*' /var/lib/postgresql/basebackup ${WAL_OFFSITE_DEST}/basebackup
   ```

4. Create `/etc/systemd/system/nucrm-wal-offsite.timer`. Every 5 minutes matches
   `archive_timeout = 300`, so the off-site copy trails the local archive by about one
   interval.

   ```ini
   [Unit]
   Description=Copy the PostgreSQL WAL archive off the host every 5 minutes

   [Timer]
   OnBootSec=2min
   OnUnitActiveSec=5min
   Persistent=true

   [Install]
   WantedBy=timers.target
   ```

   Then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now nucrm-wal-offsite.timer`.

5. Prove it: force a segment, run the copy, and find that segment in the bucket.

   ```bash
   sudo -u postgres psql -c "SELECT pg_switch_wal();"
   sleep 5
   LAST=$(sudo -u postgres psql -Atc "SELECT last_archived_wal FROM pg_stat_archiver;")
   sudo systemctl start nucrm-wal-offsite.service
   sudo env LAST="$LAST" bash -c 'set -a; . /etc/nucrm/wal-offsite.env; rclone lsl "$WAL_OFFSITE_DEST/wal-archive" | grep "$LAST.gz"'
   ```

Watch it: `systemctl status nucrm-wal-offsite.service` must show that the last run exited 0,
and `journalctl -u nucrm-wal-offsite.service` holds rclone's errors. A failed run is
retried at the next timer tick and does not affect PostgreSQL. Treat a run that has failed
for more than an hour as an incident: the off-site copy is then that far behind.

To restore after losing the host, copy the bucket back to local directories first, then
follow section 4:

```bash
sudo bash -c 'set -a; . /etc/nucrm/wal-offsite.env
  rclone copy "$WAL_OFFSITE_DEST/wal-archive" /var/lib/postgresql/wal-archive
  rclone copy "$WAL_OFFSITE_DEST/basebackup" /var/lib/postgresql/basebackup'
sudo chown -R postgres:postgres /var/lib/postgresql/wal-archive /var/lib/postgresql/basebackup
```

The bucket keeps everything it is given, so add a lifecycle rule that expires objects
under `pg/<hostname>/` older than your retention (for example 35 days for 7 daily base
backups plus margin). Never expire WAL newer than the oldest base backup you keep.

## 4. Point-in-time restore

Recover into a **scratch cluster** first, check the data, and only then decide whether to
copy rows back or promote the scratch cluster to production. Never point recovery at
the live data directory before you have a copy of it.

```bash
TARGET='2026-12-30 14:05:00+00'          # last good moment, with time zone
PGBIN=/usr/lib/postgresql/16/bin; D=/var/lib/postgresql/pitr
# 1. Newest base backup that STARTED before the target.
BB=$(ls -1d /var/lib/postgresql/basebackup/20* | sort | tail -1)   # check its backup_label START TIME
# 2. Close the current segment so the newest WAL reaches the archive.
sudo -u postgres psql -c "SELECT pg_switch_wal();"
# 3. Unpack into a scratch data directory.
sudo install -d -o postgres -g postgres -m 700 $D $D/sock
sudo -u postgres tar -xzf $BB/base.tar.gz -C $D
sudo -u postgres tar -xzf $BB/pg_wal.tar.gz -C $D/pg_wal
# 4. Recovery settings. Scratch cluster: its own port, no TCP, never archives.
sudo -u postgres tee -a $D/postgresql.auto.conf >/dev/null <<EOF
archive_mode = 'off'
port = 5499
listen_addresses = ''
unix_socket_directories = '$D/sock'
restore_command = 'gzip -dc /var/lib/postgresql/wal-archive/%f.gz > "%p"'
recovery_target_time = '$TARGET'
recovery_target_action = 'promote'
EOF
sudo -u postgres touch $D/recovery.signal
# 5. Start it and wait until it reports promoted (pg_is_in_recovery() = f).
sudo -u postgres $PGBIN/pg_ctl -D $D -l $D/recovery.log start
sudo -u postgres psql -h $D/sock -p 5499 -c "SELECT pg_is_in_recovery();"
grep -E "recovery stopping|last completed transaction" $D/recovery.log
# 6. Inspect, then copy rows back, e.g.
#    sudo -u postgres pg_dump -h $D/sock -p 5499 -d nucrm -t contacts --data-only > rescued.sql
# 7. Remove it when done.
sudo -u postgres $PGBIN/pg_ctl -D $D -m fast stop && sudo rm -rf $D
```

To replace production with the recovered cluster instead, stop the app (`app`, `worker`,
`cron`), stop PostgreSQL, keep a copy of the old data directory, repeat steps 3 to 5 in the
real data directory without the scratch port and socket overrides, and start the app
again once `pg_is_in_recovery()` returns `f`. After a promotion, take a new base backup
straight away, because the timeline has changed.

Logical restores of a `pg_dump` artefact use the super-admin restore or
`scripts/restore-db.ts`. They are not covered here.
