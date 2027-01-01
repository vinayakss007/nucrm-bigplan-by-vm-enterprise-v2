/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Give a pooled client back only when it is clean: no open or failed
 * transaction, tenant GUCs reset. Otherwise destroy it.
 *
 * 2026-12-31 production incident: a detached (fire-and-forget) notification
 * insert failed RLS inside a transaction after its request scope had closed.
 * The scope released its client mid-transaction, in the failed ('E') state.
 * The GUC reset then failed with 25P02, the client went back to the pool
 * anyway, and every later request that checked it out failed its first
 * statement ("Failed query: begin ... 25P02: current transaction is aborted")
 * until the container restarted: about 7,600 failed statements and ~100
 * error issues in a few minutes.
 *
 * A client in a transaction is rolled back first. If that fails, or the reset
 * fails, the client is destroyed (`release(true)`) instead of reused, so one
 * broken request can never poison the pool for others.
 */
import type { PoolClient } from 'pg';

type TxStatus = 'I' | 'T' | 'E' | null | undefined;

export function transactionStatus(client: PoolClient): TxStatus {
  return (client as { getTransactionStatus?: () => TxStatus }).getTransactionStatus?.();
}

/** True when the client is inside a transaction (open 'T' or failed 'E'). */
export function inTransaction(client: PoolClient): boolean {
  const status = transactionStatus(client);
  return status === 'T' || status === 'E';
}

/**
 * Roll back any transaction, run `resetSql`, then release. Destroys the client
 * when either step fails. Never throws.
 */
export async function releaseClean(client: PoolClient, resetSql: string): Promise<void> {
  try {
    if (inTransaction(client)) {
      await client.query('ROLLBACK');
      if (inTransaction(client)) throw new Error('client still in a transaction after ROLLBACK');
    }
    await client.query(resetSql);
  } catch (err) {
    client.release(err instanceof Error ? err : true);
    return;
  }
  client.release();
}
