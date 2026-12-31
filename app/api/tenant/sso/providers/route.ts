/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET    /api/tenant/sso/providers       — list providers for the workspace
 * POST   /api/tenant/sso/providers       — create a new provider (admin only)
 *
 * Stores client_secret encrypted via lib/crypto.encrypt(); the plaintext
 * never returns from the API. The list endpoint exposes a masked
 * client_secret_present boolean so the UI can show "Update secret" vs
 * "Set secret".
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { ssoProviders } from '@/drizzle/schema';
import { eq, and, isNull, desc } from 'drizzle-orm';
import { encrypt } from '@/lib/crypto';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { ssoProviderBodySchema } from '@/lib/api/schemas/rest-3';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import {
  reconcileDomainVerification,
  verificationInstructions,
  verificationEntry,
} from '@/lib/auth/sso/domain-verification';

interface OidcProviderInput {
  name: string;
  issuer: string;
  client_id: string;
  client_secret?: string;
  email_domains: string[];
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri?: string;
  is_active?: boolean;
}

export const GET = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isAdmin) {
    return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
  }

  const rows = await db
    .select({
      id: ssoProviders.id,
      providerType: ssoProviders.providerType,
      name: ssoProviders.name,
      config: ssoProviders.config,
      isActive: ssoProviders.isActive,
      createdAt: ssoProviders.createdAt,
      updatedAt: ssoProviders.updatedAt,
    })
    .from(ssoProviders)
    .where(and(eq(ssoProviders.tenantId, ctx.tenantId), isNull(ssoProviders.deletedAt)))
    .orderBy(desc(ssoProviders.createdAt));

  const data = rows.map((r) => maskProvider(r));
  return NextResponse.json({ data });
});

export const POST = withApiRoute(async (request: NextRequest) => {
  const limited = await rateLimitMutating(request, 'ssoProviders', 'post');
  if (limited) return limited;

  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isAdmin) {
    return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
  }

  let body: OidcProviderInput | null;
  try { body = await readJsonBody(request) as OidcProviderInput; } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
  if (body !== null) {
    // Types first; validateInput below keeps the required-field messages.
    const parsed = validateBody(ssoProviderBodySchema, body);
    if (parsed instanceof NextResponse) return parsed;
    body = parsed.data as OidcProviderInput;
  }
  const validationError = validateInput(body, { secretRequired: true });
  if (validationError) return validationError;
  const v = body!;

  const config = buildEncryptedConfig(v);
  if (config instanceof NextResponse) return config;

  const [created] = await db
    .insert(ssoProviders)
    .values({
      tenantId: ctx.tenantId,
      providerType: 'oidc',
      name: v.name.trim(),
      config,
      isActive: v.is_active ?? false,
    })
    .returning({
      id: ssoProviders.id,
      providerType: ssoProviders.providerType,
      name: ssoProviders.name,
      config: ssoProviders.config,
      isActive: ssoProviders.isActive,
      createdAt: ssoProviders.createdAt,
      updatedAt: ssoProviders.updatedAt,
    });

  if (!created) {
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Failed to create provider'), { status: 500 });
  }
  return NextResponse.json({ data: maskProvider(created) }, { status: 201 });
});

// ── helpers (also used by the [id] route via direct import) ────────────────

export function validateInput(
  body: OidcProviderInput | null,
  opts: { secretRequired: boolean },
): NextResponse | null {
  if (!body) return NextResponse.json(apiFail('BAD_REQUEST', 'JSON body required'), { status: 400 });
  if (!body.name || typeof body.name !== 'string') {
    return NextResponse.json(apiFail('BAD_REQUEST', 'name is required'), { status: 400 });
  }
  if (!body.issuer || !/^https?:\/\//.test(body.issuer)) {
    return NextResponse.json(
      { error: 'issuer must be a fully-qualified https URL' },
      { status: 400 },
    );
  }
  if (!body.client_id || typeof body.client_id !== 'string') {
    return NextResponse.json(apiFail('BAD_REQUEST', 'client_id is required'), { status: 400 });
  }
  if (opts.secretRequired && !body.client_secret) {
    return NextResponse.json(apiFail('BAD_REQUEST', 'client_secret is required'), { status: 400 });
  }
  if (
    !Array.isArray(body.email_domains) ||
    body.email_domains.length === 0 ||
    body.email_domains.some((d) => typeof d !== 'string' || !d.includes('.'))
  ) {
    return NextResponse.json(
      { error: 'email_domains must be a non-empty array of domain strings' },
      { status: 400 },
    );
  }
  return null;
}

export function buildEncryptedConfig(
  v: OidcProviderInput,
  existingEncryptedSecret?: string,
  previousConfig?: unknown,
): Record<string, unknown> | NextResponse {
  const key = process.env['ENCRYPTION_KEY'];
  if (!key) {
    return NextResponse.json(
      { error: 'ENCRYPTION_KEY is not configured; cannot store SSO client_secret' },
      { status: 503 },
    );
  }
  const encryptedSecret = v.client_secret
    ? encrypt(v.client_secret, key)
    : existingEncryptedSecret;

  if (!encryptedSecret) {
    return NextResponse.json(apiFail('BAD_REQUEST', 'client_secret is missing'), { status: 400 });
  }

  const emailDomains = v.email_domains.map((d) => d.toLowerCase().trim());
  return {
    issuer: v.issuer.trim(),
    client_id: v.client_id.trim(),
    client_secret_enc: encryptedSecret,
    email_domains: emailDomains,
    // finder3 #1: server-owned. Never read from the body; kept for domains that
    // stay claimed, a fresh unverified token for each new one.
    domain_verification: reconcileDomainVerification(emailDomains, previousConfig),
    ...(v.authorization_endpoint ? { authorization_endpoint: v.authorization_endpoint.trim() } : {}),
    ...(v.token_endpoint ? { token_endpoint: v.token_endpoint.trim() } : {}),
    ...(v.jwks_uri ? { jwks_uri: v.jwks_uri.trim() } : {}),
  };
}

/** A provider saved before finder3 #1 has no token yet: re-save it to get one. */
interface DomainVerificationView {
  domain: string;
  verified: boolean;
  verified_at: string | null;
  txt_host: string | null;
  txt_value: string | null;
}

/** Hide the encrypted secret from API responses; surface a presence flag. */
export function maskProvider(row: {
  id: string;
  providerType: string;
  name: string;
  config: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date | null;
}) {
  const cfg = (row.config ?? {}) as Record<string, unknown>;
  const { client_secret_enc, ...publicCfg } = cfg as { client_secret_enc?: string };
  const domains = Array.isArray(cfg['email_domains']) ? (cfg['email_domains'] as string[]) : [];
  return {
    id: row.id,
    provider_type: row.providerType,
    name: row.name,
    is_active: row.isActive,
    config: publicCfg,
    client_secret_present: !!client_secret_enc,
    // The TXT record each claimed domain needs before SSO can route to it.
    domain_verification: domains.map((d): DomainVerificationView => {
      const entry = verificationEntry(cfg, d);
      return entry
        ? verificationInstructions(d, entry)
        : { domain: d, verified: false, verified_at: null, txt_host: null, txt_value: null };
    }),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}
