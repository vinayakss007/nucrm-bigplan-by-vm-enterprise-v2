import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const DIR = 'deploy/single-host';
const units = readdirSync(join(DIR, 'systemd')).filter((f) => f.endsWith('.service'));
const read = (p: string) => readFileSync(join(DIR, p), 'utf8');

describe('deploy/single-host', () => {
  it('ships the app, worker, realtime, cron, backup and watchdog units', () => {
    for (const u of ['nucrm-web', 'nucrm-worker', 'nucrm-realtime', 'nucrm-cron', 'nucrm-backup', 'nucrm-watchdog']) {
      expect(units).toContain(`${u}.service`);
    }
  });

  it('every long-running service restarts on failure', () => {
    for (const u of units) {
      const text = read(`systemd/${u}`);
      if (/Type=oneshot/.test(text)) continue; // timers drive the oneshots
      expect(text, u).toMatch(/^Restart=always$/m);
    }
  });

  it('Postgres, Redis and nginx get a restart override', () => {
    for (const u of ['postgresql@18-main', 'redis-server', 'nginx']) {
      expect(read(`systemd/overrides/${u}.restart.conf`)).toMatch(/^Restart=always$/m);
    }
  });

  it('the web app listens on loopback only (nginx is the public entry)', () => {
    expect(read('systemd/nucrm-web.service')).toMatch(/-H 127\.0\.0\.1/);
  });

  it('backup verifies a restore and refuses to run when the backup role cannot read every table', () => {
    expect(read('systemd/nucrm-backup.service')).toMatch(/ExecStartPost=.*nucrm-backup-verify\.sh/);
    expect(read('bin/nucrm-backup.sh')).toMatch(/has_table_privilege/);
    expect(read('bin/nucrm-backup.sh')).toMatch(/openssl enc -aes-256/);
  });

  it('PITR: WAL archiving never overwrites a different segment, base backups prune WAL, restore never targets production', () => {
    const arch = read('bin/nucrm-wal-archive.sh');
    expect(arch).toMatch(/cmp -s/);
    expect(arch).toMatch(/refusing to overwrite/);
    expect(arch).toMatch(/mv "\$TMP" "\$DST"/);
    expect(read('bin/nucrm-basebackup.sh')).toMatch(/pg_archivecleanup/);
    const restore = read('bin/nucrm-pitr-restore.sh');
    expect(restore).toMatch(/archive_mode = 'off'/);
    expect(restore).toMatch(/port = 5499/);
    expect(restore).toMatch(/recovery ended before configured recovery target was reached/);
    expect(read('etc/postgresql-pitr.sql')).toMatch(/archive_command = '\/usr\/local\/bin\/nucrm-wal-archive\.sh %p %f'/);
    expect(read('bin/nucrm-watchdog.sh')).toMatch(/pg_stat_archiver/);
  });

  it('watchdog never restarts a web that is still starting (grace period) and ignores sim units', () => {
    const w = read('bin/nucrm-watchdog.sh');
    expect(w).toMatch(/ActiveEnterTimestampMonotonic/);
    expect(w).toMatch(/-lt 120/);
    expect(w).toMatch(/grep -v '\^nucrm-sim-'/);
  });

  it('shell scripts parse', () => {
    for (const f of readdirSync(join(DIR, 'bin'))) execFileSync('bash', ['-n', join(DIR, 'bin', f)]);
  });

  it('contains no secrets', () => {
    const all = [...units.map((u) => read(`systemd/${u}`)), ...readdirSync(join(DIR, 'bin')).map((f) => read(`bin/${f}`)), read('etc/alert.env.example')].join('\n');
    expect(all).not.toMatch(/ghp_|github_pat_|AKIA[0-9A-Z]{12}|BEGIN [A-Z ]*PRIVATE KEY/);
    expect(read('etc/alert.env.example')).toMatch(/^NUCRM_ALERT_WEBHOOK=$/m);
  });
});
