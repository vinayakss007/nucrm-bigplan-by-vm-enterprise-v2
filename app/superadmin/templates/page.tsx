/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Package, Plus, Users, FileText, Edit, Copy, UserPlus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import Link from 'next/link';
import toast from 'react-hot-toast';
import TemplateAssignDialog from '@/components/superadmin/template-assign-dialog';

interface Template {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  status: string;
  // The list API answers camelCase (tenantCount from the tenant_templates
  // join); the page read tenant_count and showed 0 everywhere.
  isBuiltin: boolean;
  tenantCount: number;
  modules: string[];
  createdAt: string;
}

export default function SuperAdminTemplatesPage() {
  const queryClient = useQueryClient();
  // The row whose tenant picker is open; the dialog is shared with the editor.
  const [assignTemplate, setAssignTemplate] = useState<Template | null>(null);

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  const queryKey = ['superadmin', 'templates'] as const;
  // #2829: a template is a thing that gets *assigned to tenants*, so a refusal
  // here was doubly wrong: the stats row read Total Templates 0 / Active 0 /
  // Draft 0 / Total Assignments 0, and the page then said "No templates yet.
  // Create your first one." next to a Create New button. The `useEffect` toast
  // was the only mention of the failure, and it spoke for four seconds.
  const { data, isLoading, error, refetch } = useApiQuery<{ data?: Template[] }>(queryKey, '/api/superadmin/templates');
  const templates: Template[] = data?.data ?? [];
  const loading = isLoading;
  // #2872: TanStack Query keeps `data` when a revalidation of a read that already
  // succeeded fails, and every branch below keyed off `error` alone. The reload that
  // gets refused is the one `createMutation`'s `invalidateQueries` fires after a new
  // template, or the remount refetch once `staleTime` (30s) has passed — and either
  // way the page answered by replacing a catalogue that was still in the cache with
  // "Failed to load templates" and dashing its four counts. `failed` is a catalogue
  // that never answered; `stale` is the last read, and stays visible with that said.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const createMutation = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on a refused create with the server's message.
      await fetchJsonOrThrow('/api/superadmin/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'New Template',
          description: 'A new product template',
          icon: 'Package',
          modules: [],
          custom_fields: [],
          pipelines: [],
          automations: [],
          status: 'draft',
        }),
      });
    },
    onSuccess: () => { toast.success('Template created'); queryClient.invalidateQueries({ queryKey }); },
    onError: () => toast.error('Failed to create template'),
  });
  const createTemplate = () => createMutation.mutate();

  // The detail payload is the editable model, so a clone is read-then-create:
  // copy the arrays the create schema accepts, name it as a copy and draft it.
  const cloneMutation = useMutation({
    mutationFn: async (template: Template) => {
      const detail = await fetchJsonOrThrow<{ data: {
        name: string; description: string | null; icon: string | null; modules: string[];
        custom_fields: unknown[]; pipelines: unknown[]; automations: unknown[];
      } }>(`/api/superadmin/templates/${template.id}`);
      await fetchJsonOrThrow('/api/superadmin/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${detail.data.name} (copy)`,
          description: detail.data.description ?? undefined,
          icon: detail.data.icon ?? undefined,
          modules: detail.data.modules ?? [],
          custom_fields: detail.data.custom_fields ?? [],
          pipelines: detail.data.pipelines ?? [],
          automations: detail.data.automations ?? [],
          status: 'draft',
        }),
      });
    },
    onSuccess: () => { toast.success('Template cloned'); queryClient.invalidateQueries({ queryKey }); },
    onError: (e: Error) => toast.error(e.message || 'Failed to clone template'),
  });

  const activeCount = templates.filter(t => t.status === 'active').length;
  const draftCount = templates.filter(t => t.status === 'draft').length;
  const totalAssignments = templates.reduce((s, t) => s + (t.tenantCount || 0), 0);

  return (
    <div className="space-y-5 max-w-6xl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-white flex items-center gap-2">
            <Package className="w-5 h-5 text-violet-400" />Template Builder
          </h1>
          <p className="text-xs text-white/40 mt-0.5">
            Create and manage product templates for tenants
          </p>
        </div>
        <button
          onClick={createTemplate}
          className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />Create New
        </button>
      </div>

      {/* Stats — every number here is computed from the list, so a failed read
          reported the platform's whole template catalogue as zero (#2829).
          Unread renders unavailable, not 0. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Total Templates', value: failed ? '—' : templates.length, color: 'text-white' },
          { label: 'Active', value: failed ? '—' : activeCount, color: 'text-emerald-400' },
          { label: 'Draft', value: failed ? '—' : draftCount, color: 'text-amber-400' },
          { label: 'Total Assignments', value: failed ? '—' : totalAssignments, color: 'text-violet-400' },
        ].map(s => (
          <div key={s.label} className="rounded-xl border border-white/10 bg-white/5 p-4">
            <p className="text-xs text-white/40">{s.label}</p>
            <p className={cn('text-2xl font-bold mt-1', s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Template cards */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the templates below are the last read: ${reason}. A template you just created may not be one of them.`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[...Array(4)].map((_, i) => <div key={i} className="h-48 rounded-xl animate-pulse bg-white/5" />)}
        </div>
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load templates: ${reason}`}
          onRetry={refetch}
        />
      ) : templates.length === 0 ? (
        <div className="text-center py-16">
          <Package className="w-12 h-12 text-white/20 mx-auto mb-3" />
          <p className="text-sm text-white/40">No templates yet. Create your first one.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {templates.map(t => (
            <div key={t.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-5 flex flex-col gap-3">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl">{t.icon || '📦'}</span>
                  <div>
                    <p className="text-sm font-semibold text-white">{t.name}</p>
                    <span className={cn(
                      'text-[10px] font-bold px-1.5 py-0.5 rounded-full capitalize',
                      t.status === 'active' ? 'bg-emerald-500/15 text-emerald-400' :
                      t.status === 'draft' ? 'bg-amber-500/15 text-amber-400' :
                      'bg-slate-500/15 text-slate-400'
                    )}>
                      {t.status}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1 text-xs text-white/40">
                  <Users className="w-3 h-3" />
                  <span>{t.tenantCount || 0}</span>
                </div>
              </div>

              <p className="text-xs text-white/40 leading-relaxed flex-1">
                {t.description || 'No description'}
              </p>

              <div className="flex items-center gap-1 text-xs text-white/30">
                <FileText className="w-3 h-3" />
                <span>{Array.isArray(t.modules) ? t.modules.length : 0} modules</span>
              </div>

              {/* Action buttons */}
              <div className="flex gap-2 pt-2 border-t border-white/5">
                <Link
                  href={`/superadmin/templates/${t.id}`}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[10px] font-bold border border-white/10 bg-white/5 text-white/60 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <Edit className="w-3 h-3" />Edit
                </Link>
                <button
                  onClick={() => cloneMutation.mutate(t)}
                  disabled={cloneMutation.isPending}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[10px] font-bold border border-white/10 bg-white/5 text-white/60 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50"
                >
                  <Copy className="w-3 h-3" />Clone
                </button>
                <button
                  onClick={() => setAssignTemplate(t)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[10px] font-bold border border-white/10 bg-white/5 text-white/60 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <UserPlus className="w-3 h-3" />Assign
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <TemplateAssignDialog
        templateId={assignTemplate?.id ?? ''}
        open={Boolean(assignTemplate)}
        onOpenChange={(open) => { if (!open) setAssignTemplate(null); }}
      />
    </div>
  );
}
