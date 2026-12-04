/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Data Integrity Verification
 *
 * Provides functions to verify:
 * - Referential integrity (orphaned records)
 * - Tenant boundary enforcement (no cross-tenant leakage)
 * - Audit chain integrity (hash chain continuity)
 */

import { getPool } from '@/lib/db/pool';
import { validateIdentifier } from '@/lib/sql-allowlist';
import type { Pool, PoolClient } from 'pg';

// -------------------------------------------------------------------
// Types
// -------------------------------------------------------------------

export interface ForeignKeyRelationship {
  /** Source table name */
  sourceTable: string;
  /** Source column referencing the foreign key */
  sourceColumn: string;
  /** Target (parent) table name */
  targetTable: string;
  /** Target (parent) column being referenced */
  targetColumn: string;
}

export interface OrphanedRecord {
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  orphanedIds: string[];
  count: number;
}

export interface ReferentialIntegrityResult {
  checked: number;
  violations: OrphanedRecord[];
  /**
   * Relationships that could not be checked at all (missing table, permission
   * denied, connection failure). A non-empty list means the run was INCOMPLETE:
   * `clean` is false because absence of findings is not evidence of health.
   */
  errors: string[];
  clean: boolean;
  checkedAt: string;
}

export interface TenantBoundarySample {
  table: string;
  tenantId: string;
  sampleSize: number;
  foreignTable: string;
  foreignColumn: string;
  crossTenantIds: string[];
  violated: boolean;
}

export interface TenantBoundaryResult {
  checked: number;
  violations: TenantBoundarySample[];
  /** Checks that could not be run. Non-empty means the run was incomplete. */
  errors: string[];
  clean: boolean;
  checkedAt: string;
}

export interface AuditChainEntry {
  id: string;
  previousHash: string | null;
  currentHash: string;
  gapDetected: boolean;
  tamperingSuspected: boolean;
}

export interface AuditChainResult {
  totalRecords: number;
  checkedRecords: number;
  gaps: AuditChainEntry[];
  tamperingDetected: boolean;
  /** Why the chain could not be walked, if it could not be. */
  errors: string[];
  clean: boolean;
  checkedAt: string;
}

// -------------------------------------------------------------------
// Referential Integrity
// -------------------------------------------------------------------

/**
 * Verify referential integrity by checking for orphaned records
 * across the provided foreign key relationships.
 *
 * If no relationships are provided, discovers them from pg_constraint.
 */
export async function verifyReferentialIntegrity(
  relationships?: ForeignKeyRelationship[],
  options: { limit?: number } = {}
): Promise<ReferentialIntegrityResult> {
  const pool: Pool = getPool();
  const { limit = 100 } = options;

  // Discover FK relationships from the database if not provided. A discovery
  // failure is reported, not swallowed: returning an empty list would look
  // identical to "this database has no foreign keys".
  let rels: ForeignKeyRelationship[];
  if (relationships) {
    rels = relationships;
  } else {
    try {
      rels = await discoverForeignKeys(pool);
    } catch (err) {
      return {
        checked: 0,
        violations: [],
        errors: [err instanceof Error ? err.message : String(err)],
        clean: false,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  const violations: OrphanedRecord[] = [];
  const errors: string[] = [];

  for (const rel of rels) {
    try {
      // #2528: `relationships` is a caller-supplied argument and these four names
      // land in an identifier position, so they are validated before rendering.
      // Inside the try on purpose: a catalog entry this regex does not accept is
      // reported in `errors` like any other per-relationship failure, instead of
      // aborting the whole sweep.
      const srcTable = validateIdentifier(rel.sourceTable, 'table');
      const srcColumn = validateIdentifier(rel.sourceColumn, 'column');
      const tgtTable = validateIdentifier(rel.targetTable, 'table');
      const tgtColumn = validateIdentifier(rel.targetColumn, 'column');
      // raw-sql-guard: begin allow — the four consts immediately above (#2528)
      const query = `
        SELECT s."${srcColumn}"::text AS orphaned_id
        FROM "${srcTable}" s
        LEFT JOIN "${tgtTable}" t ON s."${srcColumn}" = t."${tgtColumn}"
        WHERE s."${srcColumn}" IS NOT NULL
          AND t."${tgtColumn}" IS NULL
        LIMIT $1
      `;
      // raw-sql-guard: end allow
      const result = await pool.query(query, [limit]);

      if (result.rows.length > 0) {
        violations.push({
          sourceTable: rel.sourceTable,
          sourceColumn: rel.sourceColumn,
          targetTable: rel.targetTable,
          targetColumn: rel.targetColumn,
          orphanedIds: result.rows.map((r: { orphaned_id: string }) => String(r.orphaned_id)),
          count: result.rows.length,
        });
      }
    } catch (err) {
      // A relationship we could not check is NOT a relationship that is clean.
      // Record it so the caller can tell "nothing wrong" from "nothing looked at".
      errors.push(
        `${rel.sourceTable}.${rel.sourceColumn} -> ${rel.targetTable}.${rel.targetColumn}: ` +
          (err instanceof Error ? err.message : String(err))
      );
      continue;
    }
  }

  return {
    checked: rels.length,
    violations,
    errors,
    clean: violations.length === 0 && errors.length === 0,
    checkedAt: new Date().toISOString(),
  };
}

// -------------------------------------------------------------------
// Tenant Boundary Verification
// -------------------------------------------------------------------

export interface TenantBoundaryCheck {
  /** Table with tenant_id column */
  table: string;
  /** Foreign key column in this table */
  foreignColumn: string;
  /** The table the FK references */
  foreignTable: string;
  /** The column in the foreign table */
  foreignTargetColumn?: string;
}

/**
 * Verify that no records reference data belonging to a different tenant.
 * Samples records and checks that foreign-key targets share the same tenant_id.
 */
export async function verifyTenantBoundaries(
  checks?: TenantBoundaryCheck[],
  options: { sampleSize?: number } = {}
): Promise<TenantBoundaryResult> {
  const pool: Pool = getPool();
  const { sampleSize = 50 } = options;

  let boundaryChecks: TenantBoundaryCheck[];
  if (checks) {
    boundaryChecks = checks;
  } else {
    try {
      boundaryChecks = await discoverTenantBoundaryChecks(pool);
    } catch (err) {
      return {
        checked: 0,
        violations: [],
        errors: [err instanceof Error ? err.message : String(err)],
        clean: false,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  const violations: TenantBoundarySample[] = [];
  const errors: string[] = [];

  for (const check of boundaryChecks) {
    const targetCol = check.foreignTargetColumn || 'id';

    try {
      // Find records where the FK references a record in a different tenant
      // #2528: same argument-trust problem as verifyReferentialIntegrity — these
      // four names are interpolated, so they are validated, inside the try, so an
      // odd name is reported per-check rather than aborting the sweep.
      const srcTable = validateIdentifier(check.table, 'table');
      const tgtTable = validateIdentifier(check.foreignTable, 'table');
      const tgtColumn = validateIdentifier(check.foreignColumn, 'column');
      const targetColName = validateIdentifier(targetCol, 'column');
      // #4248: tenant-scoped junction tables (e.g. entity_tags) are keyed by a
      // composite/natural key and have no `id` column. Discover the real primary
      // key so the boundary check can name a row; fall back to ctid for the
      // rare table with no single-column PK.
      const bareTable = srcTable.includes('.') ? (srcTable.split('.').pop() ?? srcTable) : srcTable;
      const pk = await pool.query<{ column_name: string }>(
        `SELECT kcu.column_name
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON kcu.constraint_name = tc.constraint_name
            AND kcu.constraint_schema = tc.constraint_schema
            AND kcu.table_name = tc.table_name
          WHERE tc.constraint_type = 'PRIMARY KEY'
            AND tc.table_schema = 'public'
            AND tc.table_name = $1
          ORDER BY kcu.ordinal_position
          LIMIT 1`,
        [bareTable],
      );
      const pkColumn = pk.rows[0]?.column_name;
      const recordIdExpr = pkColumn
        ? `s."${validateIdentifier(pkColumn, 'column')}"::text`
        : 's.ctid::text';
      // raw-sql-guard: begin allow — the validated identifiers above (#2528, #4248)
      const query = `
        SELECT DISTINCT ${recordIdExpr} AS record_id, s.tenant_id::text AS source_tenant
        FROM "${srcTable}" s
        INNER JOIN "${tgtTable}" t ON s."${tgtColumn}" = t."${targetColName}"
        WHERE s.tenant_id IS NOT NULL
          AND t.tenant_id IS NOT NULL
          AND s.tenant_id != t.tenant_id
        LIMIT $1
      `;
      // raw-sql-guard: end allow
      const result = await pool.query(query, [sampleSize]);

      if (result.rows.length > 0) {
        violations.push({
          table: check.table,
          tenantId: '*',
          sampleSize,
          foreignTable: check.foreignTable,
          foreignColumn: check.foreignColumn,
          crossTenantIds: result.rows.map((r: { record_id: string }) => String(r.record_id)),
          violated: true,
        });
      }
    } catch (err) {
      errors.push(
        `${check.table}.${check.foreignColumn} -> ${check.foreignTable}: ` +
          (err instanceof Error ? err.message : String(err))
      );
      continue;
    }
  }

  return {
    checked: boundaryChecks.length,
    violations,
    errors,
    clean: violations.length === 0 && errors.length === 0,
    checkedAt: new Date().toISOString(),
  };
}

// -------------------------------------------------------------------
// Audit Chain Integrity
// -------------------------------------------------------------------

/**
 * Walk the audit log table and verify the hash chain is contiguous.
 * Looks for gaps (missing sequence) and tampered records (hash mismatch).
 *
 * Assumes the audit table has: id, previous_hash, hash, created_at
 */
export async function verifyAuditChainIntegrity(
  options: { tableName?: string; limit?: number; tenantId?: string; superAdmin?: boolean } = {}
): Promise<AuditChainResult> {
  const pool: Pool = getPool();
  const { tableName: rawTableName = 'audit_logs', limit = 1000, tenantId, superAdmin } = options;
  // #2528: quoted into two raw `FROM "${tableName}"` statements below, and the catch
  // at the bottom of this function would otherwise fold the injected text into a
  // reported message — so this runs before the try, and fails loud.
  const tableName = validateIdentifier(rawTableName, 'table');

  const gaps: AuditChainEntry[] = [];
  let totalRecords = 0;
  let checkedRecords = 0;
  let tamperingDetected = false;

  // #4247: as the app role, FORCE RLS hides every audit row when no tenant GUC is
  // armed, so both queries below return zero and the "chain is intact" verdict is
  // vacuous. A scoped check uses a dedicated client with the GUC set for the
  // duration of this call; the caller verifies each tenant separately.
  let dedicated: PoolClient | undefined;
  try {
    if (tenantId || superAdmin) {
      dedicated = await pool.connect();
      if (tenantId) {
        // Session-level: a pooled client has no open transaction here, so a
        // local (is_local=true) setting would be discarded after this statement.
        await dedicated.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
      }
      if (superAdmin) {
        await dedicated.query(`SELECT set_config('app.is_super_admin', 'true', false)`);
      }
    }
    const runner = dedicated ?? pool;

    // Get total count
    const countResult = await runner.query(`SELECT COUNT(*)::int AS total FROM "${tableName}"`); // raw-sql-guard: allow — tableName validated by validateIdentifier above (#2528)
    totalRecords = countResult.rows[0]?.total ?? 0;

    // Fetch the chain ordered by creation
    // raw-sql-guard: begin allow — same validated tableName; a `//` cannot sit inside this template (#2528)
    const rows = await runner.query(
      `SELECT id::text, previous_hash, hash, created_at
       FROM "${tableName}"
       ORDER BY created_at ASC, id ASC
       LIMIT $1`,
      [limit]
    );
    // raw-sql-guard: end allow

    let previousHash: string | null = null;
    let isFirstRecord = true;

    for (const row of rows.rows as Array<{ id: string; previous_hash: string | null; hash: string | null }>) {
      checkedRecords++;
      const backPointer: string | null = row.previous_hash ?? null;
      const entry: AuditChainEntry = {
        id: String(row.id),
        previousHash: backPointer,
        currentHash: row.hash ?? '',
        gapDetected: false,
        tamperingSuspected: false,
      };

      // Only the first record may have a null back-pointer. For every record
      // after it, previous_hash must equal the preceding record's hash —
      // INCLUDING when it is null. Skipping the null case (`if (backPointer &&
      // ...)`) would miss the most likely tampering signature there is:
      // deleting an entry and re-linking, or splicing in a forged head, both
      // leave a null back-pointer on a record that is not the first.
      if (!isFirstRecord && backPointer !== previousHash) {
        entry.gapDetected = true;
        entry.tamperingSuspected = true;
        tamperingDetected = true;
        gaps.push(entry);
      }

      previousHash = row.hash ?? null;
      isFirstRecord = false;
    }
  } catch (err) {
    // The chain could not be walked. Previously this returned clean: true,
    // which reported an unverifiable audit log as a healthy one - a connection
    // failure and an intact chain were indistinguishable.
    return {
      totalRecords: 0,
      checkedRecords: 0,
      gaps: [],
      tamperingDetected: false,
      errors: [
        `Could not walk the audit chain in "${tableName}": ` +
          (err instanceof Error ? err.message : String(err)),
      ],
      clean: false,
      checkedAt: new Date().toISOString(),
    };
  } finally {
    if (dedicated) {
      await dedicated.query(`RESET app.current_tenant`);
      await dedicated.query(`RESET app.is_super_admin`);
      dedicated.release();
    }
  }

  return {
    totalRecords,
    checkedRecords,
    gaps,
    tamperingDetected,
    errors: [],
    clean: gaps.length === 0,
    checkedAt: new Date().toISOString(),
  };
}

// -------------------------------------------------------------------
// Discovery helpers
// -------------------------------------------------------------------

async function discoverForeignKeys(pool: Pool): Promise<ForeignKeyRelationship[]> {
  try {
    const result = await pool.query(`
      SELECT
        tc.table_name AS source_table,
        kcu.column_name AS source_column,
        ccu.table_name AS target_table,
        ccu.column_name AS target_column
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = 'public'
      LIMIT 200
    `);

    return result.rows.map((r: { source_table: string; source_column: string; target_table: string; target_column: string }) => ({
      sourceTable: r.source_table,
      sourceColumn: r.source_column,
      targetTable: r.target_table,
      targetColumn: r.target_column,
    }));
  } catch (err) {
    // Returning [] here would be indistinguishable from "this database has no
    // foreign keys", which the caller would then report as clean.
    throw new Error(
      `Foreign-key discovery failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function discoverTenantBoundaryChecks(pool: Pool): Promise<TenantBoundaryCheck[]> {
  try {
    // Find tables with tenant_id and at least one FK to another table with tenant_id
    const result = await pool.query(`
      SELECT
        tc.table_name AS source_table,
        kcu.column_name AS fk_column,
        ccu.table_name AS target_table,
        ccu.column_name AS target_column
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = 'public'
        AND kcu.column_name != 'tenant_id'
        AND EXISTS (
          SELECT 1 FROM information_schema.columns c1
          WHERE c1.table_name = tc.table_name AND c1.column_name = 'tenant_id' AND c1.table_schema = 'public'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns c2
          WHERE c2.table_name = ccu.table_name AND c2.column_name = 'tenant_id' AND c2.table_schema = 'public'
        )
      LIMIT 100
    `);

    return result.rows.map((r: { source_table: string; fk_column: string; target_table: string; target_column: string }) => ({
      table: r.source_table,
      foreignColumn: r.fk_column,
      foreignTable: r.target_table,
      foreignTargetColumn: r.target_column,
    }));
  } catch (err) {
    throw new Error(
      `Tenant-boundary discovery failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}
