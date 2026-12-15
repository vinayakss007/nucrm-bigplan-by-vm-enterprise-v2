/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4761 — `assignment_rules` had admin CRUD and an entity-type-aware resolver,
 * but only the leads POST ever called it. Deals and tickets were created with
 * no routing, so an admin's rules silently applied to one entity.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4761 assignment rules run for every assignable entity', () => {
  it.each([
    ['app/api/tenant/leads/route.ts', 'lead'],
    ['app/api/tenant/deals/route.ts', 'deal'],
    ['app/api/tenant/tickets/route.ts', 'ticket'],
  ])('%s resolves entityType %s inside a transaction', (file, entityType) => {
    const source = read(file);
    expect(source).toContain('resolveAssignee');
    expect(source).toContain(`entityType: '${entityType}'`);
    expect(source).toContain('resolveAssignee(tx');
  });

  it('a resolved deal owner is carried onto the auto-created follow-up task', () => {
    const source = read('app/api/tenant/deals/route.ts');
    expect(source).toContain('assignedTo: d.assignedTo ?? ctx.userId');
  });
});
