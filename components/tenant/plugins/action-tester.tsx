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

/**
 * Runs one plugin action. When the action's path/body template declares
 * `{{variables}}`, it asks for their values first; with none it stays the
 * one-click Test it always was.
 */
export function ActionTester({ pluginId, action }: { pluginId: string; action: TestableAction }) {
  const variables = extractTemplateVariables(action.path, action.bodyTemplate);
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    try {
      const result = await fetchJsonOrThrow<{ success: boolean; error?: string }>(
        `/api/tenant/plugins/${pluginId}/execute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: action.id, params: values }),
        }
      );
      if (result.success) toast.success('Action executed successfully');
      else toast.error(result.error ?? 'Action failed');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setRunning(false);
    }
  };

  if (variables.length === 0) {
    return (
      <button onClick={run} disabled={running} className="text-xs text-violet-600 hover:text-violet-700 font-medium disabled:opacity-50">
        {running ? 'Running…' : 'Test'}
      </button>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-xs text-violet-600 hover:text-violet-700 font-medium">
        Test
      </button>
      {open && (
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
    </div>
  );
}
