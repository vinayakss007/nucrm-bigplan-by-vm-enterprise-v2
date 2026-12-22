/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { extractTemplateVariables } from '@/lib/plugins/template-vars';

interface TestableAction {
  id: string;
  path: string;
  bodyTemplate?: string;
}

interface ActionOutcome {
  success: boolean;
  data?: unknown;
  error?: string;
  responseStatus?: number;
  durationMs?: number;
}

/**
 * Runs one plugin action. When the action's path/body template declares
 * `{{variables}}`, it asks for their values first; with none it stays the
 * one-click Test it always was. The response is shown inline, not only as a
 * toast: debugging an integration needs the body, not just green/red.
 */
export function ActionTester({ pluginId, action }: { pluginId: string; action: TestableAction }) {
  const variables = extractTemplateVariables(action.path, action.bodyTemplate);
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);

  const run = async () => {
    setRunning(true);
    setOutcome(null);
    try {
      const result = await fetchJsonOrThrow<ActionOutcome>(
        `/api/tenant/plugins/${pluginId}/execute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: action.id, params: values }),
        }
      );
      setOutcome(result);
      if (result.success) toast.success('Action executed successfully');
      else toast.error(result.error ?? 'Action failed');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Action failed';
      setOutcome({ success: false, error: message });
      toast.error(message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-2">
        {variables.length > 0 && (
          <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-xs text-violet-600 hover:text-violet-700 font-medium">
            Test
          </button>
        )}
        {variables.length === 0 && (
          <button onClick={run} disabled={running} className="text-xs text-violet-600 hover:text-violet-700 font-medium disabled:opacity-50">
            {running ? 'Running…' : 'Test'}
          </button>
        )}
      </div>

      {variables.length > 0 && open && (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {variables.map((name) => (
            <input
              key={name}
              aria-label={name}
              placeholder={name}
              value={values[name] ?? ''}
              onChange={(e) => setValues((prev) => ({ ...prev, [name]: e.target.value }))}
              className="w-24 px-2 py-1 rounded border border-border bg-background text-[11px]"
            />
          ))}
          <button onClick={run} disabled={running} className="px-2 py-1 rounded bg-violet-600 text-white text-[11px] font-medium disabled:opacity-50">
            {running ? '…' : 'Run'}
          </button>
        </div>
      )}

      {outcome && (
        <div className="w-full max-w-md rounded-lg border border-border bg-muted/30 p-2 text-left">
          <p className="text-[11px] font-medium text-muted-foreground">
            {outcome.success ? 'Success' : 'Failed'}
            {outcome.responseStatus ? ` · HTTP ${outcome.responseStatus}` : ''}
            {outcome.durationMs !== undefined ? ` · ${outcome.durationMs}ms` : ''}
          </p>
          <pre className="mt-1 max-h-40 overflow-auto text-[11px] whitespace-pre-wrap break-words">
            {outcome.error ?? JSON.stringify(outcome.data ?? null, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
