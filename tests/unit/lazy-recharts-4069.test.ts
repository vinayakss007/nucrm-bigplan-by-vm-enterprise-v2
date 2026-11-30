import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** #4069 — only the lazy wrapper may import recharts at runtime. */
describe('lazy recharts boundary', () => {
  const wrapper = 'components/charts/lazy-recharts.tsx';

  it('the wrapper is the only runtime recharts importer', () => {
    for (const file of [...sources('app'), ...sources('components')]) {
      if (file === wrapper) continue;
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/from ['"]recharts['"]/);
    }
  });

  it('the wrapper dynamic-imports every chart primitive used by callers', () => {
    const source = readFileSync(wrapper, 'utf8');
    for (const name of [
      'ResponsiveContainer', 'BarChart', 'Bar', 'LineChart', 'Line', 'AreaChart', 'Area',
      'PieChart', 'Pie', 'Cell', 'XAxis', 'YAxis', 'CartesianGrid', 'Tooltip', 'Legend',
    ]) {
      expect(source).toContain(`export const ${name} = dynamic(`);
    }
    expect(source).toContain('ssr: false');
  });
});
