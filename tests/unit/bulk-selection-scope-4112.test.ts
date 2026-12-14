import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4112: bulk selections belong to the view they were made in', () => {
  // #4491: tasks-client/leads-client were deleted as unimported. The live
  // tasks surface is tasks-data-table.tsx on the shared ui/data-table,
  // whose selection is derived from the FILTERED row model every render —
  // selection belonging to the view is structural there, not an effect.
  it('tasks derives selection from the filtered row model (shared data-table)', () => {
    const src = read('components', 'ui', 'data-table.tsx');
    expect(src).toMatch(/getFilteredSelectedRowModel\(\)/);
    expect(src).toMatch(/getIsAllPageRowsSelected\(\)/);
  });

  // Live leads (leads-client-new): every successful load clears the
  // selection (load() re-runs on status/search change), and select-all is
  // derived from membership of the current page.
  it('leads clears selection on load and derives select-all from membership', () => {
    const src = read('components', 'tenant', 'leads-client-new.tsx');
    expect(src).toMatch(/setLeads\(Array\.isArray\(result\.data\.data\)[\s\S]{0,300}?setSelectedLeads\(new Set\(\)\)/);
    expect(src).toMatch(/checked=\{selectedLeads\.size===leads\.length&&leads\.length>0\}/);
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
