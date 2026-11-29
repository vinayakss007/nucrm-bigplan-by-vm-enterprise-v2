import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('#4118: command palette Import Contacts has a real target instead of a self-dispatching event', () => {
  const shell = read('components/tenant/layout/shell.tsx');
  const palette = read('components/shared/command-palette.tsx');
  const contacts = read('components/tenant/contacts-client.tsx');

  it('the shell no longer listens for and re-dispatches open-import-modal', () => {
    expect(shell).not.toMatch(/addEventListener\('open-import-modal'/);
    expect(shell).not.toMatch(/dispatchEvent\(new CustomEvent\('open-import-modal'\)/);
    expect(shell).toMatch(/addEventListener\('open-shortcuts-modal'/);
  });

  it('the command palette navigates to the contacts import action', () => {
    expect(palette).toMatch(/href: '\/tenant\/contacts\?action=import'/);
    expect(palette).not.toMatch(/dispatchEvent\(new CustomEvent\('open-import-modal'\)/);
  });

  it('the contacts client opens its import dialog from the URL param', () => {
    expect(contacts).toMatch(/useOpenCreateParam\(\(\) => setShowImport\(true\), 'import'\)/);
    expect(contacts).toMatch(/showImport&&<ImportModal/);
  });
});
