/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4762 final slice: the inbox UI reads the synced threads and replies.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { counterpartyEmail, replySubject } from '@/lib/email-sync/inbox';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4762 inbox', () => {
  it('replies to the contact, else the latest inbound sender', () => {
    expect(counterpartyEmail('ada@acme.test', [])).toBe('ada@acme.test');
    expect(counterpartyEmail(null, [
      { direction: 'outbound', fromEmail: 'me@acme.test' },
      { direction: 'inbound', fromEmail: 'ada@example.test' },
      { direction: 'outbound', fromEmail: 'me@acme.test' },
    ])).toBe('ada@example.test');
    expect(counterpartyEmail(null, [{ direction: 'outbound', fromEmail: 'me@acme.test' }])).toBe('me@acme.test');
    expect(counterpartyEmail(null, [])).toBeNull();
  });

  it('does not stack Re: prefixes', () => {
    expect(replySubject('Renewal')).toBe('Re: Renewal');
    expect(replySubject('Re: Renewal')).toBe('Re: Renewal');
    expect(replySubject(null)).toBe('Re: your message');
  });

  it('the routes are tenant-scoped, gated and validated', () => {
    const list = read('app/api/tenant/inbox/route.ts');
    expect(list).toContain("eq(emailThreads.tenantId, ctx.tenantId)");
    expect(list).toContain("requirePerm(ctx, 'contacts.view')");

    const thread = read('app/api/tenant/inbox/[threadId]/route.ts');
    expect(thread).toContain('rateLimitMutating(request, \'inbox\', \'post\')');
    expect(thread).toContain('validateBody(replySchema');
    expect(thread).toContain("requirePerm(ctx, 'contacts.email')");
    expect(thread).toContain('sendEmail({');
  });

  it('the page is reachable from the sidebar', () => {
    expect(read('components/tenant/layout/sidebar-nav.ts')).toContain("href:'/tenant/inbox'");
  });
});
