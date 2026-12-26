/** Remove tenantId from API response payloads (defense-in-depth; tenantId is not needed by tenant UI). */
export function stripTenantId<T extends Record<string, unknown> | null | undefined>(row: T): Omit<NonNullable<T>, 'tenantId'> | null {
  if (!row || typeof row !== 'object') return null;
  const { tenantId: _tenantId, ...rest } = row as Record<string, unknown>;
  return rest as Omit<NonNullable<T>, 'tenantId'>;
}

export function stripTenantIdMany<T extends Record<string, unknown>>(rows: T[] | null | undefined): Omit<T, 'tenantId'>[] {
  return (rows ?? []).map((r) => stripTenantId(r) as Omit<T, 'tenantId'>);
}
