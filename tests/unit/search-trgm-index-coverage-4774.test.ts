/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4774 — global search is ILIKE-only; 0079 added pg_trgm GIN indexes for the
 * first set of columns, but eight predicates in the search route had none.
 * This pins the remaining coverage to the columns the route actually filters.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

const ROUTE = 'app/api/tenant/search/route.ts';
const BASE = 'drizzle/migrations/0079_trgm_search_indexes.sql';
const NEW = 'drizzle/migrations/0155_search_trgm_index_gaps.sql';
const DOWN = 'drizzle/migrations/0155_search_trgm_index_gaps.down.sql';

describe('#4774 trigram index coverage for global search', () => {
  it('the original search columns keep their 0079 indexes', () => {
    const base = read(BASE);
    for (const name of [
      'idx_contacts_first_name_trgm', 'idx_contacts_last_name_trgm', 'idx_contacts_email_trgm', 'idx_contacts_phone_trgm',
      'idx_leads_first_name_trgm', 'idx_leads_last_name_trgm', 'idx_leads_email_trgm', 'idx_leads_phone_trgm',
      'idx_companies_name_trgm', 'idx_deals_title_trgm',
    ]) {
      expect(base, name).toContain(name);
    }
  });

  it('every direct predicate the route added since 0079 is indexed', () => {
    const route = read(ROUTE);
    const migration = read(NEW);
    const down = read(DOWN);

    const pairs: [string, string][] = [
      ['idx_leads_company_name_trgm', 'ilike(leads.companyName, pattern)'],
      ['idx_companies_industry_trgm', 'ilike(companies.industry, pattern)'],
      ['idx_companies_website_trgm', 'ilike(companies.website, pattern)'],
      ['idx_companies_phone_trgm', 'ilike(companies.phone, pattern)'],
      ['idx_tasks_title_trgm', 'ilike(tasks.title, pattern)'],
      ['idx_tasks_description_trgm', 'ilike(tasks.description, pattern)'],
    ];

    for (const [indexName, predicate] of pairs) {
      expect(route, predicate).toContain(predicate);
      expect(migration, indexName).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${indexName}`);
      expect(down, indexName).toContain(`DROP INDEX IF EXISTS "public"."${indexName}"`);
    }
  });

  it('the concatenated full-name predicates get expression indexes', () => {
    const route = read(ROUTE);
    const migration = read(NEW);

    expect(route).toContain("(${contacts.firstName} || ' ' || ${contacts.lastName}) ILIKE");
    expect(route).toContain("(${leads.firstName} || ' ' || ${leads.lastName}) ILIKE");
    expect(migration).toContain("idx_contacts_full_name_trgm ON contacts USING gin ((first_name || ' ' || last_name) gin_trgm_ops)");
    expect(migration).toContain("idx_leads_full_name_trgm ON leads USING gin ((first_name || ' ' || last_name) gin_trgm_ops)");
  });

  it('builds online and is registered in the journal', () => {
    const migration = read(NEW);
    expect(migration).not.toMatch(/^CREATE INDEX (?!CONCURRENTLY)/m);

    const journal = JSON.parse(read('drizzle/migrations/meta/_journal.json')) as {
      entries: { idx: number; tag: string }[];
    };
    const entry = journal.entries.find((e) => e.tag === '0155_search_trgm_index_gaps');
    expect(entry?.idx).toBe(157);
  });
});
