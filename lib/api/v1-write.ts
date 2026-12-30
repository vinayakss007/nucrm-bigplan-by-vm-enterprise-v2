/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Body pipeline for the deprecated /api/v1 CRUD writes (API audit H1).
 *
 * Same order as the tenant routes: field-level write permissions first
 * (`enforceFieldWrite`, #2597: restricted keys are stripped, not 403'd), then
 * Zod. Before either runs, v1-only alias spellings are folded onto the
 * canonical key, so a restriction on `assigned_to` also strips a v1 body that
 * sent `owner_id` instead. Without that step the alias would be a rename
 * bypass of the restriction.
 */
import { NextResponse } from 'next/server';
import type { ZodSchema } from 'zod';
import type { AuthContext } from '@/lib/auth/middleware';
import { enforceFieldWrite } from '@/lib/rbac/enforce';
import { validateBody } from '@/lib/api/validate';

export type V1Entity = 'contacts' | 'deals' | 'leads' | 'tasks';

/**
 * v1 alias → canonical tenant-schema key. `wins` keeps the precedence each v1
 * handler always had when both spellings arrive: contacts read
 * `lead_status || status` (canonical first), leads read
 * `lead_status || status` too, where `status` is the canonical lead key.
 */
export const V1_ALIASES: Record<V1Entity, Record<string, { to: string; wins: 'alias' | 'canonical' }>> = {
  contacts: {
    owner_id: { to: 'assigned_to', wins: 'canonical' },
    source: { to: 'lead_source', wins: 'canonical' },
    status: { to: 'lead_status', wins: 'canonical' },
  },
  deals: {},
  leads: {
    lead_source: { to: 'source', wins: 'alias' },
    lead_status: { to: 'status', wins: 'alias' },
  },
  tasks: {},
};

const isEmpty = (v: unknown) => v === undefined || v === null || v === '';

export function foldV1Aliases(entity: V1Entity, body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  for (const [alias, { to, wins }] of Object.entries(V1_ALIASES[entity])) {
    if (!(alias in out)) continue;
    const value = out[alias];
    delete out[alias];
    if (isEmpty(out[to]) || (wins === 'alias' && !isEmpty(value))) out[to] = value;
  }
  return out;
}

export async function parseV1Write<T>(
  ctx: AuthContext,
  entity: V1Entity,
  rawBody: unknown,
  schema: ZodSchema<T>,
): Promise<{ data: T; stripped: string[] } | NextResponse> {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }
  const folded = foldV1Aliases(entity, rawBody as Record<string, unknown>);
  const { body, stripped } = await enforceFieldWrite(ctx, entity, folded);
  const parsed = validateBody(schema, body);
  if (parsed instanceof NextResponse) return parsed;
  return { data: parsed.data, stripped };
}

/** '' and undefined both mean "no reference" for an optional FK column. */
export function refOrNull(value: string | null | undefined): string | null {
  return value ? value : null;
}
