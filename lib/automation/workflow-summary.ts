/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One-sentence preview of a workflow (#4737).
 *
 * Workflow UX guidance is consistent: a user must be able to read what an
 * automation will do before enabling it. The builder already stores the
 * trigger as `{ entity, event }` and every step as a node with a `nodeType`,
 * so the sentence is derived, never hand-written.
 */
import {
  DEFAULT_TRIGGER_EVENT,
  TRIGGER_KIND_LABELS,
  triggerEventLabel,
} from './workflow-trigger';
import { AUTOMATION_ACTION_LABELS } from './vocabulary';

export interface SummaryNode {
  data?: {
    nodeType?: string;
    label?: string;
  };
}

/** `action_send_email` → `Send Email`; unknown types are humanized, not hidden. */
function actionLabel(nodeType: string): string {
  const raw = nodeType.replace(/^action_/, '');
  return AUTOMATION_ACTION_LABELS[raw] ?? raw.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function workflowSummary(
  triggerType: string,
  triggerEvent: string | null,
  nodes: readonly SummaryNode[],
): string {
  const trigger = triggerType === 'event'
    ? (triggerEvent
        ? triggerEventLabel(triggerEvent) ?? triggerEvent
        : triggerEventLabel(DEFAULT_TRIGGER_EVENT) ?? 'an event')
    : TRIGGER_KIND_LABELS[triggerType as keyof typeof TRIGGER_KIND_LABELS] ?? triggerType;

  const steps = [...new Set(
    nodes
      .map((n) => n.data?.nodeType)
      .filter((t): t is string => typeof t === 'string' && t.startsWith('action_'))
      .map(actionLabel),
  )];

  return steps.length > 0
    ? `When ${trigger}: ${steps.join(' → ')}.`
    : `When ${trigger}: no action yet.`;
}
