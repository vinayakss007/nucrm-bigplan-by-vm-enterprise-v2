/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Tenant-scoped sends must name their workspace.
 *
 * sendEmail() records an accepted Resend send in `email_tracking` only when the
 * payload carries `tenantId` (lib/email/send-record.ts), and the Resend webhook
 * attributes a bounce or complaint only through that row's message id
 * (lib/email/webhook-scope.ts). A workspace send without `tenantId` therefore
 * had its bounces and complaints dropped as unattributed, so the address was
 * never suppressed.
 *
 * Static check: every sendEmail({ ... }) call in the files below passes
 * `tenantId`. Platform and auth mail (trial notices, plan-limit alerts,
 * signup verification, workspace invites, super-admin alerts) is deliberately
 * not in this list, and sequence sends write their own tracking row
 * (process-sequences + lib/email/tracking.ts).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

/** file -> the tenant expression its sendEmail call(s) must pass. */
const SITES: Record<string, string> = {
  'app/api/tenant/tickets/[id]/route.ts': 'tenantId: ctx.tenantId',
  'app/api/tenant/tickets/[id]/replies/route.ts': 'tenantId: ctx.tenantId',
  'app/api/tenant/invoices/[id]/send/route.ts': 'tenantId: ctx.tenantId',
  'app/api/tenant/offers/[quoteId]/send/route.ts': 'tenantId: ctx.tenantId',
  'app/api/tenant/deals/[id]/route.ts': 'tenantId: ctx.tenantId',
  'app/api/tenant/inbox/[threadId]/route.ts': 'tenantId: ctx.tenantId',
  'app/api/tenant/email/test-send/route.ts': 'tenantId: ctx.tenantId',
  'app/api/cron/process-at-risk/route.ts': 'tenantId: tenantId',
  'app/api/cron/notification-digest/route.ts': 'tenantId: tenantId',
  'app/api/cron/task-reminders/route.ts': 'tenantId: task.tenantId',
  'app/api/cron/contract-renewal-check/route.ts': 'tenantId: contract.tenantId',
  'app/api/cron/subscription-renewal-check/route.ts': 'tenantId: sub.tenantId',
  'app/api/cron/scheduled-report-delivery/route.ts': 'tenantId: report.tenantId',
  'app/api/cron/sla-check/route.ts': 'tenantId: ticket.tenantId',
  'lib/email/warmup.ts': 'tenantId: config.tenantId',
  'lib/esignature-invite-email.ts': 'tenantId: tenantId',
  'lib/booking/create.ts': 'tenantId: tenantId',
  'lib/automation/workflows.ts': '{ tenantId: data.tenant_id }',
  'lib/automation/rule-sends.ts': '{ tenantId }',
  'lib/automation/workflow-action-node.ts': '{ tenantId }',
};

/** The argument text of each `sendEmail({ ... })` call, braces balanced. */
function sendEmailCalls(src: string): string[] {
  const calls: string[] = [];
  let from = 0;
  for (;;) {
    const at = src.indexOf('sendEmail({', from);
    if (at === -1) return calls;
    let depth = 0;
    let i = at + 'sendEmail('.length;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) break;
    }
    calls.push(src.slice(at, i + 1));
    from = i + 1;
  }
}

describe('tenant-scoped sendEmail calls pass tenantId (bounce attribution)', () => {
  for (const [file, expr] of Object.entries(SITES)) {
    it(file, () => {
      const calls = sendEmailCalls(readFileSync(join(ROOT, file), 'utf8'));
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) expect(call).toContain(expr);
    });
  }

  it('the rule engine and workflow node queue tenantId for every recipient, not only contacts', () => {
    const engine = readFileSync(join(ROOT, 'lib/automation/engine.ts'), 'utf8');
    expect(engine).toContain('emailSend({ to, subject, html, tenantId: payload.tenantId, ...(contactId ? { contactId } : {}) })');
    const node = readFileSync(join(ROOT, 'lib/automation/workflow-action-node.ts'), 'utf8');
    expect(node).toContain("payload: { actionType: 'send_email', to, subject, html, tenantId, ...(contactId ? { contactId } : {}) }");
  });

  it('sequence sends keep their own tracking row and are not double-recorded', () => {
    const src = readFileSync(join(ROOT, 'app/api/cron/process-sequences/route.ts'), 'utf8');
    expect(src).toContain('recordEmailMessageId(trackId, sent.messageId)');
    for (const call of sendEmailCalls(src)) expect(call).not.toContain('tenantId');
  });
});
