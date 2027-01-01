/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SSO email-domain ownership (finder3 #1).
 *
 * A workspace admin could list any domain in `sso_providers.config.email_domains`
 * and point the provider at an IdP they run, so their IdP could vouch for
 * `ceo@victimcorp.com`. A claimed domain now counts only after a DNS TXT proof:
 *
 *   _nucrm-sso-challenge.<domain>  TXT  "nucrm-sso-verification=<token>"
 *
 * State lives in the provider's JSON config (no migration):
 *
 *   config.domain_verification = { "<domain>": { token, verified_at | null } }
 *
 * Only the server writes it: `buildEncryptedConfig` never copies it from the
 * request body, and `reconcileDomainVerification` carries it forward on edits.
 * Providers created before this change have no entry, so every domain on them is
 * unverified until an admin publishes the record and calls
 * `POST /api/tenant/sso/providers/[id]/verify-domain`.
 */
import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';

export const SSO_TXT_HOST_PREFIX = '_nucrm-sso-challenge';
export const SSO_TXT_VALUE_PREFIX = 'nucrm-sso-verification=';

export interface DomainVerificationEntry {
  token: string;
  verified_at: string | null;
}

export type DomainVerificationMap = Record<string, DomainVerificationEntry>;

/** Resolves the TXT records of a host. Swappable so tests never touch DNS. */
export type TxtResolver = (host: string) => Promise<string[][]>;

export const defaultTxtResolver: TxtResolver = (host) => resolveTxt(host);

export function txtHostFor(domain: string): string {
  return `${SSO_TXT_HOST_PREFIX}.${domain}`;
}

export function txtValueFor(token: string): string {
  return `${SSO_TXT_VALUE_PREFIX}${token}`;
}

export function newVerificationToken(): string {
  return randomBytes(24).toString('base64url');
}

function readMap(config: unknown): DomainVerificationMap {
  const raw = (config as { domain_verification?: unknown } | null)?.domain_verification;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: DomainVerificationMap = {};
  for (const [domain, entry] of Object.entries(raw as Record<string, unknown>)) {
    const e = entry as { token?: unknown; verified_at?: unknown } | null;
    if (!e || typeof e.token !== 'string' || !e.token) continue;
    out[domain] = {
      token: e.token,
      verified_at: typeof e.verified_at === 'string' && e.verified_at ? e.verified_at : null,
    };
  }
  return out;
}

function claimedDomains(config: unknown): string[] {
  const raw = (config as { email_domains?: unknown } | null)?.email_domains;
  return Array.isArray(raw) ? raw.filter((d): d is string => typeof d === 'string').map((d) => d.toLowerCase()) : [];
}

/**
 * Keep the entries of domains still claimed, mint a fresh token for each new
 * domain, and drop removed ones. Re-adding a removed domain starts unverified.
 */
export function reconcileDomainVerification(
  domains: string[],
  previousConfig: unknown,
): DomainVerificationMap {
  const previous = readMap(previousConfig);
  const out: DomainVerificationMap = {};
  for (const raw of domains) {
    const domain = raw.toLowerCase().trim();
    if (!domain || out[domain]) continue;
    out[domain] = previous[domain] ?? { token: newVerificationToken(), verified_at: null };
  }
  return out;
}

/** True only when the domain is both claimed and DNS-verified on this config. */
export function isDomainVerified(config: unknown, domain: string): boolean {
  const d = (domain || '').toLowerCase().trim();
  if (!d || !claimedDomains(config).includes(d)) return false;
  return readMap(config)[d]?.verified_at != null;
}

export function verifiedDomains(config: unknown): string[] {
  return claimedDomains(config).filter((d) => isDomainVerified(config, d));
}

export function verificationEntry(config: unknown, domain: string): DomainVerificationEntry | null {
  return readMap(config)[(domain || '').toLowerCase().trim()] ?? null;
}

/**
 * Look for the exact `nucrm-sso-verification=<token>` value at the challenge
 * host. DNS errors (NXDOMAIN, timeout) are a failed check, never an exception.
 */
export async function checkDomainTxt(
  domain: string,
  token: string,
  resolver: TxtResolver = defaultTxtResolver,
): Promise<boolean> {
  if (!domain || !token) return false;
  let records: string[][];
  try {
    records = await resolver(txtHostFor(domain));
  } catch {
    return false;
  }
  const expected = txtValueFor(token);
  // A TXT record longer than 255 bytes arrives as several chunks; join them.
  return records.some((chunks) => chunks.join('').trim() === expected);
}

/** The instructions the admin UI/API shows for one domain. */
export function verificationInstructions(domain: string, entry: DomainVerificationEntry) {
  return {
    domain,
    verified: entry.verified_at != null,
    verified_at: entry.verified_at,
    txt_host: txtHostFor(domain),
    txt_value: txtValueFor(entry.token),
  };
}
