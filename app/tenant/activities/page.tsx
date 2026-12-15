/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { useApiQuery } from '@/lib/query/client';
import { Button } from '@/components/ui/button';
import InlineErrorState from '@/components/shared/inline-error-state';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { EmptyState } from '@/components/shared/empty-state';
import { formatDateTimeShort } from '@/lib/utils';

interface ActivityItem {
  id: string;
  // The API answers camelCase rows; older shapes used snake_case. `action` is
  // nullable for rows written without one (e.g. offer_sent).
  action?: string | null;
  eventType?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  userId?: string | null;
  userName?: string | null;
  description?: string | null;
  createdAt?: string | null;
  entity_type?: string;
  entity_id?: string;
  user_id?: string;
  user_name?: string;
  created_at?: string;
}

// API responses vary ({data} | {activities} | []); normalize.
interface ActivitiesResponse { data?: ActivityItem[] }

/** Read a row field from either the current camelCase or the legacy snake_case shape. */
function pick(a: ActivityItem, camel: keyof ActivityItem, snake: keyof ActivityItem): string | null {
  const value = a[camel] ?? a[snake];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Never returns null: `action` is nullable, and the color helper used to crash on it. */
function actionLabel(a: ActivityItem): string {
  const value = a.action ?? a.eventType;
  return typeof value === 'string' && value.length > 0 ? value : 'activity';
}

function createdAtLabel(a: ActivityItem): string {
  const raw = pick(a, 'createdAt', 'created_at');
  // en-US pinned: bare toLocaleString() renders one string during prerender
  // (server locale) and another after hydration (#4496's class).
  return raw ? formatDateTimeShort(raw) : '—';
}

export default function ActivitiesPage() {
  const [offset, setOffset] = useState(0);
  const limit = 50;

  // #1328: TanStack Query — offset is part of the queryKey, so paging back and
  // forth is instant from cache and keepPreviousData avoids a loading flash.
  //
  // #2829: `error` was bound and spent entirely on a `useEffect` toast, while the
  // page answered the refusal with "No activity yet" and a description promising
  // that created deals, updated contacts and sent emails will appear here as the
  // team works. The activity log is the record of what the workspace has already
  // done, so the false "none" reads as "nothing has happened".
  const { data, isLoading, error, refetch } = useApiQuery<ActivitiesResponse | ActivityItem[]>(
    ['tenant', 'activities', offset, limit],
    `/api/tenant/activities?limit=${limit}&offset=${offset}`,
    { placeholderData: (prev) => prev },
  );
  const activities: ActivityItem[] = Array.isArray(data)
    ? data
    : data?.data ?? [];

  // #2872: `error` alone could not tell "this read never answered" from "this read
  // answered and then refused", and TanStack Query keeps `data` through the second —
  // which is the reachable state here because `offset` is part of the key. Paging to
  // page 2 hands page 1's rows to the new key through `placeholderData`, so a refused
  // page-2 read swapped the rows for an outage card while the header still said
  // "Page 2", and a refused reload of the page that had already answered lost the log
  // outright.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const loading = isLoading;

  const actionColor = (action: string) => {
    if (action.includes('create')) return 'bg-green-500';
    if (action.includes('update') || action.includes('edit')) return 'bg-blue-500';
    if (action.includes('delete') || action.includes('remove')) return 'bg-red-500';
    return 'bg-gray-400';
  };

  if (loading) return <div className="p-6 animate-pulse"><div className="h-8 bg-muted rounded w-48 mb-4" /><div className="space-y-3">{[1,2,3,4,5].map(i => <div key={i} className="h-12 bg-muted rounded" />)}</div></div>;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Activities</h1>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>
            <ChevronLeft className="w-4 h-4" />Prev
          </Button>
          <span className="text-sm text-muted-foreground">Page {Math.floor(offset / limit) + 1}</span>
          <Button variant="outline" size="sm" disabled={activities.length < limit} onClick={() => setOffset(offset + limit)}>
            Next<ChevronRight className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the entries below are the last read: ${reason}. The page number above may not match these entries — paging kept the previous read's rows while this one failed.`}
          onRetry={refetch}
        />
      )}
      {failed ? (
        <InlineErrorState
          message={`Failed to load the activity log: ${reason}`}
          onRetry={refetch}
        />
      ) : activities.length === 0 ? (
        <EmptyState
          type="generic"
          title="No activity yet"
          description="Actions across your workspace — created deals, updated contacts, sent emails — will appear here as your team works."
        />
      ) : (
        <div className="space-y-1">
          {activities.map(a => {
            const entity = pick(a, 'entityType', 'entity_type');
            const actor = pick(a, 'userName', 'user_name');
            return (
            <div key={a.id} className="flex items-start gap-3 p-3 hover:bg-muted/50 rounded-lg transition-colors">
              <div className={`w-2 h-2 rounded-full mt-2 flex-shrink-0 ${actionColor(actionLabel(a))}`} />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-sm">{actionLabel(a)}</span>
                  {entity && <span className="text-xs px-1.5 py-0.5 bg-muted rounded">{entity}</span>}
                </div>
                {a.description && <p className="text-sm text-muted-foreground mt-0.5 truncate">{a.description}</p>}
                <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                  {actor && <span>{actor}</span>}
                  <span>{createdAtLabel(a)}</span>
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
