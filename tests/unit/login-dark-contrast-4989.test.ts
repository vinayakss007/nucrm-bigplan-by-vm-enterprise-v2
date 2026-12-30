/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4989 — the login card is light-only (white background in either OS scheme), but
 * the "Remember me" label carried `dark:text-slate-400`, so a dark preference painted
 * #94a3b8 on #ffffff (2.56:1, axe color-contrast). The card has no dark surface, so no
 * dark-only text or control colours belong on it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(process.cwd(), 'app/auth/login/login-form.tsx'), 'utf8');

describe('#4989 login form under a dark OS preference', () => {
  it('has no dark-only colour variants on the light card', () => {
    expect(src).not.toMatch(/dark:(text|bg|border)-/);
  });

  it('keeps the readable light colour on "Remember me"', () => {
    expect(src).toMatch(/className="text-sm text-slate-600">Remember me</);
  });
});
