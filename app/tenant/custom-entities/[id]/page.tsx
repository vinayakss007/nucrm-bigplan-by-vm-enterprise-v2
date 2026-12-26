/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * Records of one custom entity type (#4627), over the existing
 * /api/tenant/custom-entities/[id]/rows routes.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Button } from '@/components/ui/button';
import InlineErrorState from '@/components/shared/inline-error-state';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import { ArrowLeft, Pencil, Plus, Trash2, X } from 'lucide-react';
import { coerceFieldValue } from '@/lib/custom-entities/field-values';
import type { CustomEntity, CustomEntityField, CustomEntityRow } from '@/lib/custom-entities/types';

type Draft = Record<string, string | boolean>;
const inp = 'w-full px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-violet-500';

const emptyDraft = (fields: CustomEntityField[]): Draft =>
  Object.fromEntries(fields.map((f) => [f.name, f.type === 'boolean' ? false : '']));

function cellText(field: CustomEntityField, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (field.type === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function FieldInput({ field, value, onChange }: {
  field: CustomEntityField;
  value: string | boolean;
  onChange: (v: string | boolean) => void;
}) {
  const label = field.label || field.name;
  if (field.type === 'boolean') {
    return (
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
        {label}{field.required ? ' *' : ''}
      </label>
    );
  }
  if (field.type === 'select') {
    return (
      <div>
        <label className="block text-xs font-medium text-muted-foreground mb-1" htmlFor={`fld-${field.name}`}>{label}{field.required ? ' *' : ''}</label>
        <select id={`fld-${field.name}`} className={inp} value={String(value)} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {(field.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>
    );
  }
  if (field.type === 'json') {
    return (
      <div>
        <label className="block text-xs font-medium text-muted-foreground mb-1" htmlFor={`fld-${field.name}`}>{label}{field.required ? ' *' : ''}</label>
        <textarea id={`fld-${field.name}`} rows={2} className={inp} value={String(value)} onChange={(e) => onChange(e.target.value)} placeholder='{"key":"value"}' />
      </div>
    );
  }
  const type = field.type === 'number' ? 'number' : field.type === 'email' ? 'email'
    : field.type === 'url' ? 'url' : field.type === 'phone' ? 'tel' : field.type === 'date' ? 'date' : 'text';
  return (
    <div>
      <label className="block text-xs font-medium text-muted-foreground mb-1" htmlFor={`fld-${field.name}`}>{label}{field.required ? ' *' : ''}</label>
      <input id={`fld-${field.name}`} type={type} className={inp} value={String(value)} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export default function CustomEntityRecordsPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const entityKey = ['tenant', 'custom-entities', id] as const;
  const rowsKey = ['tenant', 'custom-entities', id, 'rows'] as const;

  const entityQuery = useApiQuery<{ data?: CustomEntity }>(entityKey, `/api/tenant/custom-entities/${id}`);
  const rowsQuery = useApiQuery<{ data?: CustomEntityRow[] }>(rowsKey, `/api/tenant/custom-entities/${id}/rows?limit=100`);
  const entity = entityQuery.data?.data;
  const rows = rowsQuery.data?.data ?? [];

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<CustomEntityRow | null>(null);
  const [draft, setDraft] = useState<Draft>({});

  const openCreate = () => {
    setEditing(null);
    setDraft(emptyDraft(entity?.fields ?? []));
    setShowForm(true);
  };
  const openEdit = (row: CustomEntityRow) => {
    setEditing(row);
    setDraft(Object.fromEntries((entity?.fields ?? []).map((f) => [
      f.name,
      f.type === 'boolean' ? Boolean(row.data[f.name]) : String(row.data[f.name] ?? ''),
    ])));
    setShowForm(true);
  };
  const closeForm = () => { setShowForm(false); setEditing(null); setDraft({}); };

  const saveRow = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {};
      for (const field of entity?.fields ?? []) {
        payload[field.name] = coerceFieldValue(field.type, draft[field.name] ?? '');
      }
      if (editing) {
        await fetchJsonOrThrow(`/api/tenant/custom-entities/${id}/rows/${editing.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, _expectedUpdatedAt: editing.updatedAt }),
        });
      } else {
        await fetchJsonOrThrow(`/api/tenant/custom-entities/${id}/rows`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
    },
    onSuccess: () => {
      toast.success(editing ? 'Record updated' : 'Record created');
      closeForm();
      queryClient.invalidateQueries({ queryKey: rowsKey });
    },
    onError: (e: Error) => toast.error(e.message || 'Save failed'),
  });

  const deleteRow = useMutation({
    mutationFn: async (rowId: string) => {
      await fetchJsonOrThrow(`/api/tenant/custom-entities/${id}/rows/${rowId}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      toast.success('Record deleted');
      queryClient.invalidateQueries({ queryKey: rowsKey });
    },
    onError: (e: Error) => toast.error(e.message || 'Delete failed'),
  });

  const deleteEntity = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow(`/api/tenant/custom-entities/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      toast.success('Record type deleted');
      queryClient.invalidateQueries({ queryKey: ['tenant', 'custom-entities'] });
      router.push('/tenant/custom-entities');
    },
    onError: (e: Error) => toast.error(e.message || 'Delete failed'),
  });

  if (entityQuery.isLoading) return <div className="p-6"><ListSkeleton /></div>;

  if (!entity) {
    return (
      <div className="p-6 space-y-4">
        <Link href="/tenant/custom-entities" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="w-4 h-4" /> Custom Entities
        </Link>
        <InlineErrorState
          message={`Could not load this record type: ${entityQuery.error?.message || 'no response from the server'}`}
          onRetry={entityQuery.refetch}
        />
      </div>
    );
  }

  const fields = entity.fields ?? [];

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <Link href="/tenant/custom-entities" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-1">
            <ArrowLeft className="w-3.5 h-3.5" /> Custom Entities
          </Link>
          <h1 className="text-2xl font-bold truncate">{entity.name}</h1>
          <p className="text-sm text-muted-foreground">{entity.slug}{entity.description ? ` · ${entity.description}` : ''}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => { if (showForm) closeForm(); else openCreate(); }}>
            <Plus className="w-4 h-4 mr-2" />{showForm ? 'Close' : 'New record'}
          </Button>
          <Button variant="outline" onClick={() => {
            void confirmThen(`Delete the record type "${entity.name}"? Its records will no longer be reachable.`, async () => {
              await deleteEntity.mutateAsync();
            });
          }}>
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {showForm && (
        <div className="border rounded-lg p-4 space-y-3 bg-card">
          <h2 className="font-semibold">{editing ? 'Edit record' : 'New record'}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {fields.map((field) => (
              <FieldInput key={field.name} field={field} value={draft[field.name] ?? ''}
                onChange={(v) => setDraft((d) => ({ ...d, [field.name]: v }))} />
            ))}
          </div>
          <div className="flex gap-2">
            <Button onClick={() => saveRow.mutate()} disabled={saveRow.isPending}>
              {saveRow.isPending ? 'Saving…' : editing ? 'Save changes' : 'Create'}
            </Button>
            <Button variant="outline" onClick={closeForm}>Cancel</Button>
          </div>
        </div>
      )}

      {rowsQuery.error && !rowsQuery.data && (
        <InlineErrorState
          message={`Failed to load records: ${rowsQuery.error.message || 'no response from the server'}`}
          onRetry={rowsQuery.refetch}
        />
      )}

      {rows.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <X className="w-12 h-12 mx-auto mb-4 opacity-30" />
          <p>No records yet. Create the first one above.</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40">
              <tr>
                {fields.map((f) => <th key={f.name} className="text-left px-3 py-2 font-semibold">{f.label || f.name}</th>)}
                <th className="text-right px-3 py-2 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-border/60 hover:bg-muted/20">
                  {fields.map((f) => (
                    <td key={f.name} className="px-3 py-2 truncate max-w-[240px]">{cellText(f, row.data[f.name])}</td>
                  ))}
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <button type="button" aria-label="Edit record" onClick={() => openEdit(row)} className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg hover:bg-accent text-muted-foreground transition-colors"><Pencil className="w-4 h-4" /></button>
                    <button type="button" aria-label="Delete record" onClick={() => {
                      void confirmThen('Delete this record?', async () => { await deleteRow.mutateAsync(row.id); });
                    }} className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors ml-2"><Trash2 className="w-4 h-4" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
