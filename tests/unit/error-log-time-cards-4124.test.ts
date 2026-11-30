import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(process.cwd(), 'app', 'superadmin', 'errors', 'page.tsx'), 'utf8');

describe('#4124: time-range summary cards are not presented as filters', () => {
  it('the time-range cards carry no filter value', () => {
    expect(src).toMatch(/label:'Last hour'[^\n]*filter:''/);
    expect(src).toMatch(/label:'Last 24h'[^\n]*filter:''/);
  });

  it('cards without a filter are disabled and never highlighted as selected', () => {
    expect(src).toMatch(/disabled=\{!m\.filter\}/);
    expect(src).toMatch(/m\.filter&&level===m\.filter&&'border-primary\/30'/);
    expect((src.match(/level===m\.filter&&/g) ?? []).length).toBe(1);
  });
});
