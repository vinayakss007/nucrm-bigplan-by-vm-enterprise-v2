/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Contact enrichment: a real provider when configured, labelled suggestions
 * otherwise (#4770).
 *
 * The route used to write guesses (domain from the email, a LinkedIn *search*
 * URL, a timezone from the phone prefix) into `contacts.metadata.enrichment`
 * as if they were looked-up facts. Two things are separated now:
 *   - `fields`  — data returned by a provider (only Clearbit today, when
 *                 `CLEARBIT_API_KEY` is set), safe to treat as facts.
 *   - `suggestions` — deterministic hints, always marked `suggested: true`,
 *                 never merged into the contact's own columns.
 */
import { safeFetch } from '@/lib/security/ssrf';

export interface EnrichmentContact {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
}

export type SuggestionField =
  | 'company_domain'
  | 'company_website'
  | 'linkedin_search_url'
  | 'timezone_guess';

export interface EnrichmentSuggestion {
  field: SuggestionField;
  value: string;
  reason: string;
  source: 'heuristic';
  suggested: true;
}

/** Fields a provider can fill. Absent keys mean "the provider did not know". */
export interface EnrichmentFields {
  companyName?: string;
  companyDomain?: string;
  jobTitle?: string;
  linkedinUrl?: string;
  location?: string;
}

const FREE_EMAIL_DOMAINS = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com'];

/** Deterministic hints from the data already on the contact. Never facts. */
export function buildHeuristicSuggestions(contact: EnrichmentContact): EnrichmentSuggestion[] {
  const suggestions: EnrichmentSuggestion[] = [];

  const domain = contact.email?.includes('@') ? contact.email.split('@')[1]?.toLowerCase() : undefined;
  if (domain && !FREE_EMAIL_DOMAINS.includes(domain)) {
    suggestions.push({ field: 'company_domain', value: domain, reason: 'Domain taken from the contact email', source: 'heuristic', suggested: true });
    suggestions.push({ field: 'company_website', value: `https://${domain}`, reason: 'Website guessed from the email domain', source: 'heuristic', suggested: true });
  }

  const name = [contact.firstName, contact.lastName].filter(Boolean).join(' ');
  if (name) {
    suggestions.push({
      field: 'linkedin_search_url',
      value: `https://www.linkedin.com/search/results/all/?keywords=${encodeURIComponent(name)}`,
      reason: 'LinkedIn search URL built from the contact name (not a profile)',
      source: 'heuristic',
      suggested: true,
    });
  }

  const phone = contact.phone?.replace(/\D/g, '');
  const timezone = phone?.startsWith('1') ? 'America/New_York'
    : phone?.startsWith('44') ? 'Europe/London'
      : phone?.startsWith('91') ? 'Asia/Kolkata'
        : phone?.startsWith('61') ? 'Australia/Sydney'
          : phone?.startsWith('49') ? 'Europe/Berlin'
            : undefined;
  if (timezone) {
    suggestions.push({ field: 'timezone_guess', value: timezone, reason: 'Guessed from the phone country code', source: 'heuristic', suggested: true });
  }

  return suggestions;
}

/** The provider key, if the deployment configured one. */
export function getClearbitKey(env: Record<string, string | undefined> = process.env): string | null {
  const key = env['CLEARBIT_API_KEY'];
  return key && key.trim() ? key.trim() : null;
}

/** Narrow a Clearbit person response to the fields this CRM consumes. */
export function mapClearbitPerson(person: unknown): EnrichmentFields {
  if (!person || typeof person !== 'object') return {};
  const p = person as {
    title?: unknown;
    location?: unknown;
    company?: { name?: unknown; domain?: unknown };
    linkedin?: { handle?: unknown };
  };

  const fields: EnrichmentFields = {};
  if (typeof p.company?.name === 'string') fields.companyName = p.company.name;
  if (typeof p.company?.domain === 'string') fields.companyDomain = p.company.domain;
  if (typeof p.title === 'string') fields.jobTitle = p.title;
  if (typeof p.location === 'string') fields.location = p.location;
  if (typeof p.linkedin?.handle === 'string') fields.linkedinUrl = `https://www.linkedin.com/in/${p.linkedin.handle}`;
  return fields;
}

/**
 * Look the contact up at Clearbit. Returns null for "not found" and throws for
 * a provider failure (the caller logs it and keeps the suggestions).
 */
export async function fetchClearbitEnrichment(apiKey: string, contact: EnrichmentContact): Promise<EnrichmentFields | null> {
  if (!contact.email?.includes('@')) return null;

  const res = await safeFetch(
    `https://person.clearbit.com/v2/people/find?email=${encodeURIComponent(contact.email)}`,
    {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    },
    { timeoutMs: 5_000 },
  );

  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Clearbit responded ${res.status}`);

  return mapClearbitPerson(await res.json());
}
