/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client'

import { Input } from '@/components/ui/input'

export interface TriggerGoalDraft {
  field: string
  operator: string
  value: string
}

const OPERATORS = [
  'equals', 'not_equals', 'contains', 'not_contains',
  'greater_than', 'less_than', 'is_empty', 'is_not_empty',
] as const

/**
 * Trigger policy fields for the workflow header (#4758):
 * re-enrollment and the exit goal that stops a record re-entering.
 * Extracted from the builder so its 500-line ratchet has room.
 */
export function WorkflowTriggerPolicy({
  allowReenrollment,
  goal,
  onAllowReenrollmentChange,
  onGoalChange,
}: {
  allowReenrollment: boolean
  goal: TriggerGoalDraft | null
  onAllowReenrollmentChange: (value: boolean) => void
  onGoalChange: (value: TriggerGoalDraft | null) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-xs whitespace-nowrap">
        <input
          type="checkbox"
          checked={allowReenrollment}
          onChange={(e) => onAllowReenrollmentChange(e.target.checked)}
        />
        Re-enroll
      </label>

      <Input
        aria-label="Exit goal field"
        value={goal?.field ?? ''}
        onChange={(e) => onGoalChange({
          field: e.target.value,
          operator: goal?.operator ?? 'equals',
          value: goal?.value ?? '',
        })}
        placeholder="Exit when field…"
        className="h-8 w-40 text-xs"
      />

      {goal?.field ? (
        <>
          <select
            aria-label="Exit goal operator"
            value={goal.operator}
            onChange={(e) => onGoalChange({ ...goal, operator: e.target.value })}
            className="h-8 rounded-md border border-border bg-background px-2 text-xs"
          >
            {OPERATORS.map((operator) => (
              <option key={operator} value={operator}>{operator.replace(/_/g, ' ')}</option>
            ))}
          </select>
          <Input
            aria-label="Exit goal value"
            value={goal.value}
            onChange={(e) => onGoalChange({ ...goal, value: e.target.value })}
            placeholder="value"
            className="h-8 w-28 text-xs"
          />
        </>
      ) : null}
    </div>
  )
}

/** The `trigger_config` both builders save, from the pickers and the policy. */
export function buildTriggerConfig(input: {
  triggerType: string
  entity: string
  event: string
  cron: string
  allowReenrollment: boolean
  goal: TriggerGoalDraft | null
}): Record<string, unknown> {
  return {
    ...(input.triggerType === 'event' ? { entity: input.entity, event: input.event } : {}),
    ...(input.triggerType === 'schedule' ? { cron: input.cron.trim() } : {}),
    ...(input.allowReenrollment ? {} : { allow_reenrollment: false }),
    ...(input.goal?.field.trim()
      ? { goal: { field: input.goal.field.trim(), operator: input.goal.operator, value: input.goal.value } }
      : {}),
  };
}
