import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('#5289 realtime can resolve host.docker.internal like app and worker', () => {
  it('the realtime service declares the host-gateway mapping', () => {
    const yml = readFileSync('deploy/docker-compose.production.yml', 'utf8');
    const start = yml.indexOf('\n  realtime:\n');
    expect(start).toBeGreaterThan(-1);
    const rest = yml.slice(start + 1);
    const end = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
    const block = end === -1 ? rest : rest.slice(0, end + 1);
    expect(block).toContain('host.docker.internal:host-gateway');
  });
});
