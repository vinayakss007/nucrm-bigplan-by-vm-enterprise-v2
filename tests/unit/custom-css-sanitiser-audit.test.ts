/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5310 follow-up: the first --brand-* filter deleted dangerous characters and
 * kept what was left, so escapes and nesting rebuilt what it removed. Each
 * declaration is now checked and dropped whole. These are the bypasses.
 */
import { describe, it, expect } from 'vitest';
import {
  sanitizeCustomCss, generateCSSVariables, MAX_CUSTOM_CSS_LENGTH, MAX_CUSTOM_CSS_VALUE_LENGTH,
} from '@/lib/branding';

const keep = '--brand-ok: 1px';
const only = (decl: string) => sanitizeCustomCss(`${decl}; ${keep}`);

describe('sanitizeCustomCss refuses bypasses, keeping the safe declaration next to them', () => {
  it.each([
    ['backslash escape rebuilding url()', '--brand-x: u\\rl(https://t.example/p.gif)'],
    ['hex escape', '--brand-x: \\75 rl(https://t.example/p.gif)'],
    ['url() split by a comment', '--brand-x: ur/**/l(https://t.example/p.gif)'],
    ['nested expression()', '--brand-x: expexpression(ression(alert(1))'],
    ['expression()', '--brand-x: expression(alert(1))'],
    ['src()', '--brand-x: src("https://t.example/p.gif")'],
    ['image-set()', '--brand-x: image-set("https://t.example/p.gif" 1x)'],
    ['image()', '--brand-x: image("https://t.example/p.gif")'],
    ['javascript:', '--brand-x: javascript:alert(1)'],
    ['@ inside a value', '--brand-x: @import'],
    ['tag breakout', '--brand-x: 1px</style><script>alert(1)</script>'],
    ['unterminated comment', '--brand-x: 1px /* rest'],
    ['comment closer', '--brand-x: 1px */'],
    ['unbalanced quote', '--brand-x: "Inter'],
    ['unbalanced parenthesis', '--brand-x: calc(1px + 2px'],
    ['stray closing parenthesis', '--brand-x: 1px)'],
    ['newline inside a value', '--brand-x: 1px\n2px'],
    ['over-long value', `--brand-x: ${'a'.repeat(MAX_CUSTOM_CSS_VALUE_LENGTH + 1)}`],
    ['empty value', '--brand-x:'],
    ['unknown function', '--brand-x: attr(data-x)'],
  ])('%s', (_name, decl) => {
    expect(only(decl)).toBe('--brand-ok: 1px;');
  });

  it('drops everything when a brace appears, escaped or not', () => {
    expect(sanitizeCustomCss('--brand-x: 1px; } body { display: none')).toBe('');
    expect(sanitizeCustomCss('--brand-x: 1px /* } */ ; --brand-y: 2px')).toBe('--brand-x: 1px;\n  --brand-y: 2px;');
  });

  it('drops input longer than the limit whole', () => {
    const long = `${keep};${' '.repeat(MAX_CUSTOM_CSS_LENGTH)}`;
    expect(sanitizeCustomCss(long)).toBe('');
    expect(sanitizeCustomCss(`${keep};${' '.repeat(MAX_CUSTOM_CSS_LENGTH - keep.length - 1)}`)).toBe('--brand-ok: 1px;');
  });

  it('accepts only --brand-* names', () => {
    expect(sanitizeCustomCss('--brandx: 1px; --brand-: 1px; color: red; --Brand-Ok: 2px')).toBe('--brand-ok: 2px;');
  });

  it('keeps ordinary brand values', () => {
    const css = [
      '--brand-radius: 12px',
      '--brand-font: "Inter", sans-serif',
      '--brand-shadow: 0 1px 2px rgba(0, 0, 0, 0.2)',
      '--brand-hero: linear-gradient(90deg, #7c3aed 0%, hsl(250 80% 60% / 50%) 100%)',
      '--brand-gap: calc(var(--brand-radius) * 2 + (4px - 1px))',
      '--brand-weight: 600 !important',
    ].join(';\n');
    expect(sanitizeCustomCss(css).split('\n  ')).toEqual([
      '--brand-radius: 12px;',
      '--brand-font: "Inter", sans-serif;',
      '--brand-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);',
      '--brand-hero: linear-gradient(90deg, #7c3aed 0%, hsl(250 80% 60% / 50%) 100%);',
      '--brand-gap: calc(var(--brand-radius) * 2 + (4px - 1px));',
      '--brand-weight: 600 !important;',
    ]);
  });

  it('never lets a bypass reach the :root block', () => {
    const css = generateCSSVariables({
      logoUrl: null, primaryColor: '#7c3aed', secondaryColor: '#6366f1', accentColor: '#f59e0b',
      faviconUrl: null, companyName: null, customDomain: null, hidePoweredBy: false,
      customCss: '--brand-x: u\\rl(https://t.example/p.gif); --brand-y: expexpression(ression(1))',
      headerLayout: 'default' as const,
    });
    expect(css).not.toMatch(/url\(|expression|\\/);
    expect(css.match(/[{}]/g)).toEqual(['{', '}']);
  });
});
