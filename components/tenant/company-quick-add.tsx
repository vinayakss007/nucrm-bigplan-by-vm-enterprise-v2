/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { QuickAddDeal } from './quick-add-deal';

// UX audit (flow ★1): the company page's "Add contact" linked to
// /tenant/contacts?company=<id> (a parameter that page never read) and "Add
// lead" to the bare /tenant/leads list, so the new record was not linked to
// the company. These forms create it in place, already linked, and refresh
// the server-rendered company page so it appears in its card.

export type CompanyPersonKind = 'contact' | 'lead';

export interface CompanyPersonForm {
  first_name: string;
  last_name: string;
  email: string;
}

/** POST target and body for a contact or lead created from a company page. */
export function companyPersonRequest(
  kind: CompanyPersonKind,
  form: CompanyPersonForm,
  company: { id: string; name: string },
): { url: string; body: Record<string, string | null> } {
  const base = {
    first_name: form.first_name.trim(),
    last_name: form.last_name.trim() || null,
    email: form.email.trim() || null,
    company_id: company.id,
  };
  if (kind === 'lead') {
    // The leads API resolves company_id first; the name keeps the lead's own
    // company_name column (shown in the leads list) in step.
    return { url: '/api/tenant/leads', body: { ...base, company: company.name || null } };
  }
  return { url: '/api/tenant/contacts', body: base };
}

const EMPTY: CompanyPersonForm = { first_name: '', last_name: '', email: '' };

export function CompanyQuickAddPerson({ kind, companyId, companyName }: {
  kind: CompanyPersonKind;
  companyId: string;
  companyName: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const noun = kind === 'lead' ? 'lead' : 'contact';
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true);
    try {
      const { url, body } = companyPersonRequest(kind, form, { id: companyId, name: companyName });
      await fetchJsonOrThrow(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      toast.success(kind === 'lead' ? 'Lead created' : 'Contact created');
      setOpen(false); setForm(EMPTY); router.refresh();
    } catch (err) { toast.error(err instanceof Error ? err.message : `Failed to create ${noun}`); }
    setSaving(false);
  };
  return (
    <div>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="flex items-center gap-1 text-xs text-violet-600 hover:underline">
        <Plus className="w-3 h-3" />Add {noun}
      </button>
      {open && (
        <form onSubmit={save} className="mt-2 p-3 rounded-xl border border-border bg-card space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input value={form.first_name} onChange={e=>setForm(f=>({...f,first_name:e.target.value}))} required placeholder="First name" aria-label="First name" className={inp} autoFocus />
            <input value={form.last_name} onChange={e=>setForm(f=>({...f,last_name:e.target.value}))} placeholder="Last name" aria-label="Last name" className={inp} />
          </div>
          <input type="email" value={form.email} onChange={e=>setForm(f=>({...f,email:e.target.value}))} placeholder="Email" aria-label="Email" className={inp} />
          <div className="flex gap-2">
            <button type="submit" disabled={saving} className="flex-1 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors">{saving ? 'Saving...' : `Create ${noun}`}</button>
            <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg border border-border hover:bg-accent text-xs transition-colors">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

/** "Add deal" on a company page: the deal is created linked to the company. */
export function CompanyQuickAddDeal({ companyId }: { companyId: string }) {
  const router = useRouter();
  return <QuickAddDeal companyId={companyId} onAdded={() => router.refresh()} />;
}
