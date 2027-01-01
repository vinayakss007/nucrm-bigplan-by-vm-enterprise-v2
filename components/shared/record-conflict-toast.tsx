/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import toast from 'react-hot-toast';
import { RecordConflictError } from '@/lib/fetch-json';

export const RECORD_CONFLICT_TOAST_ID = 'record-conflict';
export const RECORD_CONFLICT_TEXT = 'This record was changed by someone else.';

/**
 * Report a failed record save. A {@link RecordConflictError} (H3 audit: the
 * server refused a stale `expectedUpdatedAt`) gets a sticky message with a
 * Reload button, so the user sees the other person's change instead of
 * overwriting it. Anything else shows the server's message or `fallback`.
 */
export function showSaveError(
  err: unknown,
  fallback: string,
  reload: () => void = () => window.location.reload(),
): void {
  if (err instanceof RecordConflictError) {
    toast.error(
      (t) => (
        <span className="flex items-center gap-3">
          <span>{RECORD_CONFLICT_TEXT} Reload to see the latest version before saving again.</span>
          <button
            type="button"
            className="shrink-0 rounded-md border border-border px-2 py-1 text-xs font-semibold hover:bg-accent"
            onClick={() => {
              toast.dismiss(t.id);
              reload();
            }}
          >
            Reload
          </button>
        </span>
      ),
      { id: RECORD_CONFLICT_TOAST_ID, duration: Infinity },
    );
    return;
  }
  toast.error(err instanceof Error && err.message ? err.message : fallback);
}
