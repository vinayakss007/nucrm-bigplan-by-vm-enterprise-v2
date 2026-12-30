import { describe, it, expect, beforeEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

/**
 * Database audit H2: the production Postgres config had no WAL archiving, so
 * the nightly pg_dump was the only recovery point (up to 24 h of data loss).
 * These tests pin the config and run the archiver script for real.
 */

const CONF = readFileSync('deploy/postgres/postgresql.conf', 'utf8');
const SCRIPT = path.resolve('deploy/postgres/nucrm-wal-archive.sh');

const setting = (name: string): string | undefined => {
  const m = new RegExp(`^${name}\\s*=\\s*(.+)$`, 'm').exec(CONF);
  return m?.[1]?.trim();
};

describe('postgresql.conf WAL archiving', () => {
  it('turns archiving on with a 5-minute archive_timeout on a replica-level WAL', () => {
    expect(setting('wal_level')).toBe('replica');
    expect(setting('archive_mode')).toBe('on');
    expect(setting('archive_timeout')).toBe('300');
    expect(setting('archive_command')).toContain('/usr/local/bin/nucrm-wal-archive "%p" "%f"');
  });

  it('never ships an empty archive_command, which would make Postgres keep every segment', () => {
    expect(setting('archive_command')).not.toBe("''");
  });

  it('is opt-out-safe: with the script not installed the command logs and reports success', () => {
    const raw = setting('archive_command')!;
    const cmd = raw.slice(1, -1).replace(/''/g, "'")
      .replace(/\/usr\/local\/bin\/nucrm-wal-archive/g, '/nonexistent/nucrm-wal-archive')
      .replace(/%p/g, 'pg_wal/000000010000000000000001')
      .replace(/%f/g, '000000010000000000000001');
    const res = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' });
    expect(res.status).toBe(0);
    expect(res.stderr).toMatch(/not installed; WAL segment 000000010000000000000001 was NOT archived/);
  });

  it('documents setup, retention, the disk-fill risk and PITR restore steps', () => {
    const doc = readFileSync('deploy/postgres/WAL-ARCHIVING.md', 'utf8');
    for (const needle of ['pg_basebackup', 'pg_archivecleanup', 'pg_stat_archiver', 'restore_command', 'recovery_target_time', 'DROPPING']) {
      expect(doc).toContain(needle);
    }
  });
});

describe('nucrm-wal-archive.sh', () => {
  let root: string;
  let archive: string;
  let seg: string;
  const NAME = '00000001000000000000000A';
  const run = (args: string[]) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8' });

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'wal-'));
    archive = path.join(root, 'archive');
    mkdirSync(archive);
    mkdirSync(path.join(root, 'pg_wal'));
    seg = path.join(root, 'pg_wal', NAME);
    writeFileSync(seg, Buffer.alloc(64 * 1024, 7));
  });

  it('archives a segment gzip-compressed and byte-identical, leaving no temp file', () => {
    const res = run([seg, NAME, archive, '0']);
    expect(res.status).toBe(0);
    expect(readdirSync(archive)).toEqual([`${NAME}.gz`]);
    expect(gunzipSync(readFileSync(path.join(archive, `${NAME}.gz`))).equals(readFileSync(seg))).toBe(true);
  });

  it('treats a retry of the same segment as success', () => {
    expect(run([seg, NAME, archive, '0']).status).toBe(0);
    expect(run([seg, NAME, archive, '0']).status).toBe(0);
  });

  it('refuses to overwrite a different segment under the same name', () => {
    expect(run([seg, NAME, archive, '0']).status).toBe(0);
    writeFileSync(seg, Buffer.alloc(64 * 1024, 9));
    const res = run([seg, NAME, archive, '0']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/DIFFERENT content/);
  });

  it('fails loudly (non-zero, so Postgres keeps the segment) when the archive dir is missing', () => {
    rmSync(archive, { recursive: true });
    const res = run([seg, NAME, archive, '0']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/FAILED to archive .*does not exist/);
  });

  it('drops the segment with a warning instead of filling pg_wal when free space is below the threshold', () => {
    rmSync(archive, { recursive: true });
    // 101% can never be met, so the valve always opens: simulates a nearly full disk.
    const res = run([seg, NAME, archive, '101']);
    expect(res.status).toBe(0);
    expect(res.stderr).toMatch(/WARNING: .*DROPPING 00000001000000000000000A/);
    expect(existsSync(archive)).toBe(false);
  });
});
