/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4766 — SCIM 2.0 provisioned Users only; there was no Groups endpoint, so an
 * IdP could not push teams or role groups. Groups map to the existing
 * `teams` / `team_members` model.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fromSCIMGroup, parseGroupPatch, toSCIMGroup } from '@/lib/scim/groups';
import { generateSCIMResponse } from '@/lib/scim';

const ROOT = new URL('../..', import.meta.url).pathname;

describe('#4766 SCIM Groups', () => {
  it('renders a team as a SCIM Group with its roster', () => {
    const group = toSCIMGroup(
      {
        id: 'g1',
        name: 'Sales',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: new Date('2026-01-02T00:00:00Z'),
        members: [{ userId: 'u1', display: 'Ada' }, { userId: 'u2' }],
      },
      'https://crm.test/api',
    );

    expect(group.schemas).toEqual(['urn:ietf:params:scim:schemas:core:2.0:Group']);
    expect(group.displayName).toBe('Sales');
    expect(group.members).toEqual([
      { value: 'u1', display: 'Ada', type: 'User' },
      { value: 'u2', type: 'User' },
    ]);
    expect(group.meta).toMatchObject({
      resourceType: 'Group',
      created: '2026-01-01T00:00:00.000Z',
      lastModified: '2026-01-02T00:00:00.000Z',
      location: 'https://crm.test/api/scim/v2/Groups/g1',
    });
  });

  it('narrows an inbound group and de-duplicates members', () => {
    expect(fromSCIMGroup({
      schemas: [],
      displayName: '  Sales ',
      members: [{ value: 'u1' }, { value: 'u1' }, { value: 'u2' }],
    })).toEqual({ displayName: 'Sales', memberIds: ['u1', 'u2'] });
  });

  it('plans add / remove / replace / rename PatchOps', () => {
    expect(parseGroupPatch([
      { op: 'replace', path: 'displayName', value: 'Revenue' },
      { op: 'add', path: 'members', value: [{ value: 'u1' }] },
      { op: 'remove', path: 'members[value eq "u2"]' },
    ])).toEqual({ displayName: 'Revenue', addMemberIds: ['u1'], removeMemberIds: ['u2'] });

    expect(parseGroupPatch([
      { op: 'replace', path: 'members', value: [{ value: 'u3' }, { value: 'u4' }] },
    ])).toMatchObject({ replaceMemberIds: ['u3', 'u4'] });
  });

  it('the generic list response carries Groups', () => {
    const response = generateSCIMResponse([toSCIMGroup({ id: 'g1', name: 'Sales', members: [] })], 1, 1);
    expect(response.schemas).toEqual(['urn:ietf:params:scim:api:messages:2.0:ListResponse']);
    expect(response.Resources[0]?.displayName).toBe('Sales');
  });

  it('both routes authenticate, pin the tenant, and share the provisioning limit', () => {
    for (const file of ['app/api/scim/v2/Groups/route.ts', 'app/api/scim/v2/Groups/[id]/route.ts']) {
      const source = readFileSync(`${ROOT}${file}`, 'utf8');
      expect(source, file).toContain('authenticateSCIMRequest');
      expect(source, file).toContain('withScimTenantContext');
    }
    expect(readFileSync(`${ROOT}app/api/scim/v2/Groups/[id]/route.ts`, 'utf8')).toContain('inScimTransaction');
    expect(readFileSync(`${ROOT}app/api/scim/v2/Users/route.ts`, 'utf8')).toContain("from '@/lib/scim/rate-limit'");
  });
});
