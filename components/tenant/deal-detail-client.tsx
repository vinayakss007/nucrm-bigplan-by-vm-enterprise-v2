/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft, DollarSign, Calendar, User, Building2, TrendingUp,
  Edit, Trash2, Activity, Phone, StickyNote,
  FileText, MoreHorizontal, CheckCircle, Target
} from 'lucide-react';
import { cn, formatDate, formatCurrency, formatRelativeTime } from '@/lib/utils';
import { clientLogError } from '@/lib/client-logger';
import InlineErrorState from '@/components/shared/inline-error-state';
import DocumentsPanel from '@/components/documents/documents-panel';
import DealRelatedPanel from '@/components/tenant/deal-related-panel';
import CustomFieldsPanel from '@/components/tenant/records/custom-fields-panel';
import DealTimeline from '@/components/tenant/deal-timeline';
import DealForecast from '@/components/tenant/deal-forecast';
import { QuickAddTask } from '@/components/tenant/quick-add-task';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow, fetchJsonSafe, expectedVersion } from '@/lib/fetch-json';
import { useDealClosePrompt } from '@/components/tenant/use-deal-close-prompt';
import { showSaveError } from '@/components/shared/record-conflict-toast';
import { orderRecordTabs } from '@/components/tenant/records/record-tab-order';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

const DEFAULT_STAGES = [
  { id: 'lead', label: 'Lead', color: 'bg-slate-100 text-slate-700', dot: 'bg-slate-400' },
  { id: 'qualified', label: 'Qualified', color: 'bg-blue-100 text-blue-700', dot: 'bg-blue-500' },
  { id: 'proposal', label: 'Proposal', color: 'bg-violet-100 text-violet-700', dot: 'bg-violet-500' },
  { id: 'negotiation', label: 'Negotiation', color: 'bg-amber-100 text-amber-700', dot: 'bg-amber-500' },
  { id: 'won', label: 'Won', color: 'bg-emerald-100 text-emerald-700', dot: 'bg-emerald-500' },
  { id: 'lost', label: 'Lost', color: 'bg-red-100 text-red-600', dot: 'bg-red-500' },
];

const PRIORITY_CFG: Record<string, { label: string; color: string }> = {
  high: { label: 'High', color: 'text-red-600' },
  medium: { label: 'Medium', color: 'text-amber-600' },
  low: { label: 'Low', color: 'text-slate-500' },
};

const STATUS_CFG: Record<string, { label: string; color: string }> = {
  pending: { label: 'Pending', color: 'bg-slate-100 text-slate-600' },
  in_progress: { label: 'In Progress', color: 'bg-blue-100 text-blue-600' },
  completed: { label: 'Completed', color: 'bg-emerald-100 text-emerald-600' },
  cancelled: { label: 'Cancelled', color: 'bg-red-100 text-red-600' },
};

interface DealDetail {
  id: string;
  title: string;
  /** Aliased from `amount` by the deal page query. */
  value?: number | string | null;
  amount?: number | string | null;
  /** Aliased from the deal-stage name by the deal page query. */
  stage?: string | null;
  /** Server column is `close_date` → serialized as `closeDate`. */
  closeDate?: Date | string | null;
  probability?: number | string | null;
  description?: string | null;
  notes?: string | null;
  created_at?: Date | string | null;
  updatedAt?: Date | string | null; // optimistic-lock token sent back on save (H3 audit)
  contact_id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  company_id?: string | null;
  company_name?: string | null;
  assigned_name?: string | null;
}

interface DealTask {
  id: string;
  title: string;
  description?: string | null;
  priority?: string | null;
  status?: string | null;
  due_date?: Date | string | null;
  completed?: boolean | null;
}

interface DealActivity {
  id: string;
  type?: string | null;
  action?: string | null;
  description?: string | null;
  performed_by_name?: string | null;
  created_at?: Date | string | null;
}

interface DealFollowUp {
  id: string;
  title?: string;
  description?: string | null;
  due_date?: Date | string | null;
  status?: string | null;
  completed_at?: Date | string | null;
  assignee_name?: string | null;
}

interface Props {
  deal: DealDetail;
  tasks: DealTask[];
  activities: DealActivity[];
  followUps?: DealFollowUp[];
  /** #3408 — the server-side follow-ups read was refused; an empty array is not proof there are none. */
  followUpsLoadFailed?: boolean;
  sourceLead?: { id: string; name: string } | null;
  permissions: { canEdit: boolean; canDelete: boolean; canViewValue: boolean };
  tenantId: string;
  userId: string;
  _tenantId?: string;
  _userId?: string;
}

export default function DealDetailClient({ deal, tasks, activities, followUps = [], followUpsLoadFailed = false, sourceLead = null, permissions, _tenantId, _userId }: Props) {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const router = useRouter();
  const { promptStageMove, dialog: closePromptDialog } = useDealClosePrompt((href) => router.push(href));
  const [activeTab, setActiveTab] = useState<'overview' | 'tasks' | 'activities' | 'documents' | 'related' | 'timeline' | 'forecast'>('overview');
  const [showEdit, setShowEdit] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [stages, setStages] = useState(DEFAULT_STAGES);
  const [stagesError, setStagesError] = useState<string | null>(null);
  const [stagesRetry, setStagesRetry] = useState(0);
  const [editForm, setEditForm] = useState({
    title: deal.title || '',
    value: deal.value?.toString() || '0',
    stage: deal.stage || 'lead',
    probability: deal.probability?.toString() || '10',
    close_date: deal.closeDate ? new Date(deal.closeDate).toISOString().split('T')[0] : null,
    description: deal.description || deal.notes || '',
  });
  const [saving, setSaving] = useState(false);

  // Activity logging state
  const [showAddNote, setShowAddNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [showLogCall, setShowLogCall] = useState(false);
  const [callForm, setCallForm] = useState({ subject: '', notes: '' });
  const [callSaving, setCallSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function loadStages() {
      const result = await fetchJsonSafe<Record<string, unknown>>('/api/tenant/pipelines', { signal });
      if (result.status === 'aborted') return;
      if (result.status !== 'ok') {
        setStagesError(result.message);
        clientLogError('deal:fetch-stages', new Error(result.message));
        return;
      }
      try {
        const data = result.data;
        const pipelines = (data.data ?? data.pipelines ?? data ?? []) as Array<Record<string, unknown>>;
        if (Array.isArray(pipelines) && pipelines.length > 0) {
          const allStages: Array<{ id: string; name: string }> = [];
          for (const p of pipelines) {
            const pStages = (p.stages ?? p.deal_stages ?? []) as Array<Record<string, unknown>>;
            for (const s of pStages) {
              if (typeof s.id === 'string' && typeof s.name === 'string') allStages.push({ id: s.id, name: s.name });
            }
          }
          if (allStages.length > 0) {
            const colors = ['bg-slate-100 text-slate-700', 'bg-blue-100 text-blue-700', 'bg-violet-100 text-violet-700', 'bg-amber-100 text-amber-700', 'bg-emerald-100 text-emerald-700', 'bg-red-100 text-red-600'];
            const dots = ['bg-slate-400', 'bg-blue-500', 'bg-violet-500', 'bg-amber-500', 'bg-emerald-500', 'bg-red-500'];
            setStages(allStages.map((s, i) => ({
              id: s.id,
              label: s.name,
              color: colors[i % colors.length]!,
              dot: dots[i % dots.length]!,
            })));
          }
        }
        setStagesError(null);
      } catch {
        setStagesError('The pipeline response could not be read.');
      }
    }
    loadStages();
    return () => controller.abort();
  }, [stagesRetry]);

  const stage = stages.find(s => s.id === deal.stage || s.label.toLowerCase() === (deal.stage ?? '').toLowerCase()) || stages[0]!;
  const stageColor = stage?.color || 'bg-slate-100 text-slate-700';
  const stageDot = stage?.dot || 'bg-slate-400';
  const stageLabel = stage?.label || deal.stage;

  const handleSave = async () => {
    setSaving(true);
    try {
      // stage may be an id (from the picker) or a legacy name; send the field
      // the API expects for each so a picked stage cannot be read as a name.
      const { stage: stageValue, ...rest } = editForm;
      const stageIsId = stages.some(s => s.id === stageValue);
      // #3408: a refused edit throws with the server's reason and keeps the dialog open.
      await fetchJsonOrThrow(`/api/tenant/deals/${deal.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...rest,
          ...(stageIsId ? { stage_id: stageValue } : { stage: stageValue }),
          value: Number(editForm.value) || 0,
          probability: Number(editForm.probability) || 10,
          ...expectedVersion(deal.updatedAt),
        }),
      });
      const toName = stages.find(s => s.id === stageValue)?.label ?? stageValue;
      if (!promptStageMove({ id: deal.id, title: deal.title, contactId: deal.contact_id }, stageLabel, toName)) toast.success('Deal updated');
      setShowEdit(false);
      router.refresh();
    } catch (err) { showSaveError(err, 'Failed to update deal'); } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    try {
      // #3408: a refused delete can no longer navigate as if it landed.
      await fetchJsonOrThrow(`/api/tenant/deals/${deal.id}`, { method: 'DELETE' });
      toast.success('Deal deleted');
      router.push('/tenant/deals');
    } catch {
      toast.error('Failed to delete deal');
    }
  };

  const toggleTaskComplete = async (taskId: string, completed: boolean) => {
    try {
      // #3408: a refused toggle can no longer refresh as if it landed.
      await fetchJsonOrThrow(`/api/tenant/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed }),
      });
      router.refresh();
    } catch {
      toast.error('Failed to update task');
    }
  };

  const handleAddNote = async () => {
    if (!noteText.trim()) return;
    setNoteSaving(true);
    try {
      // #3408: a refused note write keeps the text on screen and says why.
      await fetchJsonOrThrow('/api/tenant/activities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'note',
          description: noteText.trim(),
          deal_id: deal.id,
        }),
      });
      toast.success('Note added');
      setNoteText('');
      setShowAddNote(false);
      router.refresh();
    } catch {
      toast.error('Failed to add note');
    } finally {
      setNoteSaving(false);
    }
  };

  const handleLogCall = async () => {
    if (!deal.contact_id) { toast.error('No contact linked to this deal'); return; }
    setCallSaving(true);
    try {
      // #3408: a refused call write can no longer clear the form as success.
      await fetchJsonOrThrow('/api/tenant/calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contact_id: deal.contact_id,
          deal_id: deal.id,
          direction: 'outbound',
          duration: 0,
          notes: [callForm.subject, callForm.notes].filter(Boolean).join(' - '),
        }),
      });
      toast.success('Call logged');
      setCallForm({ subject: '', notes: '' });
      setShowLogCall(false);
      router.refresh();
    } catch {
      toast.error('Failed to log call');
    } finally {
      setCallSaving(false);
    }
  };

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";
  const lbl = "block text-xs font-semibold text-muted-foreground mb-1.5 uppercase tracking-wide";

  return (
    <div className="max-w-[1600px] mx-auto space-y-5 animate-fade-in">
      {closePromptDialog}
      {stagesError && (
        <InlineErrorState
          message={`Pipeline stages could not be loaded — ${stagesError}. The stage picker may be showing built-in defaults, not your pipeline.`}
          onRetry={() => setStagesRetry(n => n + 1)}
        />
      )}
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-4 min-w-0">
          <Link href="/tenant/deals" aria-label="Back to deals" className="p-2 rounded-lg hover:bg-accent transition-colors text-muted-foreground">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-500 flex items-center justify-center text-white text-xl font-bold shrink-0">
            <DollarSign className="w-7 h-7" />
          </div>
          <div>
            <h1 className="text-xl font-bold break-words min-w-0">{deal.title}</h1>
            <div className="flex items-center gap-2 mt-1">
              <Badge className={cn('text-xs font-semibold', stageColor)}>
                <div className={cn('w-1.5 h-1.5 rounded-full mr-1.5', stageDot)} />
                {stageLabel}
              </Badge>
              {permissions.canViewValue && (
                <span className="text-sm font-bold text-violet-600">{formatCurrency(Number(deal.value), workspaceCurrency)}</span>
              )}
              {sourceLead && (
                <Link
                  href={`/tenant/leads/${sourceLead.id}`}
                  className="flex items-center gap-1 text-xs text-violet-600 hover:text-violet-700 hover:underline transition-colors"
                  title={`Converted from lead: ${sourceLead.name}`}
                >
                  <Target className="w-3 h-3" />Converted from Lead: {sourceLead.name}
                </Link>
              )}
            </div>
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" aria-label="Deal actions" className="min-h-11 min-w-11 p-0">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {permissions.canEdit && (
              <DropdownMenuItem onClick={() => router.push(`/tenant/quotes?action=create&deal_id=${deal.id}`)}>
                <FileText className="mr-2 h-4 w-4" /> Create Quote
              </DropdownMenuItem>
            )}
            {permissions.canEdit && (
              <DropdownMenuItem onClick={() => {
                // Re-seed from the current deal and resolve its stage name to
                // the picker's stage id, so the select shows the real stage.
                setEditForm({
                  title: deal.title || '',
                  value: deal.value?.toString() || '0',
                  stage: stages.find(s => s.id === deal.stage)?.id
                    ?? stages.find(s => s.label?.toLowerCase() === String(deal.stage ?? '').toLowerCase())?.id
                    ?? (deal.stage || 'lead'),
                  probability: deal.probability?.toString() || '10',
                  close_date: deal.closeDate ? new Date(deal.closeDate).toISOString().split('T')[0] : '',
                  description: deal.description || deal.notes || '',
                });
                setShowEdit(true);
              }}>
                <Edit className="mr-2 h-4 w-4" /> Edit
              </DropdownMenuItem>
            )}
            {permissions.canDelete && (
              <DropdownMenuItem className="text-red-600" onClick={() => setShowDelete(true)}>
                <Trash2 className="mr-2 h-4 w-4" /> Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="admin-card p-4 text-center">
          <DollarSign className="w-5 h-5 text-muted-foreground mx-auto mb-1" />
          <p className="text-xl font-bold">{permissions.canViewValue ? formatCurrency(Number(deal.value), workspaceCurrency) : '—'}</p>
          <p className="text-xs text-muted-foreground">Value</p>
        </div>
        <div className="admin-card p-4 text-center">
          <TrendingUp className="w-5 h-5 text-muted-foreground mx-auto mb-1" />
          <p className="text-xl font-bold">{deal.probability || 0}%</p>
          <p className="text-xs text-muted-foreground">Probability</p>
        </div>
        <div className="admin-card p-4 text-center">
          <Calendar className="w-5 h-5 text-muted-foreground mx-auto mb-1" />
          <p className="text-xl font-bold">{deal.closeDate ? formatDate(deal.closeDate) : '—'}</p>
          <p className="text-xs text-muted-foreground">Close Date</p>
        </div>
        <div className="admin-card p-4 text-center">
          <FileText className="w-5 h-5 text-muted-foreground mx-auto mb-1" />
          <p className="text-xl font-bold">{tasks.length}</p>
          <p className="text-xs text-muted-foreground">Tasks</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-border overflow-x-auto">
        {orderRecordTabs([
          { id: 'overview', label: 'Overview' }, { id: 'tasks', label: `Tasks (${tasks.length})` }, { id: 'activities', label: `Conversation (${activities.length})` },
          { id: 'related', label: 'Related' }, { id: 'timeline', label: 'Timeline' }, { id: 'forecast', label: 'Forecast' }, { id: 'documents', label: 'Documents' },
        ] as const).map(tab => (
          <button key={tab.id} data-tab={tab.id} onClick={() => setActiveTab(tab.id)}
            className={cn('px-4 py-2 text-sm font-medium border-b-2 transition-colors shrink-0 whitespace-nowrap',
              activeTab === tab.id
                ? 'border-violet-500 text-violet-600'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Deal Info */}
          <div className="space-y-4">
            <div className="admin-card p-5 space-y-3">
              <h2 className="text-sm font-semibold">Deal Details</h2>
              {deal.contact_id && (
                <Link href={`/tenant/contacts/${deal.contact_id}`}
                  className="flex items-center gap-2.5 text-sm text-muted-foreground hover:text-violet-600 transition-colors">
                  <User className="w-4 h-4 shrink-0" />
                  {deal.first_name} {deal.last_name}
                </Link>
              )}
              {deal.company_id && (
                <Link href={`/tenant/companies/${deal.company_id}`}
                  className="flex items-center gap-2.5 text-sm text-muted-foreground hover:text-violet-600 transition-colors">
                  <Building2 className="w-4 h-4 shrink-0" />
                  {deal.company_name}
                </Link>
              )}
              {deal.assigned_name && (
                <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
                  <User className="w-4 h-4 shrink-0" />
                  {deal.assigned_name}
                </div>
              )}
              <div className="pt-2 border-t border-border text-xs text-muted-foreground space-y-1.5">
                <div className="flex justify-between"><span>Created</span><span className="font-medium text-foreground">{formatRelativeTime(deal.created_at)}</span></div>
              </div>
            </div>
            {(deal.description || deal.notes) && (
              <div className="admin-card p-5 space-y-2">
                <h2 className="text-sm font-semibold">Notes</h2>
                <p className="text-sm text-muted-foreground whitespace-pre-wrap">{deal.description || deal.notes}</p>
              </div>
            )}
            <CustomFieldsPanel entityType="deal" entityId={deal.id} />
          </div>

          {/* Related Tasks */}
          <div className="lg:col-span-2 space-y-4">
            <div className="admin-card overflow-hidden">
              <div className="px-5 py-3 border-b border-border flex items-center justify-between">
                <h2 className="text-sm font-semibold">Tasks</h2>
                <QuickAddTask label="Add task" relation={{ deal_id: deal.id, contact_id: deal.contact_id }} onAdded={() => router.refresh()} />
              </div>
              {!tasks.length ? (
                <p className="px-5 py-6 text-sm text-muted-foreground text-center">No tasks yet</p>
              ) : (
                <div className="divide-y divide-border">
                  {tasks.map(t => {
                    const pCfg = (t.priority ? PRIORITY_CFG[t.priority] : undefined) || { label: t.priority || 'Medium', color: 'text-slate-500' };
                    const sCfg = (t.status ? STATUS_CFG[t.status] : undefined) || { label: t.status || 'Pending', color: 'bg-slate-100 text-slate-600' };
                    return (
                      <div key={t.id} className="flex items-center gap-3 px-5 py-3">
                        <input
                          type="checkbox"
                          checked={!!t.completed}
                          onChange={() => toggleTaskComplete(t.id, !t.completed)}
                          className="w-4 h-4 rounded border-border"
                        />
                        <div className="flex-1 min-w-0">
                          <p className={cn('text-sm font-medium truncate', t.completed && 'line-through text-muted-foreground')}>
                            {t.title}
                          </p>
                          {t.due_date && (
                            <p className="text-xs text-muted-foreground">
                              Due: {formatDate(t.due_date)}
                            </p>
                          )}
                        </div>
                        <Badge className={cn('text-[11px] font-semibold', sCfg.color)}>{sCfg.label}</Badge>
                        <span className={cn('text-xs font-semibold', pCfg.color)}>{pCfg.label}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Follow-ups (#1815) */}
            <div className="admin-card overflow-hidden">
              <div className="px-5 py-3 border-b border-border flex items-center justify-between">
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Calendar className="w-4 h-4" /> Follow-ups
                  {!followUpsLoadFailed && <span className="text-xs font-normal text-muted-foreground">({followUps.filter(f => f.status !== 'completed' && f.status !== 'done' && !f.completed_at).length} open)</span>}
                </h2>
              </div>
              {followUpsLoadFailed ? (
                <div role="alert" className="px-5 py-6 text-sm text-amber-700 dark:text-amber-300 flex flex-col items-center gap-2">
                  <span>Follow-ups could not be loaded — “none scheduled” would be a lie here.</span><Button variant="outline" size="sm" onClick={() => router.refresh()}>Retry</Button>
                </div>
              ) : !followUps.length ? (
                <p className="px-5 py-6 text-sm text-muted-foreground text-center">No follow-ups scheduled</p>
              ) : (
                <div className="divide-y divide-border">
                  {followUps.map(f => {
                    const done = f.status === 'completed' || f.status === 'done' || !!f.completed_at;
                    const overdue = !done && f.due_date && new Date(f.due_date) < new Date();
                    return (
                      <div key={f.id} className="flex items-center gap-3 px-5 py-3">
                        <span className={cn('shrink-0', done ? 'text-emerald-600' : overdue ? 'text-red-600' : 'text-muted-foreground')}>
                          {done ? <CheckCircle className="w-4 h-4" /> : <Calendar className="w-4 h-4" />}
                        </span>
                        <div className="flex-1 min-w-0">
                          <p className={cn('text-sm font-medium truncate', done && 'line-through text-muted-foreground')}>{f.title}</p>
                          {f.due_date && (
                            <p className={cn('text-xs', overdue ? 'text-red-600 font-medium' : 'text-muted-foreground')}>
                              {done ? 'Done' : overdue ? 'Overdue' : 'Due'}: {formatDate(f.due_date)}
                            </p>
                          )}
                        </div>
                        {f.assignee_name && <span className="text-xs text-muted-foreground shrink-0">{f.assignee_name}</span>}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'tasks' && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-semibold">All Tasks ({tasks.length})</h2>
            <QuickAddTask label="Add task" relation={{ deal_id: deal.id, contact_id: deal.contact_id }} onAdded={() => router.refresh()} />
          </div>
          {!tasks.length ? (
            <p className="px-5 py-6 text-sm text-muted-foreground text-center">No tasks</p>
          ) : (
            <div className="divide-y divide-border">
              {tasks.map(t => (
                <div key={t.id} className="flex items-center gap-3 px-5 py-3">
                  <input
                    type="checkbox"
                    checked={!!t.completed}
                    onChange={() => toggleTaskComplete(t.id, !t.completed)}
                    className="w-4 h-4 rounded border-border"
                  />
                  <div className="flex-1 min-w-0">
                    <p className={cn('text-sm font-medium', t.completed && 'line-through text-muted-foreground')}>
                      {t.title}
                    </p>
                    {t.description && <p className="text-xs text-muted-foreground truncate">{t.description}</p>}
                  </div>
                  <Badge className={cn('text-xs', ((t.status ? STATUS_CFG[t.status] : undefined) || { color: 'bg-slate-100 text-slate-600' }).color)}>
                    {((t.status ? STATUS_CFG[t.status] : undefined) || { label: 'Unknown' }).label}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'activities' && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-semibold">Activity Log ({activities.length})</h2>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" className="text-xs" onClick={() => setShowAddNote(true)}>
                <StickyNote className="w-3 h-3 mr-1" /> Add Note
              </Button>
              <Button size="sm" variant="outline" className="text-xs" onClick={() => setShowLogCall(true)}>
                <Phone className="w-3 h-3 mr-1" /> Log Call
              </Button>
            </div>
          </div>
          {!activities.length ? (
            <p className="px-5 py-6 text-sm text-muted-foreground text-center">No activities yet</p>
          ) : (
            <div className="divide-y divide-border">
              {activities.map(a => (
                <div key={a.id} className="flex items-start gap-3 px-5 py-3">
                  <Activity className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm">{a.description || a.type || a.action}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {a.performed_by_name && `${a.performed_by_name} · `}
                      {formatRelativeTime(a.created_at)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'related' && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3 border-b border-border">
            <h2 className="text-sm font-semibold">Related Records</h2>
          </div>
          <div className="p-5">
            <DealRelatedPanel dealId={deal.id} />
          </div>
        </div>
      )}

      {activeTab === 'timeline' && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3 border-b border-border">
            <h2 className="text-sm font-semibold">Communication Timeline</h2>
          </div>
          <div className="p-5">
            <DealTimeline dealId={deal.id} />
          </div>
        </div>
      )}

      {activeTab === 'forecast' && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3 border-b border-border">
            <h2 className="text-sm font-semibold">Deal Forecast</h2>
          </div>
          <div className="p-5">
            <DealForecast dealId={deal.id} />
          </div>
        </div>
      )}

      {activeTab === 'documents' && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3 border-b border-border">
            <h2 className="text-sm font-semibold">Documents</h2>
          </div>
          <div className="p-5">
            <DocumentsPanel entityType="deal" entityId={deal.id} />
          </div>
        </div>
      )}

      {/* Edit Dialog */}
      <Dialog open={showEdit} onOpenChange={setShowEdit}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Deal</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label htmlFor="deal-title" className={lbl}>Title *</label>
              <input id="deal-title" className={inp} value={editForm.title} onChange={e => setEditForm(f => ({ ...f, title: e.target.value }))} required />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="deal-value" className={lbl}>Value</label>
                <input id="deal-value" type="number" className={inp} value={editForm.value} onChange={e => setEditForm(f => ({ ...f, value: e.target.value }))} />
              </div>
              <div>
                <label htmlFor="deal-probability" className={lbl}>Probability %</label>
                <input id="deal-probability" type="number" className={inp} value={editForm.probability} onChange={e => setEditForm(f => ({ ...f, probability: e.target.value }))} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="deal-stage" className={lbl}>Stage</label>
                <select id="deal-stage" className={inp} value={editForm.stage} onChange={e => setEditForm(f => ({ ...f, stage: e.target.value }))}>
                  {stages.map(s => <option key={s.id} value={s.label}>{s.label}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="deal-close-date" className={lbl}>Close Date</label>
                <input id="deal-close-date" type="date" className={inp} value={editForm.close_date ?? ''} onChange={e => setEditForm(f => ({ ...f, close_date: e.target.value || null }))} />
              </div>
            </div>
            <div>
              <label htmlFor="deal-description" className={lbl}>Description</label>
              <textarea id="deal-description" className={inp} rows={3} value={editForm.description} onChange={e => setEditForm(f => ({ ...f, description: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEdit(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>{saving ? 'Saving...' : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={showDelete} onOpenChange={setShowDelete}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Deal</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Are you sure you want to delete <strong>{deal.title}</strong>? This action cannot be undone.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDelete(false)}>Cancel</Button>
            <Button variant="destructive" onClick={handleDelete}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Note Dialog */}
      <Dialog open={showAddNote} onOpenChange={setShowAddNote}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Note</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <textarea aria-label="Write your note"
              className={inp}
              rows={4}
              placeholder="Write your note..."
              value={noteText}
              onChange={e => setNoteText(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddNote(false)}>Cancel</Button>
            <Button onClick={handleAddNote} disabled={noteSaving || !noteText.trim()}>
              {noteSaving ? 'Saving...' : 'Save Note'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Log Call Dialog */}
      <Dialog open={showLogCall} onOpenChange={setShowLogCall}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Log Call</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {!deal.contact_id && (
              <p className="text-xs text-amber-600">No contact linked to this deal. A contact is required to log a call.</p>
            )}
            <div>
              <label htmlFor="deal-subject" className={lbl}>Subject</label>
              <input id="deal-subject"
                className={inp}
                placeholder="Call subject..."
                value={callForm.subject}
                onChange={e => setCallForm(f => ({ ...f, subject: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="deal-notes" className={lbl}>Notes</label>
              <textarea id="deal-notes"
                className={inp}
                rows={3}
                placeholder="Call notes..."
                value={callForm.notes}
                onChange={e => setCallForm(f => ({ ...f, notes: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowLogCall(false)}>Cancel</Button>
            <Button onClick={handleLogCall} disabled={callSaving || !deal.contact_id}>
              {callSaving ? 'Saving...' : 'Log Call'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
