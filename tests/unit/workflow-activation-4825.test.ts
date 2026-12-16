/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4825 — dispatch requires status = 'active' AND is_active = true, but nothing
 * ever wrote is_active, so a workflow created through the API could never be
 * picked up by a trigger.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolveWorkflowLifecycle } from '@/lib/automation/workflow-lifecycle';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4825 workflow activation', () => {
  it('status wins and drives the mirror', () => {
    expect(resolveWorkflowLifecycle({ status: 'active', isActive: false }, 'update'))
      .toEqual({ status: 'active', isActive: true });
    expect(resolveWorkflowLifecycle({ status: 'paused', isActive: true }, 'update'))
      .toEqual({ status: 'paused', isActive: false });
    expect(resolveWorkflowLifecycle({ status: 'archived' }, 'create'))
      .toEqual({ status: 'archived', isActive: false });
  });

  it('is_active alone maps per mode', () => {
    expect(resolveWorkflowLifecycle({ isActive: true }, 'create')).toEqual({ status: 'active', isActive: true });
    expect(resolveWorkflowLifecycle({ isActive: false }, 'create')).toEqual({ status: 'draft', isActive: false });
    expect(resolveWorkflowLifecycle({ isActive: false }, 'update')).toEqual({ status: 'paused', isActive: false });
  });

  it('an omitted lifecycle stays draft and an unknown status is an error', () => {
    expect(resolveWorkflowLifecycle({}, 'create')).toEqual({ status: 'draft', isActive: false });
    expect(resolveWorkflowLifecycle({ status: 'published' }, 'create'))
      .toEqual({ error: 'status must be one of: draft, active, paused, archived' });
  });

  it('both routes persist the lifecycle through the same resolver', () => {
    const post = read('app/api/tenant/workflows/route.ts');
    expect(post).toContain("resolveWorkflowLifecycle({ status, isActive: is_active }, 'create')");
    expect(post).toContain('status: lifecycle.status');
    expect(post).toContain('isActive: lifecycle.isActive');

    const patch = read('app/api/tenant/workflows/[id]/route.ts');
    expect(patch).toContain("resolveWorkflowLifecycle({ status, isActive: is_active }, 'update')");
    expect(patch).toContain("if (lifecycle?.status === 'active')");
    expect(patch).toContain('updateData.isActive = lifecycle.isActive');

    const schema = read('lib/api/schemas/automation.ts');
    expect(schema).toContain("status: z.enum(['draft', 'active', 'paused', 'archived']).optional()");
    const workflowSchema = schema.slice(schema.indexOf('createWorkflowSchema'), schema.indexOf('updateWorkflowSchema'));
    expect(workflowSchema).toContain('is_active: z.boolean().optional(),');
    expect(workflowSchema).not.toContain('.default(true)');
  });
});
