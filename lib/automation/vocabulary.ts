/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The automation vocabulary the app can actually honour.
 *
 * The create dialog used to offer triggers nothing dispatches (`schedule.daily`,
 * `tag.added`, …) and actions the engine has no case for (`add_tag`,
 * `update_contact`, `wait`), so a saved automation could silently never run or
 * do nothing. This module is the client-safe truth for the dialog and for the AI
 * builder: triggers are events that are dispatched in the codebase, actions are
 * the `executeAction` switch cases. A unit test compares the action list with
 * that switch so they cannot drift.
 */

/** Events the app dispatches to automations today. */
export const AUTOMATION_TRIGGER_EVENTS = [
  'contact.created',
  'contact.updated',
  'lead.created',
  'deal.created',
  'deal.stage_changed',
  'deal.won',
  'deal.lost',
  'task.created',
  'task.completed',
  'ticket.created',
  'invoice.paid',
  'quote.accepted',
  'form.submitted',
  'meeting.created',
] as const;

export type AutomationTriggerEvent = (typeof AUTOMATION_TRIGGER_EVENTS)[number];

export const AUTOMATION_TRIGGER_LABELS: Record<string, string> = {
  'contact.created': 'Contact Created',
  'lead.created': 'Lead Created',
  'deal.created': 'Deal Created',
  'deal.stage_changed': 'Deal Stage Changed',
  'deal.won': 'Deal Won',
  'ticket.created': 'Ticket Created',
  'invoice.paid': 'Invoice Paid',
  'quote.accepted': 'Quote Accepted',
  'form.submitted': 'Form Submitted',
  'meeting.created': 'Meeting Created',
  'contact.updated': 'Contact Updated',
  'deal.lost': 'Deal Lost',
  'task.created': 'Task Created',
  'task.completed': 'Task Completed',
  // Display-only: stored rows may carry these, but they are not offered for new
  // automations because nothing dispatches them.
  'contact.status_changed': 'Contact Status Changed',
  'task.overdue': 'Task Overdue',
  'tag.added': 'Tag Added',
  'schedule.daily': 'Daily Schedule',
  'schedule.weekly': 'Weekly Schedule',
};

/** Every action `executeAction` implements (lib/automation/engine.ts). */
export const AUTOMATION_ACTION_TYPES = [
  'send_email',
  'send_notification',
  'send_whatsapp',
  'send_sms',
  'ai_draft',
  'create_task',
  'create_deal',
  'create_project',
  'update_field',
  'assign_contact',
  'enroll_sequence',
  'log_call',
  'fire_webhook',
  'remove_tag',
] as const;

export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

export const AUTOMATION_ACTION_LABELS: Record<string, string> = {
  send_email: 'Send Email',
  send_notification: 'Send Notification',
  send_whatsapp: 'Send WhatsApp',
  send_sms: 'Send SMS',
  ai_draft: 'AI Draft',
  create_task: 'Create Task',
  create_deal: 'Create Deal',
  create_project: 'Start Project (from deal)',
  update_field: 'Update Field',
  assign_contact: 'Assign Contact',
  enroll_sequence: 'Enroll in Sequence',
  log_call: 'Log Call',
  fire_webhook: 'Fire Webhook',
  remove_tag: 'Remove Tag',
  // Display-only legacy values.
  update_contact: 'Update Contact (legacy)',
  add_tag: 'Add Tag (legacy)',
  wait: 'Wait (legacy)',
};

export function isAutomationTriggerEvent(value: string): value is AutomationTriggerEvent {
  return (AUTOMATION_TRIGGER_EVENTS as readonly string[]).includes(value);
}

export function isAutomationActionType(value: string): value is AutomationActionType {
  return (AUTOMATION_ACTION_TYPES as readonly string[]).includes(value);
}
