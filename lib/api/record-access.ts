/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder4 #1/#2: role and owner rules for the /api/v1 data routes, the MCP tools
 * and AI summarize.
 *
 * Those doors checked only `requireApiKeyScope`, which is a no-op for a signed-in
 * session, and filtered by tenant alone. A `sales_rep` (no `view_all`, no
 * `*.delete`) could page through every contact on GET /api/v1/contacts, and
 * delete or reassign any deal through /api/v1/deals/<id>, although
 * /api/tenant/* refuses all of that.
 *
 * The rules here are the ones the tenant routes already apply, reused:
 *  - `requirePerm(actor, '<entity>.view|create|edit|delete')` where the tenant
 *    route has it (detail GET, POST, PATCH, DELETE; the tenant lists have none);
 *  - lists: `ownerScope` (lib/api/owner-scope.ts) OR'd with the role's
 *    record grants, as in GET /api/tenant/<entity>;
 *  - one record: owner, `view_all`, or `hasRecordGrant` at read/write/admin,
 *    as in /api/tenant/<entity>/[id], answering 404 otherwise;
 *  - field rules: `enforceFieldRead` / `enforceFieldWrite` under the actor's role.
 *
 * The actor. A session is its own actor. An API key keeps its scope check
 * (#2215) and is ALSO held to its creator's current role, so it can't out-rank
 * the person who minted it (#5353/#5375). The key's context has role `api`, its
 * scope-derived permissions and never `view_all`, so it can't be used for owner
 * rules directly: an admin's integration key would suddenly see only the admin's
 * own records. The creator's live membership is read instead. A key from an
 * admin or a `view_all` role keeps workspace-wide reads, and a key from a
 * sales rep sees what that rep sees.
 */
import { and, eq, isNull, or, type SQL } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { withTenantContext } from '@/lib/db/rls';
import { can, type AuthContext } from '@/lib/auth/middleware';
import { readInviterAuthority } from '@/lib/auth/invite-role-ceiling';
import { logError } from '@/lib/errors-server';
import { ownerScope } from '@/lib/api/owner-scope';
import { getRecordGrantCondition, hasRecordGrant } from '@/lib/rbac/record-scope';

export type OwnedEntity = 'contacts' | 'leads' | 'deals' | 'tasks' | 'companies';
export type GrantLevel = 'read' | 'write' | 'admin';

type OwnedTable = PgTable & {
  id: AnyPgColumn;
  tenantId: AnyPgColumn;
  assignedTo: AnyPgColumn;
  createdBy: AnyPgColumn;
  deletedAt: AnyPgColumn;
};

/**
 * The context whose role governs permissions, owner scope and field rules.
 * Sessions: the context itself. API keys: the creator's current role in the
 * tenant (fails closed to "no permissions" if it can't be read). Never a
 * super-admin: keys are tenant-scoped by construction (#1918).
 */
export async function resolveRecordActor(ctx: AuthContext): Promise<AuthContext> {
  if (ctx.authMethod !== 'api_key') return ctx;
  let authority: Awaited<ReturnType<typeof readInviterAuthority>> = null;
  try {
    authority = await withTenantContext(ctx.tenantId, ctx.userId, (tx) => readInviterAuthority(tx, ctx.tenantId, ctx.userId));
  } catch (err) {
    await logError({ error: err, context: 'record-access: resolveRecordActor' });
  }
  return {
    ...ctx,
    roleSlug: authority?.roleSlug ?? '',
    permissions: authority?.permissions ?? {},
    isAdmin: authority?.isAdmin === true,
    isSuperAdmin: false,
  };
}

/**
 * The list predicate of GET /api/tenant/<entity>: own rows OR rows the role has
 * a record grant on. `undefined` when the actor holds `view_all`, so `and()`
 * skips it.
 */
export async function ownerListScope(
  actor: AuthContext,
  entity: OwnedEntity,
  table: Pick<OwnedTable, 'id' | 'assignedTo' | 'createdBy'>,
): Promise<SQL | undefined> {
  const own = ownerScope(actor, `${entity}.view_all`, table);
  if (!own) return undefined;
  const grant = await getRecordGrantCondition(actor, entity, table.id);
  return grant ? or(own, grant)! : own;
}

/**
 * The single-record rule of /api/tenant/<entity>/[id]: `view_all`, owner
 * (`assigned_to` or `created_by`), or a record grant at `level` (read for GET,
 * write for PUT, admin for DELETE; `null` where the tenant route takes no grant,
 * as the contacts and leads DELETE). Those routes answer 404 for 'missing' and
 * 'hidden' alike.
 */
export async function ownedRecordVisibility(
  actor: AuthContext,
  entity: OwnedEntity,
  table: OwnedTable,
  id: string,
  level: GrantLevel | null,
): Promise<'ok' | 'missing' | 'hidden'> {
  const [row] = await withTenantContext(actor.tenantId, actor.userId, (tx) => tx
    .select({ assignedTo: table.assignedTo, createdBy: table.createdBy })
    .from(table)
    .where(and(eq(table.id, id), eq(table.tenantId, actor.tenantId), isNull(table.deletedAt)))
    .limit(1));
  if (!row) return 'missing';
  if (can(actor, `${entity}.view_all`)) return 'ok';
  if (row.assignedTo === actor.userId || row.createdBy === actor.userId) return 'ok';
  if (level === null) return 'hidden';
  return (await hasRecordGrant(actor, entity, id, level)) ? 'ok' : 'hidden';
}

/**
 * `ownedRecordVisibility` for handlers that run their own query next and answer
 * its 404: false only for a row the actor may not reach. A `view_all` holder
 * skips the read.
 */
export async function ownedRecordAccessible(
  actor: AuthContext,
  entity: OwnedEntity,
  table: OwnedTable,
  id: string,
  level: GrantLevel | null,
): Promise<boolean> {
  if (can(actor, `${entity}.view_all`)) return true;
  return (await ownedRecordVisibility(actor, entity, table, id, level)) !== 'hidden';
}
