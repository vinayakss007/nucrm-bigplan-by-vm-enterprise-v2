/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Auth pages audit: the login and signup pages made claims the product cannot
 * back (a "free forever" plan where signup starts a trial, invented usage
 * stats, a made-up testimonial, a SOC 2 badge with no attestation, "256-bit
 * encryption" while TLS negotiates AES-128 first). They also used violet links
 * and a black button while the marketing site they are reached from is copper.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TRIAL_DAYS } from '@/lib/billing/trial';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const login = read('app/auth/login/login-form.tsx');
const signup = read('app/auth/signup/page.tsx');

const REMOVED_CLAIMS: RegExp[] = [
  /free forever/i,
  /no time limit/i,
  /500\+/,
  /10K\+/,
  /99\.9%/,
  /Sarah Chen/,
  /Acme Corp<\/p>|VP of Sales/,
  /40%/,
  /SOC\s*2/i,
  /256-bit/,
  /AI insights/i,
  /Sign up free/,
];

describe('auth pages make no unbacked claims', () => {
  for (const [name, src] of [['login', login], ['signup', signup]] as const) {
    it(`${name} drops every removed claim`, () => {
      for (const claim of REMOVED_CLAIMS) expect(src, String(claim)).not.toMatch(claim);
    });
  }

  it('signup states the trial length from the shared constant', () => {
    expect(signup).toContain("import { DEFAULT_TRIAL_DAYS } from '@/lib/billing/trial'");
    expect(signup).toContain('`${DEFAULT_TRIAL_DAYS}-day free trial. No credit card required.`');
  });

  it('the constant matches the signup handler fallback', () => {
    const handler = read('lib/auth/api-handlers.ts');
    expect(handler).toContain(`process.env.DEFAULT_TRIAL_DAYS ?? '${DEFAULT_TRIAL_DAYS}'`);
  });
});

describe('auth pages use the marketing copper palette', () => {
  for (const [name, src] of [['login', login], ['signup', signup]] as const) {
    it(`${name} has no violet accents or black primary button`, () => {
      expect(src).not.toMatch(/violet-|indigo-/);
      expect(src).not.toContain('bg-slate-900 text-white');
      expect(src).toContain('bg-[#a94f32] text-white');
      expect(src).toContain('accent-[#a94f32] [color-scheme:light]');
    });
  }
});

describe('signup form fixes', () => {
  it('centres the show-password button inside the input', () => {
    expect(signup).toMatch(/absolute right-3 top-1\/2 -translate-y-1\/2[^"]*"\s*>\s*\{showPassword/);
  });

  it('keeps the button disabled until terms are accepted and says why', () => {
    expect(signup).toContain('disabled={loading || !agreedToTerms}');
    expect(signup).toContain('disabled:bg-[#efe1d2] disabled:text-[#743e2b]');
    expect(signup).toContain('Accept the terms to continue');
  });
});
