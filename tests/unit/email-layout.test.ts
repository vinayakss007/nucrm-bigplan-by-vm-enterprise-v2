/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { renderEmailLayout } from '@/lib/email/layout';

describe('renderEmailLayout', () => {
  it('wraps the body in a complete responsive document', () => {
    const html = renderEmailLayout({ bodyHtml: '<p>Hello</p>', title: 'Hi' });
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain('<p>Hello</p>');
    expect(html).toContain('viewport');
    expect(html).toContain('<title>Hi</title>');
    expect(html).toContain('</html>');
  });

  it('escapes the title and brand but keeps caller body HTML', () => {
    const html = renderEmailLayout({ bodyHtml: '<b>keep</b>', title: '<script>x</script>', brandName: 'A&B' });
    expect(html).toContain('<b>keep</b>');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('A&amp;B');
  });

  it('renders a custom footer when given', () => {
    const html = renderEmailLayout({ bodyHtml: 'x', footerHtml: '<a href="/u">Unsubscribe</a>' });
    expect(html).toContain('<a href="/u">Unsubscribe</a>');
  });

  it('names abetworks.in in the footer', () => {
    const html = renderEmailLayout({ bodyHtml: 'x' });
    expect(html).toContain('abetworks.in');
    expect(html).toContain('https://abetworks.in');
  });
});
