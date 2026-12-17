/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * Create-meeting was broken end-to-end: `<input type="datetime-local">`
 * yields `2026-12-12T10:30` (no timezone, no seconds) while
 * createMeetingSchema requires strict ISO (`z.string().datetime()`), so
 * every UI submit 400'd. The fix converts at the client boundary
 * (local wall time → UTC ISO); the server stays strict because a naive
 * local string from an API client is ambiguous. Same defect class in
 * announcements (ends_at).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localInputToIso, isoToLocalInput } from '@/lib/utils';
import { createMeetingSchema } from '@/lib/api/schemas';
import { createAnnouncementSchema } from '@/lib/api/schemas/superadmin';

const ROOT = join(import.meta.dirname!, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('localInputToIso', () => {
  it('converts a datetime-local value to strict ISO for the same instant', () => {
    const iso = localInputToIso('2026-12-12T10:30');
    expect(iso).toBeDefined();
    expect(iso).toMatch(/Z$/);
    // Same instant the browser's local parse produces — TZ-agnostic proof.
    expect(new Date(iso!).getTime()).toBe(new Date('2026-12-12T10:30').getTime());
  });

  it('maps empty and invalid input to undefined (schema reports it, not "Invalid Date")', () => {
    expect(localInputToIso('')).toBeUndefined();
    expect(localInputToIso('not-a-date')).toBeUndefined();
  });
});

describe('isoToLocalInput', () => {
  it('round-trips instants through the local-input format', () => {
    const instant = new Date('2026-06-15T14:45:00.000Z');
    const local = isoToLocalInput(instant.toISOString());
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(new Date(local).getTime()).toBe(instant.getTime());
  });

  it('maps empty/null/garbage to empty', () => {
    expect(isoToLocalInput('')).toBe('');
    expect(isoToLocalInput(null)).toBe('');
    expect(isoToLocalInput(undefined)).toBe('');
    expect(isoToLocalInput('garbage')).toBe('');
  });
});

describe('meeting schema vs datetime-local (the reported bug)', () => {
  it('raw datetime-local values FAIL the schema (why create always 400’d)', () => {
    const parsed = createMeetingSchema.safeParse({ title: 'Sync', start_time: '2026-12-12T10:30' });
    expect(parsed.success).toBe(false);
  });

  it('converted values pass, with the intended local wall time preserved', () => {
    const parsed = createMeetingSchema.parse({
      title: 'Sync',
      start_time: localInputToIso('2026-12-12T10:30'),
      end_time: localInputToIso('2026-12-12T11:30'),
    });
    expect(new Date(parsed.start_time).getTime()).toBe(new Date('2026-12-12T10:30').getTime());
    expect(new Date(parsed.end_time!).getTime()).toBe(new Date('2026-12-12T11:30').getTime());
  });

  it('announcement ends_at: empty string failed before, null/conversion pass now', () => {
    expect(createAnnouncementSchema.safeParse({ title: 'Hi', content: 'x', ends_at: '' }).success).toBe(false);
    expect(createAnnouncementSchema.safeParse({ title: 'Hi', content: 'x', ends_at: null }).success).toBe(true);
    expect(createAnnouncementSchema.safeParse({
      title: 'Hi', content: 'x', ends_at: localInputToIso('2026-12-12T10:30'),
    }).success).toBe(true);
  });
});

describe('every meeting create/edit surface converts at the boundary', () => {
  it('the shared meeting editor, the contact-detail form and announcements use localInputToIso', () => {
    // #4707: Meetings and Calendar now mount one editor, so the conversion
    // lives there once instead of being copy-pinned in both pages.
    const editor = read('components/tenant/meetings/meeting-form-dialog.tsx');
    expect(editor).toContain('localInputToIso(form.start_time)');
    expect(editor).toContain('isoToLocalInput(initial?.start_time');
    expect(read('app/tenant/meetings/page.tsx')).toContain('MeetingFormDialog');
    expect(read('app/tenant/calendar/page.tsx')).toContain('MeetingFormDialog');
    expect(read('components/tenant/contact-detail-client.tsx')).toContain('localInputToIso(form.start_time)');
    expect(read('app/superadmin/announcements/page.tsx')).toContain('localInputToIso(form.ends_at)');
  });
});
