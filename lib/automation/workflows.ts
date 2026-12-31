/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Simple Prebuilt Automation Workflows
 * 
 * Ready-to-use automations that can be enabled with one click
 */

import { Workflow, WorkflowEventData } from './types';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { logError } from '@/lib/errors-server';
import { escapeHtml } from '@/lib/email/escape-html';
import { createNotification } from '@/lib/notifications';

export const PREBUILT_WORKFLOWS: Workflow[] = [
  {
    id: 'welcome-email',
    name: 'Welcome Email',
    description: 'Send welcome email when a new contact is created',
    trigger: {
      type: 'contact.created',
      resource: 'contacts'
    },
    actions: [
      {
        type: 'send-email',
        execute: async (data: WorkflowEventData) => {
          const to = data.contact?.email;
          if (!to) return;
          const tenantName = escapeHtml(String(data.tenant?.name ?? ''));
          const firstName = escapeHtml(String(data.contact?.first_name || 'there'));
          const sent = await sendEmail({
            to, ...(data.tenant_id ? { tenantId: data.tenant_id } : {}),
            subject: `Welcome to ${data.tenant?.name ?? ''}!`,
            html: renderEmailLayout({ bodyHtml: `
              <p>Hi ${firstName},</p>
              <p>Welcome to ${tenantName}! We're excited to work with you.</p>
              <p>Our team will be in touch soon.</p>
              <br/>
              <p>Best regards,<br/>${tenantName} Team</p>
            ` }),
          });
          // #3408: a provider rejection resolves {success:false} rather than
          // throwing, so an undelivered welcome email has to be read off the
          // result — nothing downstream can tell a send from a shrug otherwise.
          if (!sent.success) {
            void logError({
              error: new Error(`Welcome email not delivered: ${sent.error ?? 'provider failure'}`),
              context: 'automation/welcome-email-action',
            });
          }
        }
      }
    ],
    enabled: false,
    category: 'Email'
  },
  
  {
    id: 'task-due-reminder',
    name: 'Task Due Reminder',
    description: 'Remind users when a task is due today (runs daily at 9 AM)',
    trigger: {
      type: 'task.due_today',
      resource: 'tasks',
      schedule: '0 9 * * *' // Daily at 9 AM
    },
    actions: [
      {
        type: 'send-notification',
        execute: async (data: WorkflowEventData) => {
          const task = data.task;
          if (!task?.assigned_to || !data.tenant_id) return;
          await createNotification({
            userId: task.assigned_to,
            tenantId: data.tenant_id,
            type: 'task_due',
            title: 'Task Due Today',
            body: `${task.title} is due today`,
            link: `/tenant/tasks/${task.id}`
          });
        }
      }
    ],
    enabled: true,
    category: 'Notifications'
  },
  
  {
    id: 'deal-stage-change',
    name: 'Deal Stage Change Notification',
    description: 'Notify when a deal moves to a new stage',
    trigger: {
      type: 'deal.updated',
      resource: 'deals',
      condition: 'stage.changed'
    },
    actions: [
      {
        type: 'send-notification',
        execute: async (data: WorkflowEventData) => {
          const deal = data.deal;
          if (!deal?.assigned_to || !data.tenant_id) return;
          await createNotification({
            userId: deal.assigned_to,
            tenantId: data.tenant_id,
            type: 'deal_stage',
            title: 'Deal Stage Updated',
            body: `${deal.title} moved from ${data.old_stage} to ${data.new_stage}`,
            link: `/tenant/deals/${deal.id}`
          });
        }
      }
    ],
    enabled: false,
    category: 'Notifications'
  },
  
  {
    id: 'lead-assignment',
    name: 'Auto-Assign Leads',
    description: 'Automatically assign new leads to available team members (round-robin)',
    trigger: {
      type: 'lead.created',
      resource: 'leads'
    },
    actions: [
      {
        type: 'assign-round-robin',
        execute: async (data: WorkflowEventData) => {
          const tenantId = data.tenant_id;
          const targetId = data.contact?.id ?? data.lead?.id;
          if (!tenantId || !targetId) return;

          const { db } = await import('@/drizzle/db');
          const { tenantMembers, contacts } = await import('@/drizzle/schema');
          const { eq, and, inArray, sql } = await import('drizzle-orm');

          // Get all sales reps in tenant
          const reps = await db.select({ userId: tenantMembers.userId })
            .from(tenantMembers)
            .where(and(
              eq(tenantMembers.tenantId, tenantId),
              eq(tenantMembers.status, 'active'),
              inArray(tenantMembers.roleSlug, ['admin', 'sales_rep'])
            ))
            .orderBy(sql`RANDOM()`)
            .limit(1);
          
          if (reps[0]) {
            await db.update(contacts)
              .set({ assignedTo: reps[0].userId })
              .where(eq(contacts.id, targetId));
          }
        }
      }
    ],
    enabled: false,
    category: 'Assignment'
  },
  
  {
    id: 'follow-up-reminder',
    name: 'Follow-up Reminder',
    description: 'Create follow-up task if no activity on contact for 7 days',
    trigger: {
      type: 'contact.no_activity',
      resource: 'contacts',
      schedule: '0 10 * * *', // Daily at 10 AM
      condition: 'last_activity > 7 days'
    },
    actions: [
      {
        type: 'create-task',
        execute: async (data: WorkflowEventData) => {
          const tenantId = data.tenant_id;
          const contact = data.contact;
          if (!tenantId || !contact?.assigned_to) return;

          const { db } = await import('@/drizzle/db');
          const { tasks } = await import('@/drizzle/schema');

          await db.insert(tasks).values({
            tenantId,
            title: `Follow up with ${contact.first_name}`,
            assignedTo: contact.assigned_to,
            dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000), // tomorrow
            priority: 'medium',
            createdBy: tenantId, // Fallback if no user
          });
        }
      }
    ],
    enabled: false,
    category: 'Tasks'
  }
];

export function getWorkflow(id: string): Workflow | undefined {
  return PREBUILT_WORKFLOWS.find(w => w.id === id);
}

export function getAllWorkflows(): Workflow[] {
  return PREBUILT_WORKFLOWS;
}

export function getWorkflowsByCategory(category: string): Workflow[] {
  return PREBUILT_WORKFLOWS.filter(w => w.category === category);
}
