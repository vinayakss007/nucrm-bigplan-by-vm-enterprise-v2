/**
 * Built-in e-signature: each signer is emailed their signing link.
 * Before, the request was stored as 'sent' with a 'sent' event per signer and
 * no email left the system; the link only appeared on the admin's screen.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>[]>,
  sendEmail: vi.fn(async (_p: { to: string; subject: string; html: string; text?: string }) => ({ success: true }) as { success: boolean; error?: string }),
  logError: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: 'none',
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn({
    select: () => {
      const chain = { from: () => chain, where: () => chain, limit: () => Promise.resolve(h.rows.shift() ?? []) };
      return chain;
    },
  }),
}));
vi.mock('@/lib/email/service', () => ({ sendEmail: (p: { to: string; subject: string; html: string; text?: string }) => h.sendEmail(p) }));
vi.mock('@/lib/errors-server', () => ({ logError: h.logError }));

import { emailSignerLinks } from '@/lib/esignature-invite-email';

const LINKS = [
  { email: 'sam@x.example', name: 'Sam <i>S</i>', url: 'https://app.example/p/sign/tok1' },
  { email: 'ana@x.example', name: 'Ana', url: 'https://app.example/p/sign/tok2' },
];

describe('emailSignerLinks', () => {
  beforeEach(() => {
    h.sendEmail.mockClear(); h.logError.mockClear();
    h.rows = [[{ name: 'MSA <b>2027</b>.pdf' }], [{ name: 'Acme Ltd' }]];
  });

  it('emails every signer their own link, with names escaped in HTML', async () => {
    const sent = await emailSignerLinks('t1', 'd1', LINKS);
    expect(sent).toEqual(['sam@x.example', 'ana@x.example']);
    expect(h.sendEmail).toHaveBeenCalledTimes(2);
    const first = h.sendEmail.mock.calls[0]![0];
    expect(first.to).toBe('sam@x.example');
    expect(first.html).toContain('https://app.example/p/sign/tok1');
    expect(first.html).not.toContain('https://app.example/p/sign/tok2');
    expect(first.text).toContain('https://app.example/p/sign/tok1');
    expect(first.subject).toContain('Acme Ltd');
    expect(first.html).not.toContain('<b>2027</b>');
    expect(first.html).not.toContain('<i>S</i>');
  });

  it('reports only accepted sends and logs the rejected one', async () => {
    h.sendEmail.mockResolvedValueOnce({ success: false, error: 'SMTP down' });
    const sent = await emailSignerLinks('t1', 'd1', LINKS);
    expect(sent).toEqual(['ana@x.example']);
    expect(h.logError).toHaveBeenCalledTimes(1);
  });

  it('never throws when the provider throws', async () => {
    h.sendEmail.mockRejectedValueOnce(new Error('boom'));
    await expect(emailSignerLinks('t1', 'd1', LINKS)).resolves.toEqual(['ana@x.example']);
  });

  it('sends nothing for an external provider (no links)', async () => {
    expect(await emailSignerLinks('t1', 'd1', [])).toEqual([]);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
});
