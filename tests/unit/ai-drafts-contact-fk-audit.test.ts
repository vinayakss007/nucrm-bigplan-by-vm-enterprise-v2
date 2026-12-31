/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * ai_email_drafts.contact_id is ON DELETE CASCADE in the database (0000_init,
 * never altered since) but drizzle/schema declared SET NULL, so a
 * `drizzle-kit push` or generated migration would have kept a purged
 * contact's drafts, with their personal details, as orphans. The schema now
 * matches the database. The schema-drift guard (#2255) compares tables,
 * columns and indexes, not FK actions, so this pins the action on both sides.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { aiEmailDrafts } from '@/drizzle/schema';

const CONSTRAINT = 'ai_email_drafts_contact_id_contacts_id_fk';
const MIGRATIONS = join(process.cwd(), 'drizzle', 'migrations');

function declaredOnDelete(column: string): string | undefined {
  const fk = getTableConfig(aiEmailDrafts).foreignKeys.find(
    (f) => f.reference().columns.map((c) => c.name).join(',') === column,
  );
  return fk?.onDelete;
}

/** The ON DELETE action of the last forward migration that adds the constraint. */
function migratedOnDelete(): string | undefined {
  const files = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.endsWith('.down.sql')).sort();
  let action: string | undefined;
  for (const f of files) {
    const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
    const re = new RegExp(`ADD CONSTRAINT "?${CONSTRAINT}"?[^;]*?ON DELETE (cascade|set null|no action|restrict)`, 'gi');
    for (const m of sql.matchAll(re)) action = m[1]!.toLowerCase();
  }
  return action;
}

describe('ai_email_drafts.contact_id delete action', () => {
  it('the migration chain creates it ON DELETE CASCADE', () => {
    expect(migratedOnDelete()).toBe('cascade');
  });

  it('drizzle/schema declares the same action', () => {
    expect(declaredOnDelete('contact_id')).toBe(migratedOnDelete());
  });

  it('deal_id stays SET NULL, as 0166 (#5401) made it', () => {
    expect(declaredOnDelete('deal_id')).toBe('set null');
  });
});
