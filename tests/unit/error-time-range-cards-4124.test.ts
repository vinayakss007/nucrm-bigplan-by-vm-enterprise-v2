import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4124 — time-range cards are statistics, not fake filter buttons. */
describe('superadmin error time-range cards', () => {
  const source = readFileSync('app/superadmin/errors/page.tsx', 'utf8');

  it('renders cards without a filter as non-interactive divs', () => {
    expect(source).toContain("label:'Last hour'");
    expect(source).toContain("label:'Last 24h'");
    expect(source).toContain('return m.filter ? (');
    expect(source).toContain('<div key={m.label}');
    expect(source).not.toContain('onClick={()=>m.filter&&setLevel');
  });

  it('keeps real level cards as toggle buttons with pressed state', () => {
    expect(source).toContain('aria-pressed={level===m.filter}');
    expect(source).toContain("onClick={()=>setLevel(level===m.filter?'':m.filter)}");
  });
});
