/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx, can } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { companies, contacts } from '@/drizzle/schema';
import { eq, and, isNull, sql, asc } from 'drizzle-orm';
import CompaniesDataTable from '@/components/tenant/companies-data-table';
import { withTenantScope } from '@/lib/api/with-api-route';

export default async function CompaniesPage() {
  return withTenantScope(async () => {
  const ctx = await requireTenantCtx();
  const permissions = {
    canCreate: can(ctx, 'companies.create'),
    canEdit:   can(ctx, 'companies.edit'),
    canDelete: can(ctx, 'companies.delete'),
  };

  const companiesList = await db
    .select({
      id: companies.id,
      tenantId: companies.tenantId,
      name: companies.name,
      domain: companies.domain,
      industry: companies.industry,
      companySize: companies.companySize,
      annualRevenue: companies.annualRevenue,
      website: companies.website,
      logoUrl: companies.logoUrl,
      phone: companies.phone,
      address: companies.address,
      city: companies.city,
      state: companies.state,
      country: companies.country,
      notes: companies.notes,
      createdAt: companies.createdAt,
      updatedAt: companies.updatedAt,
      contact_count: sql<number>`(SELECT count(*)::int FROM ${contacts} WHERE ${contacts.companyId} = ${companies.id})`,
    })
    .from(companies)
    .where(and(eq(companies.tenantId, ctx.tenantId), isNull(companies.deletedAt)))
    .orderBy(asc(companies.name))
    // One page, matching the table's default pageSize. It used to fetch 50
    // while the pager assumed 20, so all 50 rows rendered under a "3 pages" pager.
    .limit(20);

  const [totalRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(companies)
    .where(and(eq(companies.tenantId, ctx.tenantId), isNull(companies.deletedAt)));

  return (
    <CompaniesDataTable
      initialCompanies={companiesList}
      initialTotal={totalRow?.count ?? companiesList.length}
      permissions={permissions}
      tenantId={ctx.tenantId}
      userId={ctx.userId}
    />
  );

  });
}
