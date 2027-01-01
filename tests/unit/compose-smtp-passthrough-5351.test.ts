import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const VARS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM_NAME', 'SMTP_FROM_EMAIL'];

describe('#5351 production compose passes the SMTP fallback settings to the senders', () => {
  const yml = readFileSync('deploy/docker-compose.production.yml', 'utf8');
  it.each(['app', 'worker'])('the %s service receives every SMTP_* variable', (service) => {
    const start = yml.indexOf(`\n  ${service}:\n`);
    expect(start).toBeGreaterThan(-1);
    const rest = yml.slice(start + 1);
    const end = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
    const block = end === -1 ? rest : rest.slice(0, end + 1);
    for (const v of VARS) expect(block, `${service} is missing ${v}`).toContain(`- ${v}=`);
  });
});
