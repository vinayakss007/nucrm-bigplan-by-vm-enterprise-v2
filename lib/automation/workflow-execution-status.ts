/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { db } from '@/drizzle/db';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { workflowExecutions } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';

/** Persist a workflow run's terminal state (status, context, failure message). */
export async function updateExecution(
  dbOrTx: NodePgDatabase | typeof db,
  executionId: string,
  status: string,
  outputData: Record<string, unknown> | null,
  errorMessage?: string
): Promise<void> {
  await dbOrTx
    .update(workflowExecutions)
    .set({
      status,
      outputData: outputData || undefined,
      errorMessage: errorMessage || null,
      completedAt: new Date(),
    })
    .where(eq(workflowExecutions.id, executionId));
}
