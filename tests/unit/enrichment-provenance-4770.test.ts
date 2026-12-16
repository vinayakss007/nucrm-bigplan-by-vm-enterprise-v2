/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4770 — the enrich route wrote heuristic guesses (email domain, a LinkedIn
 * search URL, a phone-prefix timezone) into `contacts.metadata.enrichment` in
 * the same shape as looked-up data. Now provider fields are the only facts;
 * guesses are `suggestions` marked as such.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildHeuristicSuggestions, getClearbitKey, mapClearbitPerson } from '@/lib/integrations/enrichment';

const ROOT = new URL('../..', import.meta.url).pathname;

describe('#4770 enrichment separates facts from guesses', () => {
  it('heuristic hints are labelled suggestions', () => {
    const suggestions = buildHeuristicSuggestions({
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@analytical.co',
      phone: '+44 20 1234 5678',
    });

    expect(suggestions.map((s) => s.field)).toEqual([
      'company_domain',
      'company_website',
      'linkedin_search_url',
      'timezone_guess',
    ]);
    for (const suggestion of suggestions) {
      expect(suggestion.suggested).toBe(true);
      expect(suggestion.source).toBe('heuristic');
      expect(suggestion.reason).toBeTruthy();
    }
    expect(suggestions[0]!.value).toBe('analytical.co');
    expect(suggestions[2]!.value).toContain('Ada%20Lovelace');
    expect(suggestions[3]!.value).toBe('Europe/London');
  });

  it('free email domains and missing data produce no company hint', () => {
    expect(buildHeuristicSuggestions({ email: 'ada@gmail.com' })).toEqual([]);
  });

  it('only a configured provider key enables a real lookup', () => {
    expect(getClearbitKey({})).toBeNull();
    expect(getClearbitKey({ CLEARBIT_API_KEY: '   ' })).toBeNull();
    expect(getClearbitKey({ CLEARBIT_API_KEY: ' key-1 ' })).toBe('key-1');
  });

  it('maps a Clearbit person to the known fields only', () => {
    expect(mapClearbitPerson({
      title: 'CTO',
      location: 'London',
      company: { name: 'Acme', domain: 'acme.com' },
      linkedin: { handle: 'ada' },
      email: 'not-returned@acme.com',
    })).toEqual({
      companyName: 'Acme',
      companyDomain: 'acme.com',
      jobTitle: 'CTO',
      location: 'London',
      linkedinUrl: 'https://www.linkedin.com/in/ada',
    });
    expect(mapClearbitPerson(null)).toEqual({});
  });

  it('the route stores guesses as suggestions, not top-level facts', () => {
    const source = readFileSync(`${ROOT}app/api/tenant/contacts/[id]/enrich/route.ts`, 'utf8');
    expect(source).toContain('buildHeuristicSuggestions(contact)');
    expect(source).toContain('applied: Boolean(fields)');
    expect(source).toContain('getClearbitKey()');
    expect(source).not.toContain('enriched.company_domain');
    expect(source).not.toContain("enrichment_source = 'heuristic'");
  });
});
