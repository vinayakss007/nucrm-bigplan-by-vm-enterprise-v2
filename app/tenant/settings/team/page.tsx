/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { tenantMembers, users, roles as rolesTable, invitations } from '@/drizzle/schema';
import { eq, and, or, asc, desc, isNull, gt } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import TeamSettingsClient from '@/components/tenant/settings/team-client';
import { withTenantScope } from '@/lib/api/with-api-route';
import { runParallelReads } from '@/lib/db/request-connection';

export default async function TeamPage() {
  return withTenantScope(async () => {
  let ctx;
  try {
    ctx = await requireTenantCtx();
  } catch {
    redirect('/auth/login');
  }
  if (!ctx) redirect('/auth/login');
  if (!ctx.isAdmin) redirect('/tenant/dashboard');

  const [rawMembers, rawInvitations, roles] = await runParallelReads([
    () => db.select({
      id: tenantMembers.id,
      user_id: tenantMembers.userId,
      role_slug: tenantMembers.roleSlug,
      status: tenantMembers.status,
      joined_at: tenantMembers.joinedAt,
      full_name: users.fullName,
      email: users.email,
      avatar_url: users.avatarUrl,
      role_name: rolesTable.name,
    })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .leftJoin(rolesTable, eq(rolesTable.id, tenantMembers.roleId))
    .where(
      and(
        eq(tenantMembers.tenantId, ctx.tenantId),
        eq(tenantMembers.status, 'active')
      )
    )
    .orderBy(asc(tenantMembers.joinedAt)),

    () => db.select({
      id: invitations.id,
      email: invitations.email,
      role_slug: invitations.roleSlug,
      expires_at: invitations.expiresAt,
      created_at: invitations.createdAt,
    })
    .from(invitations)
    .where(
      and(
        eq(invitations.tenantId, ctx.tenantId),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, new Date())
      )
    )
    .orderBy(desc(invitations.createdAt)),

    () => db.select({
      id: rolesTable.id,
      name: rolesTable.name,
      slug: rolesTable.slug,
      description: rolesTable.description,
    })
    .from(rolesTable)
    .where(and(
      isNull(rolesTable.deletedAt),
      or(isNull(rolesTable.tenantId), eq(rolesTable.tenantId, ctx.tenantId)),
    ))
    .orderBy(asc(rolesTable.name)),
  ]);

  const members = rawMembers.map(m => ({
    ...m,
    full_name: m.full_name ?? undefined,
    avatar_url: m.avatar_url ?? undefined,
    role_name: m.role_name ?? undefined,
    joined_at: m.joined_at?.toISOString() ?? undefined,
  }));

  const activeInvitations = rawInvitations.map(inv => ({
    id: inv.id,
    email: inv.email,
    role_slug: inv.role_slug,
    expires_at: inv.expires_at.toISOString(),
  }));

  return (
    <TeamSettingsClient
      members={members ?? []}
      invitations={activeInvitations ?? []}
      roles={roles ?? []}
      _tenantId={ctx.tenantId}
      currentUserId={ctx.userId}
    />
  );

  });
}
