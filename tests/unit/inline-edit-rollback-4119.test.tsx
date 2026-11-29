// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InlineEdit } from '@/components/ui/inline-edit';

beforeEach(() => vi.clearAllMocks());

describe('#4119: InlineEdit keeps the edit when the write is refused', () => {
  it('stays open, keeps the draft and announces the server error', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Field is referenced by automation rules'));
    render(<InlineEdit value="old" onSave={onSave} />);
    fireEvent.click(screen.getByText('old'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'new' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Field is referenced by automation rules'));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('new');
  });

  it('closes on a successful save and shows no error', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<InlineEdit value="old" onSave={onSave} />);
    fireEvent.click(screen.getByText('old'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'new' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not double-submit when Enter and blur fire together', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<InlineEdit value="old" onSave={onSave} />);
    fireEvent.click(screen.getByText('old'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'new' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });
});

describe('#4119: Kanban rollback snapshots the stage before the optimistic update', () => {
  const src = readFileSync(join(process.cwd(), 'components', 'tenant', 'deals-kanban.tsx'), 'utf8');

  it('no longer captures the previous stage inside the setDeals updater', () => {
    expect(src).toMatch(/const current = deals\.find\(d => d\.id === dealId\)/);
    expect(src).not.toMatch(/let prevStage: StageSnapshot \| undefined/);
    expect(src).not.toMatch(/prevStage = \{ stageId: d\.stageId/);
  });

  it('rolls back from the captured snapshot and lists deals in the callback deps', () => {
    expect(src).toMatch(/rollback\(prevStage\)/);
    expect(src).toMatch(/\}, \[stages, deals\]\)/);
  });
});
