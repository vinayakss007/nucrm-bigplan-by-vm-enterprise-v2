/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Plus, Zap, Loader2, Trash2, ShieldX } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const RULE_TYPES = ['round_robin', 'territory', 'skill_based', 'weighted'] as const;
const ENTITY_TYPES = ['lead', 'deal', 'ticket', 'task'] as const;

const typeColors: Record<string, string> = {
  round_robin: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400',
  territory: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400',
  skill_based: 'bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-400',
  weighted: 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-400',
};

interface AssignmentRule {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  isActive: boolean;
  priority: number;
  entityType: string;
  createdAt: string;
}

const RULES_QUERY = ['tenant', 'assignment-rules'] as const;
const TEAMS_QUERY = ['tenant', 'teams', 'for-assignment-rules'] as const;

export default function AssignmentRulesPage() {
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<AssignmentRule | null>(null);
  const [form, setForm] = useState({
    name: '',
    type: 'round_robin' as string,
    config: '{}',
    teamId: '',
    priority: 0,
    entityType: 'lead' as string,
  });

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: reads via TanStack Query (were raw fetch + useEffect).
  //
  // #2872: this read's only channel was `if (error) toast.error(...)` in the render body,
  // which faded in four seconds and re-fired on every render while "No assignment rules /
  // Create rules to automatically assign records to team members" stayed on screen. That
  // single flag also could not tell an unread list from a kept one: `reload()` invalidates
  // RULES_QUERY from both saveRule.onSuccess and deleteRule.onSuccess, and TanStack Query
  // keeps `rulesData` when that revalidation is refused — so the ordinary state right after
  // creating, editing or deleting a rule was kept rows whose only trace was a toast.
  const { data: rulesData, isLoading: loading, error: rulesError, refetch: refetchRules } = useApiQuery<{ data?: AssignmentRule[] }>(
    RULES_QUERY,
    '/api/tenant/assignment-rules',
  );
  const rules: AssignmentRule[] = rulesData?.data ?? [];
  const rulesFailed = Boolean(rulesError) && !rulesData;
  const rulesStale = Boolean(rulesError) && Boolean(rulesData);
  const rulesReason = rulesError?.message || 'no response from the server';

  // Teams the rule can route to (config.teamId) — the member pool is then
  // loaded live from the team at assignment time.
  //
  // #2872: this read destructured neither `error` nor `refetch`, so it had no channel at all.
  // Nothing in the app invalidates TEAMS_QUERY — `reload()` only touches RULES_QUERY — so this
  // read is re-run when the operator comes back to Settings → Assignment Rules after the
  // 30-second `staleTime` and, unlike the rules list, a refusal there was invisible: the builder
  // showed a picker with nothing but "— Choose a team —", which is exactly what a tenant with no
  // teams at all sees.
  const { data: teamsData, error: teamsError, refetch: refetchTeams } = useApiQuery<{ data?: { id: string; name: string; memberCount?: number }[] }>(
    TEAMS_QUERY,
    '/api/tenant/teams',
  );
  const teams = teamsData?.data ?? [];
  const teamsFailed = Boolean(teamsError) && !teamsData;
  const teamsStale = Boolean(teamsError) && Boolean(teamsData);
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const isAdmin = meData?.is_admin ?? false;
  const teamsReason = teamsError?.message || 'no response from the server';

  const reload = () => queryClient.invalidateQueries({ queryKey: RULES_QUERY });

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', type: 'round_robin', config: '{}', teamId: '', priority: 0, entityType: 'lead' });
    setShowModal(true);
  };

  const openEdit = (r: AssignmentRule) => {
    setEditing(r);
    const cfg = (r.config ?? {}) as { teamId?: string };
    setForm({
      name: r.name,
      type: r.type,
      config: JSON.stringify(r.config ?? {}, null, 2),
      teamId: cfg.teamId ?? '',
      priority: r.priority,
      entityType: r.entityType,
    });
    setShowModal(true);
  };

  const saveRule = useMutation({
    mutationFn: async (config: Record<string, unknown>) => {
      // The Team picker is the easy path: it writes config.teamId, and the
      // engine loads that team's roster live at assignment time. Clearing it
      // removes the key so an explicit members list (advanced JSON) can win.
      if (form.teamId) config.teamId = form.teamId;
      else delete config.teamId;

      const payload = {
        ...(editing ? { id: editing.id } : {}),
        name: form.name,
        type: form.type,
        config,
        priority: form.priority,
        entityType: form.entityType,
      };
      await fetchJsonOrThrow('/api/tenant/assignment-rules', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return Boolean(editing);
    },
    onSuccess: (wasEditing) => {
      toast.success(wasEditing ? 'Rule updated' : 'Rule created');
      setShowModal(false);
      reload();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to save'),
  });
  const saving = saveRule.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(form.config);
    } catch {
      toast.error('Invalid JSON in config');
      return;
    }
    saveRule.mutate(config);
  };

  const deleteRule = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/assignment-rules?id=${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Rule deleted'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete'),
  });

  const del = async (id: string) => {
    const rule = rules.find(r => r.id === id);
    await confirmThen(`Delete assignment rule "${rule?.name || 'this rule'}"?`, async () => {
      deleteRule.mutate(id);
    });
  };

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage assignment rules.</p>
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Assignment Rules</h1>
          <p className="text-sm text-muted-foreground">Configure how leads, deals, and tickets are automatically assigned to team members</p>
        </div>
        <button onClick={openCreate}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4" />Add Rule
        </button>
      </div>

      {rulesStale && (
        <InlineErrorState
          message={`Could not refresh, so the rules below are the last read: ${rulesReason}. One you just created, edited or deleted is still shown the way it was.`}
          onRetry={refetchRules}
        />
      )}
      {loading ? (
        [...Array(3)].map((_, i) => <div key={i} className="h-16 bg-muted rounded-2xl animate-pulse" />)
      ) : rulesFailed ? (
        <InlineErrorState
          message={`Failed to load assignment rules: ${rulesReason}`}
          onRetry={refetchRules}
        />
      ) : rules.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <Zap className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No assignment rules</p>
          <p className="text-sm text-muted-foreground mt-1">Create rules to automatically assign records to team members</p>
          <button onClick={openCreate} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto">
            <Plus className="w-4 h-4" />Add Rule
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {rules.map(r => (
            <div key={r.id} className="admin-card p-4">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-violet-100 dark:bg-violet-950/40 flex items-center justify-center shrink-0">
                  <Zap className="w-4 h-4 text-violet-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-sm">{r.name}</p>
                    <span className={cn('text-[11px] font-bold px-2 py-0.5 rounded-full', typeColors[r.type] || 'bg-muted text-muted-foreground')}>
                      {r.type.replace('_', ' ')}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                    <span>Entity: <strong>{r.entityType}</strong></span>
                    <span>Priority: <strong>{r.priority}</strong></span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => openEdit(r)} className="text-xs font-medium text-muted-foreground hover:text-violet-600 border border-border rounded-lg px-2.5 py-1 hover:border-violet-300 transition-colors">
                    Edit
                  </button>
                  <button onClick={() => del(r.id)} aria-label="Delete assignment rule" className="text-muted-foreground hover:text-red-500">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create/Edit Modal */}
      <Dialog open={showModal} onOpenChange={(open) => { if (!open) setShowModal(false); }}>
        <DialogContent className="max-w-lg p-6 gap-0">
            <DialogHeader className="mb-4">
              <DialogTitle className="font-semibold text-lg">{editing ? 'Edit Rule' : 'New Assignment Rule'}</DialogTitle>
            </DialogHeader>
            <form onSubmit={submit} className="space-y-4">
              <div>
                <label htmlFor="asg-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
                <input id="asg-name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required className={inp} placeholder="e.g. Round Robin for Leads" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="asg-type" className="block text-xs font-medium text-muted-foreground mb-1">Type *</label>
                  <select id="asg-type" value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))} className={inp}>
                    {RULE_TYPES.map(t => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="asg-entity-type" className="block text-xs font-medium text-muted-foreground mb-1">Entity Type</label>
                  <select id="asg-entity-type" value={form.entityType} onChange={e => setForm(f => ({ ...f, entityType: e.target.value }))} className={inp}>
                    {ENTITY_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="asg-priority" className="block text-xs font-medium text-muted-foreground mb-1">Priority</label>
                <input id="asg-priority" type="number" min={0} value={form.priority} onChange={e => setForm(f => ({ ...f, priority: Number(e.target.value) }))} className={inp} />
              </div>
              <div>
                <label htmlFor="asg-assign-to-team" className="block text-xs font-medium text-muted-foreground mb-1">Assign to team</label>
                {teamsStale && (
                  <InlineErrorState
                    className="mb-1.5"
                    message={`Could not refresh the team list, so the options below are the last read: ${teamsReason}. A team created since this was fetched is missing, and the member counts beside them are old.`}
                    onRetry={refetchTeams}
                  />
                )}
                {teamsFailed ? (
                  <InlineErrorState
                    message={`Failed to load your teams, so there is nothing to pick from — which is not the same as having none: ${teamsReason}. Leave the team unset and list members in the advanced box below, or try again.`}
                    onRetry={refetchTeams}
                  />
                ) : (
                  <select id="asg-assign-to-team" value={form.teamId} onChange={e => setForm(f => ({ ...f, teamId: e.target.value }))} className={inp}>
                    <option value="">— Choose a team —</option>
                    {teams.map(t => (
                      <option key={t.id} value={t.id}>{t.name}{typeof t.memberCount === 'number' ? ` (${t.memberCount})` : ''}</option>
                    ))}
                  </select>
                )}
                <p className="text-[11px] text-muted-foreground mt-1">
                  Routes {form.entityType}s to this team&apos;s members using the {form.type.replace('_', ' ')} strategy. Manage teams in Settings → Teams. Leave blank to define members manually in the advanced config below.
                </p>
              </div>
              <details className="rounded-lg border border-border p-2">
                <summary className="text-xs font-medium text-muted-foreground cursor-pointer">Advanced config (JSON)</summary>
                <textarea rows={5} value={form.config} onChange={e => setForm(f => ({ ...f, config: e.target.value }))} className={cn(inp, 'font-mono text-xs mt-2')} placeholder="{}" />
                <p className="text-[11px] text-muted-foreground mt-1">For an explicit member list or skills, e.g. <code>{'{"members":[{"userId":"…"}]}'}</code>. An explicit members list here takes precedence over the team picked above.</p>
              </details>
              <div className="flex gap-2 justify-end pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" disabled={saving || !form.name}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {editing ? 'Update' : 'Create'}
                </button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
