/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useCallback } from 'react';
import { Plus, Search, Building2, Globe, Users, Lock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useDeleteWithUndo } from '@/lib/use-delete-with-undo';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';

interface Company { id: string; name: string; industry?: string; size?: string; website?: string; phone?: string; address?: string; notes?: string; contact_count?: number }

export default function TenantCompaniesClient({ initialCompanies, permissions, tenantId, userId }: { initialCompanies: Company[]; permissions: { canCreate?: boolean; canEdit?: boolean; canDelete?: boolean }; tenantId: string; userId: string }) {
  const [companies, setCompanies] = useState<Company[]>(initialCompanies);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editCo, setEditCo] = useState<Company | null>(null);
  const router = useRouter();

  const filtered = companies.filter((c) => !search || c.name.toLowerCase().includes(search.toLowerCase()));

  const reload = useCallback(async () => {
    const result = await fetchJsonSafe<{ data?: Company[] }>('/api/tenant/companies');
    if (result.status === 'aborted') return;
    if (result.status === 'ok') {
      setCompanies(result.data.data || []);
      setLoadError(false);
    } else {
      // A refused refresh must not replace the list with [] — that would
      // render "No companies yet" over an outage.
      setLoadError(true);
      toast.error(result.message || 'Failed to load companies');
    }
    setShowForm(false); setEditCo(null);
  }, []);

  const { deleteEntity } = useDeleteWithUndo('company', reload);

  const del = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const company = companies.find(c => c.id === id);
    await deleteEntity(id, `Delete "${company?.name || 'this company'}"?`);
  };

  return (
    <div className="max-w-[1600px] mx-auto space-y-4">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="relative w-full sm:flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search companies..."
            className="w-full pl-9 pr-4 py-2 rounded-xl border border-border bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
        </div>
        {permissions.canCreate
          ? <button onClick={() => setShowForm(true)} className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium transition-colors"><Plus className="w-4 h-4" /> Add Company</button>
          : <div className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs text-muted-foreground border border-border opacity-60 cursor-not-allowed"><Lock className="w-3.5 h-3.5" />Add Company</div>
        });
      </div>
      {loadError && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-300">
          Could not load companies — an empty list here would be a lie.
        </div>
      )}
      {!filtered.length ? (
        <div className="text-center py-16" role={loadError ? 'alert' : undefined}><Building2 className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3" /><p className="font-semibold">{loadError ? 'Companies could not be loaded.' : `No companies ${search ? 'found' : 'yet'}`}</p></div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((c) => (
            <div key={c.id} className="admin-card p-5 hover:shadow-md hover:border-violet-200 dark:hover:border-violet-800 transition-all cursor-pointer group"
              onClick={() => router.push(`/tenant/companies/${c.id}`)}>
              <div className="flex items-start gap-3 mb-3">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-500 flex items-center justify-center text-white text-sm font-bold shrink-0">{c.name.charAt(0).toUpperCase()}</div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-semibold text-sm truncate group-hover:text-violet-600 transition-colors"><Link href={`/tenant/companies/${c.id}`} prefetch={false} onClick={e => e.stopPropagation()} className="hover:text-violet-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded">{c.name}</Link></h3>
                  {c.industry && <p className="text-xs text-muted-foreground">{c.industry}</p>}
                </div>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-border">
                <span className="flex items-center gap-1 text-xs text-muted-foreground"><Users className="w-3.5 h-3.5" />{c.contact_count || 0} contacts</span>
                {c.website && <a href={c.website} target="_blank" onClick={e => e.stopPropagation()} className="flex items-center gap-1 text-xs text-violet-600 hover:underline"><Globe className="w-3 h-3" />Website</a>}
              </div>
              {(permissions.canEdit || permissions.canDelete) && (
                <div className="flex gap-1.5 mt-3 max-md:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity" onClick={e => e.stopPropagation()}>
                  {permissions.canEdit && <button onClick={() => { setEditCo(c); setShowForm(true); }} className="flex-1 py-1.5 rounded-lg text-xs font-medium border border-border hover:bg-accent transition-colors">Edit</button>}
                  {permissions.canDelete && <button onClick={(e) => del(c.id, e)} className="flex-1 py-1.5 rounded-lg text-xs font-medium border border-border hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/20 dark:hover:text-red-400 transition-colors">Delete</button>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {showForm && <CompanyFormModal company={editCo} _tenantId={tenantId} _userId={userId} onSaved={reload} onClose={() => { setShowForm(false); setEditCo(null); }} />}
    </div>
  );
}

function CompanyFormModal({ company, _tenantId: _tenantId, _userId: _userId, onSaved, onClose }: { company: Company | null; _tenantId?: string; _userId?: string; onSaved: () => void; onClose: () => void }) {
  const [form, setForm] = useState({ name: company?.name||'', industry: company?.industry||'', size: company?.size||'', website: company?.website||'', phone: company?.phone||'', address: company?.address||'', notes: company?.notes||'' });
  const [saving, setSaving] = useState(false);
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";
  const set = (f: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm(p => ({ ...p, [f]: e.target.value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true);
    try {
      await fetchJsonOrThrow(`/api/tenant/companies${company ? '/' + company.id : ''}`, {
        method: company ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      toast.success(company ? 'Updated' : 'Company created');
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-card border border-border rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto scrollbar-thin animate-scale-in">
        <div className="flex items-center justify-between p-5 border-b border-border"><h2 className="font-semibold">{company ? 'Edit Company' : 'New Company'}</h2><button onClick={onClose} className="w-7 h-7 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground">✕</button></div>
        <form onSubmit={save} className="p-5 space-y-4">
          <div><label className="block text-xs font-medium text-muted-foreground mb-1">Company Name *</label><input required value={form.name} onChange={set('name')} className={inp} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="block text-xs font-medium text-muted-foreground mb-1">Industry</label><input value={form.industry} onChange={set('industry')} className={inp} /></div>
            <div><label className="block text-xs font-medium text-muted-foreground mb-1">Size</label>
              <select value={form.size} onChange={set('size')} className={inp}><option value="">Select</option>{['1-10','11-50','51-200','201-500','501-1000','1000+'].map(s => <option key={s}>{s}</option>)}</select>
            </div>
          </div>
          <div><label className="block text-xs font-medium text-muted-foreground mb-1">Website</label><input value={form.website} onChange={set('website')} className={inp} placeholder="https://..." /></div>
          <div><label className="block text-xs font-medium text-muted-foreground mb-1">Phone</label><input value={form.phone} onChange={set('phone')} className={inp} /></div>
          <div><label className="block text-xs font-medium text-muted-foreground mb-1">Notes</label><textarea value={form.notes} onChange={set('notes')} rows={2} className={inp + ' resize-none'} /></div>
          <div className="flex gap-3"><button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button><button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">{saving ? 'Saving...' : company ? 'Save' : 'Create'}</button></div>
        </form>
      </div>
    </div>
  );
}
