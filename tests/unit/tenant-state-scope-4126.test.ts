import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getConfirmDestructivePref, clearPrefsCache } from '@/lib/client-prefs';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

beforeEach(() => clearPrefsCache());
afterEach(() => vi.unstubAllGlobals());

describe('#4126: client preference state does not outlive its tenant or session', () => {
  it('a failed preferences read is not cached as an empty preference set for the session', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('offline'); });
    vi.stubGlobal('fetch', fetchMock);
    await getConfirmDestructivePref();
    await getConfirmDestructivePref();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('the prefs cache is cleared on a logout broadcast', () => {
    const src = read('lib', 'client-prefs.ts');
    expect(src).toMatch(/new BroadcastChannel\('nucrm_auth'\)/);
    expect(src).toMatch(/e\.data === 'logout'.*clearPrefsCache\(\)/);
    expect(src).not.toMatch(/cachedPrefs = \{\}/);
  });

  it('command-palette recents are keyed by tenant', () => {
    const palette = read('components', 'shared', 'command-palette.tsx');
    const shell = read('components', 'tenant', 'layout', 'shell.tsx');
    expect(palette).toMatch(/tenantId \? `nucrm_recent_items:\$\{tenantId\}`/);
    expect(palette).toMatch(/localStorage\.getItem\(recentKey\)/);
    expect(palette).toMatch(/localStorage\.setItem\(recentKey/);
    expect(palette).not.toMatch(/localStorage\.(getItem|setItem)\('nucrm_recent_items'/);
    expect(shell).toMatch(/tenantId=\{String\(tenant\.id \?\? ''\)\}/);
  });
});
