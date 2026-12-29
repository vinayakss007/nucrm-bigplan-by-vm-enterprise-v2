import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4114: one identity read for the settings shell', () => {
  const layout = read('app', 'tenant', 'settings', 'layout.tsx');
  const nav = read('components', 'tenant', 'settings', 'settings-nav.tsx');
  const picker = read('components', 'tenant', 'settings', 'settings-mobile-picker.tsx');
  const provider = read('components', 'tenant', 'settings', 'settings-identity.tsx');
  const ai = read('app', 'tenant', 'ai', 'layout.tsx');

  it('the layout wraps settings in one shared identity provider', () => {
    expect(layout).toMatch(/<SettingsIdentityProvider>/);
    // #5021: the provider's response type grew (is_super_admin, permissions); the pin is the single shared read.
    expect(provider).toMatch(/useApiQuery<\{[^}]*is_admin\?: boolean[^}]*\}>\(\s*\['tenant', 'me'\]/);
  });

  it('the nav and mobile picker consume the context instead of fetching', () => {
    for (const src of [nav, picker]) {
      expect(src).toMatch(/useSettingsIdentity\(\)/);
      expect(src).not.toMatch(/\/api\/tenant\/me/);
    }
  });

  it('AI admin-only capabilities are not hidden when the identity read failed', () => {
    expect(ai).toMatch(/adminCheckFailed/);
    expect(ai).toMatch(/c\.adminOnly && !isAdmin && !adminCheckFailed/);
  });
});
