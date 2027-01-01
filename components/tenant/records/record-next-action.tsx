/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * Shared "Next action" block for record pages (#4710).
 *
 * Answers "what is the next action?" above the fold from the existing
 * per-record endpoints:
 *   - pending follow-ups (contact_id / lead_id / deal_id),
 *   - open tasks (contact_id),
 *   - warming replies that still need an answer (contact_id).
 *
 * Empty and failed are different states: a refused read is named, never shown
 * as "nothing to do".
 */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, MessageSquare } from 'lucide-react';
import { fetchJsonSafe, type FetchJsonResult } from '@/lib/fetch-json';

type EntityType = 'contact' | 'lead' | 'deal';

interface FollowUpRow { id: string; title: string; dueDate?: string | null }
interface TaskRow { id: string; title: string; due_date?: string | null; completed?: boolean | null }
interface ReplyRow {
  id: string;
  intent?: string | null;
  aiSummary?: string | null;
  requiresFollowUp?: boolean | null;
  followUpCreated?: boolean | null;
  receivedAt?: string | null;
}

type Outcome<T> =
  | { status: 'ok'; rows: T[] }
  | { status: 'error'; message: string }
  | { status: 'skipped' };

function toOutcome<T>(res: FetchJsonResult<{ data?: T[] }>): Outcome<T> {
  if (res.status === 'ok') return { status: 'ok', rows: res.data.data ?? [] };
  // A 403/404 means this role or plan doesn't have the source (e.g. a sales rep
  // without automations, so no lead-warming replies). That is "nothing to show",
  // not a failure; only real outages get the warning.
  if (res.status === 'error' && (res.statusCode === 403 || res.statusCode === 404)) return { status: 'skipped' };
  if (res.status === 'error') return { status: 'error', message: res.message };
  return { status: 'skipped' };
}

const EMPTY_OK = { status: 'ok' as const, data: { data: [] as unknown[] } };
const SCOPE_PARAM: Record<EntityType, string> = { contact: 'contact_id', lead: 'lead_id', deal: 'deal_id' };
const FOLLOW_UP_HREF = '/tenant/follow-ups';
const TASK_HREF = '/tenant/tasks';

interface Props {
  entityType: EntityType;
  entityId: string;
  contactId?: string | null;
  contactEmail?: string | null;
}

export default function RecordNextAction({ entityType, entityId, contactId, contactEmail }: Props) {
  const [followUps, setFollowUps] = useState<Outcome<FollowUpRow>>({ status: 'skipped' });
  const [tasks, setTasks] = useState<Outcome<TaskRow>>({ status: 'skipped' });
  const [replies, setReplies] = useState<Outcome<ReplyRow>>({ status: 'skipped' });
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async (signal: AbortSignal) => {
    const scope = `${SCOPE_PARAM[entityType]}=${encodeURIComponent(entityId)}`;
    const followUpRes = await fetchJsonSafe<{ data?: FollowUpRow[] }>(
      `/api/tenant/follow-ups?status=pending&limit=1&${scope}`, { credentials: 'include', signal });
    const taskRes = contactId
      ? await fetchJsonSafe<{ data?: TaskRow[] }>(
          `/api/tenant/tasks?limit=20&contact_id=${encodeURIComponent(contactId)}`, { credentials: 'include', signal })
      : EMPTY_OK;
    const replyRes = contactId
      ? await fetchJsonSafe<{ data?: ReplyRow[] }>(
          `/api/tenant/lead-warming/replies?limit=20&contact_id=${encodeURIComponent(contactId)}`, { credentials: 'include', signal })
      : EMPTY_OK;

    if (signal.aborted) return;
    setFollowUps(toOutcome(followUpRes));
    setTasks(toOutcome(taskRes as FetchJsonResult<{ data?: TaskRow[] }>));
    setReplies(toOutcome(replyRes as FetchJsonResult<{ data?: ReplyRow[] }>));
    setLoading(false);
  }, [entityType, entityId, contactId]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void load(controller.signal);
    return () => controller.abort();
  }, [load, reloadKey]);

  const isTaskRow = (row: FollowUpRow | TaskRow): row is TaskRow => 'due_date' in row;
  const dueOf = (row: FollowUpRow | TaskRow): string =>
    (isTaskRow(row) ? row.due_date : row.dueDate) ?? '';
  const nextFollowUp = followUps.status === 'ok' ? followUps.rows[0] : undefined;
  const nextTask = tasks.status === 'ok'
    ? [...tasks.rows].filter((t) => !t.completed).sort((a, b) => Date.parse(dueOf(a)) - Date.parse(dueOf(b)))[0]
    : undefined;
  const nextItem = [nextFollowUp, nextTask]
    .filter((row): row is FollowUpRow | TaskRow => Boolean(row))
    .sort((a, b) => Date.parse(dueOf(a)) - Date.parse(dueOf(b)))[0];
  const nextDue = nextItem ? dueOf(nextItem) : '';
  const pendingReply = replies.status === 'ok'
    ? replies.rows.find((r) => r.requiresFollowUp && !r.followUpCreated)
    : undefined;
  const failures = [followUps, tasks, replies].filter((o): o is { status: 'error'; message: string } => o.status === 'error');

  return (
    <section aria-labelledby="record-next-action" className="admin-card p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 id="record-next-action" className="text-sm font-bold flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5" /> Next action
        </h2>
        {failures.length > 0 && (
          <span className="text-[11px] font-semibold text-amber-600 flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" /> some sources could not load
          </span>
        )}
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground mt-2">Checking what needs you…</p>
      ) : (
        <div className="mt-3 space-y-2">
          {pendingReply && (
            <div className="flex items-center gap-2 rounded-lg border border-border/70 p-3">
              <MessageSquare className="w-4 h-4 text-violet-600 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Reply waiting</p>
                <p className="text-xs text-muted-foreground truncate">
                  {pendingReply.aiSummary || pendingReply.intent || 'A reply needs an answer'}
                </p>
              </div>
              {contactEmail ? (
                <a href={`mailto:${contactEmail}`} className="inline-flex items-center gap-1 px-3 min-h-11 rounded-lg text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/30 transition-colors">
                  Reply <ArrowRight className="w-3 h-3" />
                </a>
              ) : contactId ? (
                <Link href={`/tenant/contacts/${contactId}`} className="inline-flex items-center gap-1 px-3 min-h-11 rounded-lg text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/30 transition-colors">
                  Open <ArrowRight className="w-3 h-3" />
                </Link>
              ) : null}
            </div>
          )}

          {nextItem && (
            <div className="flex items-center gap-2 rounded-lg border border-border/70 p-3">
              <Clock className="w-4 h-4 text-amber-600 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{nextItem.title}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {nextDue ? `Due ${new Date(nextDue).toLocaleString()}` : 'No due date'}
                </p>
              </div>
              <Link href={nextItem === nextTask && nextTask ? `${TASK_HREF}/${nextTask.id}` : FOLLOW_UP_HREF} className="inline-flex items-center gap-1 px-3 min-h-11 rounded-lg text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/30 transition-colors">
                Open <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
          )}

          {!pendingReply && !nextItem && failures.length === 0 && (
            <p className="text-xs text-muted-foreground flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Nothing needs you on this record right now.
            </p>
          )}

          {failures.map((f) => (
            <p key={f.message} className="text-xs text-amber-700 dark:text-amber-400">
              Could not load a source: {f.message}
            </p>
          ))}

          {failures.length > 0 && (
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="text-xs font-semibold text-violet-600 hover:underline"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </section>
  );
}
