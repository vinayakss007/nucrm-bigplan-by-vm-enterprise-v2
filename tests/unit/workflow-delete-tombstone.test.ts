/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4930 follow-up — the workflow soft delete opts into tombstones.
 *
 * 0146's WITH CHECK tombstone arm refuses an UPDATE that sets deleted_at unless
 * the transaction sets app.include_deleted. `withSoftDelete` is that
 * transaction; the route must also report a miss as 404 instead of "deleted".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = 'app/api/tenant/workflows/[id]/route.ts';

describe('workflow DELETE', () => {
  const src = readFileSync(join(process.cwd(), FILE), 'utf8');

  it('soft-deletes inside withSoftDelete and returns the written row', () => {
    expect(src).toContain('withSoftDelete((tx) => tx.update(workflows)');
    expect(src).toContain('.returning({ id: workflows.id })');
    expect(src).toContain('eq(workflows.tenantId, ctx.tenantId)');
  });

  it('answers a miss as a canonical 404 instead of claiming a delete', () => {
    expect(src).toContain("apiFail('NOT_FOUND', 'Workflow not found')");
    expect(src).toContain('{ status: 404 }');
  });
});
