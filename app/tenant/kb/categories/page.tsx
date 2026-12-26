/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { FolderPlus, Settings, X, GripVertical, Trash2, Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import InlineErrorState from '@/components/shared/inline-error-state';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { useEscapeKey, useFocusRestore, useFocusTrap, useId } from '@/lib/a11y';

interface KBCategory {
  id: string;
  name: string;
  description?: string | null;
}

const KB_CATEGORIES_QUERY = ['tenant', 'kb', 'categories'] as const;

export default function KBCategoriesPage() {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [_editing, setEditing] = useState<string | null>(null);

  // #1328: list via TanStack Query (types the categories, removes an `any`).
  //
  // #2829: `error` was bound and spent on a toast fired from the render body, so
  // it re-fired on every render while the page printed "No categories yet" — the
  // sentence for a knowledge base that has never had one. Deleting a category is
  // the only destructive action on this screen, so a false "none" here is also a
  // tenant concluding that the list is already empty and rebuilding duplicates of
  // categories that articles still point at.
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: KBCategory[] }>(
    KB_CATEGORIES_QUERY,
    '/api/tenant/kb/categories',
  );
  const categories: KBCategory[] = data?.data ?? [];
  // #2869: `reload()` runs after every create, update and delete on this screen, so the
  // read that fails is usually the REFRESH of a list that already answered. Branching on
  // `error` alone hides those categories — including the ones the operator is about to
  // delete — behind a banner that says nothing about them.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';
  const reload = () => queryClient.invalidateQueries({ queryKey: KB_CATEGORIES_QUERY });

  const deleteCategory = async (id: string) => {
    await confirmThen('Delete this category? Articles will be uncategorized.', async () => {
      try {
        await fetchJsonOrThrow(`/api/tenant/kb/categories/${id}`, { method: 'DELETE' });
        toast.success('Deleted'); reload();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed');
      }
    });
  };

  return (
    <div className="space-y-6 animate-fade-in max-w-2xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2"><FolderPlus className="w-5 h-5" />Categories</h1>
          <p className="text-sm text-muted-foreground">Organize your knowledge base articles</p>
        </div>
        <button onClick={() => setShowCreate(true)}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium transition-colors">
          <Plus className="w-3.5 h-3.5" />New Category
        </button>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh the categories, so the list below is the last read: ${reason}`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        <div className="space-y-2">
          {[1, 2, 3].map(i => <div key={i} className="h-14 bg-card border border-border rounded-xl animate-pulse" />)}
        </div>
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load the categories: ${reason}`}
          onRetry={refetch}
        />
      ) : categories.length === 0 ? (
        <div className="text-center py-12">
          <FolderPlus className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">No categories yet</p>
        </div>
      ) : (
        <div className="space-y-2">
          {categories.map((c, _i) => (
            <div key={c.id} className="bg-card border border-border rounded-xl p-4 flex items-center justify-between group">
              <div className="flex items-center gap-3">
                <GripVertical className="w-4 h-4 text-muted-foreground/30 cursor-grab" />
                <div className="w-8 h-8 rounded-lg bg-violet-50 dark:bg-violet-950/30 flex items-center justify-center text-violet-600 text-xs font-bold">
                  {c.name.charAt(0).toUpperCase()}
                </div>
                <div>
                  <p className="text-sm font-semibold">{c.name}</p>
                  {c.description && <p className="text-xs text-muted-foreground">{c.description}</p>}
                </div>
              </div>
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                <button onClick={() => setEditing(c.id)} aria-label="Edit category" className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground">
                  <Settings className="w-3.5 h-3.5" />
                </button>
                <button onClick={() => deleteCategory(c.id)} aria-label="Delete category" className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/20 text-muted-foreground hover:text-red-600 ml-2">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreate && <CreateCategoryModal onClose={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); reload(); }} />}
    </div>
  );
}

function CreateCategoryModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ name: '', description: '', icon: 'Book' });
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId('kb-category-dialog-title');
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Name is required'); return; }
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/kb/categories', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
      });
      toast.success('Category created'); onCreated();
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed'); }
    setSaving(false);
  };

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={close} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="relative bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md animate-scale-in">
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h2 id={titleId} className="font-semibold">New Category</h2>
          <button onClick={close} aria-label="Close new category dialog" className="min-h-11 min-w-11 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground"><X className="w-4 h-4" /></button>
        </div>
        <form onSubmit={create} className="p-5 space-y-4">
          <div>
            <label htmlFor="categories-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
            <input id="categories-name" required value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} className={inp} placeholder="e.g. Getting Started" />
          </div>
          <div>
            <label htmlFor="categories-description" className="block text-xs font-medium text-muted-foreground mb-1">Description</label>
            <input id="categories-description" value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} className={inp} placeholder="Optional description" />
          </div>
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={close} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">
              {saving ? 'Creating...' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
