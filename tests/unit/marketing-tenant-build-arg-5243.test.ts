/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5243 — `/contact` shows its form only when NEXT_PUBLIC_MARKETING_TENANT_ID is
 * set. A NEXT_PUBLIC_ value is inlined at `next build`, so setting it only in the
 * container's runtime env left the deployed page on the email-only fallback.
 * Pins that the Docker build can actually receive it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');

describe('#5243 NEXT_PUBLIC_MARKETING_TENANT_ID reaches the build', () => {
  const dockerfile = read('Dockerfile');

  it('the Dockerfile declares the build arg, empty by default', () => {
    expect(dockerfile).toMatch(/^ARG NEXT_PUBLIC_MARKETING_TENANT_ID=""$/m);
  });

  it('the build arg is exported into the same RUN that runs `npm run build`', () => {
    const run = dockerfile.slice(dockerfile.indexOf('RUN --mount=type=secret'), dockerfile.indexOf('npm run build'));
    expect(run).toContain('NEXT_PUBLIC_MARKETING_TENANT_ID=$NEXT_PUBLIC_MARKETING_TENANT_ID');
  });

  it('the production compose file passes it as a build arg, defaulting to empty', () => {
    expect(read('deploy/docker-compose.production.yml'))
      .toContain('NEXT_PUBLIC_MARKETING_TENANT_ID: "${NEXT_PUBLIC_MARKETING_TENANT_ID:-}"');
  });

  it('the production env template documents it as optional', () => {
    expect(read('deploy/.env.production')).toMatch(/^NEXT_PUBLIC_MARKETING_TENANT_ID=$/m);
  });
});
