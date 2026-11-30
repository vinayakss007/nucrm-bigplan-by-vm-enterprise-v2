import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4111: settings and contact writes cannot wedge on a failed request', () => {
  it('api-keys create/revoke use the canonical client and always clear the busy flag', () => {
    const src = read('app', 'tenant', 'settings', 'api-keys', 'page.tsx');
    expect(src).not.toMatch(/apiFetch\(/);
    expect(src).toMatch(/fetchJsonOrThrow<\{ key: string \}>\('\/api\/tenant\/api-keys'/);
    expect(src).toMatch(/fetchJsonOrThrow\(`\/api\/tenant\/api-keys\/\$\{id\}`/);
    expect(src).toMatch(/finally \{\s*setCreating\(false\);/);
    expect(src).toMatch(/toast\.success\('Key revoked'\)/);
  });

  it('oauth create/rotate/toggle/delete all use the canonical client with finally', () => {
    const src = read('app', 'tenant', 'settings', 'oauth-clients', 'page.tsx');
    expect(src).toMatch(/apiFetch\('\/api\/tenant\/oauth-clients'/);
    expect(src).toMatch(/validationMessage\(body\)/);
    for (const path of ['oauth-clients', 'oauth-clients/${client.id}/rotate', 'oauth-clients/${client.id}']) {
      expect(src).toContain(path);
    }
    expect((src.match(/fetchJsonOrThrow/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((src.match(/finally \{/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it('AddContactModal closes only on success and always releases the saving flag', () => {
    const src = read('components', 'tenant', 'contacts-client.tsx');
    const block = src.slice(src.indexOf('const handle = async'), src.indexOf('const inp ='));
    expect(block).toMatch(/try \{/);
    expect(block).toMatch(/catch \{/);
    expect(block).toMatch(/finally \{\s*setSaving\(false\);/);
    expect(block).toMatch(/res\.json\(\)\.catch/);
  });
});
