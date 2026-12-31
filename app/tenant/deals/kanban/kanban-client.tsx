/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, memo, useMemo } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { 
  DndContext, DragOverlay, closestCorners, KeyboardSensor, 
  PointerSensor, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent 
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { 
  Plus, GripVertical, 
  User, Clock, TrendingUp
} from 'lucide-react';
import { cn, formatCurrency, formatRelativeTime } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { normalizeDealRow } from '@/lib/deals/normalize-api-row';
import { isWonStageName } from '@/lib/deals/won-stage';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { useDealClosePrompt } from '@/components/tenant/use-deal-close-prompt';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Deal {
  id: string;
  title: string;
  amount: string | null;
  stageId: string | null;
  stageName?: string;
  closeDate: string | null;
  assignedTo: string | null;
  assignedName?: string;
  contactId: string | null;
  contactName?: string;
  companyName?: string;
  probability: number;
  createdAt: string;
}

interface Stage {
  id: string;
  name: string;
  color: string;
  order: number;
}

const DEFAULT_STAGES: Stage[] = [
  { id: 'lead', name: 'Lead', color: 'bg-slate-400', order: 0 },
  { id: 'qualified', name: 'Qualified', color: 'bg-blue-400', order: 1 },
  { id: 'proposal', name: 'Proposal', color: 'bg-violet-400', order: 2 },
  { id: 'negotiation', name: 'Negotiation', color: 'bg-amber-400', order: 3 },
  { id: 'won', name: 'Won', color: 'bg-emerald-400', order: 4 },
  { id: 'lost', name: 'Lost', color: 'bg-red-400', order: 5 },
];

interface DealCardProps {
  deal: Deal;
  isDragging?: boolean;
}

const DealCard = memo(function DealCard({ deal, isDragging }: DealCardProps) {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: deal.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  // #4227 hydration: `new Date()` in render differs server vs client. Compute
  // overdue after mount so SSR HTML === hydration; not-overdue on first paint.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => { setNow(Date.now()); }, []);
  const isClosedOverdue = !!deal.closeDate && now !== null && new Date(deal.closeDate).getTime() < now;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      className={cn(
        'admin-card p-3 cursor-grab active:cursor-grabbing group hover:border-violet-300 transition-all',
        isDragging && 'opacity-50 shadow-lg rotate-2'
      )}
    >
      <div className="flex items-start gap-2 mb-2">
        <button {...listeners} className="mt-0.5 p-0.5 -ml-1 text-muted-foreground touch-manipulation max-md:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 transition-opacity cursor-grab" aria-label="Drag to reorder">
          <GripVertical className="w-3 h-3" />
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium line-clamp-2">{deal.title}</p>
          {deal.contactName && (
            <p className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
              <User className="w-2.5 h-2.5" /> {deal.contactName}
            </p>
          )}
        </div>
      </div>
      
      <div className="flex items-center justify-between text-xs">
        {deal.amount && (
          <span className="font-semibold text-violet-600">{formatCurrency(parseFloat(deal.amount), workspaceCurrency)}</span>
        )}
        {deal.closeDate && (
          <span className={cn('text-muted-foreground flex items-center gap-1', 
            isClosedOverdue && 'text-red-500 font-medium'
          )}>
            <Clock className="w-3 h-3" />
            {now !== null ? formatRelativeTime(deal.closeDate) : '—'}
          </span>
        )}
      </div>

      <div className="flex items-center justify-between mt-2 pt-2 border-t border-border">
        {deal.probability > 0 && (
          <div className="flex items-center gap-1">
            <div className="w-12 h-1 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
              <div className="h-full bg-violet-500 rounded-full" style={{ width: `${deal.probability}%` }} />
            </div>
            <span className="text-[11px] text-muted-foreground">{deal.probability}%</span>
          </div>
        )}
        {deal.assignedName && (
          <span className="text-[11px] text-muted-foreground">{deal.assignedName.split(' ')[0]}</span>
        )}
      </div>
    </div>
  );
});

const StageColumn = memo(function StageColumn({ stage, deals, _onDealMove }: { stage: Stage; deals: Deal[]; _onDealMove: (dealId: string, newStageId: string) => void }) {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const total = deals.reduce((sum, d) => sum + (parseFloat(d.amount || '0') || 0), 0);

  return (
    <div className="flex-shrink-0 w-72">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className={cn('w-3 h-3 rounded-full', stage.color)} />
          <span className="text-sm font-semibold">{stage.name}</span>
          <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full">{deals.length}</span>
        </div>
      </div>
      
      <div className="space-y-2 min-h-[200px]">
        <SortableContext items={deals.map(d => d.id)} strategy={verticalListSortingStrategy}>
          {deals.map(deal => (
            <DealCard key={deal.id} deal={deal} />
          ))}
        </SortableContext>
        
        {deals.length === 0 && (
          <div className="h-32 border-2 border-dashed border-border rounded-lg flex items-center justify-center text-muted-foreground text-xs">
            No deals
          </div>
        )}
      </div>

      <div className="mt-3 p-2 bg-muted/50 rounded-lg">
        <div className="text-xs text-muted-foreground">Total Value</div>
        <div className="text-lg font-bold">{formatCurrency(total, workspaceCurrency)}</div>
      </div>
    </div>
  );
});

export default function DealsKanbanPage() {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const { promptStageMove, dialog: closePromptDialog } = useDealClosePrompt();
  // #4227 hydration: defer clock-derived `new Date()` to post-mount in list view.
  const [listNow, setListNow] = useState<number | null>(null);
  useEffect(() => { setListNow(Date.now()); }, []);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'kanban' | 'list'>('kanban');
  const { data: res, isLoading, mutate, error: dealsErr } = useSWR('/api/tenant/deals');
  const { data: stagesRes, mutate: mutateStages, error: stagesErr } = useSWR('/api/tenant/pipelines');
  // #4771: the board used to hard-pick the default pipeline; the selector
  // below chooses one, and the choice is saved per user.
  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const { data: prefsRes } = useSWR<{ preferences?: { deals_pipeline_id?: string } }>('/api/user/preferences');
  const [deals, setDeals] = useState<Deal[]>([]);
  const loading = isLoading && deals.length === 0;
  // #2849: two reads, neither with a failure branch. A refused `/deals` made
  // every stage column answer "No deals" and the four summary cards answer 0 /
  // ₹0; a refused `/pipelines` made the board draw DEFAULT_STAGES (:49-52) as if
  // they were this workspace's pipeline, which is indistinguishable on screen
  // from a read that really returned those six. SWR's error is an Error OBJECT —
  // inlining it is the crash `leaderboards-client.tsx:54-56` records, so derive
  // strings and hand each read its own failure state and its own retry.
  const dealsUnread = dealsErr ? (dealsErr instanceof Error ? dealsErr.message : String(dealsErr)) : null;
  const stagesUnread = stagesErr ? (stagesErr instanceof Error ? stagesErr.message : String(stagesErr)) : null;
  // #2872: two reads, and #2849 gave each of them a flag — but a flag alone cannot tell "never
  // answered" from "answered, then refused", and SWR keeps `data` through the second one.
  // handleDragEnd calls `mutate()` after a successful PATCH (:270), so the ordinary state after
  // moving a deal was the board replaced by "The deal list did not load" and four summary cards
  // dashed over numbers the page was still holding. The secondary read has the same split: a
  // refused `/pipelines` after a stage edit used to hide a board whose stages were still cached.
  const dealsFailed = Boolean(dealsErr) && !res;
  const dealsStale = Boolean(dealsErr) && Boolean(res);
  const stagesFailed = Boolean(stagesErr) && !stagesRes;
  const stagesStale = Boolean(stagesErr) && Boolean(stagesRes);

  // API returns { data: Pipeline[] } where each pipeline has a stages array.
  const pipelinesData = useMemo(
    () => (Array.isArray(stagesRes?.data) ? stagesRes.data : []) as {
      id: string; name: string; isDefault?: boolean;
      stages?: { id: string; name: string; color?: string; order?: number }[];
    }[],
    [stagesRes],
  );
  const savedPipelineId = prefsRes?.preferences?.deals_pipeline_id;
  const effectivePipelineId = pipelineId
    ?? (savedPipelineId && pipelinesData.some(p => p.id === savedPipelineId) ? savedPipelineId : null)
    ?? pipelinesData.find(p => p.isDefault)?.id
    ?? pipelinesData[0]?.id
    ?? null;

  const choosePipeline = (id: string) => {
    setPipelineId(id);
    fetchJsonOrThrow('/api/user/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deals_pipeline_id: id }),
    }).catch(() => toast.error('Pipeline choice could not be saved'));
  };

  const stages: Stage[] = useMemo(() => {
    const pipeline = pipelinesData.find(p => p.id === effectivePipelineId);
    const pipelineStages = pipeline?.stages;
    if (Array.isArray(pipelineStages) && pipelineStages.length > 0) {
        const STAGE_COLORS: Record<string, string> = {
          lead: 'bg-slate-400',
          qualified: 'bg-blue-400',
          proposal: 'bg-violet-400',
          negotiation: 'bg-amber-400',
          won: 'bg-emerald-400',
          lost: 'bg-red-400',
        };
        return pipelineStages.map((s: { id: string; name: string; color?: string; order?: number }, idx: number) => ({
          id: s.id,
          name: s.name,
          color: s.color || STAGE_COLORS[s.name.toLowerCase()] || 'bg-slate-400',
          order: s.order ?? idx,
        }));
    }
    return DEFAULT_STAGES;
  }, [pipelinesData, effectivePipelineId]);

   
  useEffect(() => {
    // The deals API returns the standard { data, total } envelope. Read
    // `data` first (falling back to the legacy `deals` key defensively) so the
    // board actually populates.
    const list = res?.data ?? res?.deals;
    if (Array.isArray(list)) {
      setDeals(list.map(normalizeDealRow) as Deal[]);
    }
  }, [res]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor)
  );

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(event.active.id as string);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveId(null);

    if (!over) return;

    const activeDeal = deals.find(d => d.id === active.id);
    if (!activeDeal) return;

    let newStageId = over.id as string;
    
    if (over.id.toString().startsWith('stage-')) {
      newStageId = over.id.toString().replace('stage-', '');
    } else {
      const overDeal = deals.find(d => d.id === over.id);
      if (overDeal) {
        newStageId = overDeal.stageId || stages[0]?.id || '';
      }
    }

    if (activeDeal.stageId === newStageId) return;

    // Save previous state for rollback
    const prevDeals = [...deals];

    // Optimistic update
    setDeals(prev => prev.map(d => d.id === activeDeal.id ? { ...d, stageId: newStageId } : d));

    try {
      // #3408: canonical client throws on a refused move with the server's message.
      await fetchJsonOrThrow(`/api/tenant/deals/${activeDeal.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage_id: newStageId }),
      });
      const fromName = stages.find(s => s.id === activeDeal.stageId)?.name;
      const toName = stages.find(s => s.id === newStageId)?.name;
      // A move into a won/lost stage gets the next-step prompt instead of the plain toast.
      if (!promptStageMove({ id: activeDeal.id, title: activeDeal.title, contactId: activeDeal.contactId }, fromName, toName)) toast.success(`Deal moved to ${toName}`);
      mutate();
    } catch (err) {
      // Revert the optimistic update on any refusal or network error.
      setDeals(prevDeals);
      toast.error(err instanceof Error ? err.message : 'Failed to move deal');
    }
  };

  const dealsByStage = useMemo(() => {
    const map: Record<string, Deal[]> = {};
    for (const s of stages) map[s.id] = deals.filter(d => d.stageId === s.id);
    return map;
  }, [deals, stages]);
  const totalValue = useMemo(() => deals.reduce((sum, d) => sum + (parseFloat(d.amount || '0') || 0), 0), [deals]);
  // #3118: `stageId` is deals.stage_id, a uuid, so `d.stageId === 'won'` compared a
  // column against the id of this component's own DEFAULT_STAGES placeholder and
  // answered 0 on every real board — the sibling of the id-vs-name comparison
  // #1457 already fixed in this file's drag handler. The server's rule (#658) is
  // the stage NAME; the deals API joins it, so use it, and fall back to the loaded
  // stages' ids for rows that carry none
  // (a brand-new deal, or the placeholder board a workspace with no pipeline gets).
  const wonStageIds = useMemo(
    () => new Set(stages.filter(s => isWonStageName(s.name)).map(s => s.id)),
    [stages]
  );
  const wonDeals = useMemo(
    () => deals.filter(d => (d.stageName ? isWonStageName(d.stageName) : wonStageIds.has(d.stageId ?? ''))),
    [deals, wonStageIds]
  );
  const wonValue = useMemo(() => wonDeals.reduce((sum, d) => sum + (parseFloat(d.amount || '0') || 0), 0), [wonDeals]);

  const activeDeal = activeId ? deals.find(d => d.id === activeId) : null;

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      {closePromptDialog}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-violet-600" />
            Deal Pipeline
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">Drag deals between stages to update status</p>
        </div>
        <div className="flex items-center gap-2">
          {pipelinesData.length > 1 && (
            <select
              aria-label="Pipeline"
              value={effectivePipelineId ?? ''}
              onChange={(e) => choosePipeline(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs sm:text-sm"
            >
              {pipelinesData.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          <div className="flex border border-border rounded-lg overflow-hidden text-xs">
            <button
              onClick={() => setViewMode('kanban')}
              className={cn('px-3 py-1.5', viewMode === 'kanban' ? 'bg-violet-600 text-white' : 'bg-card hover:bg-accent')}
            >
              Kanban
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={cn('px-3 py-1.5', viewMode === 'list' ? 'bg-violet-600 text-white' : 'bg-card hover:bg-accent')}
            >
              List
            </button>
          </div>
          <Link href="/tenant/deals" className="flex items-center gap-1.5 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm shrink-0">
            <Plus className="w-4 h-4" /> <span className="hidden sm:inline">New Deal</span><span className="sm:hidden">New</span>
          </Link>
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Deals', value: dealsFailed ? '—' : deals.length, color: '' },
          { label: 'Pipeline Value', value: dealsFailed ? '—' : formatCurrency(totalValue, workspaceCurrency), color: 'text-violet-600' },
          { label: 'Won Deals', value: dealsFailed ? '—' : wonDeals.length, color: 'text-emerald-600' },
          { label: 'Won Value', value: dealsFailed ? '—' : formatCurrency(wonValue, workspaceCurrency), color: 'text-emerald-600' },
        ].map(s => (
          <div key={s.label} className="admin-card p-3">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={cn('text-lg sm:text-xl font-bold', s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      {dealsStale && (
        <InlineErrorState
          message={`Could not refresh, so the board below is the last read (${dealsUnread}). A deal you just moved may not be where the server has it.`}
          onRetry={() => void mutate()}
        />
      )}
      {stagesStale && (
        <InlineErrorState
          message={`Could not refresh the pipeline stages, so the columns below are the last read (${stagesUnread}). A stage you just added or renamed may not be reflected.`}
          onRetry={() => void mutateStages()}
        />
      )}

      {/* Kanban Board */}
      {dealsFailed ? (
        <InlineErrorState
          message={`The deal list did not load (${dealsUnread}). "No deals" and the summary above would be answers about this pipeline — this means the request never answered.`}
          onRetry={() => void mutate()}
        />
      ) : stagesFailed ? (
        <InlineErrorState
          message={`The pipeline stages did not load (${stagesUnread}), so this board has no stages to draw. The six it would otherwise show are the component's built-in defaults, not this workspace's pipeline.`}
          onRetry={() => void mutateStages()}
        />
      ) : loading ? (
        <div className="flex items-center justify-center h-48">
          <div className="animate-spin w-6 h-6 border-2 border-violet-600 border-t-transparent rounded-full" />
        </div>
      ) : viewMode === 'list' ? (
        /* List view for mobile */
        <div className="space-y-4">
          {stages.map(stage => {
            const stageDeals = dealsByStage[stage.id] || [];
            if (!stageDeals.length) return null;
            const total = stageDeals.reduce((sum, d) => sum + (parseFloat(d.amount || '0') || 0), 0);
            return (
              <div key={stage.id} className="admin-card overflow-hidden">
                <div className="flex items-center gap-2 px-4 py-3 border-b border-border bg-muted/20">
                  <div className={cn('w-3 h-3 rounded-full', stage.color)} />
                  <span className="text-sm font-semibold">{stage.name}</span>
                  <span className="text-xs text-muted-foreground">({stageDeals.length})</span>
                  <span className="ml-auto text-xs font-semibold text-violet-600">{formatCurrency(total, workspaceCurrency)}</span>
                </div>
                <div className="divide-y divide-border">
                  {stageDeals.map(deal => (
                    <div key={deal.id} className="flex items-center gap-3 px-4 py-3 hover:bg-accent/30 transition-colors">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{deal.title}</p>
                        {deal.contactName && <p className="text-xs text-muted-foreground">{deal.contactName}</p>}
                      </div>
                      <div className="text-right shrink-0">
                        {deal.amount && <p className="text-sm font-semibold text-violet-600">{formatCurrency(parseFloat(deal.amount), workspaceCurrency)}</p>}
                        {deal.closeDate && <p className={cn('text-xs', listNow !== null && new Date(deal.closeDate).getTime() < listNow ? 'text-red-500' : 'text-muted-foreground')}>{listNow !== null ? formatRelativeTime(deal.closeDate) : '—'}</p>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <DragOverlay>
            {activeDeal ? <DealCard deal={activeDeal} isDragging /> : null}
          </DragOverlay>

          <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-4 -mx-4 px-4 sm:-mx-0 sm:px-0 scrollbar-thin">
              {stages.map(stage => (
              <StageColumn
                key={stage.id}
                stage={stage}
                deals={dealsByStage[stage.id] || []}
                _onDealMove={(dealId: string, newStageId: string) => {
                  setDeals(prev => prev.map(d => d.id === dealId ? { ...d, stageId: newStageId } : d));
                }}
              />
            ))}
          </div>
        </DndContext>
      )}
    </div>
  );
}
