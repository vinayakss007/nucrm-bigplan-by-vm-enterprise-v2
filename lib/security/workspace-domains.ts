/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Format rules for the workspace identity fields a tenant admin may write
 * through PATCH /api/tenant/workspace (API audit H3): subdomain, custom
 * domain and branding image URLs. The route wrote all three verbatim, so an
 * admin could pre-claim a reserved subdomain, point the gateway's custom-domain
 * resolution (lib/api/gateway.ts) at a platform host, or store a
 * `javascript:`/plain-http logo URL that every member's browser then loads.
 *
 * Each check returns a human-readable problem, or null when the value is fine.
 */

/** Subdomains the platform keeps for itself. Shared with /api/tenant/subdomain/check. */
export const RESERVED_SUBDOMAINS: readonly string[] = [
  'www', 'app', 'api', 'admin', 'mail', 'smtp', 'ftp', 'ns1', 'ns2', 'help', 'support',
  'billing', 'dashboard', 'login', 'signup', 'auth', 'static', 'cdn', 'assets',
];

const SUBDOMAIN_RE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

export function subdomainProblem(subdomain: string): string | null {
  if (subdomain.length < 3) return 'Too short (min 3 chars)';
  if (subdomain.length > 63) return 'Too long (max 63 chars)';
  if (!SUBDOMAIN_RE.test(subdomain)) return 'Only lowercase letters, numbers, hyphens';
  if (subdomain.includes('--')) return 'Consecutive hyphens are not allowed';
  if (RESERVED_SUBDOMAINS.includes(subdomain)) return 'Reserved subdomain';
  return null;
}

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_RE = /^[a-z]{2,63}$/;

/** Hosts the platform itself answers on: never claimable as a tenant's custom domain. */
function platformRoots(): string[] {
  const roots = new Set<string>(['nucrm.io', 'localhost']);
  for (const raw of [process.env['APP_URL'], process.env['NEXT_PUBLIC_APP_URL']]) {
    if (!raw) continue;
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (host) roots.add(host.replace(/^www\./, ''));
    } catch {
      // A malformed env value is a config problem reported elsewhere; ignore it here.
    }
  }
  return [...roots];
}

export function customDomainProblem(domain: string): string | null {
  if (domain.length > 253) return 'Domain is too long';
  const labels = domain.split('.');
  if (labels.length < 2) return 'Enter a full domain such as crm.example.com';
  if (!labels.every((l) => LABEL_RE.test(l))) return 'Domain may contain only letters, numbers, hyphens and dots';
  // An alphabetic TLD also rules out bare IPv4 addresses.
  if (!TLD_RE.test(labels[labels.length - 1]!)) return 'Domain must end in a valid top-level domain';
  for (const root of platformRoots()) {
    if (domain === root || domain.endsWith(`.${root}`)) return 'This domain belongs to the platform';
  }
  return null;
}

/**
 * A branding image must be this tenant's own upload (the path
 * /api/tenant/branding/upload returns) or an absolute https URL.
 */
export function brandingUrlProblem(url: string, tenantId: string): string | null {
  if (url.startsWith('/')) {
    const prefix = `/api/public/branding/${tenantId}/`;
    const file = url.slice(prefix.length);
    if (url.startsWith(prefix) && /^[A-Za-z0-9._-]+$/.test(file) && !file.includes('..')) return null;
    return 'Image path must be an upload from this workspace';
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Image URL is not a valid URL';
  }
  if (parsed.protocol !== 'https:') return 'Image URL must use https';
  if (parsed.username || parsed.password) return 'Image URL must not contain credentials';
  return null;
}
