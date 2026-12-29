# Single-host production layout (one VM: Postgres, Redis, nginx, app, worker)

Everything here was exercised on the production VM on 2026-12-28. It is the configuration the host runs,
with paths normalised to `/srv/nucrm/app` (the checkout) and `/usr/local/bin/node`. Adjust both if your
layout differs.

## What it gives you

| Piece                                                              | Behaviour                                                                                                                                                                           | Verified by                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `systemd/nucrm-{web,worker,realtime,cron}.service`                 | supervised, `Restart=always`, web bound to `127.0.0.1:3001` only (nginx is the only public entry)                                                                                   | `kill -9` of each: back in < 10 s                  |
| `systemd/overrides/*.restart.conf`                                 | Postgres, Redis and nginx restart on crash (the distro units do not)                                                                                                                | postmaster `kill -9`: crash recovery, no data loss |
| `systemd/nucrm-backup.{service,timer}` + `bin/nucrm-backup*.sh`    | nightly `pg_dump` (BYPASSRLS role) -> AES-256 -> sha256 -> **restore into a scratch DB and compare table counts** -> prune; fails loudly if the backup role cannot read every table | restore-verified: 232 tables, 163 migrations       |
| `systemd/nucrm-watchdog.{service,timer}` + `bin/nucrm-watchdog.sh` | every minute: restart a _hung_ web (process alive, health failing), alert on DB down, disk > 85 %, newest backup > 26 h, failed units                                               | web `SIGSTOP`: restarted automatically in ~85 s    |
| `etc/60-nucrm-hardening.conf`                                      | SSH: root key-only, `MaxAuthTries 3`, no X11                                                                                                                                        | `sshd -t`                                          |
| `etc/nucrm-sshd.local`                                             | fail2ban sshd jail (the host saw 1,794 failed logins in 24 h)                                                                                                                       | `fail2ban-client status sshd`                      |
| `etc/90-nucrm-swap.conf`                                           | 4 GB swap, `swappiness=10`: a build no longer starves production (#5091-#5093)                                                                                                      |                                                    |
| `nucrm-s3`, `nucrm-mailpit`                                        | **interim** local S3 and mail sink. Replace with real object storage and SMTP/Resend before real customers                                                                          |                                                    |

## Install

```bash
sudo install -m 644 systemd/*.service systemd/*.timer /etc/systemd/system/
for u in postgresql@18-main redis-server nginx; do sudo install -D -m 644 systemd/overrides/$u.restart.conf /etc/systemd/system/$u.service.d/restart.conf; done
sudo install -m 700 bin/*.sh /usr/local/bin/
sudo install -D -m 600 etc/alert.env.example /etc/nucrm/alert.env           # set NUCRM_ALERT_WEBHOOK
sudo install -m 644 etc/60-nucrm-hardening.conf /etc/ssh/sshd_config.d/ && sudo sshd -t && sudo systemctl reload ssh
sudo install -m 644 etc/nucrm-sshd.local /etc/fail2ban/jail.d/ && sudo systemctl restart fail2ban
sudo install -m 644 etc/logrotate-nucrm /etc/logrotate.d/nucrm
sudo -u postgres psql -f etc/postgresql-pitr.sql && sudo install -d -o postgres -g postgres -m 700 /srv/nucrm/wal /srv/nucrm/basebackup && sudo systemctl restart postgresql
sudo install -m 644 etc/90-nucrm-swap.conf /etc/sysctl.d/ && sudo sysctl --system
sudo install -D -m 644 etc/journald-nucrm.conf /etc/systemd/journald.conf.d/nucrm.conf
( umask 077; sudo sh -c 'openssl rand -base64 48 > /etc/nucrm/backup.key' )   # COPY THIS OFF THE HOST
sudo systemctl daemon-reload
sudo systemctl enable --now nucrm-web nucrm-worker nucrm-realtime nucrm-cron nucrm-backup.timer nucrm-basebackup.timer nucrm-watchdog.timer
sudo /usr/local/bin/nucrm-basebackup.sh   # first base backup: PITR starts from here
```

Firewall (ufw): allow 22 and 80/443 only; Postgres, Redis, the app (3001) and realtime (4001) listen on loopback.

## Point-in-time recovery (runbook)

Someone deleted or corrupted data at 14:05? Recover a copy as it was at 14:04, _next to_ production:

```bash
sudo nucrm-pitr-restore.sh "2026-12-29 14:04:00+00"     # newest base backup before the target + archived WAL
sudo -u postgres psql -h /srv/nucrm/pitr/sock -p 5499 -d nucrm         # inspect
sudo -u postgres pg_dump -h /srv/nucrm/pitr/sock -p 5499 -d nucrm -t contacts --data-only > rescued.sql   # copy rows back selectively
sudo nucrm-pitr-restore.sh --stop
```

The tool first closes and archives production's current WAL segment, so "two minutes ago" is reachable.
If the target is later than the newest archived transaction it says so and recovers to the end of the archive.
Replacing production wholesale is a separate, deliberate decision: stop the app, restore, re-point, and take a new base backup.

## Environment files

Next.js loads `.env.production.local` **then** `.env.local`; a key that is present but _empty_ in the first
file blanks the value from the second. The worker and cron load only `.env.local`
(`scripts/load-env.mjs`). On 2026-12-28 this left the production web process with no S3 config
(document upload/download returned 503) while the worker had one. Keep the two files consistent, or
better, keep one file and point both at it.

## Before real customer data

- off-site copy of the encrypted backups, the base backups and the WAL archive (today all on the same disk as the database) and of `/etc/nucrm/backup.key` (without it the backups cannot be decrypted)
- real object storage (versioned bucket) instead of `nucrm-s3`; real SMTP/Resend instead of `nucrm-mailpit`
- TLS on 443 with a real domain; `APP_URL` / `NEXT_PUBLIC_APP_URL` set to it
- build in CI and ship the artefact; do not build on an 8 GB production host
