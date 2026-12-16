/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import DealsDataTable from '@/components/tenant/deals-data-table';
import DealsKanban from '@/components/tenant/deals-kanban';
import { cn } from '@/lib/utils';
import type {
  DealRow,
  DealStageOption,
  DealContactOption,
  DealCompanyOption,
  DealTeamMemberOption,
  DealPipelineOption,
  DealPermissions,
} from './types';

interface Props {
  initialDeals: DealRow[];
  stages: DealStageOption[];
  contacts: DealContactOption[];
  companies: DealCompanyOption[];
  teamMembers: DealTeamMemberOption[];
  permissions: DealPermissions;
  defaultView?: string;
  pipelines: DealPipelineOption[];
  savedPipelineId?: string | null;
}

export default function DealsPageClient({
  initialDeals, stages, contacts, companies, teamMembers, permissions,
  defaultView, pipelines, savedPipelineId,
}: Props) {
  const [view, setView] = useState<'kanban' | 'table'>(
    (defaultView === 'kanban' || defaultView === 'card') ? 'kanban' : 'table'
  );
  // #4771: the selector starts on the user's saved pipeline, then the
  // workspace default, then whatever pipeline exists. Stages are filtered to
  // the selection, which is what makes deals from other pipelines visible
  // (the kanban groups by stage id) instead of silently vanishing.
  const initialPipelineId = savedPipelineId && pipelines.some(p => p.id === savedPipelineId)
    ? savedPipelineId
    : (pipelines.find(p => p.isDefault) ?? pipelines[0])?.id ?? '';
  const [pipelineId, setPipelineId] = useState(initialPipelineId);
  const pipelineStages = useMemo(
    () => stages.filter(s => s.pipelineId === pipelineId),
    [stages, pipelineId],
  );

  const choosePipeline = (id: string) => {
    setPipelineId(id);
    // Persisted per user; the deals page reads it back on the next load.
    fetch('/api/user/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deals_pipeline_id: id }),
    }).then((res) => {
      if (!res.ok) toast.error('Pipeline choice could not be saved');
    }).catch(() => toast.error('Pipeline choice could not be saved'));
  };

  return (
    <>
      <div className="flex items-center gap-2 mb-4">
        <button
          onClick={() => setView('kanban')}
          className={cn(
            'px-3 py-1.5 text-sm font-medium rounded-md transition-colors',
            view === 'kanban'
              ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400'
              : 'text-muted-foreground hover:bg-secondary'
          )}
        >
          Kanban
        </button>
        <button
          onClick={() => setView('table')}
          className={cn(
            'px-3 py-1.5 text-sm font-medium rounded-md transition-colors',
            view === 'table'
              ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400'
              : 'text-muted-foreground hover:bg-secondary'
          )}
        >
          Table
        </button>

        {pipelines.length > 1 && (
          <label className="ml-auto flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Pipeline</span>
            <select
              value={pipelineId}
              onChange={(e) => choosePipeline(e.target.value)}
              className="px-3 py-1.5 rounded-md border border-border bg-background text-sm"
            >
              {pipelines.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {view === 'kanban' ? (
        <DealsKanban
          initialDeals={initialDeals} stages={pipelineStages} contacts={contacts} companies={companies}
          teamMembers={teamMembers} permissions={permissions}
        />
      ) : (
        <DealsDataTable
          initialDeals={initialDeals} contacts={contacts} companies={companies}
          teamMembers={teamMembers} permissions={permissions}
        />
      )}
    </>
  );
}
