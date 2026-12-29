import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Every commercial email to a CRM contact must carry an opt-out (CAN-SPAM) and, for bulk senders, RFC 8058
 * one-click List-Unsubscribe headers (Gmail/Yahoo bulk-sender rules). Found on 2026-12-29: sequence emails
 * had the footer link but no header; bulk template emails had neither.
 */
beforeAll(() => {
  process.env.UNSUBSCRIBE_SECRET = 'test-unsubscribe-secret-0123456789abcdef';
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example-crm.com';
});

describe('unsubscribe footer + headers', () => {
  it('footer links to the signed one-click unsubscribe URL for the contact', async () => {
    const { unsubscribeFooter } = await import('@/lib/email/unsubscribe-footer');
    const f = unsubscribeFooter('11111111-1111-4111-8111-111111111111');
    expect(f.html).toMatch(/https:\/\/app\.example-crm\.com\/api\/unsubscribe\?contact=11111111-1111-4111-8111-111111111111&token=[0-9a-f]{32,}/);
    expect(f.text).toMatch(/Unsubscribe: https:\/\/app\.example-crm\.com\/api\/unsubscribe\?contact=/);
  });

  it('no contact -> no footer (nothing to unsubscribe)', async () => {
    const { unsubscribeFooter } = await import('@/lib/email/unsubscribe-footer');
    expect(unsubscribeFooter(undefined)).toEqual({ html: '', text: '' });
  });

  it('headers and footer use the same URL builder', async () => {
    const { buildUnsubscribeHeaders, unsubscribeUrl } = await import('@/lib/email/service');
    const id = '22222222-2222-4222-8222-222222222222';
    const h = buildUnsubscribeHeaders(id);
    expect(h['List-Unsubscribe']).toBe(`<${unsubscribeUrl(id)}>`);
    expect(h['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('the sequence sender passes contactId (adds the List-Unsubscribe headers)', () => {
    const src = readFileSync('app/api/cron/process-sequences/route.ts', 'utf8');
    expect(src).toMatch(/sendEmail\(\{[\s\S]{0,200}contactId: enrollment\.contactId/);
  });

  it('the bulk template sender passes contactId and appends the visible opt-out', () => {
    const src = readFileSync('worker.ts', 'utf8');
    expect(src).toMatch(/contactId: recipient\.contact_id/);
    expect(src).toMatch(/unsubscribeFooter\(recipient\.contact_id\)\.html/);
    expect(readFileSync('app/api/tenant/email/templates/bulk-send/route.ts', 'utf8')).toMatch(/contact_id: c\.id/);
  });
});
