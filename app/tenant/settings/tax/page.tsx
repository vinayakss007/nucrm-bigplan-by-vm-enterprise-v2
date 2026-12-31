/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Plus, Receipt, X, Loader2, Trash2, Pencil, Star, ShieldX } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import { useEscapeKey, useFocusRestore, useFocusTrap, useId } from '@/lib/a11y';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { formatMoney } from '@/lib/currency';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface TaxRate {
  id: string;
  name: string;
  rate: number;
  type: 'percentage' | 'fixed';
  country: string | null;
  state: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
}

const TAX_QUERY = ['tenant', 'tax'] as const;

export default function TaxSettingsPage() {
  const workspaceCurrency = useWorkspaceCurrency(); // summary amounts in the workspace currency, not a literal $
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<TaxRate | null>(null);
  const [form, setForm] = useState({
    name: '',
    rate: 0,
    type: 'percentage' as 'percentage' | 'fixed',
    country: '',
    state: '',
    isDefault: false,
  });

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: TaxRate[] }>(
    TAX_QUERY,
    '/api/tenant/tax',
  );
  const rates: TaxRate[] = data?.data ?? [];
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const isAdmin = meData?.is_admin ?? false;
  // #2872: the toast fired from the render body, so a refused read re-announced itself on every
  // re-render. The stale state this page is now branching on is sustained, not a flash — it needs an
  // effect, the way #2852 already moved territories and integrations.
  useEffect(() => { if (error) toast.error('Failed to load tax rates'); }, [error]);
  // `reload()` invalidates TAX_QUERY after both save and delete, so the error that reaches this page
  // is usually a refused *refresh* of rates that are still on screen. The bare flag cannot tell the
  // two apart, and branching on it spent that moment deleting the table.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const reload = () => queryClient.invalidateQueries({ queryKey: TAX_QUERY });

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', rate: 0, type: 'percentage', country: '', state: '', isDefault: false });
    setShowModal(true);
  };

  const openEdit = (r: TaxRate) => {
    setEditing(r);
    setForm({
      name: r.name,
      rate: r.rate,
      type: r.type,
      country: r.country || '',
      state: r.state || '',
      isDefault: r.isDefault,
    });
    setShowModal(true);
  };

  const saveRate = useMutation({
    mutationFn: async () => {
      const payload = {
        ...(editing ? { id: editing.id } : {}),
        name: form.name,
        rate: form.rate,
        type: form.type,
        isDefault: form.isDefault,
        ...(form.country ? { country: form.country } : {}),
        ...(form.state ? { state: form.state } : {}),
      };
      await fetchJsonOrThrow('/api/tenant/tax', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return Boolean(editing);
    },
    onSuccess: (wasEditing) => {
      toast.success(wasEditing ? 'Tax rate updated' : 'Tax rate created');
      setShowModal(false);
      reload();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to save'),
  });
  const saving = saveRate.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // #1342: bound the tax rate. A percentage rate must be within 0..100;
    // a fixed-amount rate must simply be non-negative.
    if (!Number.isFinite(form.rate) || form.rate < 0) {
      toast.error('Tax rate must be a non-negative number');
      return;
    }
    if (form.type === 'percentage' && form.rate > 100) {
      toast.error('Percentage tax rate cannot exceed 100%');
      return;
    }
    saveRate.mutate();
  };

  const deleteRate = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/tax?id=${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Tax rate deleted'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete'),
  });

  const del = async (id: string) => {
    await confirmThen('Delete this tax rate?', async () => {
      deleteRate.mutate(id);
    });
  };

  const activeRates = rates.filter(r => r.isActive !== false);

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage tax rates.</p>
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Tax Rates</h1>
          <p className="text-sm text-muted-foreground">Configure tax rates for invoices and quotes</p>
        </div>
        <button onClick={openCreate}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4" />Add Tax Rate
        </button>
      </div>

      {/* Stats */}
      {/* Every number below is counted off `rates`, so a refused read would report this
          tenant's tax setup as empty rather than unread (#2829). #2872: the dash belongs on
          `failed` only — a refused refresh leaves the table underneath still counting, and a
          `—` sitting above rows it is totalling is a second lie. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="admin-card p-4">
          <p className="text-xs text-muted-foreground font-medium">Total Rates</p>
          <p className="text-2xl font-bold mt-1">{failed ? '—' : rates.length}</p>
        </div>
        <div className="admin-card p-4">
          <p className="text-xs text-muted-foreground font-medium">Active Rates</p>
          <p className="text-2xl font-bold mt-1">{failed ? '—' : activeRates.length}</p>
        </div>
        <div className="admin-card p-4">
          <p className="text-xs text-muted-foreground font-medium">Default Rate</p>
          <p className="text-2xl font-bold mt-1">{failed ? '—' : (rates.find(r => r.isDefault)?.name || 'None')}</p>
        </div>
      </div>

      {stale && (
        <InlineErrorState
          className="mb-1.5"
          message={`Could not refresh the tax rates, so the table below is the last read: ${reason}`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        [...Array(3)].map((_, i) => <div key={i} className="h-16 bg-muted rounded-2xl animate-pulse" />)
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load tax rates: ${reason}`}
          onRetry={refetch}
        />
      ) : rates.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <Receipt className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No tax rates configured</p>
          <p className="text-sm text-muted-foreground mt-1">Add tax rates to apply them on invoices and quotes</p>
          <button onClick={openCreate} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto">
            <Plus className="w-4 h-4" />Add Tax Rate
          </button>
        </div>
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="px-4 py-3 font-medium text-muted-foreground">Name</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Rate</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Type</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Country</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">State</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Default</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rates.map((r) => (
                  <tr
                    key={r.id}
                    className="border-b border-border last:border-0 hover:bg-accent/50"
                  >
                    <td className="px-4 py-3 font-medium">{r.name}</td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {r.type === "percentage" ? `${r.rate}%` : formatMoney(r.rate, workspaceCurrency)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "text-xs font-bold px-2 py-0.5 rounded-full",
                          r.type === "percentage"
                            ? "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400"
                            : "bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-400",
                        )}
                      >
                        {r.type}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {r.country || "-"}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{r.state || "-"}</td>
                    <td className="px-4 py-3">
                      {r.isDefault && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 inline-flex items-center gap-1">
                          <Star className="w-3 h-3" />
                          Default
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => openEdit(r)}
                          aria-label="Edit tax rate"
                          className="text-muted-foreground hover:text-violet-600"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => del(r.id)}
                          aria-label="Delete tax rate"
                          className="text-muted-foreground hover:text-red-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create/Edit Modal */}
      {showModal && (
        <TaxRateDialog
          editing={Boolean(editing)}
          form={form}
          setForm={setForm}
          saving={saving}
          inp={inp}
          onSubmit={submit}
          onClose={() => setShowModal(false)}
        />
      )}
    </div>
  );
}

interface TaxRateForm {
  name: string;
  rate: number;
  type: 'percentage' | 'fixed';
  country: string;
  state: string;
  isDefault: boolean;
}

function TaxRateDialog({
  editing,
  form,
  setForm,
  saving,
  inp,
  onSubmit,
  onClose,
}: {
  editing: boolean;
  form: TaxRateForm;
  setForm: React.Dispatch<React.SetStateAction<TaxRateForm>>;
  saving: boolean;
  inp: string;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId('tax-rate-dialog-title');
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="bg-card border border-border rounded-2xl p-6 w-full max-w-lg mx-4 shadow-xl">
        <div className="flex items-center justify-between mb-4">
          <h3 id={titleId} className="font-semibold text-lg">{editing ? 'Edit Tax Rate' : 'New Tax Rate'}</h3>
          <button onClick={close} aria-label="Close tax rate dialog"><X className="w-4 h-4 text-muted-foreground" /></button>
        </div>
        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label htmlFor="tax-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
            <input id="tax-name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required className={inp} placeholder="e.g. Standard VAT" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tax-rate" className="block text-xs font-medium text-muted-foreground mb-1">Rate *</label>
              <input id="tax-rate" type="number" step="0.01" min={0} max={form.type === 'percentage' ? 100 : undefined} value={form.rate} onChange={e => setForm(f => ({ ...f, rate: Number(e.target.value) }))} required className={inp} />
            </div>
            <div>
              <label htmlFor="tax-type" className="block text-xs font-medium text-muted-foreground mb-1">Type *</label>
              <select id="tax-type" value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value as 'percentage' | 'fixed' }))} className={inp}>
                <option value="percentage">Percentage</option>
                <option value="fixed">Fixed</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tax-country" className="block text-xs font-medium text-muted-foreground mb-1">Country</label>
              <input id="tax-country" value={form.country} onChange={e => setForm(f => ({ ...f, country: e.target.value }))} className={inp} placeholder="e.g. US" />
            </div>
            <div>
              <label htmlFor="tax-state" className="block text-xs font-medium text-muted-foreground mb-1">State</label>
              <input id="tax-state" value={form.state} onChange={e => setForm(f => ({ ...f, state: e.target.value }))} className={inp} placeholder="e.g. CA" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input type="checkbox" id="isDefault" checked={form.isDefault} onChange={e => setForm(f => ({ ...f, isDefault: e.target.checked }))} className="rounded" />
            <label htmlFor="isDefault" className="text-sm text-muted-foreground">Set as default tax rate</label>
          </div>
          <div className="flex gap-2 justify-end pt-2">
            <button type="button" onClick={close} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving || !form.name}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {editing ? 'Update' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
