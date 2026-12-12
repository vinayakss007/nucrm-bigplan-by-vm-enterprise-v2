/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4589 — `deploy/nginx/nginx-production.conf` routes `/socket.io/` to the
 * `nucrm_realtime` upstream (`realtime:4001`), but production compose defined
 * no `realtime` service, so the hostname never resolved and nginx failed at
 * load while live notifications stayed dead. The preprod compose already
 * carried the service; this pins the production file to the same contract.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const ROOT = join(import.meta.dirname!, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

type Service = {
  command?: string[];
  environment?: string[];
  expose?: string[];
  ports?: string[];
  healthcheck?: { test: string[] };
  depends_on?: Record<string, { condition?: string }>;
};

const prod = parse(read('deploy/docker-compose.production.yml')) as { services: Record<string, Service> };
const preprod = parse(read('deploy/docker-compose.preprod.yml')) as { services: Record<string, Service> };
const nginxConf = read('deploy/nginx/nginx-production.conf');

describe('#4589 production realtime service', () => {
  it('exists so the nginx nucrm_realtime upstream resolves', () => {
    expect(nginxConf).toMatch(/upstream nucrm_realtime \{[^}]*server realtime:4001/);
    expect(prod.services.realtime).toBeDefined();
    expect(preprod.services.realtime).toBeDefined();
  });

  it('runs realtime.ts bound on the bridge network, exposed internally only', () => {
    const rt = prod.services.realtime!;
    expect(rt.command?.join(' ')).toContain('realtime.ts');
    const env = rt.environment ?? [];
    expect(env).toContain('REALTIME_HOST=0.0.0.0');
    expect(env).toContain('REALTIME_PORT=4001');
    expect(rt.expose).toContain('4001');
    expect(rt.ports).toBeUndefined();
  });

  it('waits for Redis and reports health on /healthz', () => {
    const rt = prod.services.realtime!;
    expect(rt.depends_on?.redis?.condition).toBe('service_healthy');
    expect(rt.healthcheck?.test.join(' ')).toContain('/healthz');
  });
});
