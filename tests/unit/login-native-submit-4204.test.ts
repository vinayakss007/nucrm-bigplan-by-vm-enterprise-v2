import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4204: sign-in must go through native form submission. */
const source = readFileSync('app/auth/login/login-form.tsx', 'utf-8');

describe('login form native submission (#4204)', () => {
  it('submits the form instead of swallowing the event', () => {
    expect(source).toContain('onSubmit={handleLogin}');
    expect(source).not.toContain('onSubmit={(e) => e.preventDefault()}');
    expect(source).toContain('event?.preventDefault()');
  });

  it('uses a submit button and keeps the visibility toggle a button', () => {
    const submit = source.slice(source.indexOf('<button\n                type="submit"'));
    expect(submit).toContain('type="submit"');
    expect(source).not.toContain('onClick={handleLogin}');
    expect(source).toContain("aria-label={showPassword ? 'Hide password' : 'Show password'}");
  });

  it('does not handle Enter only on the password field', () => {
    expect(source).not.toContain("e.key === 'Enter' && handleLogin()");
  });
});
