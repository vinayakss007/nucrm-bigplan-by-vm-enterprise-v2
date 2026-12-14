/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { db } from '@/drizzle/db';
import { TABLE_REGISTRY, TableName } from '@/drizzle/schema/_registry';
import { sql } from 'drizzle-orm';
import { logger } from '@/lib/logger';
import { validateIdentifier } from '@/lib/sql-allowlist';
import { isJunctionTable, junctionScope, PLATFORM_TABLES } from '@/lib/tenant-restore-wipe';

/**
 * TenantDataExporter
 * 
 * Exports ALL data for a single tenant from the database.
 * This produces a clean, tenant-scoped data dump that can later be restored
 * without affecting any other tenant.
 */

// All per-tenant tables in dependency order (parents before children)
// NOTE: Tables marked with [NEW] were added in migration 048/049 to fix missing backup coverage
export const TENANT_TABLES = [
  // Core tenant data
  { table: 'tenants', keyColumn: 'id', filterColumn: 'id' },

  // Settings & config
  { table: 'roles', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'tenant_members', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'invitations', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'onboarding_progress', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'subscriptions', keyColumn: 'id', filterColumn: 'tenant_id' },

  // CRM core
  { table: 'contacts', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'companies', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'pipelines', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'deal_stages', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'deals', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'leads', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'tags', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Contact junction tables [NEW - 049]
  { table: 'contact_emails', keyColumn: 'id', filterColumn: 'contact_id' },   // junction: scoped via contacts
  { table: 'contact_tags', keyColumn: 'id', filterColumn: 'contact_id' },     // junction: scoped via contacts
  { table: 'lead_tags', keyColumn: 'id', filterColumn: 'lead_id' },           // junction: scoped via leads

  // Communication
  { table: 'email_templates', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'email_tracking', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'email_log', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'sequences', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'sequence_enrollments', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'sequence_steps', keyColumn: 'id', filterColumn: 'tenant_id' },  // [FIXED 049] now has tenant_id
  { table: 'sequence_step_logs', keyColumn: 'id', filterColumn: 'tenant_id' },

  // WhatsApp [NEW - 045]
  { table: 'whatsapp_messages', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Email warm-up [NEW - 044]
  { table: 'email_warmup_configs', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'email_warmup_pool', keyColumn: 'id', filterColumn: 'config_id' },   // junction: scoped via email_warmup_configs
  { table: 'email_warmup_logs', keyColumn: 'id', filterColumn: 'config_id' },   // junction: scoped via email_warmup_configs

  // Tasks & activities
  { table: 'tasks', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'activities', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'notifications', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Automation & workflows
  { table: 'workflows', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'workflow_actions', keyColumn: 'id', filterColumn: 'tenant_id' },  // [FIXED 049] now has tenant_id
  { table: 'workflow_execution_logs', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'workflow_action_logs', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'automations', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'automation_workflows', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'automation_runs', keyColumn: 'id', filterColumn: 'tenant_id' },

  // AI & analytics
  { table: 'ai_insights', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'ai_email_drafts', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'contact_scores', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'ai_usage_logs', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'churn_predictions', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'deal_forecasts', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'revenue_projections', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'pipeline_health_metrics', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Reports & dashboards
  { table: 'saved_reports', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'report_executions', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'dashboards', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Integration & webhooks
  { table: 'webhooks', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'webhook_deliveries', keyColumn: 'id', filterColumn: 'tenant_id' },  // [FIXED 049] now has tenant_id
  { table: 'webhook_inbound_logs', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'failed_webhooks', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'api_keys', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'api_key_usage', keyColumn: 'id', filterColumn: 'tenant_id' },  // [FIXED 049] now has tenant_id
  { table: 'integrations', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Enterprise features
  { table: 'field_permissions', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'record_permissions', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'products', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'price_books', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'price_book_entries', keyColumn: 'id', filterColumn: 'price_book_id' },
  { table: 'quotes', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'quote_line_items', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'sso_providers', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Lead management
  { table: 'lead_scoring_rules', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'lead_activities', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Contact lifecycle & merge [NEW - 049]
  { table: 'contact_lifecycle_history', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'contact_merge_history', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Audit & impersonation
  { table: 'audit_logs', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'impersonation_sessions', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Modules & forms
  // 'modules' is the global catalog: no tenant column, no tenant-owned rows.
  // It is skipped below (see PLATFORM_TABLES); a tenant's entitlements live in
  // tenant_modules, which IS exported.
  { table: 'modules', keyColumn: 'id', filterColumn: 'id', optional: true },
  { table: 'tenant_modules', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'forms', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'form_submissions', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Meetings & calls
  { table: 'meetings', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'call_recordings', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'call_notes', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'conversation_metrics', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'conversation_keywords', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Notes & files
  { table: 'notes', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'file_uploads', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'file_attachments', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Deal products [NEW - 048]
  { table: 'deal_products', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Email & billing
  { table: 'billing_events', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'usage_snapshots', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'usage_alerts', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'limit_violations', keyColumn: 'id', filterColumn: 'tenant_id' },
  { table: 'announcements', keyColumn: 'id', filterColumn: 'id', optional: true },  // Platform-level, skipped

  // Custom fields
  { table: 'custom_field_defs', keyColumn: 'id', filterColumn: 'tenant_id' },

  // Superadmin-only (per-tenant but managed globally)
  // These are NOT exported — they are platform-level records
  // error_logs, health_checks, support_tickets, announcements, limit_violations, rate_limits
];

export interface TenantExportResult {
  tables: Record<string, { columns: string[]; rows: Record<string, unknown>[] }>;
  dataSize: number;
  tableCount: number;
  totalRecords: number;
  exportedAt: string;
  tenantId: string;
  tenantName?: string;
}

export class TenantDataExporter {
  private tenantId: string;

  constructor(tenantId: string) {
    this.tenantId = tenantId;
  }

  /**
   * Export all tenant data
   */
  async exportAll(includeTables?: string[]): Promise<TenantExportResult> {
    const result: TenantExportResult = {
      tables: {},
      dataSize: 0,
      tableCount: 0,
      totalRecords: 0,
      exportedAt: new Date().toISOString(),
      tenantId: this.tenantId,
    };

    try {
      // Get tenant name
      const tenantInfo = await db.execute(
        sql`SELECT name FROM tenants WHERE id = ${this.tenantId}`
      );
      if (tenantInfo.rows.length > 0) {
        result.tenantName = (tenantInfo.rows[0] as { name?: string })?.name;
      }

      // Determine which tables to export. Platform-level tables have no tenant
      // column at all, so their filter can only ever match nothing — and copying
      // global rows into a tenant dump would put them back on restore.
      const platformSkipped = new Set(PLATFORM_TABLES);
      const candidateTables = includeTables
        ? TENANT_TABLES.filter(t => includeTables.includes(t.table))
        : TENANT_TABLES;
      const tablesToExport = candidateTables.filter(t => !platformSkipped.has(t.table));

      for (const tableDef of tablesToExport) {
        try {
          const tableData = await this.exportTable(tableDef);
          if (tableData.rows.length > 0 || true) { // Include even empty tables for schema
            result.tables[tableDef.table] = tableData;
            result.totalRecords += tableData.rows.length;
          }
          result.tableCount++;
        } catch (err) {
          // Table might not exist yet (migrations not run) — skip gracefully
          // Only warn for non-optional tables; optional tables are expected to be missing sometimes
          if (!tableDef.optional) {
            console.warn(`[Export] Table ${tableDef.table} not found or error, skipping:`, err instanceof Error ? err.message : String(err));
          }
          result.tableCount++; // Count it anyway so progress is accurate
        }
      }

      // Calculate data size
      result.dataSize = Buffer.byteLength(JSON.stringify(result.tables), 'utf8');

    } catch (err) {
      logger.error('[Export] Critical error during export', { error: err instanceof Error ? err.message : String(err) });
      throw err;
    }

    return result;
  }

  /**
   * Export a single table's data for this tenant
   */
  private async exportTable(
    tableDef: { table: string; filterColumn: string }
  ): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
    // Get Drizzle table object if it exists in registry
    const table = TABLE_REGISTRY[tableDef.table as TableName];

    let result: Record<string, unknown>[];
    if (isJunctionTable(tableDef.table)) {
      // No usable own column — reach the tenant through the parent row.
      const execResult = await db.execute(
        sql`SELECT * FROM ${sql.identifier(tableDef.table)} WHERE ${junctionScope(tableDef.table, this.tenantId)}`
      );
      result = execResult.rows as unknown as Record<string, unknown>[];
    } else if (table) {
      // Use Drizzle select if table is registered
      result = await db.select()
        .from(table.table)
        .where(sql`${sql.identifier(tableDef.filterColumn)} = ${this.tenantId}`) as unknown as Record<string, unknown>[];
    } else {
      // Fallback to raw SQL for unregistered tables
      const execResult = await db.execute(
        sql`SELECT * FROM ${sql.identifier(tableDef.table)} WHERE ${sql.identifier(tableDef.filterColumn)} = ${this.tenantId}`
      );
      result = execResult.rows as unknown as Record<string, unknown>[];
    }

    // Convert BigInt and Date to serializable formats
    const rows = result.map((row) => {
      const cleanRow: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        if (typeof value === 'bigint') {
          cleanRow[key] = Number(value);
        } else if (value instanceof Date) {
          cleanRow[key] = value.toISOString();
        } else if (Buffer.isBuffer(value)) {
          cleanRow[key] = value.toString('base64');
        } else {
          cleanRow[key] = value;
        }
      }
      return cleanRow;
    });

    // Get column names
    const columns = rows[0] ? Object.keys(rows[0]) : [];

    return {
      columns,
      rows,
    };
  }

  /**
   * Export as SQL INSERT statements (alternative format)
   */
  async exportAsSQL(includeTables?: string[]): Promise<string> {
    const data = await this.exportAll(includeTables);
    const sqlParts: string[] = [];

    sqlParts.push(`-- NuCRM Tenant Data Export`);
    sqlParts.push(`-- Tenant: ${data.tenantName || data.tenantId}`);
    sqlParts.push(`-- Tenant ID: ${data.tenantId}`);
    sqlParts.push(`-- Exported: ${data.exportedAt}`);
    sqlParts.push(`-- Tables: ${data.tableCount}, Records: ${data.totalRecords}`);
    sqlParts.push('');
    sqlParts.push('BEGIN;');
    sqlParts.push('');

    for (const [tableName, tableData] of Object.entries(data.tables)) {
      if (tableData.rows.length === 0) continue;

      sqlParts.push(`-- Table: ${tableName} (${tableData.rows.length} rows)`);

      for (const row of tableData.rows) {
        const columns = Object.keys(row);
        const values = columns.map(col => {
          const val = row[col];
          if (val === null || val === undefined) return 'NULL';
          if (typeof val === 'number') return val.toString();
          if (typeof val === 'boolean') return val.toString();
          // Escape single quotes and wrap in quotes
          const escaped = String(val).replace(/'/g, "''");
          return `'${escaped}'`;
        });

        // #2528: this stream is a `psql`-able script, so these names sit in an
        // identifier position that cannot be parameterised. They come from
        // TABLE_REGISTRY and row keys rather than the caller, but validating them
        // here is what turns a future quoted column into a loud failure instead of
        // a dump that aborts on restore.
        const colList = columns.map(c => `"${validateIdentifier(c)}"`).join(', ');
        const valList = values.join(', ');
        sqlParts.push(`INSERT INTO "${validateIdentifier(tableName)}" (${colList}) VALUES (${valList}) ON CONFLICT DO NOTHING;`);
      }
      sqlParts.push('');
    }

    sqlParts.push('COMMIT;');
    return sqlParts.join('\n');
  }

  /**
   * Get table list with row counts (for preview)
   */
  async getTableStats(): Promise<{ table: string; rowCount: number }[]> {
    const stats: { table: string; rowCount: number }[] = [];

    for (const tableDef of TENANT_TABLES) {
      try {
        const result = await db.execute(
          sql`SELECT COUNT(*)::int as count FROM ${sql.identifier(tableDef.table)} WHERE ${sql.identifier(tableDef.filterColumn)} = ${this.tenantId}`
        );
        const rowCount = (result.rows[0] as { count?: number })?.count || 0;
        if (rowCount > 0) {
          stats.push({
            table: tableDef.table,
            rowCount,
          });
        }
      } catch (err) {
        logger.warn('[tenant-export] table count failed — table skipped in stats', { table: tableDef.table, tenantId: this.tenantId, error: err instanceof Error ? err.message : String(err) }); // #4512: was silent, undercounting exports
      }
    }

    return stats;
  }
}
