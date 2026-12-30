/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import type { Company } from '@/types';
import type { ContactDeal } from './contact-detail-types';

// #4493 extraction: QuickAddDeal moved out of the grandfathered
// contact-detail-client.tsx (file-size ratchet) — behavior unchanged.

// ── QuickAdd: Deal inline ──────────────────────────────────────
// UX audit (flow ★1): companyId lets the company page (and a contact that
// belongs to a company) create the deal already linked to that company.
export function dealRelationFields(contactId?: string | null, companyId?: string | null) {
  return { ...(contactId ? { contact_id: contactId } : {}), ...(companyId ? { company_id: companyId } : {}) };
}

export function QuickAddDeal({ contactId, companyId, _companies = [], onAdded }: {
  contactId?: string | null;
  companyId?: string | null;
  _companies?: Pick<Company, 'id' | 'name'>[];
  onAdded: (deal: ContactDeal) => void;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title:'', value:'', stage:'lead', close_date:'' });
  const [saving, setSaving] = useState(false);
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    // #4493: never silently turn an invalid amount into a $0 deal (was Number(form.value)||0).
    const parsedValue = form.value.trim() === '' ? 0 : Number(form.value);
    if (!Number.isFinite(parsedValue) || parsedValue < 0) {
      toast.error('Enter a valid deal value (0 or more).');
      return;
    }
    setSaving(true);
    try {
      const data = await fetchJsonOrThrow<{ data: ContactDeal }>('/api/tenant/deals', {
        method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ ...form, ...dealRelationFields(contactId, companyId), value: parsedValue }),
      });
      toast.success('Deal created'); setOpen(false); setForm({ title:'', value:'', stage:'lead', close_date:'' }); onAdded(data.data);
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed to create deal'); }
    setSaving(false);
  };
  return (
    <div>
      <button onClick={() => setOpen(o => !o)} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-violet-600 transition-colors py-1">
        <Plus className="w-3.5 h-3.5" />Add Deal
      </button>
      {open && (
        <form onSubmit={save} className="mt-2 p-3 rounded-xl border border-border bg-card space-y-2.5">
          <input value={form.title} onChange={e=>setForm(f=>({...f,title:e.target.value}))} required placeholder="Deal title..." className={inp} autoFocus />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input type="number" min="0" step="any" value={form.value} onChange={e=>setForm(f=>({...f,value:e.target.value}))} placeholder="Value ($)" className={inp} />
            <select value={form.stage} onChange={e=>setForm(f=>({...f,stage:e.target.value}))} className={inp}>
              {['lead','qualified','proposal','negotiation','won','lost'].map(s => <option key={s} className="capitalize">{s}</option>)}
            </select>
          </div>
          <input type="date" value={form.close_date} onChange={e=>setForm(f=>({...f,close_date:e.target.value}))} className={inp} placeholder="Close date" />
          <div className="flex gap-2">
            <button type="submit" disabled={saving} className="flex-1 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors">{saving?'Saving...':'Create Deal'}</button>
            <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg border border-border hover:bg-accent text-xs transition-colors">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

