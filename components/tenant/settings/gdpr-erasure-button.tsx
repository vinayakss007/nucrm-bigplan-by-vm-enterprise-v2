'use client';

import { useState } from 'react';
import { GDPR_ERASURE_CONFIRMATION } from '@/lib/compliance/erasure-guard';

/**
 * Typed confirmation for the irreversible, workspace-wide GDPR erasure. The server enforces the same
 * phrase (lib/compliance/erasure-guard.ts), so this is guidance, not the only gate; unlike confirmThen it
 * cannot be switched off by the "confirm destructive actions: never" preference.
 */
export function GdprErasureButton({ disabled, onConfirm }: { disabled?: boolean; onConfirm: (confirm: string) => void }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const matches = typed.trim() === GDPR_ERASURE_CONFIRMATION;

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} disabled={disabled}
        className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50">
        Request Data Deletion
      </button>
    );
  }
  return (
    <div role="group" aria-labelledby="gdpr-erase-title" className="w-full rounded-md border border-red-300 bg-red-50 p-4 text-sm dark:border-red-800 dark:bg-red-950/40">
      <p id="gdpr-erase-title" className="font-semibold text-red-800 dark:text-red-200">Erase this workspace&apos;s personal data</p>
      <p className="mt-1 text-red-700 dark:text-red-300">
        This immediately and irreversibly anonymizes personal data across the whole workspace (contacts, leads and related records).
        Only the workspace owner can do this. Export first if you need a copy.
      </p>
      <label htmlFor="gdpr-erase-confirm" className="mt-3 block text-red-800 dark:text-red-200">
        Type <code className="font-mono font-semibold">{GDPR_ERASURE_CONFIRMATION}</code> to confirm
      </label>
      <input id="gdpr-erase-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false}
        className="mt-1 w-full rounded-md border border-red-300 bg-white px-3 py-2 font-mono dark:border-red-800 dark:bg-gray-900" />
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={!matches || disabled} onClick={() => { onConfirm(typed.trim()); setOpen(false); setTyped(''); }}
          className="rounded-md bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50">
          Erase personal data
        </button>
        <button type="button" onClick={() => { setOpen(false); setTyped(''); }}
          className="rounded-md border border-gray-300 px-4 py-2 font-medium hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800">
          Cancel
        </button>
      </div>
    </div>
  );
}
