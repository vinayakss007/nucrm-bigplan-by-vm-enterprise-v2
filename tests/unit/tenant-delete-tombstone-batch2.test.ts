/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4930 follow-up — three more tenant soft deletes opt into tombstones.
 *
 * 0146's WITH CHECK tombstone arm refuses an UPDATE that sets deleted_at unless
 * the transaction sets app.include_deleted; `withSoftDelete` is that
 * transaction. Each route must use it for the write that tombstones the row.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CASES: Array<{ file: string; update: string }> = [
  { file: 'app/api/tenant/integrations/[id]/route.ts', update: 'tx.update(integrations)' },
  { file: 'app/api/tenant/products/[id]/route.ts', update: 'tx.update(products)' },
  { file: 'app/api/tenant/email-templates/[id]/route.ts', update: 'tx.update(emailTemplates)' },
];

describe('soft deletes run inside the tombstone opt-in', () => {
  for (const { file, update } of CASES) {
    it(file, () => {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      expect(src).toContain("import { withSoftDelete } from '@/lib/db/soft-delete';");
      expect(src).toContain(`withSoftDelete((tx) => ${update}`);
      // The tombstoning write must not also run on the bare client.
      expect(src).not.toMatch(/await db\.update\([^)]*\)\s*\n?\s*\.set\(\{ deletedAt/);
    });
  }
});
