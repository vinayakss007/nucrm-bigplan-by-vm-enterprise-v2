/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/auth/sso/start?email=user@acme.com[&redirect=/tenant]
 *
 * Look up the OIDC provider that claims the user's email domain, sign a
 * state cookie, and redirect to the IdP authorize URL. The IdP will land
 * the user back on /api/auth/sso/callback after authentication.
 *
 * 404 when no active provider claims the domain — the caller can fall
 * back to password login.
 */
import { NextRequest, NextResponse } from 'next/server';
import { ssoProviders } from '@/drizzle/schema';
import { eq, and, sql, isNull, asc } from 'drizzle-orm';
import { isDomainVerified, verificationEntry } from '@/lib/auth/sso/domain-verification';
import { withSsoDomainLookupContext } from '@/lib/db/sso-lookup-context';
import {
  domainsFor,
  getAuthorizeUrl,
  loadProviderConfig,
  randomToken,
} from '@/lib/auth/sso/oidc';
import { setSsoState, sanitizeRedirectTo } from '@/lib/auth/sso/state';
import { decrypt } from '@/lib/crypto';
import { checkRateLimit } from '@/lib/rate-limit';
import { logError } from '@/lib/errors-server';

export async function GET(request: NextRequest) {
  const limited = await checkRateLimit(request, { action: 'sso-start', max: 20, windowMinutes: 1 });
  if (limited) return limited;

  const url = new URL(request.url);
  const email = (url.searchParams.get('email') || '').trim().toLowerCase();
  // #1213 (CWE-601): sanitize at capture time — reject protocol-relative
  // redirect targets so they never enter the signed state.
  const redirectTo = sanitizeRedirectTo(url.searchParams.get('redirect'), '/tenant');

  if (!email || !email.includes('@')) {
    return NextResponse.json({ error: 'email is required' }, { status: 400 });
  }
  const domain = email.split('@')[1]?.toLowerCase();
  if (!domain) {
    return NextResponse.json({ error: 'email is malformed' }, { status: 400 });
  }

  // Pull every active OIDC provider whose config.email_domains contains the
  // domain. The `?` JSONB operator checks for an array element when the
  // value at that path is a JSON array.
  //
  // 0140's domain arm is what makes this read possible: nothing is authenticated
  // here, and `sso_providers.tenant_isolation` alone matches zero rows with
  // `app.current_tenant` at '' — so without it every caller took the 404 below.
  const candidates = await withSsoDomainLookupContext(domain, (tx) => tx
    .select({
      id: ssoProviders.id,
      tenantId: ssoProviders.tenantId,
      config: ssoProviders.config,
    })
    .from(ssoProviders)
    .where(
      and(
        eq(ssoProviders.providerType, 'oidc'),
        eq(ssoProviders.isActive, true),
        isNull(ssoProviders.deletedAt),
        sql`${ssoProviders.config}->'email_domains' ? ${domain}`,
      ),
    )
    .orderBy(asc(ssoProviders.createdAt), asc(ssoProviders.id))
    .limit(50));

  // finder3 #1: any workspace may list any domain, so email routing goes only to a
  // provider that proved the domain over DNS. Earliest verification wins if two
  // ever do, so the choice is deterministic rather than whatever row came first.
  const row = pickVerifiedProvider(candidates, domain);
  if (!row) {
    return NextResponse.json(
      { error: `No SSO provider is configured for ${domain}` },
      { status: 404 },
    );
  }

  let cfg;
  try {
    cfg = loadProviderConfig(row.config, decrypt);
  } catch (err) {
    void logError({ error: err, context: 'auth/sso/start decrypt provider config', requestUrl: request.url, requestMethod: request.method });
    // Never expose the internal error — it may contain cipher details or the encrypted blob.
    return NextResponse.json({ error: 'SSO provider configuration error. Contact your administrator.' }, { status: 500 });
  }
  // Defence in depth: domain match should already be true via the SQL filter,
  // but reject if the JSON shape was tampered with at write time.
  if (!domainsFor(cfg).includes(domain)) {
    return NextResponse.json({ error: 'Provider config rejected the domain' }, { status: 400 });
  }
  if (!cfg.issuer || !cfg.client_id || !cfg.client_secret) {
    return NextResponse.json(
      { error: 'Provider is misconfigured (missing issuer / client credentials)' },
      { status: 500 },
    );
  }

  const state = randomToken(24);
  const nonce = randomToken(24);
  const redirectUri = absoluteCallbackUrl(request);

  await setSsoState({
    providerId: row.id,
    tenantId: row.tenantId,
    state,
    nonce,
    redirectTo,
  });

  let authorizeUrl: string;
  try {
    authorizeUrl = await getAuthorizeUrl({
      provider: cfg,
      redirectUri,
      state,
      nonce,
      loginHint: email,
    });
  } catch (err) {
    void logError({ error: err, context: 'auth/sso/start discovery/authorize', requestUrl: request.url, requestMethod: request.method });
    // Never expose the identity provider's error details to the client.
    return NextResponse.json({ error: 'SSO login could not be initiated. Please try again or contact support.' }, { status: 502 });
  }

  return NextResponse.redirect(authorizeUrl, 302);
}

export function pickVerifiedProvider<T extends { config: unknown }>(rows: T[], domain: string): T | undefined {
  const verified = rows.filter((r) => isDomainVerified(r.config, domain));
  const at = (r: T) => verificationEntry(r.config, domain)?.verified_at ?? '';
  return verified.sort((a, b) => at(a).localeCompare(at(b)))[0];
}

function absoluteCallbackUrl(request: NextRequest): string {
  const base = process.env['NEXT_PUBLIC_APP_URL'] || `${request.nextUrl.protocol}//${request.nextUrl.host}`;
  return `${base.replace(/\/$/, '')}/api/auth/sso/callback`;
}
