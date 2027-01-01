/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Cross-tenant side of SSO domain ownership (finder3 #1): one verified owner per
 * domain. The other tenants' rows are visible only through migration 0140's
 * domain arm (active OIDC providers that list the domain), so the check runs with
 * `app.sso_lookup_domain` set next to this tenant's own context, under a
 * transaction advisory lock on the domain so two tenants verifying at once
 * cannot both win.
 */
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { ssoProviders } from '@/drizzle/schema';
import { withTenantContext, type RlsTransaction } from '@/lib/db/rls';
import { setSsoDomainLookupContext } from '@/lib/db/sso-lookup-context';
import {
  checkDomainTxt,
  defaultTxtResolver,
  isDomainVerified,
  txtHostFor,
  txtValueFor,
  verificationEntry,
  type DomainVerificationMap,
  type TxtResolver,
} from './domain-verification';

async function lockDomain(tx: RlsTransaction, domain: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'sso-domain:' + domain}, 0))`);
}

/** Active providers of OTHER tenants that hold a DNS-verified claim on `domain`. */
async function otherVerifiedOwners(tx: RlsTransaction, tenantId: string, domain: string): Promise<string[]> {
  await setSsoDomainLookupContext(tx, domain);
  const rows = await tx
    .select({ id: ssoProviders.id, config: ssoProviders.config })
    .from(ssoProviders)
    .where(and(
      ne(ssoProviders.tenantId, tenantId),
      eq(ssoProviders.isActive, true),
      isNull(ssoProviders.deletedAt),
      sql`${ssoProviders.config}->'email_domains' ? ${domain}`,
    ));
  return rows.filter((r) => isDomainVerified(r.config, domain)).map((r) => r.id);
}

/**
 * Domains (of `domains`) that another tenant already owns. Used before a
 * provider with verified domains is (re)activated.
 */
export async function findDomainConflicts(
  tenantId: string,
  userId: string,
  domains: string[],
): Promise<string[]> {
  const taken: string[] = [];
  for (const domain of domains) {
    const owners = await withTenantContext(tenantId, userId, async (tx) => {
      await lockDomain(tx, domain);
      return otherVerifiedOwners(tx, tenantId, domain);
    });
    if (owners.length > 0) taken.push(domain);
  }
  return taken;
}

export type VerifyDomainResult =
  | { status: 'verified'; domain: string; verified_at: string }
  | { status: 'not_found' }
  | { status: 'not_claimed' }
  | { status: 'dns_mismatch'; txt_host: string; txt_value: string }
  | { status: 'taken' };

/**
 * Check the TXT record for one claimed domain of one provider and, if it matches
 * and no other tenant owns the domain, mark it verified.
 */
export async function verifyProviderDomain(args: {
  tenantId: string;
  userId: string;
  providerId: string;
  domain: string;
  resolver?: TxtResolver;
}): Promise<VerifyDomainResult> {
  const domain = args.domain.toLowerCase().trim();

  const [row] = await withTenantContext(args.tenantId, args.userId, (tx) => tx
    .select({ config: ssoProviders.config })
    .from(ssoProviders)
    .where(and(
      eq(ssoProviders.id, args.providerId),
      eq(ssoProviders.tenantId, args.tenantId),
      isNull(ssoProviders.deletedAt),
    ))
    .limit(1));
  if (!row) return { status: 'not_found' };

  const entry = verificationEntry(row.config, domain);
  const claimed = ((row.config as { email_domains?: unknown })?.email_domains);
  if (!entry || !Array.isArray(claimed) || !claimed.includes(domain)) return { status: 'not_claimed' };
  if (entry.verified_at) return { status: 'verified', domain, verified_at: entry.verified_at };

  // DNS outside any transaction: a slow resolver must not hold a pooled connection.
  const ok = await checkDomainTxt(domain, entry.token, args.resolver ?? defaultTxtResolver);
  if (!ok) return { status: 'dns_mismatch', txt_host: txtHostFor(domain), txt_value: txtValueFor(entry.token) };

  return withTenantContext(args.tenantId, args.userId, async (tx): Promise<VerifyDomainResult> => {
    await lockDomain(tx, domain);
    if ((await otherVerifiedOwners(tx, args.tenantId, domain)).length > 0) return { status: 'taken' };

    const [current] = await tx
      .select({ config: ssoProviders.config })
      .from(ssoProviders)
      .where(and(
        eq(ssoProviders.id, args.providerId),
        eq(ssoProviders.tenantId, args.tenantId),
        isNull(ssoProviders.deletedAt),
      ))
      .for('update')
      .limit(1);
    if (!current) return { status: 'not_found' };
    // The token proven over DNS must still be the one on the row.
    const now = verificationEntry(current.config, domain);
    if (!now || now.token !== entry.token) return { status: 'not_claimed' };

    const verifiedAt = new Date().toISOString();
    const cfg = (current.config ?? {}) as Record<string, unknown>;
    const map = { ...((cfg['domain_verification'] ?? {}) as DomainVerificationMap) };
    map[domain] = { token: now.token, verified_at: verifiedAt };
    const updated = await tx
      .update(ssoProviders)
      .set({ config: { ...cfg, domain_verification: map }, updatedAt: new Date() })
      .where(and(eq(ssoProviders.id, args.providerId), eq(ssoProviders.tenantId, args.tenantId)))
      .returning({ id: ssoProviders.id });
    if (updated.length === 0) return { status: 'not_found' };
    return { status: 'verified', domain, verified_at: verifiedAt };
  });
}
