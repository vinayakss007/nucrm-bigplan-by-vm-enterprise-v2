/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Client-supplied optimistic-lock token for the core CRM record PATCH routes
 * (contacts, deals, companies, leads).
 *
 * Before this, those routes compared the UPDATE against the `updated_at` they
 * had just read themselves, so a user saving a form loaded ten minutes ago
 * silently overwrote whatever a colleague saved in between. The client now
 * sends the `updated_at` it loaded as `expectedUpdatedAt` (the body key the
 * other tenant routes already use with `concurrencyGuard`), the route puts it
 * in the UPDATE's WHERE clause, and a stale token gets 409 with the current
 * record so the UI can tell the user and offer a reload.
 *
 * No token keeps the old behaviour (guard on the server's own read), so API
 * clients that never sent one keep working.
 */
import { NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import type { AnyPgTable, PgColumn } from 'drizzle-orm/pg-core';
import { db } from '@/drizzle/db';
import { ConcurrencyError } from '@/lib/concurrency';
import { apiFail } from '@/lib/api/api-envelope';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import type { AuthContext } from '@/lib/auth/middleware';

export const RECORD_CONFLICT_CODE = 'CONCURRENCY_CONFLICT';
export const RECORD_CONFLICT_MESSAGE =
  'This record was changed by someone else. Reload to see the latest version before saving again.';

export type ExpectedUpdatedAt =
  | { ok: true; value: Date | null }
  | { ok: false; response: NextResponse };

/**
 * Read the optimistic-lock token from a raw (pre-validation) request body.
 * `keys` are tried in order; the first non-empty one wins. An unparseable
 * value is a 400, never a silently skipped check.
 */
export function readExpectedUpdatedAt(
  rawBody: unknown,
  keys: readonly string[] = ['expectedUpdatedAt'],
): ExpectedUpdatedAt {
  const record = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const raw = keys.map((k) => record[k]).find((v) => v !== undefined && v !== null && v !== '');
  if (raw === undefined) return { ok: true, value: null };
  const value = typeof raw === 'string' || raw instanceof Date ? new Date(raw) : new Date(NaN);
  if (Number.isNaN(value.getTime())) {
    return {
      ok: false,
      response: NextResponse.json(
        apiFail('INVALID_EXPECTED_UPDATED_AT', 'Invalid expectedUpdatedAt — must be an ISO 8601 timestamp.'),
        { status: 400 },
      ),
    };
  }
  return { ok: true, value };
}

/**
 * Millisecond comparison, matching `updatedAtMs()` in SQL. The pg driver
 * already truncates microseconds when it builds a JS Date.
 */
export function isSameUpdatedAt(expected: Date, current: Date | null | undefined): boolean {
  return !!current && expected.getTime() === new Date(current).getTime();
}

type RecordTable = AnyPgTable & { id: PgColumn; tenantId: PgColumn; deletedAt: PgColumn };

/**
 * Build the 409 for a stale token: the standard error envelope with the
 * current record (projected through the caller's field-read rules, tenant key
 * removed) in `error.details.current`. Answers 404 when the row is gone.
 */
export async function recordConflictResponse(
  ctx: AuthContext,
  entity: string,
  table: RecordTable,
  id: string,
): Promise<NextResponse> {
  const [row] = await db
    .select()
    .from(table as AnyPgTable)
    .where(and(eq(table.id, id), eq(table.tenantId, ctx.tenantId), isNull(table.deletedAt)))
    .limit(1);
  if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
  const [projected] = await enforceFieldRead(ctx, entity, [row as Record<string, unknown>]);
  const { tenantId: _tenantId, ...current } = (projected ?? {}) as Record<string, unknown>;
  return NextResponse.json(
    apiFail(RECORD_CONFLICT_CODE, RECORD_CONFLICT_MESSAGE, { current }),
    { status: 409 },
  );
}

/**
 * Run a guarded write. When the client sent a version, a ConcurrencyError
 * (the guarded UPDATE matched no row because the record moved on) becomes
 * `null` so the caller answers the 409; otherwise it propagates unchanged.
 */
export async function unlessStale<T>(expected: Date | null | undefined, write: () => Promise<T>): Promise<T | null> {
  try {
    return await write();
  } catch (err) {
    if (expected && err instanceof ConcurrencyError) return null;
    throw err;
  }
}
