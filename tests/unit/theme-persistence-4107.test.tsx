// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const theme = vi.hoisted(() => ({ setTheme: vi.fn() }));

vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'system', setTheme: theme.setTheme }) }));

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

import UserPreferencesApplier from '@/components/shared/user-preferences-applier';

beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); });
afterEach(() => vi.unstubAllGlobals());

describe('#4107: the saved theme reaches next-themes on a fresh session', () => {
  it('hydrates theme=dark from the preferences API', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ preferences: { theme: 'dark' } }),
    }) as Response));
    render(<UserPreferencesApplier />);
    await waitFor(() => expect(theme.setTheme).toHaveBeenCalledWith('dark'));
  });

  it('the provider allows system mode and the header persists toggles', () => {
    const provider = read('components', 'shared', 'theme-provider.tsx');
    const header = read('components', 'tenant', 'layout', 'header.tsx');
    expect(provider).toMatch(/defaultTheme="system"/);
    expect(provider).toMatch(/enableSystem\b(?!\{false\})/);
    expect(header).toMatch(/body: JSON\.stringify\(\{ theme: next \}\)/);
  });
});
