/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client'

import {
  TRIGGER_KIND_LABELS,
  WORKFLOW_TRIGGER_EVENTS,
  WORKFLOW_TRIGGER_TYPES,
  isWorkflowTriggerType,
  type WorkflowTriggerType,
} from '@/lib/automation/workflow-trigger'

interface Props {
  triggerType: WorkflowTriggerType
  triggerEvent: string
  scheduleCron: string
  onKindChange: (kind: WorkflowTriggerType) => void
  onEventChange: (event: string) => void
  onScheduleCronChange: (cron: string) => void
}

const CONTROL_CLASS =
  'px-3 py-1.5 text-sm rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-violet-500'

/**
 * Trigger pickers for the workflow builder header.
 *
 * Extracted from `workflow-builder.tsx` (#4754) so the builder file stays inside
 * its size ratchet while adding the schedule expression field. The cron value
 * is stored in `trigger_config.cron` and executed by
 * `cron/run-scheduled-workflows`; UTC, five fields (see `lib/automation/cron-match`).
 */
export function WorkflowTriggerControls({
  triggerType,
  triggerEvent,
  scheduleCron,
  onKindChange,
  onEventChange,
  onScheduleCronChange,
}: Props) {
  return (
    <>
      <select
        aria-label="Trigger kind"
        value={triggerType}
        onChange={e => {
          if (!isWorkflowTriggerType(e.target.value)) return
          onKindChange(e.target.value)
        }}
        className={CONTROL_CLASS}
      >
        {WORKFLOW_TRIGGER_TYPES.map(kind => (
          <option key={kind} value={kind}>{TRIGGER_KIND_LABELS[kind]}</option>
        ))}
      </select>

      {triggerType === 'event' && (
        <select
          aria-label="Trigger event"
          value={triggerEvent}
          onChange={e => onEventChange(e.target.value)}
          className={CONTROL_CLASS}
        >
          {/* A stored event the palette no longer offers must still render,
              or the select would silently display the first option. */}
          {!WORKFLOW_TRIGGER_EVENTS.some(t => `${t.entity}.${t.event}` === triggerEvent) && (
            <option value={triggerEvent}>{triggerEvent}</option>
          )}
          {WORKFLOW_TRIGGER_EVENTS.map(({ entity, event, label }) => (
            <option key={`${entity}.${event}`} value={`${entity}.${event}`}>{label}</option>
          ))}
        </select>
      )}

      {triggerType === 'schedule' && (
        <input
          aria-label="Schedule (cron, UTC)"
          value={scheduleCron}
          onChange={e => onScheduleCronChange(e.target.value)}
          placeholder="0 9 * * *"
          className={CONTROL_CLASS}
        />
      )}
    </>
  )
}
