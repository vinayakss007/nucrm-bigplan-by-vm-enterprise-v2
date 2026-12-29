import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';

/**
 * Preflight must refuse a production start when mail would "send" but never arrive: a local mail sink,
 * a placeholder sender domain, or links built from localhost / plain HTTP. All four were live on the
 * production VM (2026-12-29) and the old preflight passed them.
 */
function preflight(env: Record<string, string>): string {
  try {
    return execFileSync('npx', ['tsx', 'scripts/preflight.ts'], {
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_ENV: 'production', ...env },
      encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return `${err.stdout ?? ''}${err.stderr ?? ''}`;
  }
}

describe('preflight: email deliverability (production)', () => {
  it('fails a local mail sink, a placeholder sender and localhost / http base URLs', () => {
    const out = preflight({ SMTP_HOST: '127.0.0.1', SMTP_FROM_EMAIL: 'noreply@yourdomain.com', APP_URL: 'http://localhost:3000', NEXT_PUBLIC_APP_URL: 'http://203.0.113.9' });
    expect(out).toMatch(/\[FAIL\] email:delivery .*local mail sink/);
    expect(out).toMatch(/\[FAIL\] email:from .*placeholder domain/);
    expect(out).toMatch(/\[FAIL\] url:APP_URL .*points at this machine/);
    expect(out).toMatch(/\[FAIL\] url:NEXT_PUBLIC_APP_URL .*plain HTTP/);
  }, 120_000);

  it('passes a real SMTP host, a real sender domain and HTTPS URLs', () => {
    const out = preflight({ SMTP_HOST: 'smtp.resend.com', SMTP_FROM_EMAIL: 'noreply@acme-crm.com', APP_URL: 'https://app.acme-crm.com', NEXT_PUBLIC_APP_URL: 'https://app.acme-crm.com' });
    expect(out).toMatch(/\[ok {2}\] email:from/);
    expect(out).toMatch(/\[ok {2}\] url:APP_URL/);
    expect(out).not.toMatch(/email:delivery/);
  }, 120_000);
});
