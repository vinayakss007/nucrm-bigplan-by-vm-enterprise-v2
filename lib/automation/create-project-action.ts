/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Rule action `create_project` (runtime audit G7): "deal won / quote accepted ->
 * start the delivery project" without a click. Runs on the engine's transaction
 * (`dbOrTx`), so it shares the rule's tenant pin and its rollback.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { deals, projects } from '@/drizzle/schema';
import { interpolate } from './workflow-values';

export async function runCreateProjectAction(
  dbOrTx: NodePgDatabase,
  opts: {
    tenantId: string;
    userId?: string | null;
    dealId: string | undefined;
    config: { title?: string; assigned_to?: string };
    data: Record<string, unknown>;
  },
  actionFailures: string[],
): Promise<void> {
  const { tenantId, dealId, config, data } = opts;
  if (!dealId) { actionFailures.push('create_project: the trigger carries no deal'); return; }
  const [deal] = await dbOrTx.select({ title: deals.title, contactId: deals.contactId, companyId: deals.companyId, assignedTo: deals.assignedTo })
    .from(deals)
    .where(and(eq(deals.id, dealId), eq(deals.tenantId, tenantId), isNull(deals.deletedAt)))
    .limit(1);
  if (!deal) { actionFailures.push('create_project: deal not found'); return; }
  const { ModuleRegistry } = await import('@/lib/modules/registry');
  const gate = await ModuleRegistry.checkPlanGate(tenantId, 'project-management');
  if (!gate.ok) { actionFailures.push(`create_project: ${gate.error ?? 'Projects module is not active'}`); return; }
  // One project per deal: a re-fired trigger (stage moved away and back) must not duplicate it.
  const [existing] = await dbOrTx.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.tenantId, tenantId), eq(projects.dealId, dealId), isNull(projects.deletedAt)))
    .limit(1);
  if (existing) return;
  const name = interpolate(config.title || '', { ...data, deal_title: deal.title }).trim() || deal.title;
  await dbOrTx.insert(projects).values({
    tenantId,
    name: name.slice(0, 200),
    status: 'active',
    ownerId: config.assigned_to || deal.assignedTo || opts.userId || null,
    dealId,
    contactId: deal.contactId ?? null,
    companyId: deal.companyId ?? null,
    createdBy: opts.userId || null,
    updatedBy: opts.userId || null,
  });
}
