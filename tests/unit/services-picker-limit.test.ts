/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Found by a browser crawl of a local production build (2026-12-31): /tenant/services
 * asked for contacts and companies with ?limit=500, both routes cap limit at 200, so
 * each answered 400 "Too big: expected number to be <=200" and the service form's
 * contact and company pickers were always empty.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { contactQuerySchema, companyQuerySchema } from '@/lib/api/schemas';

const src = readFileSync('app/tenant/services/page.tsx', 'utf8');
const limitOf = (resource: string) => Number(new RegExp(`/api/tenant/${resource}\\?limit=(\\d+)`).exec(src)?.[1]);

describe('services page pickers stay within the list routes\' limit', () => {
  it('contacts', () => {
    expect(contactQuerySchema.safeParse({ limit: String(limitOf('contacts')) }).success).toBe(true);
  });
  it('companies', () => {
    expect(companyQuerySchema.safeParse({ limit: String(limitOf('companies')) }).success).toBe(true);
  });
});
