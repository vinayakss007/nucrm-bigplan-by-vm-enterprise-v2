// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BottomSheet } from '@/components/ui/bottom-sheet';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4106: keyboard users can escape and navigate the shared overlays', () => {
  it('BottomSheet closes on Escape and is a labelled modal dialog', () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();
    render(<BottomSheet open onOpenChange={onOpenChange} title="Move Deal"><p>content</p></BottomSheet>);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    act(() => { vi.advanceTimersByTime(300); });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    vi.useRealTimers();
  });

  it('confirmThen removes its Escape listener on every exit and restores focus', () => {
    const src = read('components', 'ui', 'confirm-dialog.tsx');
    const block = src.slice(src.indexOf('let handled = false'), src.indexOf("backdrop.addEventListener('click'"));
    expect(block).toMatch(/previousFocus/);
    expect(block).toMatch(/document\.removeEventListener\('keydown', onKey\)/);
    expect(block).toMatch(/previousFocus\?\.focus\(\)/);
    expect(src).toMatch(/overlay\.setAttribute\('role', 'dialog'\)/);
    expect(src).toMatch(/e\.key !== 'Tab'/);
  });

  it('superadmin drawer is rendered only when open and traps focus', () => {
    const src = read('components', 'superadmin', 'shell.tsx');
    expect(src).toMatch(/\{mobileOpen && \(/);
    expect(src).toMatch(/role="dialog"/);
    expect(src).toMatch(/aria-modal="true"/);
    expect(src).toMatch(/useEscapeKey\(\(\) => setMobileOpen\(false\), mobileOpen\)/);
    expect(src).toMatch(/useFocusTrap\(drawerRef, mobileOpen\)/);
    expect(src).toMatch(/aria-label="Close navigation"/);
  });
});
