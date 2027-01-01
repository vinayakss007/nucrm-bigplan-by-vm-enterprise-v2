import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestFallback } from '@/app/api/cron/ai-weekly-digest/route';

const ROOT = join(import.meta.dirname!, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('automation AI draft action (# no migration)', () => {
  const engine = read('lib/automation/engine.ts');
  const helper = read('lib/automation/ai-draft-action.ts');
  const ruleSends = read('lib/automation/rule-sends.ts');

  it('adds an ai_draft action that reuses the allowed draft action string', () => {
    expect(engine).toContain("case 'ai_draft':");
    expect(helper).toContain("action: 'draft'");
    expect(helper).not.toMatch(/action:\s*'ai_draft'/);
  });

  it('routes the result to a human review notification instead of sending it', () => {
    expect(helper).toContain('createNotification(');
    expect(helper).toContain('AI draft ready for review');
    expect(helper).not.toContain('sendEmail(');
  });

  it('reports provider outages as action failures without throwing', () => {
    expect(helper).toContain('instanceof GatewayError');
    // The AI call runs after the rule's transaction commits, and its failures still reach the run row.
    expect(engine).toContain('sends.push(aiDraftSend({');
    // #5377: queued in the outbox as JSON, performed after the commit.
    expect(ruleSends).toContain("return { actionType: 'ai_draft', draft };");
    expect(ruleSends).toContain("case 'ai_draft':\n      return runAiDraft(send.draft);");
    expect(ruleSends).toContain('failures = await withConnectionReleased(() => performRuleSend(row.payload as RuleSend));');
    expect(engine).not.toContain('runAiDraft(');
  });
});

describe('weekly AI digest cron', () => {
  const route = read('app/api/cron/ai-weekly-digest/route.ts');

  it('uses the cron secret, distributed lock and tenant sweep', () => {
    expect(route).toContain("job: 'ai-weekly-digest'");
    expect(route).toContain("refuseIfCronLockHeld('cron:ai-weekly-digest'");
    expect(route).toContain("sweepTenants('cron/ai-weekly-digest'");
    expect(route).toContain('instrumentCronRun');
  });

  it('does not report ok over failed tenants', () => {
    expect(route).toContain('ok: sweep.failed.length === 0');
    expect(route).not.toContain('ok: true,');
  });

  // #4655: the digest notified `app.current_user` read back under
  // NO_USER_SENTINEL — the sentinel by construction, whose notifications insert
  // fails the users FK, so no digest could ever be delivered.
  it('notifies the acting member the sweep resolved, never the sentinel', () => {
    expect(route).toContain('async (tenantId, userId) =>');
    expect(route).toContain('withTenantContext(\n        tenantId, userId');
    expect(route).not.toContain('NO_USER_SENTINEL');
    expect(route).not.toContain("current_setting('app.current_user'");
    expect(read('lib/cron/tenant-scope.ts')).toContain('await body(tenant.tenantId, actingUserId)');
  });

  it('reuses an allowed activity action and an in-app notification', () => {
    expect(route).toContain("action: 'summarize'");
    expect(route).toContain('createNotification(');
    expect(route).toContain('if (!(err instanceof GatewayError)) throw err');
  });

  it('is scheduled weekly in vercel.json', () => {
    const config = JSON.parse(read('vercel.json'));
    expect(config.crons).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/api/cron/ai-weekly-digest', schedule: '0 9 * * 1' }),
    ]));
  });

  it('produces a deterministic fallback digest', () => {
    const text = digestFallback({ runs: 5, insights: 2, successes: 4 });
    expect(text).toContain('5 AI action(s)');
    expect(text).toContain('2 saved insight(s)');
    expect(text).toContain('4 completed successfully');
  });
});
