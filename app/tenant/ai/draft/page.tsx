/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useEffect, useState, useMemo } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import {
  FileEdit, Wand2, AlertCircle, Loader2, Check, Settings as SettingsIcon,
  Copy, Sparkles, ExternalLink,
} from 'lucide-react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';
import { logError } from '@/lib/errors-client';

type Template = {
  id: string | null;
  slug: string;
  name: string;
  description: string | null;
  kind: 'email' | 'note' | 'reply' | 'call_prep';
  defaultSubject?: string | null;
  default_subject?: string | null;
  seed?: boolean;
};

type EntityHit = {
  id: string;
  label: string;
  sublabel?: string;
  entity_type: 'contact' | 'deal' | 'company';
};

type DraftResp = {
  kind: string;
  subject: string | null;
  body: string;
  provider: string;
  model: string;
  // #2872: two fields the payload may leave out. They are printed below, and a blank next to
  // "tokens" reads as an answer the server never gave, so they arrive as `number | null`.
  tokens_used: number | null;
  latency_ms: number | null;
  fallbacks_used: number;
  activity_id: string | null;
  template: string;
};

const ENTITY_TYPES: { id: EntityHit['entity_type']; label: string; api: string }[] = [
  { id: 'contact', label: 'Contact',  api: '/api/tenant/contacts?limit=8&search=' },
  { id: 'deal',    label: 'Deal',     api: '/api/tenant/deals?limit=8&search=' },
  { id: 'company', label: 'Company',  api: '/api/tenant/companies?limit=8&search=' },
];

type SearchRow = { id: string; firstName?: string; lastName?: string; email?: string; title?: string; name?: string; companyName?: string };
type SearchResp = { contacts?: SearchRow[]; deals?: SearchRow[]; companies?: SearchRow[]; data?: SearchRow[] };

export default function AIDraftPage() {
  const [error, setError] = useState<string | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
  const [templateSeeded, setTemplateSeeded] = useState(false);
  const [entityType, setEntityType] = useState<EntityHit['entity_type']>('contact');
  const [entitySearch, setEntitySearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedEntity, setSelectedEntity] = useState<EntityHit | null>(null);
  const [customInstructions, setCustomInstructions] = useState('');
  const [draft, setDraft] = useState<DraftResp | null>(null);
  const [editedSubject, setEditedSubject] = useState('');
  const [editedBody, setEditedBody] = useState('');
  const [copied, setCopied] = useState(false);

  // #1328: templates via TanStack Query (was raw fetch + useEffect). The API
  // merges db rows + seeds; for non-admins it 404s, so we fall back to [].
  const { data: templatesData, isLoading: templatesLoading, error: templatesError, refetch: refetchTemplates } =
    useApiQuery<{ templates?: Template[]; seeds?: Template[] }>(
      ['tenant', 'admin', 'ai-templates'],
      '/api/tenant/admin/ai-templates',
      { retry: false },
    );
  // #2872: at base this memo returned [] on ANY error, so a refused refresh took the rows the
  // read had already answered with and handed the picker an empty list — under a banner saying
  // they could not be loaded. `apiFetcher` keeps `data` through a failed revalidation, so the
  // list is simply what the payload said, and the failure states below decide what is said
  // about it.
  const templates: Template[] | null = useMemo(() => {
    if (templatesLoading) return null;
    return [...(templatesData?.templates ?? []), ...(templatesData?.seeds ?? [])];
  }, [templatesData, templatesLoading]);
  // Three states, keyed on the payload and not on the flag: a read that never answered, and a
  // read that answered and then had this refresh refused.
  const is404 = templatesError?.status === 404;
  const templatesFailed = Boolean(templatesError) && !templatesData && !is404;
  const templatesStale = Boolean(templatesError) && Boolean(templatesData) && !is404;
  const templatesReason = templatesError?.message || 'no response from the server';
  // #1328 documented this endpoint as admin-only, so a 404 genuinely IS the answer "you have no
  // templates to pick" — it is neither of the two failures above.
  const templatesOutageMessage = `Failed to load your AI templates: ${templatesReason}. The picker is unanswered, and this is not a statement that you have nothing to pick.`;
  const templatesStaleMessage = `Could not refresh your AI templates, so the list below is the last read: ${templatesReason}. A template added, edited or removed since that read is missing or wrong here, and Generate drafts from what is listed.`;
  const templatesStaleEmptyMessage = `Could not refresh your AI templates, so the empty picker below is the last read: ${templatesReason}. A template created since that read is not offered here, and this is not a statement that you have none.`;
  // Seed the initial selection once templates arrive.
  useEffect(() => {
    if (!templateSeeded && templates && templates.length > 0) {
      setSelectedTemplate(templates[0] ?? null);
      setTemplateSeeded(true);
    }
  }, [templates, templateSeeded]);

  // Debounce the entity search (preserves the original 250ms typeahead delay).
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(entitySearch), 250);
    return () => clearTimeout(t);
  }, [entitySearch]);

  // #1328: entity typeahead via TanStack Query (was a debounced fetch in an
  // effect). entityType + debounced search are part of the key.
  const searchCfg = ENTITY_TYPES.find(e => e.id === entityType)!;
  const { data: searchData, error: searchError, refetch: refetchSearch } = useApiQuery<SearchResp>(
    ['tenant', 'ai', 'draft-search', entityType, debouncedSearch],
    searchCfg.api + encodeURIComponent(debouncedSearch),
    { enabled: Boolean(debouncedSearch.trim()) },
  );
  const entityHits: EntityHit[] = useMemo(() => {
    // The list routes answer `{ data: [...] }`; the entity-keyed reads were
    // speculative and never matched (#4513).
    const list = searchData?.data ?? [];
    return list.slice(0, 8).map((row): EntityHit => {
      if (entityType === 'contact') {
        return {
          id: row.id,
          entity_type: 'contact',
          label: `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim() || (row.email ?? '—'),
          sublabel: row.email ?? row.companyName ?? undefined,
        };
      }
      if (entityType === 'deal') {
        return { id: row.id, entity_type: 'deal', label: row.title ?? '—' };
      }
      return { id: row.id, entity_type: 'company', label: row.name ?? '—' };
    });
  }, [searchData, entityType]);
  // #2872: the same split for the second read, which at base bound no `error` at all. Its result
  // only renders when it has rows, so a search that never answered and a search whose refresh was
  // refused were both invisible — the type box sat there with nothing under it. Keyed on
  // `searchData`, so the caveat is armed by whether the read ever answered and not by whether the
  // last answer happened to have matches.
  const searchFailed = Boolean(searchError) && !searchData;
  const searchStale = Boolean(searchError) && Boolean(searchData);
  const searchReason = searchError?.message || 'no response from the server';
  const searchOutageMessage = `Failed to load the ${searchCfg.label} search: ${searchReason}. The match list is unanswered, and this is not a statement that nothing matched.`;
  const searchStaleMessage = `Could not refresh the ${searchCfg.label} search, so what is listed below is the last read: ${searchReason}. An entity added, renamed or removed since that read is wrong here, and Generate drafts against it.`;

  const generateMutation = useMutation({
    mutationFn: async () => {
      const body = {
        ...(selectedTemplate?.id ? { template_id: selectedTemplate.id } : {}),
        ...(selectedTemplate?.seed ? { template_slug: selectedTemplate.slug } : {}),
        entity_type: selectedEntity!.entity_type,
        entity_id: selectedEntity!.id,
        custom_instructions: customInstructions || undefined,
      };
      return await fetchJsonOrThrow<DraftResp>('/api/tenant/ai/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
    onMutate: () => setError(null),
    onSuccess: (data) => {
      setDraft(data);
      setEditedSubject(data.subject ?? '');
      setEditedBody(data.body);
    },
    // #2872: the same fallback every other message on this page uses, applied where the failure
    // enters state. A rejection with nothing to say put '' in state, and '' is falsy, so the box
    // below did not arm at all: the draft simply never appeared and nothing said why.
    onError: (e: Error) => setError(e.message || 'no response from the server'),
  });
  const busy: 'generate' | null = generateMutation.isPending ? 'generate' : null;

  function generate() {
    if (!selectedEntity) {
      setError('Pick a contact, deal or company first');
      return;
    }
    generateMutation.mutate();
  }

  async function copy() {
    const text = draft?.kind === 'email' && editedSubject
      ? `Subject: ${editedSubject}\n\n${editedBody}`
      : editedBody;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (err) { logError({ error: err, context: "catch:[context]" }); }
  }

  async function rate(accepted: boolean) {
    if (!draft?.activity_id) return;
    fetchJsonOrThrow('/api/tenant/ai/activity', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: draft.activity_id, accepted }),
    }).catch((err) => logError({ error: err, context: "async-catch:[context]" }));
  }

  return (
    <div className="space-y-5 animate-fade-in pb-12">
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shadow-lg shrink-0">
          <FileEdit className="w-6 h-6 text-white" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-bold">Auto-Draft</h1>
          <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
            Pick an entity, pick a template, click <strong>Generate</strong>. Edit, then send. The AI fills in the gaps using <code>{`{{contact.first_name}}`}</code>-style tokens from your prompts.
          </p>
        </div>
        <Link
          href="/tenant/settings/ai-templates"
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-card hover:bg-accent text-sm"
        >
          <SettingsIcon className="w-3.5 h-3.5" />Manage templates
        </Link>
      </div>

      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 dark:border-red-800/50 dark:bg-red-950/20 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="flex-1">{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Left: picker */}
        <div className="space-y-3">
          <Card title="1. Template">
            {templates === null && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
            {templatesFailed ? (
              // #1328 documented this endpoint as admin-only, so a 404 really does mean "you
              // have no templates to pick". Anything else — a 500, a dead pool, an RLS refusal
              // — was being turned into [] and then into "No templates configured. Add one.",
              // which sends the tenant off to re-create a template they already have (#2829).
              <InlineErrorState message={templatesOutageMessage} onRetry={refetchTemplates} />
            ) : null}
            {templatesStale ? (
              // #2872: the read answered and this refresh was refused — the routine state after
              // anything invalidates the key. The rows the tenant is looking at are real, so the
              // banner sits ABOVE them and says which read they came from, instead of replacing
              // them with an outage card.
              <InlineErrorState
                className="mb-2"
                message={templates && templates.length === 0 ? templatesStaleEmptyMessage : templatesStaleMessage}
                onRetry={refetchTemplates}
              />
            ) : null}
            {!templatesFailed && !templatesStale && templates !== null && templates.length === 0 ? (
              <p className="text-sm text-muted-foreground">No templates configured. <Link href="/tenant/settings/ai-templates" className="text-violet-600 hover:underline">Add one</Link>.</p>
            ) : null}
            <div className="space-y-1.5">
              {templates?.map(t => {
                const active = selectedTemplate
                  && (selectedTemplate.id ? selectedTemplate.id === t.id : selectedTemplate.slug === t.slug);
                return (
                  <button
                    key={t.id ?? t.slug}
                    onClick={() => setSelectedTemplate(t)}
                    className={cn(
                      'w-full text-left px-3 py-2 rounded-lg border transition-colors',
                      active
                        ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/30'
                        : 'border-border hover:bg-accent'
                    )}
                  >
                    <div className="flex items-center gap-1.5 mb-0.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300">
                        {t.kind}
                      </span>
                      {t.seed && <span className="text-[10px] uppercase tracking-wider text-muted-foreground">starter</span>}
                    </div>
                    <p className="text-sm font-semibold">{t.name}</p>
                    {t.description && <p className="text-xs text-muted-foreground line-clamp-1">{t.description}</p>}
                  </button>
                );
              })}
            </div>
          </Card>

          <Card title="2. About">
            <div className="flex flex-wrap gap-1.5 mb-2">
              {ENTITY_TYPES.map(et => (
                <button
                  key={et.id}
                  onClick={() => { setEntityType(et.id); setSelectedEntity(null); setEntitySearch(''); }}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                    entityType === et.id ? 'bg-violet-600 text-white' : 'bg-muted hover:bg-accent'
                  )}
                >{et.label}</button>
              ))}
            </div>
            <input
              type="search"
              value={entitySearch}
              onChange={e => setEntitySearch(e.target.value)}
              placeholder={`Search ${entityType}s…`}
              className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500 text-sm"
            />
            {searchFailed && (
              <InlineErrorState className="mt-2" message={searchOutageMessage} onRetry={refetchSearch} />
            )}
            {searchStale && (
              // #2872: the matches are the last read's, so they stay on screen with this said —
              // and the empty list below is described as the answer it was, not as an outage.
              <InlineErrorState className="mt-2" message={searchStaleMessage} onRetry={refetchSearch} />
            )}
            {entityHits.length > 0 && (
              <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-border">
                {entityHits.map(h => (
                  <button
                    key={h.id}
                    onClick={() => setSelectedEntity(h)}
                    className={cn(
                      'w-full text-left px-3 py-2 border-b border-border/50 last:border-0 hover:bg-accent transition-colors',
                      selectedEntity?.id === h.id && 'bg-violet-50 dark:bg-violet-950/30'
                    )}
                  >
                    <p className="text-sm font-medium truncate">{h.label}</p>
                    {h.sublabel && <p className="text-xs text-muted-foreground truncate">{h.sublabel}</p>}
                  </button>
                ))}
              </div>
            )}
            {selectedEntity && (
              <div className="mt-2 flex items-center gap-2 px-3 py-2 rounded-lg bg-violet-50 dark:bg-violet-950/30 text-sm">
                <Check className="w-4 h-4 text-violet-600" />
                <span className="flex-1 truncate font-medium">{selectedEntity.label}</span>
                <button onClick={() => setSelectedEntity(null)} className="text-xs text-muted-foreground hover:text-foreground">Change</button>
              </div>
            )}
          </Card>

          <Card title="3. Optional instructions">
            <textarea
              value={customInstructions}
              onChange={e => setCustomInstructions(e.target.value)}
              rows={3}
              placeholder="e.g. Reference our pilot last quarter. Keep it under 80 words."
              className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500 text-sm"
            />
          </Card>

          <button
            onClick={generate}
            disabled={busy !== null || !selectedEntity}
            className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold"
          >
            {busy === 'generate' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            {draft ? 'Regenerate' : 'Generate draft'}
          </button>
        </div>

        {/* Right: draft */}
        <div className="space-y-3">
          <Card title="Draft" extra={
            draft && (
              <div className="flex items-center gap-2 text-[10px] text-muted-foreground font-mono">
                <span>{draft.provider}</span>
                <span>·</span>
                <span>{draft.tokens_used ?? '—'} tokens</span>
                <span>·</span>
                <span>{draft.latency_ms ?? '—'}ms</span>
                {draft.fallbacks_used > 0 && <><span>·</span><span className="text-amber-600">fallback</span></>}
              </div>
            )
          }>
            {!draft && (
              <div className="text-center py-12 text-muted-foreground">
                <Sparkles className="w-6 h-6 mx-auto mb-2 text-muted-foreground/40" />
                <p className="text-sm">No draft yet. Pick an entity and click Generate.</p>
              </div>
            )}
            {draft && (
              <div className="space-y-3">
                {draft.kind === 'email' && (
                  <Field label="Subject">
                    <input value={editedSubject} onChange={e => setEditedSubject(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500" />
                  </Field>
                )}
                <Field label="Body">
                  <textarea
                    value={editedBody}
                    onChange={e => setEditedBody(e.target.value)}
                    rows={14}
                    className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500 text-sm font-mono"
                  />
                </Field>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={copy}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-card hover:bg-accent text-sm"
                  >
                    {copied ? <><Check className="w-3.5 h-3.5 text-emerald-600" />Copied</> : <><Copy className="w-3.5 h-3.5" />Copy</>}
                  </button>
                  <div className="flex-1" />
                  <span className="text-xs text-muted-foreground">Was this useful?</span>
                  <button
                    onClick={() => rate(true)}
                    className="px-2 py-1 rounded text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                  >👍</button>
                  <button
                    onClick={() => rate(false)}
                    className="px-2 py-1 rounded text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                  >👎</button>
                </div>
              </div>
            )}
          </Card>

          {draft && (
            <Link href="/tenant/ai/activity" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1">
              See in AI activity log <ExternalLink className="w-3 h-3" />
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

function Card({ title, extra, children }: { title: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground">{title}</h2>
        {extra}
      </div>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="block text-xs font-semibold text-muted-foreground mb-1">{label}</span>
      {children}
    </label>
  );
}
