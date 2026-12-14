/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * Related-records panel for a project — surfaces the leads, contacts, companies
 * and deals linked to a project so "everything for this project in one place"
 * is actually visible (docs/workflow-gaps.md WF-05). Self-contained: fetches
 * from /api/tenant/projects/:id/related and manages its own state so it can be
 * dropped into the project detail page with a single line.
 */
import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { Link2, Plus, X, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import { confirmThen } from '@/components/ui/confirm-dialog';

interface RelatedRecord {
  linkId: string;
  relation: string;
  entityType: string;
  entityId: string;
  label?: string;
}

const recordLabel = (r: RelatedRecord) => r.label || `${r.entityType} ${r.entityId.slice(0, 8)}`;

const LINKABLE = [
  { type: 'lead', label: 'Lead', href: (id: string) => `/tenant/leads/${id}` },
  { type: 'contact', label: 'Contact', href: (id: string) => `/tenant/contacts/${id}` },
  { type: 'company', label: 'Company', href: (id: string) => `/tenant/companies/${id}` },
  { type: 'deal', label: 'Deal', href: (id: string) => `/tenant/deals/${id}` },
] as const;

function hrefFor(type: string, id: string): string | null {
  return LINKABLE.find((l) => l.type === type)?.href(id) ?? null;
}

export default function ProjectRelatedPanel({ projectId }: { projectId: string }) {
  const [records, setRecords] = useState<RelatedRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [adding, setAdding] = useState(false);
  const [entityType, setEntityType] = useState('lead');
  const [entityId, setEntityId] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    // The generic record-links API already lists both ends of a link for any
    // linkable entity; a project-specific twin route was never implemented
    // and would have been a second source of truth (#4635).
    const result = await fetchJsonSafe<{ data?: RelatedRecord[] }>(
      `/api/tenant/record-links?entityType=project&entityId=${projectId}`, { signal });
    if (result.status === 'aborted') return;
    if (result.status === 'ok') {
      setRecords(result.data.data ?? []);
      setLoadError(false);
    } else {
      // Keep the last good list on screen and say plainly that it could not
      // be refreshed — an empty panel here would claim "nothing is linked"
      // when the truth is "we could not ask".
      setLoadError(true);
      toast.error(result.message || 'Failed to load related records');
    }
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    const abort = new AbortController();
    load(abort.signal);
    return () => abort.abort();
  }, [load]);

  async function addLink(e: React.FormEvent) {
    e.preventDefault();
    if (!entityId.trim()) return;
    setBusy(true);
    try {
      await fetchJsonOrThrow('/api/tenant/record-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromType: 'project', fromId: projectId, toType: entityType, toId: entityId.trim() }),
      });
      toast.success('Linked');
      setEntityId('');
      setAdding(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to link');
    } finally {
      setBusy(false);
    }
  }

  async function removeLink(linkId: string) {
    await confirmThen('Unlink this record from the project?', async () => {
      try {
        await fetchJsonOrThrow(`/api/tenant/record-links?id=${encodeURIComponent(linkId)}`, { method: 'DELETE' });
        setRecords((prev) => prev.filter((r) => r.linkId !== linkId));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to unlink');
      }
    });
  }

  const grouped = LINKABLE.map((l) => ({
    ...l,
    items: records.filter((r) => r.entityType === l.type),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="admin-card p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-semibold inline-flex items-center gap-2">
          <Link2 className="w-4 h-4" /> Related records
        </h3>
        <button onClick={() => setAdding((v) => !v)} className="text-sm inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border">
          <Plus className="w-3.5 h-3.5" /> Link
        </button>
      </div>

      {loadError && (
        <div role="alert" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-300">
          Could not load related records — an empty list here would be a lie.
        </div>
      )}

      {adding && (
        <form onSubmit={addLink} className="flex flex-wrap gap-2 mb-3">
          <select aria-label="Record type" value={entityType} onChange={(e) => setEntityType(e.target.value)} className="px-3 py-2 rounded-lg border border-border bg-card text-sm">
            {LINKABLE.map((l) => <option key={l.type} value={l.type}>{l.label}</option>)}
          </select>
          <input value={entityId} onChange={(e) => setEntityId(e.target.value)} placeholder="Record ID (UUID)" className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-border bg-card text-sm" />
          <button type="submit" disabled={busy} className="px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm inline-flex items-center gap-1">
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Link
          </button>
        </form>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
      ) : grouped.length === 0 ? (
        <p className="text-sm text-muted-foreground" role={loadError ? 'alert' : undefined}>
          {loadError
            ? 'Related records could not be loaded.'
            : 'No leads, contacts, companies or deals linked yet.'}
        </p>
      ) : (
        <div className="space-y-3">
          {grouped.map((g) => (
            <div key={g.type}>
              <div className="text-xs uppercase tracking-wide text-muted-foreground mb-1">{g.label}s</div>
              <ul className="space-y-1">
                {g.items.map((r) => {
                  const href = hrefFor(r.entityType, r.entityId);
                  return (
                    <li key={r.linkId} className="flex items-center justify-between text-sm py-1">
                      {href ? (
                        <Link href={href} className="text-primary hover:underline truncate">{recordLabel(r)}</Link>
                      ) : (
                        <span className="truncate">{recordLabel(r)}</span>
                      )}
                      <button onClick={() => removeLink(r.linkId)} aria-label={`Unlink ${recordLabel(r)}`} className="p-1 rounded hover:bg-destructive/10 text-destructive shrink-0">
                        <X className="w-4 h-4" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
