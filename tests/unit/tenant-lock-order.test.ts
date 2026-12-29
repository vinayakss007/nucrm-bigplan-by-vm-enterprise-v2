import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Lock order on the tenant row. Inserting a contact/lead takes FOR KEY SHARE on the tenant row via the FK;
 * a transaction that later UPDATEs the row (contact counter) or upgrades to FOR UPDATE (numbering) deadlocks
 * against another one doing the same. Every transaction that bumps current_contacts must take
 * lockTenantRow() (FOR UPDATE) before its first write. Before this: 169 deadlocks in 90 s at 3 users/tenant.
 */
const DOORS: Array<[string, RegExp]> = [
  ['app/api/tenant/contacts/route.ts', /db\.transaction\(async \(tx\) => \{\n\s+await lockTenantRow\(tx, ctx\.tenantId\);/],
  ['app/api/tenant/contacts/scan/route.ts', /db\.transaction\(async \(tx\) => \{\n\s+await lockTenantRow\(tx, ctx\.tenantId\);/],
  ['app/api/v1/contacts/route.ts', /db\.transaction\(async \(tx\) => \{\n\s+await lockTenantRow\(tx, ctx\.tenantId\);/],
  ['app/api/tenant/leads/route.ts', /db\.transaction\(async \(tx\) => \{\n\s+await lockTenantRow\(tx, ctx\.tenantId\);/],
  ['app/api/forms/submit/route.ts', /async \(tx\) => \{\n\s+await lockTenantRow\(tx, form\.tenantId\);/],
  ['lib/booking/create.ts', /async \(tx\) => \{\n\s+await lockTenantRow\(tx, link\.tenantId\);/],
  ['app/api/webhooks/inbound/route.ts', /Promise<EntityResult> \{\n\s+await lockTenantRow\(tx, tenantId\);/],
  ['lib/trash/restore.ts', /if \(resourceType === 'contact'\) await lockTenantRow\(tx, ctx\.tenantId\);/],
];

describe('tenant-row lock order (deadlock guard)', () => {
  for (const [file, re] of DOORS) {
    it(`${file} locks the tenant row before writing`, () => {
      expect(readFileSync(file, 'utf8')).toMatch(re);
    });
  }

  it('lockTenantRow takes FOR UPDATE on the tenant row', () => {
    expect(readFileSync('lib/db/tenant-lock.ts', 'utf8')).toMatch(/SELECT id FROM tenants WHERE id = \$\{tenantId\} FOR UPDATE/);
  });
});
