'use client';
/**
 * "Repeat this invoice": turns an invoice into a recurring template billed by
 * the daily recurring-invoice generator, or stops it. Shares the invoice detail
 * query, so the page and this panel always show the same state.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Repeat } from 'lucide-react';
import toast from 'react-hot-toast';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { formatDate } from '@/lib/utils';

const FREQUENCIES = [
  { value: 'weekly', label: 'Every week' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Every month' },
  { value: 'quarterly', label: 'Every 3 months' },
  { value: 'semiannual', label: 'Every 6 months' },
  { value: 'yearly', label: 'Every year' },
] as const;

interface RecurringFields {
  isRecurring?: boolean | null;
  recurringFrequency?: string | null;
  nextBillingDate?: string | null;
  parentInvoiceId?: string | null;
  status?: string;
}

const today = () => new Date().toISOString().slice(0, 10);

export function RecurringPanel({ invoiceId }: { invoiceId: string }) {
  const queryClient = useQueryClient();
  const key = ['tenant', 'invoices', invoiceId] as const;
  const { data } = useApiQuery<{ data: RecurringFields }>(key, `/api/tenant/invoices/${invoiceId}`, { enabled: !!invoiceId });
  const inv = data?.data;
  const [frequency, setFrequency] = useState<string>('monthly');
  const [start, setStart] = useState<string>(today());

  const save = useMutation({
    mutationFn: (body: { frequency: string; start_date: string } | null) =>
      fetchJsonOrThrow(`/api/tenant/invoices/${invoiceId}/recurring`, body
        ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : { method: 'DELETE' }),
    onSuccess: (_r, body) => {
      toast.success(body ? 'This invoice will repeat' : 'Repeating stopped');
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!inv || inv.parentInvoiceId || inv.status === 'cancelled' || inv.status === 'void' || inv.status === 'written_off') return null;
  const label = FREQUENCIES.find((f) => f.value === inv.recurringFrequency?.toLowerCase())?.label ?? inv.recurringFrequency;

  return (
    <div className="admin-card p-4 sm:p-6">
      <h2 className="text-sm font-semibold mb-2 flex items-center gap-2"><Repeat className="w-4 h-4" /> Repeat this invoice</h2>
      {inv.isRecurring ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>{label}. Next invoice on <strong>{inv.nextBillingDate ? formatDate(inv.nextBillingDate) : 'not scheduled'}</strong>.</span>
          <button type="button" disabled={save.isPending} onClick={() => save.mutate(null)}
            className="px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-muted disabled:opacity-50">Stop repeating</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">How often
            <select aria-label="Repeat frequency" value={frequency} onChange={(e) => setFrequency(e.target.value)}
              className="px-3 py-2 rounded-lg border border-border bg-transparent text-sm text-foreground">
              {FREQUENCIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">First new invoice on
            <input aria-label="First billing date" type="date" min={today()} value={start} onChange={(e) => setStart(e.target.value)}
              className="px-3 py-2 rounded-lg border border-border bg-transparent text-sm text-foreground" />
          </label>
          <button type="button" disabled={save.isPending || !start} onClick={() => save.mutate({ frequency, start_date: start })}
            className="px-3 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 disabled:opacity-50">Start repeating</button>
          <p className="basis-full text-xs text-muted-foreground">A copy of this invoice (same items and amounts) is created on each date. Already issued invoices are never changed.</p>
        </div>
      )}
    </div>
  );
}
