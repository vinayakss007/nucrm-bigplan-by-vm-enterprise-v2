/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Bulk import/export row limits: defaults are 1,000/5,000, a tenant metadata
 * override wins, unreadable metadata falls back safely, and the 413 guidance
 * names the support address.
 */
import { describe, expect, it } from 'vitest';
import {
  DATA_TRANSFER_SUPPORT_EMAIL,
  DEFAULT_EXPORT_ROW_LIMIT,
  DEFAULT_IMPORT_ROW_LIMIT,
  dataTransferLimitMessage,
  dataTransferRowLimit,
} from '@/lib/import/limits';

function readerReturning(rows: Record<string, unknown>[]) {
  const reader = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    }),
  };
  return reader as unknown as Parameters<typeof dataTransferRowLimit>[0];
}

describe('bulk transfer row limits', () => {
  it('defaults to 1,000 import rows and 5,000 export rows', () => {
    expect(DEFAULT_IMPORT_ROW_LIMIT).toBe(1000);
    expect(DEFAULT_EXPORT_ROW_LIMIT).toBe(5000);
  });

  it('uses per-tenant metadata overrides and falls back when absent', async () => {
    const reader = readerReturning([{
      metadata: { import_row_limit: 2500, export_row_limit: 9000, data_transfer_row_limit: 700 },
    }]);
    await expect(dataTransferRowLimit(reader, 'tenant-1', 'import')).resolves.toBe(2500);
    await expect(dataTransferRowLimit(reader, 'tenant-1', 'export')).resolves.toBe(9000);

    const shared = readerReturning([{ metadata: { data_transfer_row_limit: 1200 } }]);
    await expect(dataTransferRowLimit(shared, 'tenant-1', 'import')).resolves.toBe(1200);
    await expect(dataTransferRowLimit(shared, 'tenant-1', 'export')).resolves.toBe(1200);

    const absent = readerReturning([{ metadata: null }]);
    await expect(dataTransferRowLimit(absent, 'tenant-1', 'import')).resolves.toBe(DEFAULT_IMPORT_ROW_LIMIT);
    await expect(dataTransferRowLimit(absent, 'tenant-1', 'export')).resolves.toBe(DEFAULT_EXPORT_ROW_LIMIT);
  });

  it('keeps the default when metadata is invalid or the read fails', async () => {
    const invalid = readerReturning([{ metadata: { import_row_limit: -5, export_row_limit: 'nope' } }]);
    await expect(dataTransferRowLimit(invalid, 'tenant-1', 'import')).resolves.toBe(DEFAULT_IMPORT_ROW_LIMIT);
    await expect(dataTransferRowLimit(invalid, 'tenant-1', 'export')).resolves.toBe(DEFAULT_EXPORT_ROW_LIMIT);

    const failing = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => { throw new Error('read failed'); },
          }),
        }),
      }),
    } as unknown as Parameters<typeof dataTransferRowLimit>[0];
    await expect(dataTransferRowLimit(failing, 'tenant-1', 'import')).resolves.toBe(DEFAULT_IMPORT_ROW_LIMIT);
  });

  it('points over-limit users at support with the effective row cap', () => {
    expect(DATA_TRANSFER_SUPPORT_EMAIL).toBe('support@nucrm.io');
    const importMsg = dataTransferLimitMessage('import', 1000);
    expect(importMsg).toContain('Import is limited to 1,000 rows');
    expect(importMsg).toContain('support@nucrm.io');
    const exportMsg = dataTransferLimitMessage('export', 5000);
    expect(exportMsg).toContain('Export is limited to 5,000 rows');
    expect(exportMsg).toContain('support@nucrm.io');
  });
});
