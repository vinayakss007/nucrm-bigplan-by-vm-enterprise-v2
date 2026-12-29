/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { db } from '@/drizzle/db';
import { criticalDataBackups } from '@/drizzle/schema';
import { eq, and, gte, lte, sql, desc, count } from 'drizzle-orm';
import { isValidTableName, validateTableName } from '@/lib/sql-allowlist';
import { logger } from '@/lib/logger';

const CRITICAL_TABLES = [
  'contacts', 'leads', 'deals', 'companies',
  'tenants', 'tasks', 'tenant_members', 'roles',
  'subscriptions', 'invitations',
];

const RETENTION_DAYS = 90;

/**
 * A JSON-object row as it arrives from raw SQL / jsonb columns.
 *
 * `db.execute()` rows and jsonb `backup_data` are genuinely untyped at the
 * drizzle boundary (plain jsonb infers to `unknown`), so instead of asserting
 * `Record<string, any>` we validate once with a guard and carry `unknown`
 * values from there — per-value narrowing happens where the value is used.
 */
type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON-safe mirror of a DB row: bigints become numbers, dates ISO strings. */
function toJsonSafeRow(row: JsonRecord): JsonRecord {
  const cleanData: JsonRecord = {};
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === 'bigint') {
      cleanData[key] = Number(value);
    } else if (value instanceof Date) {
      cleanData[key] = value.toISOString();
    } else {
      cleanData[key] = value;
    }
  }
  return cleanData;
}

type CriticalBackupRow = typeof criticalDataBackups.$inferSelect;

interface CriticalBackupStats {
  total_backups: number;
  restorable: number;
  deleted_records: number;
  updated_records: number;
  by_table: { table_name: string; count: number }[];
}

export class CriticalDataCapture {
  async captureBeforeDelete(
    tenantId: string,
    tableName: string,
    recordIds: string[],
    deletedBy?: string
  ): Promise<number> {
    if (!CRITICAL_TABLES.includes(tableName)) return 0;
    if (!isValidTableName(tableName)) return 0;

    if (recordIds.length === 0) return 0;

    try {
      // One read for the whole batch instead of one round trip per record (#4067).
      const result = await db.execute(
        // One array parameter cast to uuid[]: interpolating the JS array made drizzle expand it into separate params,
        // so this always failed and the catch below silently skipped the pre-delete safety copy.
        sql`SELECT * FROM ${sql.identifier(tableName)} WHERE id = ANY(${sql.param(recordIds)}::uuid[])`
      );
      const rows = Array.isArray(result.rows) ? result.rows : [];
      const retainedUntil = new Date(Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000);
      const values = rows.flatMap((rowData) => {
        if (!isJsonRecord(rowData) || typeof rowData['id'] !== 'string') return [];
        return [{
          tenantId,
          tableName,
          recordId: rowData['id'],
          backupData: toJsonSafeRow(rowData),
          operation: 'delete' as const,
          deletedBy: deletedBy || null,
          retainedUntil,
        }];
      });

      if (values.length === 0) return 0;
      await db.insert(criticalDataBackups).values(values);
      return values.length;
    } catch (err) {
      logger.error('[CriticalDataCapture] Failed to capture records', {
        tableName,
        error: err instanceof Error ? err.message : String(err),
      });
      return 0;
    }
  }

  async captureBeforeUpdate(tenantId: string, tableName: string, recordId: string): Promise<void> {
    if (!CRITICAL_TABLES.includes(tableName)) return;
    if (!isValidTableName(tableName)) return;

    try {
      const result = await db.execute(
        sql`SELECT * FROM ${sql.identifier(tableName)} WHERE id = ${recordId}`
      );

      if (result.rows.length === 0) return;

      const rowData = result.rows[0];
      if (!isJsonRecord(rowData)) return;
      const cleanData = toJsonSafeRow(rowData);

      await db.insert(criticalDataBackups).values({
        tenantId, tableName, recordId,
        backupData: cleanData,
        operation: 'update',
        retainedUntil: new Date(Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000),
      });
    } catch (err) {
      logger.error('[CriticalDataCapture] Failed to capture update', { tableName, recordId, error: err instanceof Error ? err.message : String(err) });
    }
  }

  async searchDeletedData(filters: {
    tenantId?: string;
    tableName?: string;
    recordId?: string;
    deletedAfter?: string;
    deletedBefore?: string;
    canRestore?: boolean;
    page?: number;
    limit?: number;
  }): Promise<{ backups: CriticalBackupRow[]; total: number }> {
    const whereFilters = [];

    if (filters.tenantId) whereFilters.push(eq(criticalDataBackups.tenantId, filters.tenantId));
    if (filters.tableName) whereFilters.push(eq(criticalDataBackups.tableName, filters.tableName));
    if (filters.recordId) whereFilters.push(eq(criticalDataBackups.recordId, filters.recordId));
    if (filters.deletedAfter) whereFilters.push(gte(criticalDataBackups.backedUpAt, new Date(filters.deletedAfter)));
    if (filters.deletedBefore) whereFilters.push(lte(criticalDataBackups.backedUpAt, new Date(filters.deletedBefore)));
    if (filters.canRestore !== undefined) whereFilters.push(eq(criticalDataBackups.canRestore, filters.canRestore));

    const page = filters.page || 1;
    const limit = Math.min(100, filters.limit || 50);
    const offset = (page - 1) * limit;

    const [totalRes] = await db.select({ value: count() })
      .from(criticalDataBackups)
      .where(and(...whereFilters));

    const records = await db.query.criticalDataBackups.findMany({
      where: and(...whereFilters),
      orderBy: [desc(criticalDataBackups.backedUpAt)],
      limit,
      offset,
    });

    return {
      backups: records,
      total: totalRes?.value ?? 0,
    };
  }

  async restoreFromBackup(backupId: string): Promise<{ success: boolean; message: string; data?: JsonRecord }> {
    try {
      return await db.transaction(async (tx) => {
        const backup = await tx.query.criticalDataBackups.findFirst({
          where: and(eq(criticalDataBackups.id, backupId), eq(criticalDataBackups.canRestore, true))
        });

        if (!backup) {
          return { success: false, message: 'Backup not found or already restored' };
        }

        const data = backup.backupData;
        if (!isJsonRecord(data)) {
          return { success: false, message: 'Backup payload is not a JSON object' };
        }
        const tableName = validateTableName(backup.tableName);
        const columns = Object.keys(data);
        const values = Object.values(data);

        const colList = sql.join(columns.map(c => sql.identifier(c)), sql`, `);
        const placeholders = sql.join(values.map(v => sql`${v}`), sql`, `);

        const insertResult = await tx.execute(
          sql`INSERT INTO ${sql.identifier(tableName)} (${colList}) VALUES (${placeholders}) ON CONFLICT (id) DO NOTHING RETURNING id`
        );

        // Two independent witnesses that the row actually landed: the driver's
        // rowCount and the RETURNING rows. A zero-row INSERT (RLS WITH CHECK,
        // stale id, conflict) used to be reported as a successful restore and
        // then flipped the only recoverable copy to canRestore=false. When
        // either witness says zero, fail closed and leave the backup intact.
        const resultRows = (insertResult as { rows?: unknown[] } | undefined)?.rows;
        const rowCount = (insertResult as { rowCount?: number | null } | undefined)?.rowCount;
        const witnesses: number[] = [];
        if (typeof rowCount === 'number') witnesses.push(rowCount);
        if (Array.isArray(resultRows)) witnesses.push(resultRows.length);
        const restoredRows = witnesses.length > 0 ? Math.min(...witnesses) : 0;

        if (restoredRows !== 1) {
          logger.warn('Restore inserted no rows; backup left restorable', {
            backupId,
            tableName: backup.tableName,
            recordId: backup.recordId,
            restoredRows,
          });
          return {
            success: false,
            message: `Restore inserted ${restoredRows} rows; the backup remains restorable`,
          };
        }

        await tx.update(criticalDataBackups)
          .set({ canRestore: false })
          .where(eq(criticalDataBackups.id, backupId));

        return {
          success: true,
          message: `Restored ${backup.tableName} record ${backup.recordId}`,
          data,
        };
      });
    } catch (err) {
      return { success: false, message: `Restore failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  async getStats(tenantId?: string): Promise<CriticalBackupStats> {
    const whereFilters = [];
    if (tenantId) whereFilters.push(eq(criticalDataBackups.tenantId, tenantId));

    const [stats] = await db.select({
      total_backups: count(),
      restorable: count(sql`CASE WHEN ${criticalDataBackups.canRestore} = true THEN 1 END`),
      deleted_records: count(sql`CASE WHEN ${criticalDataBackups.operation} = 'delete' THEN 1 END`),
      updated_records: count(sql`CASE WHEN ${criticalDataBackups.operation} = 'update' THEN 1 END`),
    })
    .from(criticalDataBackups)
    .where(and(...whereFilters));

    const byTable = await db.select({
      table_name: criticalDataBackups.tableName,
      count: count(),
    })
    .from(criticalDataBackups)
    .where(and(...whereFilters))
    .groupBy(criticalDataBackups.tableName)
    .orderBy(desc(count()));

    // The COUNT aggregate always returns exactly one row; the `?? 0` fallbacks
    // satisfy the index-access type and are semantically true (no rows = 0).
    return {
      total_backups: stats?.total_backups ?? 0,
      restorable: stats?.restorable ?? 0,
      deleted_records: stats?.deleted_records ?? 0,
      updated_records: stats?.updated_records ?? 0,
      by_table: byTable,
    };
  }
}
