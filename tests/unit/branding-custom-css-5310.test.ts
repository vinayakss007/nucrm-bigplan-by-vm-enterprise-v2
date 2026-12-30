/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5310 — custom CSS renders inside `:root { }`. The old sanitiser kept `{`/`}` and
 * http(s) url(), so a tenant could close `:root` and restyle the whole page, or load
 * a remote image (a tracking pixel) on every view. Only `--brand-*` declarations stay.
 */
import { describe, it, expect } from 'vitest';
import { sanitizeCustomCss, generateCSSVariables } from '@/lib/branding';

const cfg = (customCss: string) => ({
  logoUrl: null, primaryColor: '#7c3aed', secondaryColor: '#6366f1', accentColor: '#f59e0b',
  faviconUrl: null, companyName: null, customDomain: null, hidePoweredBy: false,
  customCss, headerLayout: 'default' as const,
});

describe('#5310 sanitizeCustomCss', () => {
  it('keeps --brand-* declarations', () => {
    expect(sanitizeCustomCss('--brand-radius: 12px; --brand-font: Inter, sans-serif'))
      .toBe('--brand-radius: 12px;\n  --brand-font: Inter, sans-serif;');
  });

  it('drops everything when the input tries to close :root', () => {
    expect(sanitizeCustomCss('--brand-x: 1px; } body { display: none } :root {')).toBe('');
  });

  it('drops selector rules', () => {
    expect(sanitizeCustomCss('.custom-class { color: red; }')).toBe('');
  });

  it('drops non-brand properties and other custom properties', () => {
    expect(sanitizeCustomCss('color: red; --primary: #000; --brand-ok: 1px')).toBe('--brand-ok: 1px;');
  });

  it('drops url() even with an https target', () => {
    expect(sanitizeCustomCss('--brand-bg: url(https://tracker.example/p.gif); --brand-ok: 2px')).toBe('--brand-ok: 2px;');
  });

  it('drops at-rules and HTML breakout', () => {
    expect(sanitizeCustomCss('@import "https://x.example/a.css"; --brand-ok: 3px')).toBe('--brand-ok: 3px;');
    expect(sanitizeCustomCss('--brand-a: 1px</style><script>alert(1)</script>')).not.toMatch(/[<>]/);
  });

  it('ignores comments', () => {
    expect(sanitizeCustomCss('/* note */ --brand-ok: 4px')).toBe('--brand-ok: 4px;');
  });
});

describe('#5310 generateCSSVariables', () => {
  it('keeps a single :root block whatever the tenant typed', () => {
    const css = generateCSSVariables(cfg('} html { background: url(https://t.example/p) } :root {'));
    expect(css.match(/[{}]/g)).toEqual(['{', '}']);
    expect(css).not.toContain('url(');
  });
});
