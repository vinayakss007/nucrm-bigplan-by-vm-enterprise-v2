/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * What a workspace user may see of a signing request.
 *
 * Each internal signer carries a `tokenHash`: the SHA-256 digest of the token
 * that is the only credential for POST /api/public/sign/[token] (the raw token
 * is never stored, migration 0168). The raw token used to be stored, and
 * returning it to anyone with `contracts.view`
 * (the default viewer and sales_rep roles) let them sign or decline as the
 * customer. Workspace responses therefore carry a per-signer status instead, and
 * the sender (or an admin) can have the link re-mailed to the signer through
 * POST /api/tenant/esignature/[id]/resend. The link itself is never shown.
 *
 * Pure: no database, no session. Kept out of lib/esignature.ts so the tests that
 * mock that module do not have to know about it.
 */

export type SignerStatus = 'pending' | 'signed' | 'declined';

export interface PublicSigner {
  email: string;
  name: string;
  order?: number;
  role?: string;
  status: SignerStatus;
  signedAt: string | null;
  declinedAt: string | null;
}

/** Metadata key that records which user sent the request (set server-side only). */
export const SENT_BY_KEY = 'sent_by';

/** Request statuses after which no signer can act, so nothing can be resent. */
export const TERMINAL_SIGNING_STATUSES: ReadonlySet<string> = new Set(['signed', 'declined', 'expired']);

type RawSigner = {
  email?: unknown; name?: unknown; order?: unknown; role?: unknown;
  signedAt?: unknown; declinedAt?: unknown;
};

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Map stored signers to the public shape. Drops `tokenHash`, a legacy `token`, and any other key. */
export function redactSigners(signers: unknown): PublicSigner[] {
  if (!Array.isArray(signers)) return [];
  return signers.map((raw: RawSigner) => {
    const signedAt = str(raw?.signedAt);
    const declinedAt = str(raw?.declinedAt);
    const out: PublicSigner = {
      email: typeof raw?.email === 'string' ? raw.email : '',
      name: typeof raw?.name === 'string' ? raw.name : '',
      status: signedAt ? 'signed' : declinedAt ? 'declined' : 'pending',
      signedAt,
      declinedAt,
    };
    if (typeof raw?.order === 'number') out.order = raw.order;
    if (typeof raw?.role === 'string') out.role = raw.role;
    return out;
  });
}

/** Return a copy of a signing request row with tokens removed from `signers`. */
export function redactSigningRequest<T extends { signers?: unknown }>(row: T): Omit<T, 'signers'> & { signers: PublicSigner[] } {
  return { ...row, signers: redactSigners(row.signers) };
}

export interface ResendActor {
  userId: string;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  permissions?: Record<string, boolean>;
}

/**
 * Whether `actor` may have the signing links of this request re-mailed: the
 * request is internal and not finished, the actor holds `contracts.sign`, and
 * the actor sent it or is an admin. Requests created before `sent_by` was
 * recorded are admin-only.
 */
export function canResendSigning(
  actor: ResendActor,
  row: { provider?: unknown; status?: unknown; metadata?: unknown },
): boolean {
  if (row.provider !== 'internal') return false;
  if (typeof row.status === 'string' && TERMINAL_SIGNING_STATUSES.has(row.status)) return false;
  const admin = Boolean(actor.isAdmin || actor.isSuperAdmin);
  const perms = actor.permissions ?? {};
  if (!admin && perms['all'] !== true && perms['contracts.sign'] !== true) return false;
  if (admin) return true;
  const meta = (row.metadata && typeof row.metadata === 'object') ? row.metadata as Record<string, unknown> : {};
  return typeof meta[SENT_BY_KEY] === 'string' && meta[SENT_BY_KEY] === actor.userId;
}

/** The public signing URL for a token. Server-side only: it goes into the signer's email. */
export function signerLinkUrl(token: string): string {
  const appUrl = process.env['NEXT_PUBLIC_APP_URL']?.replace(/\/$/, '') ?? '';
  return `${appUrl}/p/sign/${token}`;
}
