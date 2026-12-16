/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client'

import { Input } from '@/components/ui/input'
import type { SendWindow } from '@/lib/cron/send-window'

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DEFAULT_WINDOW: SendWindow = { start_hour: 9, end_hour: 18, days: [1, 2, 3, 4, 5] }

/**
 * Sequence-level delivery window (#4759). Stored on
 * `sequences.metadata.send_window`; the cron defers a due step to the next
 * opening instead of sending outside it. UTC, because that is what the cron
 * compares against.
 */
export function SequenceSendWindow({
  value,
  onChange,
}: {
  value: SendWindow | null
  onChange: (value: SendWindow | null) => void
}) {
  const enabled = value !== null
  const window = value ?? DEFAULT_WINDOW
  const patch = (updates: Partial<SendWindow>) => onChange({ ...window, ...updates })

  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => onChange(e.target.checked ? DEFAULT_WINDOW : null)}
        />
        Only send during a window (UTC)
      </label>

      {enabled && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-1.5">
            From
            <Input
              type="number" min={0} max={23} value={window.start_hour}
              onChange={(e) => patch({ start_hour: parseInt(e.target.value) || 0 })}
              className="w-20"
            />
          </label>
          <label className="flex items-center gap-1.5">
            To
            <Input
              type="number" min={0} max={23} value={window.end_hour}
              onChange={(e) => patch({ end_hour: parseInt(e.target.value) || 0 })}
              className="w-20"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {DAY_LABELS.map((label, day) => (
              <label key={day} className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={window.days.includes(day)}
                  onChange={(e) => patch({
                    days: e.target.checked
                      ? [...window.days, day].sort((a, b) => a - b)
                      : window.days.filter((d) => d !== day),
                  })}
                />
                {label}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
