import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4112: bulk selections belong to the view they were made in', () => {
  it('tasks clears selection on filter change and derives select-all from membership', () => {
    const src = read('components', 'tenant', 'tasks-client.tsx');
    expect(src).toMatch(/setFilter\(t\.id as [^)]+\); setSelected\(new Set\(\)\)/);
    expect(src).toMatch(/checked=\{filtered\.length > 0 && filtered\.every\(t => selected\.has\(t\.id\)\)\}/);
  });

  it('leads clears selection when status or search changes and derives select-all from membership', () => {
    const src = read('components', 'tenant', 'leads-client.tsx');
    expect(src).toMatch(/useEffect\(\(\) => \{ setSelectedLeads\(new Set\(\)\); \}, \[activeStatus, search\]\)/);
    expect(src).toMatch(/checked=\{leads\.length > 0 && leads\.every\(l => selectedLeads\.has\(l\.id\)\)\}/);
  });

  it('tickets clears selection on pagination as well as filter/search', () => {
    const src = read('app', 'tenant', 'tickets', 'page.tsx');
    expect(src).toMatch(/setSelectedIds\(new Set\(\)\); \}, \[filter, search, offset\]\)/);
  });

  it('contacts Enter shortcut cannot fire a second bulk request', () => {
    const src = read('components', 'tenant', 'contacts-client.tsx');
    expect(src).toMatch(/if \(e\.key === 'Enter'\) \{ e\.preventDefault\(\); if \(bulkBusy\) return; void submitBulkPrompt\(\); \}/);
  });
});
