/**
 * Accent preset default (UX audit, brand colour follow-up).
 *
 * Every user used to resolve to `accent_color: 'violet'`, which set
 * html[data-accent="violet"] and overrode the BRAND tokens from
 * tailwind.config.ts, so the copper refresh never reached signed-in users.
 * The default is now 'brand', which clears data-accent; an explicitly chosen
 * preset (stored only when the user changed it) still wins.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { preferencesPatchSchema } from '@/lib/api/schemas/user';

const ROOT = join(import.meta.dirname!, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('accent colour defaults to the brand', () => {
  it('the preferences API resolves a user with no saved accent to "brand"', () => {
    const src = read('app/api/user/preferences/route.ts');
    expect(src).toMatch(/accent_color: 'brand',/);
    expect(src).not.toMatch(/accent_color: 'violet',/);
  });

  it('"brand" is a valid value everywhere the accent is validated', () => {
    expect(preferencesPatchSchema.safeParse({ accent_color: 'brand' }).success).toBe(true);
    expect(preferencesPatchSchema.safeParse({ accent_color: 'violet' }).success).toBe(true);
    expect(preferencesPatchSchema.safeParse({ accent_color: 'copper' }).success).toBe(false);
    // #5308: the user route's vocabulary moved into lib/api/schemas/user.ts.
    for (const rel of ['lib/api/schemas/user.ts', 'app/api/tenant/admin/user-defaults/route.ts']) {
      expect(read(rel), rel).toMatch(/accent_color:\s+\['brand', 'violet'/);
    }
  });

  it('the applier clears data-accent for "brand" and sets it for a preset', () => {
    const src = read('components/shared/user-preferences-applier.tsx');
    expect(src).toMatch(/accent_color === 'brand'\) html\.removeAttribute\('data-accent'\)/);
    expect(src).toMatch(/else if \(prefs\.accent_color\) html\.setAttribute\('data-accent'/);
  });

  it('the preferences page offers the brand swatch first', () => {
    const src = read('app/tenant/settings/preferences/page.tsx');
    const i = src.indexOf("value: 'brand'");
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(src.indexOf("value: 'violet'"));
  });

  it('no CSS rule targets a "brand" preset (it must fall through to the BRAND tokens)', () => {
    expect(read('app/globals.css')).not.toMatch(/data-accent="brand"/);
  });
});
