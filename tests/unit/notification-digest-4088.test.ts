import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { buildDigestRecipients, type UnreadNotificationRow, type DigestMember } from '@/lib/notifications/digest';
import { CRON_JOBS } from '@/lib/cron/jobs';

const APP = 'https://crm.example';
const unread = (userId: string, types: string[], count = 2): UnreadNotificationRow => ({
  userId, count, types, titles: ['First <alert>', 'Second'],
});
const member = (userId: string, prefs: unknown = {}): DigestMember => ({
  userId, email: `${userId}@example.com`, fullName: 'Ada', notificationPrefs: prefs,
});

const off = { 'task.overdue': { in_app: true, email: false, telegram: false } };
const on = { 'task.overdue': { in_app: true, email: true, telegram: false } };

describe('notification digest (#4088)', () => {
  it('produces exactly one email per member with unread notifications', () => {
    const result = buildDigestRecipients(
      [unread('u1', ['task_overdue']), unread('u2', ['deal_won'])],
      [member('u1'), member('u2')],
      APP,
    );
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.email)).toEqual(['u1@example.com', 'u2@example.com']);
    expect(result[0]!.link).toBe(`${APP}/tenant/notifications`);
    expect(result[0]!.html).toContain('First &lt;alert&gt;');
  });

  it('sends nothing to members who disabled the email channel', () => {
    const result = buildDigestRecipients(
      [unread('u1', ['task_overdue'])],
      [member('u1', { matrix: off })],
      APP,
    );
    expect(result).toEqual([]);
  });

  it('sends nothing when there is nothing unread', () => {
    expect(buildDigestRecipients([], [member('u1')], APP)).toEqual([]);
    expect(buildDigestRecipients([{ ...unread('u1', ['task_overdue']), count: 0 }], [member('u1')], APP)).toEqual([]);
  });

  it('keeps the historical default for unmapped types but honours an explicit opt-in', () => {
    const enabled = buildDigestRecipients(
      [unread('u1', ['task_overdue'])],
      [member('u1', { matrix: on })],
      APP,
    );
    expect(enabled).toHaveLength(1);
  });

  it('is a scheduled manifest job with a real cron route', () => {
    const job = CRON_JOBS.find((j) => j.name === 'notification-digest');
    expect(job).toBeDefined();
    expect(job?.path).toBe('/api/cron/notification-digest');
    expect(job?.sources).toEqual({ crontab: true, vercel: true, scheduler: true });
    expect(existsSync('app/api/cron/notification-digest/route.ts')).toBe(true);
    const route = readFileSync('app/api/cron/notification-digest/route.ts', 'utf8');
    expect(route).toContain('verifyCronSecret');
    expect(route).toContain('refuseIfCronLockHeld');
    expect(route).toContain('result.success');
  });

  it('fails the run when a tenant sweep failed, not only when an email was rejected', () => {
    const route = readFileSync('app/api/cron/notification-digest/route.ts', 'utf8');
    expect(route).toContain('const ok = sweep.failed.length === 0 && emailsRejected === 0;');
    expect(route).toContain('{ status: ok ? 200 : 502 }');
  });
});
