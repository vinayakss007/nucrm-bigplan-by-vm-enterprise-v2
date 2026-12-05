import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * #4270: the contacts/[id] subroutes relied on the clientErrorFromDbCode safety
 * net for a mistyped uuid. Explicit isEntityId guards keep those 400/404
 * responses independent of the classifier and avoid a failed query entirely.
 */
const routes = ['status', 'enrich', 'enroll', 'leads', 'lifecycle'];

describe('contacts/[id] subroute id guards (#4270)', () => {
  for (const name of routes) {
    it(`${name} rejects a non-uuid id before querying`, () => {
      const source = readFileSync(`app/api/tenant/contacts/[id]/${name}/route.ts`, 'utf-8');
      expect(source).toContain("from '@/lib/id'");
      expect(source).toMatch(/if \(!isEntityId\((id|contactId)\)\)/);
      expect(source).toContain("apiFail('NOT_FOUND', 'Not found'), { status: 404 }");
    });
  }
});
