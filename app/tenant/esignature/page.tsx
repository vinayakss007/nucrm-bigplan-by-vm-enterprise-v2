/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { FileSignature, Plus, Loader2, Trash2, UserPlus } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface SigningRequest {
  id: string;
  documentId: string;
  provider: string;
  status: string;
  signers: { name: string; email: string }[];
  metadata: Record<string, unknown>;
  createdAt: string;
}

interface Signer {
  name: string;
  email: string;
}

const STATUS_FILTERS = ['all', 'pending', 'sent', 'viewed', 'signed', 'declined', 'expired'] as const;
const PROVIDERS = ['docusign', 'hellosign', 'internal'] as const;

const statusColors: Record<string, string> = {
  pending: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-950/40 dark:text-yellow-400',
  sent: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400',
  viewed: 'bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-400',
  signed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400',
  declined: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400',
  expired: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400',
};

const providerColors: Record<string, string> = {
  docusign: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400',
  hellosign: 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-400',
  internal: 'bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-400',
};

export default function EsignaturePage() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<string>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    documentId: '',
    provider: 'internal' as string,
    signers: [{ name: '', email: '' }] as Signer[],
  });
  // The create route emails each signer and returns the links plus `emailed` (who got the mail),
  // so the admin can hand-deliver any link whose email was not sent.
  const [createdLinks, setCreatedLinks] = useState<Array<{ name: string; email: string; url: string; emailed?: boolean }>>([]);

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // The document id is a uuid FK into documents; a free-text box could only
  // produce a 400/500 from the database. Offer the tenant's actual documents.
  const { data: docsData } = useApiQuery<{ data?: { documents?: Array<{ id: string; name: string }> } }>(
    ['tenant', 'documents', 'for-esignature'],
    '/api/tenant/documents?limit=200',
  );
  const documents = docsData?.data?.documents ?? [];

  // #1328: list via TanStack Query (was raw fetch + useEffect). status filter is
  // part of the key so each view refetches and caches independently.
  const params = new URLSearchParams();
  if (filter !== 'all') params.set('status', filter);
  const { data: listData, isLoading: loading, error, refetch } = useApiQuery<{ data?: SigningRequest[] }>(
    ['tenant', 'esignature', { filter }],
    `/api/tenant/esignature?${params}`,
  );
  const requests: SigningRequest[] = listData?.data ?? [];
  // #2872: creating a signing request invalidates the ['tenant', 'esignature'] prefix,
  // which matches this view's filter-carrying key — so the ordinary state right after
  // the write is kept rows plus a refused revalidation, and the only channel for it was
  // a render-body toast that faded while "No signing requests" answered for the refusal.
  // The status column is the damage: envelopes the other side has since signed, viewed
  // or declined kept showing their old status. The filter lives in the query key, so a
  // view that never answered is `failed`, never a "last read" of some other tab.
  const failed = Boolean(error) && !listData;
  const stale = Boolean(error) && Boolean(listData);
  const reason = error?.message || 'no response from the server';

  const createRequest = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on a refused create with the server's message.
      return fetchJsonOrThrow<{ signerLinks?: Array<{ name: string; email: string; url: string }>; emailed?: string[] }>('/api/tenant/esignature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId: form.documentId,
          provider: form.provider,
          signers: form.signers,
        }),
      });
    },
    onSuccess: (res) => {
      toast.success('Signing request created');
      setShowCreate(false);
      if (res.signerLinks?.length) setCreatedLinks(res.signerLinks.map((l) => ({ ...l, emailed: res.emailed?.includes(l.email) })));
      queryClient.invalidateQueries({ queryKey: ['tenant', 'esignature'] });
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to create signing request'),
  });
  const saving = createRequest.isPending;

  const openCreate = () => {
    setForm({ documentId: '', provider: 'internal', signers: [{ name: '', email: '' }] });
    setShowCreate(true);
  };

  const addSigner = () => {
    setForm(f => ({ ...f, signers: [...f.signers, { name: '', email: '' }] }));
  };

  const removeSigner = (idx: number) => {
    setForm(f => ({ ...f, signers: f.signers.filter((_, i) => i !== idx) }));
  };

  const updateSigner = (idx: number, field: keyof Signer, value: string) => {
    setForm(f => ({
      ...f,
      signers: f.signers.map((s, i) => i === idx ? { ...s, [field]: value } : s),
    }));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (form.signers.some(s => !s.name || !s.email)) {
      toast.error('All signers must have name and email');
      return;
    }
    createRequest.mutate();
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">E-Signatures</h1>
          <p className="text-sm text-muted-foreground">Manage document signing requests</p>
        </div>
        <button onClick={openCreate}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4" />New Request
        </button>
      </div>

      {/* Emailed links are marked; any link not emailed must be sent by hand. */}
      {createdLinks.length > 0 && (
        <div className="rounded-xl border border-violet-300 dark:border-violet-800/50 bg-violet-50/50 dark:bg-violet-950/20 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Signing links</p>
            <button onClick={() => setCreatedLinks([])} className="text-xs text-muted-foreground hover:text-foreground">Dismiss</button>
          </div>
          <p className="text-xs text-muted-foreground">Each signer was emailed their link. Any marked “not emailed” must be sent by hand.</p>
          {createdLinks.map((l) => (
            <div key={l.url} className="flex items-center gap-2">
              <span className="text-xs shrink-0">{l.name} · {l.email} · {l.emailed ? 'emailed' : 'not emailed'}</span>
              <code className="flex-1 min-w-0 truncate text-[11px] px-2 py-1 rounded bg-background border border-border">{l.url}</code>
              <button onClick={() => void navigator.clipboard.writeText(l.url)} className="text-xs font-medium text-violet-600 hover:underline shrink-0">Copy</button>
            </div>
          ))}
        </div>
      )}

      {/* Status Filters */}
      <div className="flex gap-2 flex-wrap">
        {STATUS_FILTERS.map(s => (
          <button key={s} onClick={() => setFilter(s)}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
              filter === s ? 'bg-violet-600 text-white border-violet-600' : 'border-border hover:bg-accent')}>
            {s === 'all' ? 'All' : s.charAt(0).toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>

      {/* Requests Table */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the requests below are the last read: ${reason}. One you just created may not be listed yet, and a document the signer has since viewed, signed or declined still shows its old status.`}
          onRetry={() => void refetch()}
        />
      )}
      {loading ? (
        [...Array(4)].map((_, i) => <div key={i} className="h-16 bg-muted rounded-2xl animate-pulse" />)
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load signing requests: ${reason}`}
          onRetry={() => void refetch()}
        />
      ) : requests.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <FileSignature className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No signing requests</p>
          <p className="text-sm text-muted-foreground mt-1">Create a signing request to get documents signed</p>
          <button onClick={openCreate} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto">
            <Plus className="w-4 h-4" />New Request
          </button>
        </div>
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="px-4 py-3 font-medium text-muted-foreground">
                    Document
                  </th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Signers</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">
                    Provider
                  </th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Status</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Created</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr
                    key={r.id}
                    className="border-b border-border last:border-0 hover:bg-accent/50"
                  >
                    <td className="px-4 py-3 font-mono text-xs">{r.documentId}</td>
                    <td className="px-4 py-3">
                      <span className="text-xs font-medium">
                        {Array.isArray(r.signers) ? r.signers.length : 0} signer
                        {Array.isArray(r.signers) && r.signers.length !== 1 ? "s" : ""}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "text-xs font-bold px-2 py-0.5 rounded-full",
                          providerColors[r.provider] || "bg-muted text-muted-foreground",
                        )}
                      >
                        {r.provider}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "text-xs font-bold px-2 py-0.5 rounded-full",
                          statusColors[r.status] || "bg-muted text-muted-foreground",
                        )}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground text-xs">
                      {formatDate(r.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create Modal */}
      <Dialog open={showCreate} onOpenChange={(open) => { if (!open) setShowCreate(false); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto p-6 gap-0">
            <DialogHeader className="mb-4">
              <DialogTitle className="font-semibold text-lg">New Signing Request</DialogTitle>
            </DialogHeader>
            <form onSubmit={submit} className="space-y-4">
              <div>
                <label htmlFor="esig-document-id" className="block text-xs font-medium text-muted-foreground mb-1">Document *</label>
                <select id="esig-document-id" value={form.documentId} onChange={e => setForm(f => ({ ...f, documentId: e.target.value }))} required className={inp}>
                  <option value="">Select a document...</option>
                  {documents.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                {documents.length === 0 && (
                  <p className="text-xs text-muted-foreground mt-1">
                    No documents yet — <Link href="/tenant/documents" className="text-violet-600 hover:underline">upload one first</Link>.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="esig-provider" className="block text-xs font-medium text-muted-foreground mb-1">Provider *</label>
                <select id="esig-provider" value={form.provider} onChange={e => setForm(f => ({ ...f, provider: e.target.value }))} className={inp}>
                  {PROVIDERS.map(p => (
                    <option key={p} value={p}>{p.charAt(0).toUpperCase() + p.slice(1)}</option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span id="esig-signers" className="text-xs font-medium text-muted-foreground">Signers *</span>
                  <button type="button" onClick={addSigner}
                    className="flex items-center gap-1 text-xs text-violet-600 hover:text-violet-700 font-medium">
                    <UserPlus className="w-3 h-3" />Add Signer
                  </button>
                </div>
                <div className="space-y-2" role="group" aria-labelledby="esig-signers">
                  {form.signers.map((s, idx) => (
                    <div key={idx} className="flex gap-2 items-center">
                      <input aria-label={`Signer ${idx + 1} name`} value={s.name} onChange={e => updateSigner(idx, 'name', e.target.value)}
                        required className={inp} placeholder="Name" />
                      <input aria-label={`Signer ${idx + 1} email`} value={s.email} onChange={e => updateSigner(idx, 'email', e.target.value)}
                        required type="email" className={inp} placeholder="Email" />
                      {form.signers.length > 1 && (
                        <button type="button" onClick={() => removeSigner(idx)} aria-label={`Remove signer ${idx + 1}`} className="text-muted-foreground hover:text-red-500 shrink-0">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex gap-2 justify-end pt-2">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" disabled={saving || !form.documentId || form.signers.length === 0}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Create Request
                </button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
