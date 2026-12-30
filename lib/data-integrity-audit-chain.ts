/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Audit-chain verification.
 *
 * Split out of lib/data-integrity.ts so neither file crosses the 500-line
 * guard (#1843/#422). The public API is re-exported from that module.
 */
import { getPool } from '@/lib/db/pool';
import { validateIdentifier } from '@/lib/sql-allowlist';
import type { Pool, PoolClient } from 'pg';
import { AUDIT_CHAIN_UNIQUE_SINCE } from '@/lib/audit-chain-constants';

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
  /**
   * Entries created before uq_audit_logs_chain existed whose back-pointer names an
   * EARLIER entry that is still in the chain: two entries sharing one predecessor,
   * which is how a race forks the chain. Reported, not counted as tampering, and
   * never rewritten (editing an audit hash is itself tampering). A fork after the
   * cutoff is impossible, so one there stays in `gaps` (#5184).
   */
  historicalForks: AuditChainEntry[];
  tamperingDetected: boolean;
  /** Why the chain could not be walked, if it could not be. */
  errors: string[];
  clean: boolean;
  checkedAt: string;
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
  const historicalForks: AuditChainEntry[] = [];
  const seenHashes = new Set<string>();
  const forkCutoff = Date.parse(AUDIT_CHAIN_UNIQUE_SINCE);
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

    for (const row of rows.rows as Array<{ id: string; previous_hash: string | null; hash: string | null; created_at: Date | string | null }>) {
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
        // A back-pointer to an earlier entry that is still present, on a row from
        // before the unique index, is a race fork rather than a splice. Anything
        // else (null, an unknown hash, or any row after the cutoff) is not.
        const createdMs = row.created_at ? new Date(row.created_at).getTime() : NaN;
        const isHistoricalFork =
          backPointer !== null && seenHashes.has(backPointer) && createdMs < forkCutoff;
        if (isHistoricalFork) {
          historicalForks.push(entry);
        } else {
          entry.tamperingSuspected = true;
          tamperingDetected = true;
          gaps.push(entry);
        }
      }

      if (row.hash) seenHashes.add(row.hash);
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
      historicalForks: [],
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
      // Release even when a RESET throws (it used to skip release() and leak
      // the client). A client whose GUCs could not be cleared is destroyed
      // rather than returned to the pool with a tenant/super-admin GUC armed.
      let resetFailure: Error | undefined;
      try {
        await dedicated.query(`RESET app.current_tenant`);
        await dedicated.query(`RESET app.is_super_admin`);
      } catch (err) {
        resetFailure = err instanceof Error ? err : new Error(String(err));
        console.error('[audit-chain] GUC reset failed; destroying the client:', resetFailure.message);
      } finally {
        dedicated.release(resetFailure);
      }
    }
  }

  return {
    totalRecords,
    checkedRecords,
    gaps,
    historicalForks,
    tamperingDetected,
    errors: [],
    clean: gaps.length === 0,
    checkedAt: new Date().toISOString(),
  };
}
