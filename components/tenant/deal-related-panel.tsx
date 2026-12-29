/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FileText, ListChecks, Receipt, FolderKanban, FileSignature, Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';

/**
 * Field names below are the camelCase Drizzle row shapes actually returned by
 * the three APIs - verified against:
 *   GET /api/tenant/follow-ups?deal_id=  -> { data: [...] }
 *   GET /api/tenant/quotes?dealId=       -> { quotes: [...] }
 *   GET /api/tenant/invoices             -> { data: [...] }  (no deal filter)
 */
interface FollowUpItem {
  id: string;
  title?: string | null;
  dueDate?: string | null;
  status?: string | null;
}

interface QuoteItem {
  id: string;
  quoteNumber?: string | null;
  title?: string | null;
  totalAmount?: string | number | null;
  status?: string | null;
}

/** GET /api/tenant/projects?dealId= -> { data }; GET /api/tenant/contracts?dealId= -> { contracts } (0161). */
interface ProjectItem { id: string; name?: string | null; status?: string | null }
interface ContractItem { id: string; title?: string | null; status?: string | null; totalValue?: string | number | null }

interface InvoiceItem {
  id: string;
  invoiceNumber?: string | null;
  totalAmount?: string | number | null;
  status?: string | null;
  dealId?: string | null;
}

function formatAmount(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return `$${n.toLocaleString()}`;
}

function formatDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString();
}

export default function DealRelatedPanel({ dealId, dealTitle, dealValue }: { dealId: string; dealTitle?: string; dealValue?: number | string | null }) {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [contracts, setContracts] = useState<ContractItem[]>([]);
  const [creating, setCreating] = useState<'project' | 'contract' | null>(null);
  const [followUps, setFollowUps] = useState<FollowUpItem[]>([]);
  const [quotes, setQuotes] = useState<QuoteItem[]>([]);
  const [invoices, setInvoices] = useState<InvoiceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      // A refused feed used to become `{}`, rendering "No … linked to this
      // deal" for every section during a partial outage.
      const getJson = (url: string) => fetchJsonSafe<Record<string, unknown>>(url, { signal });

      // Delivery hand-off (runtime audit G3/G4). A module that is off answers 403;
      // that hides the section rather than flagging the whole panel as failed.
      const [pRes, cRes] = await Promise.all([
        getJson(`/api/tenant/projects?dealId=${encodeURIComponent(dealId)}`),
        getJson(`/api/tenant/contracts?dealId=${encodeURIComponent(dealId)}`),
      ]);
      if (!cancelled && !signal.aborted) {
        setProjects(pRes.status === 'ok' && Array.isArray(pRes.data.data) ? (pRes.data.data as ProjectItem[]) : []);
        setContracts(cRes.status === 'ok' && Array.isArray(cRes.data.contracts) ? (cRes.data.contracts as ContractItem[]) : []);
      }

      const [fuRes, qRes, iRes] = await Promise.all([
        // follow-ups filters server-side on deal_id (snake_case param)
        getJson(`/api/tenant/follow-ups?deal_id=${encodeURIComponent(dealId)}`),
        // quotes filters server-side on dealId (camelCase param)
        getJson(`/api/tenant/quotes?dealId=${encodeURIComponent(dealId)}`),
        // invoices has NO deal filter, so it is narrowed client-side below
        getJson('/api/tenant/invoices?limit=100'),
      ]);

      if (cancelled || signal.aborted) return;
      setLoadError([fuRes, qRes, iRes].some(r => r.status === 'error'));
      const fu = fuRes.status === 'ok' ? fuRes.data : {};
      const q = qRes.status === 'ok' ? qRes.data : {};
      const i = iRes.status === 'ok' ? iRes.data : {};

      setFollowUps(Array.isArray(fu.data) ? (fu.data as FollowUpItem[]) : []);
      setQuotes(Array.isArray(q.quotes) ? (q.quotes as QuoteItem[]) : []);
      setInvoices(
        Array.isArray(i.data)
          ? (i.data as InvoiceItem[]).filter((inv) => inv.dealId === dealId)
          : []
      );
      setLoading(false);
    }

    load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [dealId]);

  // One click from a won deal to delivery: the server copies the deal's contact and company.
  async function startFromDeal(kind: 'project' | 'contract') {
    setCreating(kind);
    try {
      const name = dealTitle?.trim() || 'Deal';
      if (kind === 'project') {
        const res = await fetchJsonOrThrow<{ data: { id: string } }>('/api/tenant/projects', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, deal_id: dealId }),
        });
        toast.success('Project started');
        router.push(`/tenant/projects/${res.data.id}`);
      } else {
        const value = Number(dealValue ?? 0);
        const res = await fetchJsonOrThrow<{ contract: { id: string } }>('/api/tenant/contracts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: name, deal_id: dealId, ...(Number.isFinite(value) && value > 0 ? { value } : {}) }),
        });
        toast.success('Contract created');
        router.push(`/tenant/contracts/${res.contract.id}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not create the ${kind}`);
    } finally {
      setCreating(null);
    }
  }

  if (loading) {
    return (
      <div className="animate-pulse space-y-3">
        <div className="h-8 bg-muted rounded w-32" />
        <div className="h-20 bg-muted rounded" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {loadError && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-300">
          Some related records could not be loaded — empty sections here would be a lie.
        </div>
      )}
      {/* Delivery: projects and contracts started from this deal */}
      <section>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <FolderKanban className="w-4 h-4" /> Projects ({projects.length})
          </h3>
          <button type="button" disabled={creating !== null} onClick={() => void startFromDeal('project')}
            className="text-xs text-violet-600 hover:underline inline-flex items-center gap-1 disabled:opacity-50">
            <Plus className="w-3 h-3" /> Start project
          </button>
        </div>
        {projects.length === 0 ? (
          <p className="text-xs text-muted-foreground">No project for this deal yet</p>
        ) : (
          <div className="space-y-1">
            {projects.slice(0, 5).map((p) => (
              <Link key={p.id} href={`/tenant/projects/${p.id}`} className="flex items-center justify-between p-2 rounded border text-sm hover:bg-muted/50">
                <span className="truncate">{p.name || `Project ${p.id.slice(0, 8)}`}</span>
                <span className="text-xs px-1.5 py-0.5 bg-muted rounded capitalize">{p.status || 'active'}</span>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <FileSignature className="w-4 h-4" /> Contracts ({contracts.length})
          </h3>
          <button type="button" disabled={creating !== null} onClick={() => void startFromDeal('contract')}
            className="text-xs text-violet-600 hover:underline inline-flex items-center gap-1 disabled:opacity-50">
            <Plus className="w-3 h-3" /> Create contract
          </button>
        </div>
        {contracts.length === 0 ? (
          <p className="text-xs text-muted-foreground">No contract for this deal yet</p>
        ) : (
          <div className="space-y-1">
            {contracts.slice(0, 5).map((c) => {
              const amount = formatAmount(c.totalValue);
              return (
                <Link key={c.id} href={`/tenant/contracts/${c.id}`} className="flex items-center justify-between p-2 rounded border text-sm hover:bg-muted/50">
                  <span className="truncate">{c.title || `Contract ${c.id.slice(0, 8)}`}</span>
                  <div className="flex items-center gap-2">
                    {amount && <span className="text-xs font-medium">{amount}</span>}
                    <span className="text-xs px-1.5 py-0.5 bg-muted rounded capitalize">{c.status || 'draft'}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {/* Follow-ups */}
      <section>
        <h3 className="text-sm font-semibold flex items-center gap-2 mb-2">
          <ListChecks className="w-4 h-4" /> Follow-Ups ({followUps.length})
        </h3>
        {followUps.length === 0 ? (
          <p className={`text-xs ${loadError ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`} role={loadError ? 'alert' : undefined}>{loadError ? 'Follow-ups could not be loaded.' : 'No follow-ups linked to this deal'}</p>
        ) : (
          <div className="space-y-1">
            {followUps.slice(0, 5).map((fu) => {
              const due = formatDate(fu.dueDate);
              return (
                <div key={fu.id} className="flex items-center justify-between p-2 rounded border text-sm">
                  <span className="truncate">{fu.title || fu.id}</span>
                  <div className="flex items-center gap-2">
                    {due && <span className="text-xs text-muted-foreground">{due}</span>}
                    <span className="text-xs px-1.5 py-0.5 bg-muted rounded capitalize">{fu.status || 'pending'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Quotes */}
      <section>
        <h3 className="text-sm font-semibold flex items-center gap-2 mb-2">
          <FileText className="w-4 h-4" /> Quotes ({quotes.length})
        </h3>
        {quotes.length === 0 ? (
          <p className={`text-xs ${loadError ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`} role={loadError ? 'alert' : undefined}>{loadError ? 'Quotes could not be loaded.' : 'No quotes linked to this deal'}</p>
        ) : (
          <div className="space-y-1">
            {quotes.slice(0, 5).map((q) => {
              const amount = formatAmount(q.totalAmount);
              return (
                <Link
                  key={q.id}
                  href={`/tenant/quotes/${q.id}`}
                  className="flex items-center justify-between p-2 rounded border text-sm hover:bg-muted/50"
                >
                  <span className="truncate">{q.title || q.quoteNumber || `Quote ${q.id.slice(0, 8)}`}</span>
                  <div className="flex items-center gap-2">
                    {amount && <span className="text-xs font-medium">{amount}</span>}
                    <span className="text-xs px-1.5 py-0.5 bg-muted rounded capitalize">{q.status || 'draft'}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {/* Invoices */}
      <section>
        <h3 className="text-sm font-semibold flex items-center gap-2 mb-2">
          <Receipt className="w-4 h-4" /> Invoices ({invoices.length})
        </h3>
        {invoices.length === 0 ? (
          <p className={`text-xs ${loadError ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`} role={loadError ? 'alert' : undefined}>{loadError ? 'Invoices could not be loaded.' : 'No invoices linked to this deal'}</p>
        ) : (
          <div className="space-y-1">
            {invoices.slice(0, 5).map((inv) => {
              const amount = formatAmount(inv.totalAmount);
              return (
                <Link
                  key={inv.id}
                  href={`/tenant/invoices/${inv.id}`}
                  className="flex items-center justify-between p-2 rounded border text-sm hover:bg-muted/50"
                >
                  <span className="truncate">{inv.invoiceNumber || `Invoice ${inv.id.slice(0, 8)}`}</span>
                  <div className="flex items-center gap-2">
                    {amount && <span className="text-xs font-medium">{amount}</span>}
                    <span className="text-xs px-1.5 py-0.5 bg-muted rounded capitalize">{inv.status || 'draft'}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
