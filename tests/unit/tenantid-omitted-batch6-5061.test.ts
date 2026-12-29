/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('#5061: members, files and plugin-engine responses omit tenant data', () => {
  it('members GET selects explicit invitation columns and never the invite token', () => {
    const src = read('app/api/tenant/members/route.ts');
    const block = src.slice(src.indexOf('.from(invitations)') - 400, src.indexOf('.from(invitations)'));
    expect(block).toMatch(/db\.select\(\{/);
    expect(block).not.toMatch(/invitations\.token/);
    expect(src).not.toMatch(/invitations: invites, tenantId/);
  });

  it('files POST strips tenantId and the tenant-prefixed storage key from the response', () => {
    expect(read('app/api/tenant/files/route.ts')).toMatch(/tenantId: _tenantId, filePath: _filePath, \.\.\.safeAttachment/);
  });

  it('plugin-engine GET does not return tenantId per instance', () => {
    expect(read('app/api/tenant/plugin-engine/route.ts')).not.toMatch(/^\s*tenantId:\s*inst\.tenantId,/m);
  });
});
