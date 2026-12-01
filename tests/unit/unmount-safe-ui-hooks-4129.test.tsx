// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

const prefsMock = vi.hoisted(() => ({ getConfirmDestructivePref: vi.fn() }));
vi.mock('@/lib/client-prefs', () => ({
  getConfirmDestructivePref: prefsMock.getConfirmDestructivePref,
  clearPrefsCache: vi.fn(),
}));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmThen: vi.fn() }));

import { useConfirmDestructive } from '@/hooks/use-confirm-destructive';

afterEach(() => {
  vi.clearAllMocks();
});

describe('#4129: shared UI hooks do not leak timers or async writes past unmount', () => {
  it('falls back to the safe default when the preference read rejects', async () => {
    prefsMock.getConfirmDestructivePref.mockRejectedValueOnce(new Error('prefs unavailable'));

    const { result } = renderHook(() => useConfirmDestructive());

    // Without a catch, `loaded` would stay false forever and confirmations would stall.
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.preference).toBe('always');
  });

  it('guards the async preference write against unmount', () => {
    const src = read('hooks', 'use-confirm-destructive.ts');
    expect(src).toMatch(/\.catch\(\(\) => \{/);
    expect(src).toMatch(/if \(!mountedRef\.current\) return;/);
    expect(src).toMatch(/return \(\) => \{ mountedRef\.current = false; \};/);
  });

  it('clears the pull-to-refresh reset timer on unmount', () => {
    const src = read('components', 'ui', 'pull-to-refresh.tsx');
    expect(src).toMatch(/resetTimerRef\.current = setTimeout\(/);
    expect(src).toMatch(/clearTimeout\(resetTimerRef\.current\)/);
    expect(src).toMatch(/if \(!mountedRef\.current\) return;/);
  });

  it('clears the swipeable animation timer on unmount', () => {
    const src = read('components', 'ui', 'swipeable.tsx');
    expect(src).toMatch(/animationTimerRef\.current = setTimeout\(/);
    expect(src).toMatch(/clearTimeout\(animationTimerRef\.current\)/);
    expect(src).toMatch(/if \(!mountedRef\.current\) return;/);
  });
});
