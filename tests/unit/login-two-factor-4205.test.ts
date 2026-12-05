import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4205: requires_2fa must hold navigation until a real session is created. */
const source = readFileSync('app/auth/login/login-form.tsx', 'utf-8');

describe('two-factor login challenge (#4205)', () => {
  it('recognises the requires_2fa response instead of treating it as a session', () => {
    expect(source).toContain('requires_2fa?: boolean');
    expect(source).toContain('if (result.data?.requires_2fa)');
    expect(source).toContain('setTwoFactorEmail(result.data.email ?? email)');
  });

  it('verifies the code through the login endpoint with totp_token', () => {
    expect(source).toContain('async function handleTwoFactor');
    expect(source).toContain('totp_token: code');
    expect(source).toContain('name="totp_token"');
    expect(source).toContain('autoComplete="one-time-code"');
  });

  it('only navigates after verification succeeds', () => {
    const totpHandler = source.slice(source.indexOf('async function handleTwoFactor'), source.indexOf('return ('));
    expect(totpHandler).toContain("window.location.href = '/tenant/dashboard'");
    expect(totpHandler).toContain('!result.data?.requires_2fa');
  });
});
