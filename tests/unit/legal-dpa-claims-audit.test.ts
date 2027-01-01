/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Marketing-claims audit, legal pages: the DPA and privacy notice are
 * contractual, so they may only promise measures that exist in code.
 *
 * - lib/dlp.ts and lib/field-encryption.ts have no importers.
 * - point_in_time_recovery is only stored (app/api/tenant/backup/config).
 * - Impersonation is logged with logSuperAdminAction
 *   (app/api/superadmin/impersonate/route.ts); no tenant route reads
 *   impersonation_sessions, so tenant administrators cannot see it.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const LEGAL = ['dpa', 'privacy', 'terms', 'refunds', 'cookies'].map((p) => `app/(marketing)/legal/${p}/page.tsx`);

function walk(dir: string): string[] {
  if (!existsSync(join(ROOT, dir))) return [];
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) return walk(rel);
    return /\.(ts|tsx)$/.test(name) ? [rel] : [];
  });
}

describe('legal pages promise only shipped measures', () => {
  it('the premise holds: DLP and field encryption have no callers', () => {
    const sources = [...walk('app'), ...walk('lib'), ...walk('components')]
      .filter((f) => !f.endsWith('lib/dlp.ts') && !f.endsWith('lib/field-encryption.ts'))
      .map(read)
      .join('\n');
    expect(sources).not.toMatch(/from ['"]@\/lib\/dlp['"]/);
    expect(sources).not.toMatch(/from ['"]@\/lib\/field-encryption['"]/);
  });

  for (const page of LEGAL) {
    it(`${page} makes no DLP, field-encryption or point-in-time claim`, () => {
      const text = read(page);
      expect(text).not.toMatch(/data-loss-prevention|\bDLP\b/i);
      expect(text).not.toMatch(/field-level encryption/i);
      expect(text).not.toMatch(/point-in-time/i);
      expect(text).not.toMatch(/selective restore/i);
      expect(text).not.toMatch(/expire data automatically/i);
    });
  }

  it('the DPA describes impersonation logging as it works today', () => {
    const dpa = read('app/(marketing)/legal/dpa/page.tsx');
    expect(dpa).not.toMatch(/visible to your\s+administrators/);
    expect(dpa).toMatch(/platform audit log/);
    expect(read('app/api/superadmin/impersonate/route.ts')).toMatch(/logSuperAdminAction/);
  });
});
