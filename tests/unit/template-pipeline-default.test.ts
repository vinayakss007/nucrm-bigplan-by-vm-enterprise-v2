import { describe, it, expect, vi } from 'vitest';
import { makeTemplatePipelineDefault } from '@/lib/templates/apply-template';

// live sim 2026-12-31: template workspaces opened on the generic pipeline.
function fakeTx(found: { id: string } | undefined) {
  const calls = { selects: 0, updates: 0 };
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => { calls.selects++; return found ? [found] : []; } }) }) }),
    update: vi.fn(() => ({ set: () => ({ where: async () => { calls.updates++; } }) })),
  };
  return { tx: tx as never, calls };
}

describe('makeTemplatePipelineDefault', () => {
  it('switches the default to the named pipeline', async () => {
    const { tx, calls } = fakeTx({ id: 'p1' });
    expect(await makeTemplatePipelineDefault(tx, 't', 'Property Sales')).toBe(true);
    expect(calls).toEqual({ selects: 1, updates: 1 });
  });
  it('never clears the default when the pipeline is missing', async () => {
    const { tx, calls } = fakeTx(undefined);
    expect(await makeTemplatePipelineDefault(tx, 't', 'Property Sales')).toBe(false);
    expect(calls.updates).toBe(0);
  });
});
