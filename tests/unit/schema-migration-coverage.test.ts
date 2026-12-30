import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

describe('Schema Migration Coverage (Issue #219)', () => {
  const schemaDir = join(import.meta.dirname!, '../../drizzle/schema');
  const migrationsDir = join(import.meta.dirname!, '../../drizzle/migrations');

  function extractPgTables(dir: string): Set<string> {
    const tables = new Set<string>();
    const files = readdirSync(dir).filter(
      (f) => f.endsWith('.ts') && !['_registry.ts', 'index.ts', 'utils.ts'].includes(f),
    );
    for (const file of files) {
      const content = readFileSync(join(dir, file), 'utf8');
      const matches = content.matchAll(/pgTable\s*\(\s*['"`]([^'"`]+)['"`]/g);
      for (const m of matches) tables.add(m[1]);
    }
    return tables;
  }

  function extractMigratedTables(dir: string): Set<string> {
    const tables = new Set<string>();
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
    for (const file of files) {
      const content = readFileSync(join(dir, file), 'utf8');
      const matches = content.matchAll(
        /CREATE\s+TABLE\s+(?:IF NOT EXISTS\s+)?["`]?(\w+)["`]?/gi,
      );
      for (const m of matches) tables.add(m[1].toLowerCase());
    }
    return tables;
  }

  it('should have every schema table covered by at least one migration', () => {
    const schemaTables = extractPgTables(schemaDir);
    const migratedTables = extractMigratedTables(migrationsDir);

    const missing = [...schemaTables].filter((t) => !migratedTables.has(t));

    expect(missing).toEqual([]);
  });

  // Deliberate tripwire: adding a table should be a conscious act, so this count
  // is updated by hand alongside the migration that creates it. The test above is
  // what actually guarantees coverage; this one stops a table appearing silently.
  //
  // 219 -> 220: record_links (0044_cross_module_record_linking).
  // 220 -> 222: teams + team_members (0046_teams).
  // 222 -> 223: webhook_field_mappings (0047_webhook_field_mappings).
  // 223 -> 225: custom_entities + custom_entity_data (0059_custom_entities).
  // 225 -> 223: dropped dead tenant_backups + tenant_restores (0078, #1337/#1378).
  // 223 -> 222: dropped duplicate pipeline_stages, consolidated to deal_stages (0080, #1337).
  // 222 -> 223: analytics_events (0082_analytics_events) — product-usage analytics.
  // 223 -> 224: webhook_events (0087_webhook_events, #1908) — DB-level
  //             provider-webhook idempotency ledger.
  // 224 -> 226: ai_providers + tenant_ai_credentials mirrored into
  //             drizzle/schema/ai.ts (#2255 — live since 0013, never declared;
  //             file_uploads was already counted at 224 and only needed its
  //             index.ts re-export).
  // 226 -> 227: cron_runs (0145_cron_runs, #3410) — the persisted ledger that
  //             proves a cron job actually ran.
  // 227 -> 228: approval_rules (0148_approval_rules, #2597) — persisted RBAC
  //             approval rules replacing the settings tab's hardcoded empty list.
  // 228 -> 230: main's 0156_email_sync_storage mailbox tables.
  // 230 -> 232: booking_links + bookings (0157_booking_links, #4628) — public
  //             booking pages built on the existing calendar sync.
  // 232 -> 233: scheduled_workflow_occurrences (0163) — the per-occurrence
  //             claim that makes a scheduled workflow run once per cron tick.
  // 233 -> 234: workflow_action_outbox (0165, #5304) — the durable outbox
  //             for a run's sends deferred until after commit.
  it('should have exactly 234 tables defined in schema', () => {
    const schemaTables = extractPgTables(schemaDir);
    expect(schemaTables.size).toBe(234);
  });

  it('migration 0036 should create all 4 missing tables', () => {
    const sql = readFileSync(
      join(migrationsDir, '0033_missing_tables.sql'),
      'utf8',
    );

    const expectedTables = [
      'dunning_settings',
      'dunning_attempts',
      'csat_surveys',
      'canned_responses',
    ];

    for (const table of expectedTables) {
      const regex = new RegExp(
        `CREATE\\s+TABLE\\s+(?:IF NOT EXISTS\\s+)?["\`]?${table}["\`]?`,
        'i',
      );
      expect(sql).toMatch(regex);
    }
  });

  it('migration 0036 should define required indexes', () => {
    const sql = readFileSync(
      join(migrationsDir, '0033_missing_tables.sql'),
      'utf8',
    );

    const requiredIndexes = [
      'idx_dunning_settings_tenant',
      'idx_dunning_settings_active',
      'idx_dunning_attempts_tenant',
      'idx_dunning_attempts_subscription',
      'idx_dunning_attempts_status',
      'idx_dunning_attempts_scheduled',
      'idx_csat_surveys_tenant',
      'idx_csat_ticket',
      'idx_csat_contact',
      'idx_csat_token',
      'idx_csat_responded',
      'idx_canned_responses_tenant',
      'idx_canned_shortcut',
    ];

    for (const idx of requiredIndexes) {
      expect(sql).toContain(idx);
    }
  });

  it('migration 0036 should define FK constraints', () => {
    const sql = readFileSync(
      join(migrationsDir, '0033_missing_tables.sql'),
      'utf8',
    );

    const fkConstraints = [
      'dunning_settings_tenant_id_fk',
      'dunning_attempts_tenant_id_fk',
      'dunning_attempts_subscription_id_fk',
      'csat_surveys_tenant_id_fk',
      'csat_surveys_ticket_id_fk',
      'csat_surveys_contact_id_fk',
      'canned_responses_tenant_id_fk',
    ];

    for (const fk of fkConstraints) {
      expect(sql).toContain(fk);
    }
  });

  it('migration journal should include 0033_missing_tables', () => {
    const journal = readFileSync(
      join(migrationsDir, 'meta/_journal.json'),
      'utf8',
    );
    const parsed = JSON.parse(journal);
    const tags = parsed.entries.map((e: { tag: string }) => e.tag);
    expect(tags).toContain('0033_missing_tables');
  });
});
