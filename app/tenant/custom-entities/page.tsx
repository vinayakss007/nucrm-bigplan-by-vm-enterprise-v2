/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * Custom entity types (#4627) — the UI over the existing
 * /api/tenant/custom-entities routes. A tenant defines a record type and its
 * fields here, then manages records on the detail page.
 */
import { useState } from 'react';
import { EmptyState } from '@/components/shared/empty-state';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Button } from '@/components/ui/button';
import InlineErrorState from '@/components/shared/inline-error-state';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import { Boxes, ChevronRight, Plus, Trash2, X } from 'lucide-react';
import {
  CUSTOM_FIELD_TYPES,
  type CustomEntity,
  type CustomFieldType,
} from '@/lib/custom-entities/types';

const QUERY = ['tenant', 'custom-entities'] as const;
const inp = 'w-full px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-violet-500';

interface FieldDraft {
  name: string;
  type: CustomFieldType;
  required: boolean;
}

const EMPTY_FORM = { slug: '', name: '', description: '', icon: '' };

export default function CustomEntitiesPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [fields, setFields] = useState<FieldDraft[]>([]);

  const { data, isLoading, error, refetch } = useApiQuery<{ data?: CustomEntity[] }>(
    QUERY,
    '/api/tenant/custom-entities',
  );
  const entities = data?.data ?? [];
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const closeForm = () => {
    setShowForm(false);
    setForm({ ...EMPTY_FORM });
    setFields([]);
  };

  const createEntity = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/custom-entities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: form.slug.trim(),
          name: form.name.trim(),
          description: form.description.trim() || undefined,
          icon: form.icon.trim() || undefined,
          fields: fields
            .filter((f) => f.name.trim())
            .map((f) => ({ name: f.name.trim(), type: f.type, required: f.required })),
        }),
      });
    },
    onSuccess: () => {
      toast.success('Record type created');
      closeForm();
      queryClient.invalidateQueries({ queryKey: QUERY });
    },
    onError: (e: Error) => toast.error(e.message || 'Create failed'),
  });

  const deleteEntity = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/custom-entities/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      toast.success('Record type deleted');
      queryClient.invalidateQueries({ queryKey: QUERY });
    },
    onError: (e: Error) => toast.error(e.message || 'Delete failed'),
  });

  const requestDelete = (entity: CustomEntity) =>
    confirmThen(`Delete the record type "${entity.name}"? Its records will no longer be reachable.`, async () => {
      await deleteEntity.mutateAsync(entity.id);
    });

  if (isLoading) return <div className="p-6"><ListSkeleton /></div>;

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Boxes className="w-6 h-6" /> Custom Entities</h1>
          <p className="text-sm text-muted-foreground">Track anything: define your own record types with their own fields.</p>
        </div>
        <Button onClick={() => { if (showForm) closeForm(); else setShowForm(true); }}>
          <Plus className="w-4 h-4 mr-2" />{showForm ? 'Close' : 'New record type'}
        </Button>
      </div>

      {showForm && (
        <div className="border rounded-lg p-4 space-y-3 bg-card">
          <h2 className="font-semibold">New record type</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="ce-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
              <input id="ce-name" className={inp} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Vehicles" />
            </div>
            <div>
              <label htmlFor="ce-slug" className="block text-xs font-medium text-muted-foreground mb-1">Slug *</label>
              <input id="ce-slug" className={inp} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="vehicles" />
            </div>
          </div>
          <div>
            <label htmlFor="ce-desc" className="block text-xs font-medium text-muted-foreground mb-1">Description</label>
            <input id="ce-desc" className={inp} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">Fields</p>
            {fields.map((field, i) => (
              <div key={i} className="flex items-center gap-2 flex-wrap">
                <input aria-label={`Field ${i + 1} name`} className={`${inp} flex-1 min-w-[140px]`} value={field.name}
                  onChange={(e) => setFields(fields.map((f, j) => j === i ? { ...f, name: e.target.value } : f))}
                  placeholder="field_name" />
                <select aria-label={`Field ${i + 1} type`} className="px-2 py-2 rounded-lg border border-border bg-background text-sm"
                  value={field.type}
                  onChange={(e) => setFields(fields.map((f, j) => j === i ? { ...f, type: e.target.value as CustomFieldType } : f))}>
                  {CUSTOM_FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <label className="flex items-center gap-1 text-xs text-muted-foreground">
                  <input type="checkbox" checked={field.required}
                    onChange={(e) => setFields(fields.map((f, j) => j === i ? { ...f, required: e.target.checked } : f))} />
                  required
                </label>
                <button type="button" aria-label={`Remove field ${i + 1}`} onClick={() => setFields(fields.filter((_, j) => j !== i))}
                  className="p-1.5 rounded hover:bg-destructive/10 text-destructive"><X className="w-4 h-4" /></button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setFields([...fields, { name: '', type: 'text', required: false }])}>
              <Plus className="w-3.5 h-3.5 mr-1" />Add field
            </Button>
          </div>

          <div className="flex gap-2">
            <Button onClick={() => createEntity.mutate()} disabled={createEntity.isPending || !form.name.trim() || !form.slug.trim()}>
              {createEntity.isPending ? 'Creating…' : 'Create'}
            </Button>
            <Button variant="outline" onClick={closeForm}>Cancel</Button>
          </div>
        </div>
      )}

      {stale && (
        <InlineErrorState message={`Could not refresh, so the list below is the last read: ${reason}`} onRetry={refetch} />
      )}

      {failed ? (
        <InlineErrorState message={`Failed to load record types: ${reason}`} onRetry={refetch} />
      ) : entities.length === 0 ? (
        <EmptyState icon={Boxes} title="No record types yet" description="Create one to start tracking your own data." actionLabel="Create a record type" onAction={() => setShowForm(true)} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {entities.map((entity) => (
            <div key={entity.id} className="border rounded-lg p-4 bg-card flex items-center justify-between gap-3">
              <Link href={`/tenant/custom-entities/${entity.id}`} className="min-w-0 flex-1 group">
                <p className="font-semibold truncate group-hover:text-violet-600 transition-colors">{entity.name}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {entity.slug} · {entity.fields?.length ?? 0} field{(entity.fields?.length ?? 0) === 1 ? '' : 's'}
                  {entity.description ? ` · ${entity.description}` : ''}
                </p>
              </Link>
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" aria-label={`Delete ${entity.name}`} onClick={() => { void requestDelete(entity); }}
                  className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"><Trash2 className="w-4 h-4" /></button>
                <Link href={`/tenant/custom-entities/${entity.id}`} aria-label={`Open ${entity.name}`}
                  className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg hover:bg-accent text-muted-foreground ml-1"><ChevronRight className="w-4 h-4" /></Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
