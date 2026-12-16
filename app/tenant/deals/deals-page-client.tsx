/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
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
  selectedPipelineId: string | null;
}

export default function DealsPageClient({ initialDeals, stages, contacts, companies, teamMembers, permissions, defaultView, pipelines, selectedPipelineId }: Props) {
  const [view, setView] = useState<'kanban' | 'table'>(
    (defaultView === 'kanban' || defaultView === 'card') ? 'kanban' : 'table'
  );
  const router = useRouter();
  const pathname = usePathname();
  const [switchingPipeline, startPipelineTransition] = useTransition();

  const changePipeline = (pipelineId: string) => {
    startPipelineTransition(() => {
      router.push(`${pathname}?pipeline=${encodeURIComponent(pipelineId)}`);
    });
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

        {/* #4771: the page is pinned to one pipeline at a time; this is how a
            user reaches the others (previously only the default existed). */}
        {pipelines.length > 1 && (
          <select
            aria-label="Pipeline"
            value={selectedPipelineId ?? ''}
            onChange={(e) => changePipeline(e.target.value)}
            disabled={switchingPipeline}
            className="ml-auto px-3 py-1.5 text-sm rounded-md border border-border bg-background focus:outline-none focus:ring-2 focus:ring-violet-500 disabled:opacity-60"
          >
            {pipelines.map((pipeline) => (
              <option key={pipeline.id} value={pipeline.id}>
                {pipeline.name}{pipeline.isDefault ? ' (default)' : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {view === 'kanban' ? (
        <DealsKanban
          initialDeals={initialDeals} stages={stages} contacts={contacts} companies={companies}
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
