/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * SCIM 2.0 Group resource helpers (#4766).
 *
 * Groups map to the CRM's existing `teams` / `team_members` model: an IdP that
 * pushes a group creates a team, and membership changes become team roster
 * changes. The mapping is deliberately one-way in meaning (no team metadata is
 * invented) and every route resolves it under `app.scim_tenant`.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc7643#section-4.2
 */
import { z } from 'zod';

export const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

export const scimGroupSchema = z.object({
  schemas: z.array(z.string()).optional(),
  id: z.string().optional(),
  externalId: z.string().optional(),
  displayName: z.string().optional(),
  members: z
    .array(
      z.object({
        value: z.string(),
        display: z.string().optional(),
        type: z.string().optional(),
        $ref: z.string().optional(),
      }),
    )
    .optional(),
});

export interface SCIMGroupMember {
  value: string;
  display?: string;
  type?: string;
  $ref?: string;
}

export interface SCIMGroup {
  schemas: string[];
  id?: string;
  externalId?: string;
  displayName?: string;
  members?: SCIMGroupMember[];
  meta?: {
    resourceType: string;
    created?: string;
    lastModified?: string;
    location?: string;
  };
}

/** A team row plus its live roster, as the routes read it. */
export interface InternalGroup {
  id: string;
  name: string;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  members: { userId: string; display?: string | null }[];
}

function formatDate(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function toSCIMGroup(group: InternalGroup, baseUrl?: string): SCIMGroup {
  return {
    schemas: [SCIM_GROUP_SCHEMA],
    id: group.id,
    displayName: group.name,
    members: group.members.map((member) => ({
      value: member.userId,
      ...(member.display ? { display: member.display } : {}),
      type: 'User',
    })),
    meta: {
      resourceType: 'Group',
      created: formatDate(group.createdAt),
      lastModified: formatDate(group.updatedAt),
      ...(baseUrl ? { location: `${baseUrl}/scim/v2/Groups/${group.id}` } : {}),
    },
  };
}

/** Narrow an inbound Group body to the fields the mapping uses. */
export function fromSCIMGroup(group: SCIMGroup): { displayName?: string; memberIds: string[] } {
  const displayName = group.displayName?.trim();
  return {
    ...(displayName ? { displayName } : {}),
    memberIds: [...new Set((group.members ?? []).map((member) => member.value).filter(Boolean))],
  };
}

export const scimGroupPatchSchema = z.object({
  schemas: z.array(z.string()).optional(),
  Operations: z
    .array(
      z.object({
        op: z.enum(['add', 'replace', 'remove']),
        path: z.string().optional(),
        value: z.unknown().optional(),
      }),
    )
    .optional(),
});

export type SCIMGroupPatch = z.infer<typeof scimGroupPatchSchema>;

export interface GroupPatchPlan {
  displayName?: string;
  addMemberIds: string[];
  removeMemberIds: string[];
  /** When set, the roster becomes exactly this list. */
  replaceMemberIds?: string[];
}

function extractMemberIds(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  const ids: string[] = [];
  for (const item of items) {
    if (typeof item === 'string' && item) ids.push(item);
    else if (item && typeof item === 'object') {
      const candidate = (item as { value?: unknown }).value;
      if (typeof candidate === 'string' && candidate) ids.push(candidate);
    }
  }
  return [...new Set(ids)];
}

/** Read the member id out of a path like `members[value eq "uuid"]`. */
function memberIdFromPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const match = path.match(/members\[\s*value\s+eq\s+"?([^"\]]+)"?\s*\]/i);
  return match?.[1]?.trim();
}

/**
 * Reduce SCIM PatchOps to roster/rename intent.
 *
 * Supported (what Okta and Entra ID send for groups):
 *   - `replace displayName`
 *   - `add members` (value: [{ value }])
 *   - `remove members[value eq "..."]`
 *   - `replace members` (value: full list)
 */
export function parseGroupPatch(
  operations: { op: string; path?: string; value?: unknown }[],
): GroupPatchPlan {
  const plan: GroupPatchPlan = { addMemberIds: [], removeMemberIds: [] };

  for (const operation of operations) {
    const path = operation.path?.toLowerCase();

    if (path === 'displayname' && (operation.op === 'replace' || operation.op === 'add')) {
      if (typeof operation.value === 'string' && operation.value.trim()) {
        plan.displayName = operation.value.trim();
      }
      continue;
    }

    const ids = extractMemberIds(operation.value);
    const isMemberPath = path === undefined || path === 'members' || path.startsWith('members[');

    if (operation.op === 'add' && isMemberPath) {
      plan.addMemberIds.push(...ids);
    } else if (operation.op === 'replace' && isMemberPath) {
      plan.replaceMemberIds = ids;
    } else if (operation.op === 'remove' && isMemberPath) {
      const fromPath = memberIdFromPath(operation.path);
      if (fromPath) plan.removeMemberIds.push(fromPath);
      else plan.removeMemberIds.push(...ids);
    }
  }

  plan.addMemberIds = [...new Set(plan.addMemberIds)];
  plan.removeMemberIds = [...new Set(plan.removeMemberIds)];
  return plan;
}
