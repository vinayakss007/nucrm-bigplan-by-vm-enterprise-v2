/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Field-permission checks for report inputs (finder2 #3).
 *
 * `enforceFieldRead` strips restricted keys from rows a report returns. A
 * report also *uses* fields: a filter, a group-by or a summed metric on a field
 * the role cannot read answers questions about it ("amount gt 50000" as a
 * yes/no oracle), so those are refused with 400 instead of run.
 *
 * The check runs a probe row through `enforceFieldRead` itself, so it follows
 * exactly the rules the response projection follows: default-open fields,
 * `none` hides, and the aliases in lib/rbac/enforce.ts (deals `value` is
 * `amount`, `stage` is `stage_id`, ...).
 */
import type { AuthContext } from '@/lib/auth/middleware';
import { enforceFieldRead } from '@/lib/rbac/enforce';

/** A report input names a field the caller's role may not read. Answered 400. */
export class RestrictedReportFieldError extends Error {
  constructor(public readonly entity: string, public readonly fields: string[]) {
    super(`You do not have read access to ${fields.map((f) => `'${f}'`).join(', ')} on ${entity}, so it cannot be used in a report`);
    this.name = 'RestrictedReportFieldError';
  }
}

/** The names in `fields` the caller may not read on `entity`. */
export async function unreadableFields(ctx: AuthContext, entity: string, fields: readonly string[]): Promise<string[]> {
  const names = [...new Set(fields.filter(Boolean))];
  if (names.length === 0) return [];
  const probe: Record<string, unknown> = Object.fromEntries(names.map((n) => [n, null]));
  const [visible] = await enforceFieldRead(ctx, entity, [probe]);
  return names.filter((n) => !visible || !(n in visible));
}

/** Throw `RestrictedReportFieldError` if any of `fields` is unreadable. */
export async function assertReadableFields(ctx: AuthContext, entity: string, fields: readonly string[]): Promise<void> {
  const blocked = await unreadableFields(ctx, entity, fields);
  if (blocked.length > 0) throw new RestrictedReportFieldError(entity, blocked);
}
