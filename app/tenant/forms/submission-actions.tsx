/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useRouter } from 'next/navigation';
import { ChevronRight, Copy } from 'lucide-react';
import toast from 'react-hot-toast';

export interface SubmissionActionRecord {
  id: string;
  first_name?: string;
  last_name?: string;
  contact_email?: string;
  contact_id?: string;
  data?: Record<string, unknown>;
  created_at: string;
}

function payloadFor(sub: SubmissionActionRecord) {
  return {
    submission_id: sub.id,
    contact_id: sub.contact_id ?? null,
    contact_name: [sub.first_name, sub.last_name].filter(Boolean).join(' ') || null,
    contact_email: sub.contact_email || null,
    submitted_at: sub.created_at,
    data: sub.data ?? {},
  };
}

const actionBtn =
  'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-[11px] font-medium transition-colors';

/**
 * Action row for a single form submission: copy the full payload, or jump to
 * Contacts / Leads / Deals / Tasks with the payload on the clipboard so the
 * user can create the record without retyping anything.
 */
export default function SubmissionActions({
  sub,
  onDismiss,
}: {
  sub: SubmissionActionRecord;
  onDismiss: () => void;
}) {
  const router = useRouter();

  const copyData = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payloadFor(sub), null, 2));
      toast.success('Submission data copied');
    } catch {
      toast.error('Could not copy submission data');
    }
  };

  /** Copy just the raw values, close the dialog, then navigate. */
  const copyValuesAndGo = (path: string, message: string) => {
    void navigator.clipboard.writeText(JSON.stringify(sub.data ?? {}, null, 2)).catch(() => undefined);
    onDismiss();
    router.push(path);
    toast.success(message);
  };

  return (
    <div className="mt-4 rounded-xl border border-border bg-background/60 p-3 space-y-3">
      <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Use this submission</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={copyData} className={actionBtn}>
          <Copy className="w-3 h-3" /> Copy all data
        </button>
        {sub.contact_id ? (
          <button
            type="button"
            onClick={() => {
              onDismiss();
              router.push(`/tenant/contacts/${sub.contact_id}`);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 text-[11px] font-medium transition-colors dark:border-violet-800 dark:bg-violet-950/30 dark:text-violet-300"
          >
            View contact <ChevronRight className="w-3 h-3" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => copyValuesAndGo('/tenant/contacts', 'Submission data copied. Create or open the matching contact in Contacts.')}
            className={actionBtn}
          >
            Use for contact <ChevronRight className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={() => copyValuesAndGo('/tenant/leads', 'Submission data copied. Create a lead from this data in Leads.')}
          className={actionBtn}
        >
          Use as lead <ChevronRight className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => copyValuesAndGo('/tenant/deals', 'Submission data copied. Create a deal from this data in Deals.')}
          className={actionBtn}
        >
          Use for deal <ChevronRight className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => copyValuesAndGo('/tenant/tasks', 'Submission data copied. Create a follow-up task in Tasks.')}
          className={actionBtn}
        >
          Create follow-up task <ChevronRight className="w-3 h-3" />
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        One submission can be used in multiple ways (contact, lead, deal, task). Copy data keeps the full payload
        available while you work.
      </p>
    </div>
  );
}
