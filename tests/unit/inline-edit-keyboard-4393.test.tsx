// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4393 — InlineEdit's read mode (components/ui/inline-edit.tsx) was a
 * mouse-only span onClick, so the contacts-table email/phone cells were
 * unreachable by keyboard and unannounced as editable to screen readers.
 * It is now a focusable button (Enter/Space, per the #4481/#4483 precedent)
 * with a visible focus ring and an accessible name naming the field. Mouse
 * click behaviour is unchanged (pinned by inline-edit-rollback-4119).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InlineEdit } from '@/components/ui/inline-edit';

afterEach(() => cleanup());
const noopSave = vi.fn().mockResolvedValue(undefined);

describe('#4393: InlineEdit read mode is keyboard operable', () => {
  it('email cell: focusable button named with the field, opened by Enter', () => {
    render(<InlineEdit value="ada@example.com" label="email" onSave={noopSave} />);
    const trigger = screen.getByRole('button', { name: 'Edit email: ada@example.com' });
    expect(trigger.tabIndex).toBe(0);
    expect(trigger.className).toContain('focus-visible:ring-2');

    fireEvent.keyDown(trigger, { key: 'Enter' });
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('ada@example.com');
    expect(document.activeElement).toBe(input);
  });

  it('opens on Space (defaultPrevented, so the page does not scroll)', () => {
    render(<InlineEdit value="ada@example.com" label="email" onSave={noopSave} />);
    const trigger = screen.getByRole('button', { name: 'Edit email: ada@example.com' });
    // fireEvent returns false when the handler calls preventDefault().
    expect(fireEvent.keyDown(trigger, { key: ' ' })).toBe(false);
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('does not open on unrelated keys', () => {
    render(<InlineEdit value="ada@example.com" label="email" onSave={noopSave} />);
    const trigger = screen.getByRole('button', { name: 'Edit email: ada@example.com' });
    fireEvent.keyDown(trigger, { key: 'a' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('mouse click still opens the editor', () => {
    render(<InlineEdit value="ada@example.com" label="email" onSave={noopSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit email: ada@example.com' }));
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('empty value is announced as empty and still editable by keyboard', () => {
    render(<InlineEdit value="" label="phone" onSave={noopSave} />);
    const trigger = screen.getByRole('button', { name: 'Edit phone: empty' });
    expect(trigger.textContent).toBe('Empty');
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('without a label prop the accessible name falls back to "value"', () => {
    render(<InlineEdit value="old" onSave={noopSave} />);
    expect(screen.getByRole('button', { name: 'Edit value: old' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit email/ })).toBeNull();
  });
});

describe('#4393: contacts table passes field names to InlineEdit', () => {
  const src = readFileSync(join(process.cwd(), 'components', 'tenant', 'contacts-data-table.tsx'), 'utf8');

  it('names the email and phone inline editors', () => {
    expect(src).toContain('label="email"');
    expect(src).toContain('label="phone"');
  });
});
