/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import type { ReactNode } from 'react';
import { Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Node config sidebar for the workflow builder (#4757).
 *
 * Extracted from workflow-builder.tsx, which is at its file-size baseline: the
 * approval node's configuration lives here instead of growing the page again.
 * The component is presentational — the builder owns the node state and passes
 * change callbacks.
 */

export interface WorkflowConfigNode {
  id: string;
  data: {
    label: string;
    nodeType: string;
    config: Record<string, unknown>;
  };
}

interface Props {
  node: WorkflowConfigNode;
  onLabelChange: (label: string) => void;
  onConfigChange: (key: string, value: string | number) => void;
  onDelete: () => void;
  onClose: () => void;
}

const inputClass =
  'w-full px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-violet-500';

/** A config value rendered in an input (numbers become their string form). */
function asText(value: string | number | undefined): string {
  return value === undefined ? '' : String(value);
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-muted-foreground mb-1">
        {label}
      </label>
      {children}
    </div>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <Field id={id} label={label}>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
        placeholder={placeholder}
      />
    </Field>
  );
}

export function WorkflowNodeConfigPanel({
  node,
  onLabelChange,
  onConfigChange,
  onDelete,
  onClose,
}: Props) {
  const kind = node.data.nodeType;
  const cfg = node.data.config as Record<string, string | number | undefined>;
  const text = (key: string) => asText(cfg[key]);

  return (
    <div className="w-72 shrink-0 max-w-[85vw] border-l border-border bg-card overflow-y-auto max-md:absolute max-md:right-0 max-md:top-0 max-md:bottom-0 max-md:z-20 max-md:shadow-xl">
      <div className="p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Node Config</h3>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={onDelete}>
              <Trash2 className="w-4 h-4 text-red-500" />
            </Button>
            <Button variant="ghost" size="sm" onClick={onClose}>
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>

        <TextField id="wf-label" label="Label" value={node.data.label} onChange={onLabelChange} />

        {kind === 'action_send_email' && (
          <>
            <TextField
              id="wf-subject"
              label="Subject"
              value={text('subject')}
              onChange={(v) => onConfigChange('subject', v)}
              placeholder="Use {{first_name}} for variables"
            />
            <Field id="wf-body" label="Body">
              <textarea
                id="wf-body"
                value={text('body')}
                onChange={(e) => onConfigChange('body', e.target.value)}
                className={inputClass}
                rows={4}
                placeholder="Email body content"
              />
            </Field>
          </>
        )}

        {kind === 'action_create_task' && (
          <>
            <TextField
              id="wf-task-title"
              label="Task Title"
              value={text('title')}
              onChange={(v) => onConfigChange('title', v)}
              placeholder="Follow up with contact"
            />
            <Field id="wf-priority" label="Priority">
              <select
                id="wf-priority"
                value={text('priority') || 'medium'}
                onChange={(e) => onConfigChange('priority', e.target.value)}
                className={inputClass}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </Field>
          </>
        )}

        {kind === 'action_send_notification' && (
          <>
            <TextField
              id="wf-title"
              label="Title"
              value={text('title')}
              onChange={(v) => onConfigChange('title', v)}
            />
            <Field id="wf-body-2" label="Body">
              <textarea
                id="wf-body-2"
                value={text('body')}
                onChange={(e) => onConfigChange('body', e.target.value)}
                className={inputClass}
                rows={3}
              />
            </Field>
          </>
        )}

        {kind === 'action_add_tag' && (
          <TextField
            id="wf-tag-name"
            label="Tag Name"
            value={text('tag')}
            onChange={(v) => onConfigChange('tag', v)}
            placeholder="tag-name"
          />
        )}

        {kind === 'action_fire_webhook' && (
          <TextField
            id="wf-webhook-url"
            label="Webhook URL"
            value={text('url')}
            onChange={(v) => onConfigChange('url', v)}
            placeholder="https://example.com/webhook"
          />
        )}

        {kind === 'wait' && (
          <Field id="wf-wait-seconds" label="Wait (seconds)">
            <input
              id="wf-wait-seconds"
              type="number"
              value={text('seconds') || 60}
              onChange={(e) => {
                const parsed = parseInt(e.target.value, 10);
                onConfigChange('seconds', Number.isNaN(parsed) ? 0 : parsed);
              }}
              className={inputClass}
            />
          </Field>
        )}

        {kind === 'approval' && (
          <>
            <TextField
              id="wf-approval-title"
              label="Approval title"
              value={text('title')}
              onChange={(v) => onConfigChange('title', v)}
              placeholder="e.g. Discount over 20%"
            />
            <TextField
              id="wf-approver-role"
              label="Approver role"
              value={text('approverRole')}
              onChange={(v) => onConfigChange('approverRole', v)}
              placeholder="e.g. manager"
            />
            <TextField
              id="wf-approver-user"
              label="Approver user (optional)"
              value={text('approverUser')}
              onChange={(v) => onConfigChange('approverUser', v)}
              placeholder="user id"
            />
            <p className="text-xs text-muted-foreground">
              The run pauses here. Connect the <b>approved</b> and <b>rejected</b> outputs to branch it.
            </p>
          </>
        )}

        <div className="pt-2">
          <p className="text-xs text-muted-foreground">
            Variables: <code className="bg-muted px-1 rounded">{'{{first_name}}'}</code>{' '}
            <code className="bg-muted px-1 rounded">{'{{email}}'}</code>{' '}
            <code className="bg-muted px-1 rounded">{'{{company}}'}</code>
          </p>
        </div>
      </div>
    </div>
  );
}
