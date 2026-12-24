/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { apiKeysRegistry } from '@/drizzle/schema';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { apiFail } from '@/lib/api/api-envelope';
import { encrypt } from '@/lib/crypto';
import { getEncryptionKey } from '@/lib/ai/secrets';

/**
 * The API Keys tab's registry endpoints (#4992).
 *
 * `encrypted_key` is never selected or returned by any verb: RLS lets any
 * authenticated role read this table (0054_rls_phase0 grants read_all), so the
 * column only stays secret if no endpoint hands it back. The plaintext secret
 * is accepted once on create/rotate, encrypted, and thereafter only its
 * fingerprint (`key_prefix`) is readable.
 */
const publicKeyColumns = {
  id: apiKeysRegistry.id,
  service: apiKeysRegistry.service,
  key_name: apiKeysRegistry.keyName,
  key_prefix: apiKeysRegistry.keyPrefix,
  is_primary: apiKeysRegistry.isPrimary,
  is_active: apiKeysRegistry.isActive,
  monthly_budget_cents: apiKeysRegistry.monthlyBudgetCents,
  current_month_cents: apiKeysRegistry.currentMonthCents,
  last_used_at: apiKeysRegistry.lastUsedAt,
  expires_at: apiKeysRegistry.expiresAt,
} as const;

/** A non-reversible fingerprint safe to render: four leading + four trailing chars. */
export function keyPrefix(secret: string): string {
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const rows = await db
      .select(publicKeyColumns)
      .from(apiKeysRegistry)
      .where(isNull(apiKeysRegistry.deletedAt))
      .orderBy(asc(apiKeysRegistry.service), desc(apiKeysRegistry.isPrimary));

    return NextResponse.json({ keys: rows });
  } catch (err: unknown) { return apiError(err); }
});

const createKeySchema = z.object({
  service: z.string().trim().min(1).max(100),
  key_name: z.string().trim().min(1).max(100),
  secret: z.string().min(8).max(500),
  monthly_budget_cents: z.number().int().min(-1).optional(),
  is_primary: z.boolean().optional(),
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const validated = validateBody(createKeySchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const row = await db.transaction(async (tx) => {
      // One primary per service: that is the row recordUsage() adds spend to.
      if (v.is_primary) {
        await tx.update(apiKeysRegistry)
          .set({ isPrimary: false, updatedAt: new Date() })
          .where(and(eq(apiKeysRegistry.service, v.service), eq(apiKeysRegistry.isPrimary, true)));
      }
      const [created] = await tx.insert(apiKeysRegistry).values({
        service: v.service,
        keyName: v.key_name,
        encryptedKey: encrypt(v.secret, getEncryptionKey()),
        keyPrefix: keyPrefix(v.secret),
        isActive: true,
        isPrimary: v.is_primary ?? false,
        monthlyBudgetCents: v.monthly_budget_cents ?? -1,
        createdBy: ctx.userId,
      }).returning(publicKeyColumns);
      return created;
    });

    return NextResponse.json({ key: row }, { status: 201 });
  } catch (err: unknown) { return apiError(err); }
});

const updateKeySchema = z.object({
  id: z.string().guid(),
  /** A new provider secret; the old ciphertext is replaced, never merged. */
  secret: z.string().min(8).max(500).optional(),
  is_active: z.boolean().optional(),
  monthly_budget_cents: z.number().int().min(-1).optional(),
}).refine((v) => v.secret !== undefined || v.is_active !== undefined || v.monthly_budget_cents !== undefined, {
  message: 'nothing to update',
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const validated = validateBody(updateKeySchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const { id, secret, is_active, monthly_budget_cents } = validated.data;

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (secret !== undefined) {
      patch['encryptedKey'] = encrypt(secret, getEncryptionKey());
      patch['keyPrefix'] = keyPrefix(secret);
    }
    if (is_active !== undefined) patch['isActive'] = is_active;
    if (monthly_budget_cents !== undefined) patch['monthlyBudgetCents'] = monthly_budget_cents;

    const [row] = await db.update(apiKeysRegistry)
      .set(patch)
      .where(and(eq(apiKeysRegistry.id, id), isNull(apiKeysRegistry.deletedAt)))
      .returning(publicKeyColumns);

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'API key not found'), { status: 404 });
    return NextResponse.json({ key: row });
  } catch (err: unknown) { return apiError(err); }
});
