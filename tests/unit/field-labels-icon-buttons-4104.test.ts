import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4104: icon buttons are named and Field helpers label their controls', () => {
  it('the named icon-only buttons have an accessible name', () => {
    expect(read('app', 'tenant', 'settings', 'general', 'page.tsx')).toMatch(/aria-label="Copy subdomain link"/);
    expect(read('components', 'tenant', 'import-modal.tsx')).toMatch(/aria-label="Close import dialog"/);
    expect(read('app', 'superadmin', 'users', 'page.tsx')).toMatch(/aria-label="Close edit user dialog"/);
    expect(read('components', 'tenant', 'leads-client-new.tsx')).toMatch(/aria-label="More lead actions"/);
  });

  const SETTINGS_FIELDS = [
    ['app', 'tenant', 'settings', 'localization', 'page.tsx'],
    ['app', 'tenant', 'settings', 'user-defaults', 'page.tsx'],
    ['app', 'tenant', 'settings', 'login-policy', 'page.tsx'],
    ['app', 'tenant', 'settings', 'preferences', 'page.tsx'],
    ['app', 'tenant', 'settings', 'ai-providers', 'page.tsx'],
  ];

  it.each(SETTINGS_FIELDS)('Field in %s uses htmlFor + id wiring', (...parts) => {
    const src = read(...parts);
    expect(src).toMatch(/const id = useId\(\);/);
    expect(src).toMatch(/<label htmlFor=\{id\}/);
    expect(src).toMatch(/\{labelFieldControl\(id, label, children\)\}/);
    expect(src).toMatch(/labelFieldControl/);
    expect(src).not.toMatch(/<label className="block text-xs font-medium text-muted-foreground mb-1">\{label\}<\/label>\s*\{children\}/);
  });

  it('the shared labelFieldControl wires native controls to the label id', () => {
    const helper = read('components', 'ui', 'label-field-controls.tsx');
    expect(helper).toMatch(/\['input', 'select', 'textarea'\]\.includes\(child\.type\)/);
    expect(helper).toMatch(/cloneElement\(child, \{ id: child\.props\.id \?\? id \}\)/);
    expect(helper).toMatch(/'aria-label': child\.props\['aria-label'\] \?\? label/);
  });

  it('composite controls forward id / aria-label', () => {
    expect(read('app', 'tenant', 'settings', 'user-defaults', 'page.tsx')).toMatch(/id=\{id\} aria-label=\{ariaLabel\}/);
    expect(read('app', 'tenant', 'settings', 'preferences', 'page.tsx')).toMatch(/aria-label=\{ariaLabel\}/);
    expect(read('app', 'tenant', 'settings', 'ai-providers', 'page.tsx')).toMatch(/aria-label="API key"/);
    expect(read('app', 'tenant', 'settings', 'ai-providers', 'page.tsx')).toMatch(/aria-label="Model"/);
  });
});
