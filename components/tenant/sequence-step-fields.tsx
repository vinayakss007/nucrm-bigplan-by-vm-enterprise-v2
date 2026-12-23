/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client'

import { Input } from '@/components/ui/input'
import type { SequenceStep } from './sequence-builder'

/**
 * Expanded editor for one sequence step (#4759). Extracted from
 * `sequence-builder.tsx` so that file stays under the 500-line ratchet.
 */
export function SequenceStepFields({ id, step, onUpdate }: {
  id: string
  step: SequenceStep
  onUpdate: (updates: Partial<SequenceStep>) => void
}) {
  return (
    <div className="p-4 space-y-4">
          {/* Delay Settings */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor={`seq-wait-days-${id}`} className="block text-xs font-medium text-muted-foreground mb-1.5">Wait (days)</label>
              <Input id={`seq-wait-days-${id}`} type="number" min="0" value={step.delay_days || 0}
                onChange={(e) => onUpdate({ delay_days: parseInt(e.target.value) || 0 })} />
            </div>
            <div>
              <label htmlFor={`seq-wait-hours-${id}`} className="block text-xs font-medium text-muted-foreground mb-1.5">Wait (hours)</label>
              <Input id={`seq-wait-hours-${id}`} type="number" min="0" max="23" value={step.delay_hours || 0}
                onChange={(e) => onUpdate({ delay_hours: parseInt(e.target.value) || 0 })} />
            </div>
          </div>

          {/* Branch target (#4759) */}
          <div>
            <label htmlFor={`seq-goto-${id}`} className="block text-xs font-medium text-muted-foreground mb-1.5">After this step, jump to step # (optional)</label>
            <Input id={`seq-goto-${id}`} type="number" min="1" value={step.goto_step || ''}
              onChange={(e) => onUpdate({ goto_step: parseInt(e.target.value) || undefined })} />
          </div>

          {/* Email fields */}
          {step.type === 'email' && (
            <>
              <div>
                <label htmlFor="seq-subject" className="block text-xs font-medium text-muted-foreground mb-1.5">Subject *</label>
                <Input id="seq-subject" value={step.subject || ''} onChange={(e) => onUpdate({ subject: e.target.value })} placeholder="Email subject line" />
              </div>
              <div>
                <label htmlFor="seq-body" className="block text-xs font-medium text-muted-foreground mb-1.5">Body</label>
                <textarea id="seq-body" value={step.body || ''} onChange={(e) => onUpdate({ body: e.target.value })}
                  placeholder="Email body (supports {{first_name}}, {{company}}, etc.)"
                  className="w-full min-h-[200px] px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
              </div>
              <p className="text-[10px] text-muted-foreground">An unsubscribe link will be automatically injected into all email steps.</p>

              {/* A/B variant B (#4759); variant A is the subject/body above. */}
              <div className="space-y-2 rounded-lg border border-dashed border-border p-3">
                <p className="text-xs font-semibold">A/B variant B (optional)</p>
                <Input value={step.variant_b_subject || ''} onChange={(e) => onUpdate({ variant_b_subject: e.target.value })} placeholder="Variant B subject" />
                <textarea value={step.variant_b_body || ''} onChange={(e) => onUpdate({ variant_b_body: e.target.value })} placeholder="Variant B body"
                  className="w-full min-h-[100px] px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
              </div>
            </>
          )}

          {/* WhatsApp fields */}
          {step.type === 'whatsapp' && (
            <div>
              <label htmlFor={`seq-whatsapp-body-${id}`} className="block text-xs font-medium text-muted-foreground mb-1.5">Message</label>
              <textarea id={`seq-whatsapp-body-${id}`} value={step.body || ''} onChange={(e) => onUpdate({ body: e.target.value })}
                placeholder="WhatsApp message (supports {{first_name}}, {{company}}, etc.)"
                className="w-full min-h-[120px] px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
              <p className="text-[10px] text-muted-foreground">Meta delivers free-form text only inside its 24-hour service window; outside it the step records the provider error and retries.</p>
            </div>
          )}

          {/* Task fields */}
          {step.type === 'task' && (
            <>
              <div>
                <label htmlFor="seq-task-title" className="block text-xs font-medium text-muted-foreground mb-1.5">Task Title *</label>
                <Input id="seq-task-title" value={step.task_title || ''} onChange={(e) => onUpdate({ task_title: e.target.value })} placeholder="e.g., Follow up call" />
              </div>
              <div>
                <label htmlFor={`seq-task-description-${id}`} className="block text-xs font-medium text-muted-foreground mb-1.5">Description</label>
                <textarea id={`seq-task-description-${id}`} value={step.task_description || ''} onChange={(e) => onUpdate({ task_description: e.target.value })}
                  placeholder="Task details"
                  className="w-full min-h-[100px] px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
              </div>
            </>
          )}
    </div>
  )
}
