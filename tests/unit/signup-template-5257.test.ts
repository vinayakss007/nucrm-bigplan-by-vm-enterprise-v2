import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/templates/resolve', () => ({
  resolveTemplate: vi.fn(async (s: string) => (s === 'real-estate' ? { slug: 'real_estate', name: 'Real Estate' } : null)),
}));
const apply = vi.fn();
const makeDefault = vi.fn(async () => true);
vi.mock('@/lib/templates/apply-template', () => ({ applyTemplate: (...a: unknown[]) => apply(...a), makeTemplatePipelineDefault: (...a: unknown[]) => makeDefault(...(a as [])) }));
vi.mock('@/lib/dev-logger', () => ({ devLogger: { error: vi.fn(), warn: vi.fn() } }));

import { resolveSignupTemplate, applySignupTemplate } from '@/lib/templates/signup';

describe('#5257 signup industry template', () => {
  it('blank or general means no template; unknown slug resolves to null', async () => {
    expect(await resolveSignupTemplate(undefined)).toBeNull();
    expect(await resolveSignupTemplate('general')).toBeNull();
    expect(await resolveSignupTemplate('nope')).toBeNull();
    expect((await resolveSignupTemplate('real-estate'))?.slug).toBe('real_estate');
  });
  it('applies inside a savepoint and returns the slug', async () => {
    apply.mockResolvedValueOnce({});
    const tx = { transaction: async (fn: (sp: unknown) => Promise<unknown>) => fn({}) };
    const t = { slug: 'real_estate' } as never;
    expect(await applySignupTemplate(tx, 't', 'u', t)).toBe('real_estate');
  });
  it('a failing apply never throws and returns null', async () => {
    apply.mockRejectedValueOnce(new Error('boom'));
    const tx = { transaction: async (fn: (sp: unknown) => Promise<unknown>) => fn({}) };
    expect(await applySignupTemplate(tx, 't', 'u', { slug: 'x' } as never)).toBeNull();
  });

  // live sim 2026-12-31: a real_estate signup opened on the generic "Sales
  // Pipeline" because nothing made "Property Sales" the default any more.
  it('makes the template\'s first pipeline the default, in the same savepoint', async () => {
    apply.mockResolvedValueOnce({}); makeDefault.mockClear();
    const sp = { marker: true };
    const tx = { transaction: async (fn: (sp: unknown) => Promise<unknown>) => fn(sp) };
    const t = { slug: 'real_estate', pipelines: [{ name: 'Property Sales', stages: ['Listing'] }, { name: 'Rentals', stages: [] }] } as never;
    expect(await applySignupTemplate(tx, 't', 'u', t)).toBe('real_estate');
    expect(makeDefault).toHaveBeenCalledWith(sp, 't', 'Property Sales');
  });
  it('does not touch the default for a template without pipelines', async () => {
    apply.mockResolvedValueOnce({}); makeDefault.mockClear();
    const tx = { transaction: async (fn: (sp: unknown) => Promise<unknown>) => fn({}) };
    expect(await applySignupTemplate(tx, 't', 'u', { slug: 'x' } as never)).toBe('x');
    expect(makeDefault).not.toHaveBeenCalled();
  });
});
