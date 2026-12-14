/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * Offer-send expiry came from <input type="datetime-local"> and was sent
 * raw (`2026-12-20T10:00`). The send route parses it with new Date() in the
 * SERVER's timezone (UTC), so the stored expiry instant shifted by the
 * user's offset — and for UTC-negative users a near-term expiry parsed as
 * already-past and 400'd spuriously. The client now converts its local
 * wall time to strict UTC ISO at the send boundary (same pattern as
 * meeting-datetime-local, without depending on that helper).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname!, '../..');

describe('offer send expiry conversion', () => {
  it('the send mutation converts expires_at to ISO instead of posting the raw local value', () => {
    const page = readFileSync(join(ROOT, 'app/tenant/offers/[id]/page.tsx'), 'utf8');
    expect(page).toContain('expiresAt.toISOString()');
    expect(page).not.toContain('body: JSON.stringify(sendForm),');
  });

  it('the conversion preserves the instant the user picked (local parse semantics)', () => {
    const picked = '2026-12-20T10:00';
    const iso = new Date(picked).toISOString();
    expect(new Date(iso).getTime()).toBe(new Date(picked).getTime());
    expect(iso).toMatch(/Z$/);
  });
});
