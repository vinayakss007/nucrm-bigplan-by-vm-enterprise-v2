import { describe, it, expect } from 'vitest';
import { readFileSync, statSync } from 'node:fs';

const compose = readFileSync('deploy/docker-compose.production.yml', 'utf8');
const start = compose.indexOf('\n  cron:\n');
const rest = compose.slice(start + 1);
const block = rest.slice(0, rest.slice(1).search(/\n  [a-z][\w-]*:\n/) + 1);

describe('#5465 the cron container follows the crontab on disk', () => {
  it('mounts the cron directory, never single files (a file mount pins the old inode)', () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain('- ./cron:/etc/nucrm-cron:ro');
    expect(block).not.toMatch(/\.\/cron\/[\w.-]+:\//);
  });

  it('starts through the entrypoint, which reloads the crontab when it changes', () => {
    expect(block).toContain('command: ["sh", "/etc/nucrm-cron/entrypoint.sh"]');
    const ep = readFileSync('deploy/cron/entrypoint.sh', 'utf8');
    expect(ep).toContain('ln -sf "$SRC/run-cron.sh" /usr/local/bin/run-cron.sh');
    expect(ep).toMatch(/crontab "\$SRC\/crontab"/);
    expect(ep).toMatch(/\[ "\$\(checksum\)" != "\$INSTALLED" \]/);
    expect(ep).toMatch(/kill -0 "\$CROND"/);
    expect(statSync('deploy/cron/entrypoint.sh').mode & 0o111).not.toBe(0);
  });
});
