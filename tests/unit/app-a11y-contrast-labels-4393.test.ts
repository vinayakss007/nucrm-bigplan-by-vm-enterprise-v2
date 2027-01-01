import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// Found by axe (WCAG 2.1 AA) on the logged-in app, 2026-12-31 (#4393).
describe('#4393 app contrast and labels', () => {
  it.each([
    'app/tenant/settings/page.tsx',
    'app/tenant/ai/page.tsx',
    'components/tenant/settings/settings-mobile-picker.tsx',
    'components/tenant/settings/settings-nav.tsx',
  ])('%s: the white "New" badge sits on violet-600 (5.1:1 copper), not violet-500 (4.0:1)', (file) => {
    const src = readFileSync(file, 'utf8');
    expect(src).not.toContain('bg-violet-500 text-white font-bold uppercase');
    expect(src).toContain('bg-violet-600 text-white font-bold uppercase');
  });

  it('the leads conversion-rate line uses emerald-700 (5.2:1), and both select checkboxes are labelled', () => {
    const src = readFileSync('components/tenant/leads-client-new.tsx', 'utf8');
    expect(src).not.toContain('text-xs text-emerald-600 font-bold');
    expect(src).toContain('aria-label="Select all leads on this page"');
    expect(src).toMatch(/onChange=\{\(\)=>toggleSelect\(lead\.id\)\} aria-label=/);
  });
});
