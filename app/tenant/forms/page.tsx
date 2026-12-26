/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, FileText, ExternalLink, Copy, Check, ToggleLeft, ToggleRight,
  Trash2, Loader2, X, Eye, ChevronRight, BarChart3 } from 'lucide-react';
import { cn, formatRelativeTime } from '@/lib/utils';
import { confirmThen } from '@/components/ui/confirm-dialog';
import Pagination from '@/components/tenant/pagination';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface FormFieldDef {
  key: string;
  label: string;
  type: string;
  required: boolean;
}

interface FormItem {
  id: string;
  name: string;
  description?: string;
  is_active?: boolean;
  isActive?: boolean;
  fields?: FormFieldDef[];
  submissions?: number;
  submissions_count?: number;
  submissionsCount?: number;
  views_count?: number;
  viewsCount?: number;
  settings?: { success_message?: string; notify_email?: string };
}

interface FormSubmissionRecord {
  id: string;
  first_name?: string;
  last_name?: string;
  contact_email?: string;
  contact_id?: string;
  data?: Record<string, unknown>;
  created_at: string;
}

const FIELD_TYPES = [
  { id:'text', label:'Text' }, { id:'email', label:'Email' },
  { id:'phone', label:'Phone' }, { id:'textarea', label:'Long text' },
  { id:'select', label:'Dropdown' }, { id:'checkbox', label:'Checkbox' },
  { id:'number', label:'Number' }, { id:'date', label:'Date' },
];

const limit = 20;

export default function FormsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [_selected, _setSelected] = useState<FormItem | null>(null);
  const [copiedId, setCopiedId] = useState<string|null>(null);
  const [offset, setOffset] = useState(0);
  const [form, setForm] = useState({
    name:'', description:'',
    fields:[
      { key:'first_name', label:'First Name', type:'text', required:true },
      { key:'email',      label:'Email',      type:'email', required:true },
      { key:'message',    label:'Message',    type:'textarea', required:false },
    ],
    settings:{ success_message:'Thank you! We will be in touch.', notify_email:'' },
  });

  // #1328: list via TanStack Query (was raw fetch + useEffect). offset is part
  // of the key so paging refetches and caches per page.
  //
  // #2829: this read bound neither `error` nor `refetch`, so a refusal had no
  // channel at all and the page answered it with "No forms yet / Build a lead
  // capture form and embed it on any website in seconds" plus a button that
  // starts a duplicate of a form that exists. Forms have public embed URLs, so
  // rebuilding one silently puts a second live collector on the same site.
  const FORMS_QUERY = ['tenant', 'forms', { offset }] as const;
  const { data, isLoading: loading, error: formsError, refetch: refetchForms } = useApiQuery<{ data?: FormItem[]; total?: number }>(
    FORMS_QUERY,
    `/api/tenant/forms?limit=${limit}&offset=${offset}`,
  );
  const forms: FormItem[] = (data?.data ?? []).map((f) => ({ ...f, is_active: f.is_active ?? f.isActive ?? false, submissions_count: f.submissions_count ?? f.submissionsCount ?? f.submissions ?? 0, views_count: f.views_count ?? f.viewsCount ?? 0 }));
  const total = data?.total ?? 0;
  const reload = () => queryClient.invalidateQueries({ queryKey: ['tenant', 'forms'] });

  // #2872: `reload()` is what every mutation here calls on success, and the prefix
  // matches both reads — the paged list and the open drawer. So the action that
  // changes the data is the action that revalidates it, and a refused revalidation
  // left `error` set beside the rows TanStack had kept, which the bare `error ?` branch
  // read exactly like a read that never answered. `failed` is the outage; `stale` keeps
  // what is on screen and says so. Paging is the exception: `offset` is in the key, so a
  // page that has never answered is `failed`, not a last read of the page before it.
  const formsFailed = Boolean(formsError) && !data;
  const formsStale = Boolean(formsError) && Boolean(data);
  const formsReason = formsError?.message || 'no response from the server';

  const createMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/forms', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify(form),
      });
    },
    onSuccess: () => { toast.success('Form created'); setShowCreate(false); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });
  const saving = createMutation.isPending;
  const create = (e: React.FormEvent) => { e.preventDefault(); createMutation.mutate(); };

  const toggleMutation = useMutation({
    mutationFn: async (f: { id: string; is_active?: boolean }) => {
      await fetchJsonOrThrow(`/api/tenant/forms/${f.id}`, {
        method:'PATCH', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ is_active: !f.is_active }),
      });
    },
    onSuccess: () => reload(),
    onError: (e: Error) => toast.error(e.message || 'Failed to update form'),
  });
  const toggle = async (f: { id: string; is_active?: boolean }) => {
    const becomingActive = !f.is_active;
    await confirmThen(
      becomingActive
        ? 'Publish this form? It will become publicly accessible immediately.'
        : 'Unpublish this form? The public link will stop working.',
      async () => { toggleMutation.mutate(f); },
      'always'
    );
  };

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/forms/${id}`, { method:'DELETE' });
    },
    onSuccess: () => { toast.success('Deleted'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete form'),
  });
  const del = async (id: string) => {
    const f = forms.find(x => x.id === id);
    await confirmThen(`Delete form "${f?.name || 'this form'}"?`, async () => {
      deleteMutation.mutate(id);
    });
  };

  const [viewingSubmissions, setViewingSubmissions] = useState<FormItem | null>(null);

  // #1328: submissions loaded on-demand via a query keyed by the viewed form.
  //
  // #2829: this one bound `error` and spent it on a `useEffect` toast, then drew
  // "No submissions yet / Share your form link or embed it on your site to start
  // collecting leads." — the drawer telling whoever is chasing a lead that the
  // form has collected nothing, when the request never got through.
  const { data: submissionsData, isLoading: loadingSubmissions, error: submissionsError, refetch: refetchSubmissions } = useApiQuery<{ data?: { submissions?: FormSubmissionRecord[] } }>(
    ['tenant', 'forms', 'submissions', viewingSubmissions?.id ?? 'none'],
    `/api/tenant/forms/${viewingSubmissions?.id}`,
    { enabled: !!viewingSubmissions },
  );
  const submissions: FormSubmissionRecord[] = (submissionsData?.data?.submissions ?? []).map((s) => {
    const r = s as unknown as Record<string, unknown>;
    const v = (k: string, alt: string) => String(r[k] ?? r[alt] ?? '');
    return { id: v('id', 'id'), first_name: v('first_name', 'firstName'), last_name: v('last_name', 'lastName'), contact_email: v('contact_email', 'contactEmail'), contact_id: (r.contact_id ?? r.contactId) as string | undefined, data: (r.data ?? {}) as Record<string, unknown>, created_at: v('created_at', 'createdAt') };
  });
  const submissionsFailed = Boolean(submissionsError) && !submissionsData;
  const submissionsStale = Boolean(submissionsError) && Boolean(submissionsData);
  const submissionsReason = submissionsError?.message || 'no response from the server';

  const viewSubmissions = (form: { id: string }) => {
    setViewingSubmissions(form as FormItem);
  };

  const copyEmbed = (formId: string) => {
    const script = `<script src="${window.location.origin}/api/embed/form.js" data-form-id="${formId}" async></script>`;
    navigator.clipboard.writeText(script);
    setCopiedId(formId);
    setTimeout(() => setCopiedId(null), 2000);
    toast.success('Embed code copied!');
  };

  const copyPublicLink = (formId: string) => {
    const url = `${window.location.origin}/forms/public/${formId}`;
    navigator.clipboard.writeText(url);
    setCopiedId(formId);
    setTimeout(() => setCopiedId(null), 2000);
    toast.success('Public form link copied! Share this URL with anyone.');
  };

  const openPublicForm = (formId: string) => {
    window.open(`/forms/public/${formId}`, '_blank');
  };

  const addField = () => setForm(f => ({...f, fields:[...f.fields, { key:`field_${Date.now()}`, label:'New Field', type:'text', required:false }]}));
  const removeField = (i: number) => setForm(f => ({...f, fields:f.fields.filter((_,idx) => idx !== i)}));
  const updateField = (i: number, key: string, val: unknown) =>
    setForm(f => ({...f, fields:f.fields.map((x: FormFieldDef, idx) => idx === i ? {...x, [key]:val} : x)}));

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  return (
    <div className="max-w-[1600px] mx-auto space-y-6 animate-fade-in">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold">Forms</h1>
          <p className="text-sm text-muted-foreground">Build lead capture forms — embed anywhere with one line of code</p>
        </div>
        <button onClick={() => setShowCreate(true)}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4"/>New Form
        </button>
      </div>

      {/* Create form builder */}
      {showCreate && (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">New Form</h3>
            <button onClick={() => setShowCreate(false)} aria-label="Close new form"><X className="w-4 h-4 text-muted-foreground" /></button>
          </div>
          <form onSubmit={create} className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="col-span-2">
                <label htmlFor="forms-form-name" className="block text-xs font-medium text-muted-foreground mb-1">Form Name *</label>
                <input id="forms-form-name" value={form.name} onChange={e => setForm(f => ({...f, name:e.target.value}))} required className={inp} placeholder="e.g. Contact Us Form" autoFocus />
              </div>
            </div>

            {/* Fields builder */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-semibold">Fields ({form.fields.length})</h4>
                <button type="button" onClick={addField} className="text-xs text-violet-600 font-medium flex items-center gap-1">
                  <Plus className="w-3 h-3" />Add field
                </button>
              </div>
              <div className="space-y-2">
                {form.fields.map((field, i) => (
                  <div key={field.key} className="flex gap-2 items-center">
                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input value={field.label} onChange={e => updateField(i, 'label', e.target.value)}
                        className={inp} placeholder="Field label" />
                      <select value={field.type} onChange={e => updateField(i, 'type', e.target.value)} className={inp}>
                        {FIELD_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
                      </select>
                      <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input type="checkbox" checked={field.required} onChange={e => updateField(i, 'required', e.target.checked)}
                          className="w-4 h-4 rounded border-border text-violet-600" />
                        Required
                      </label>
                    </div>
                    {form.fields.length > 1 && (
                      <button type="button" onClick={() => removeField(i)} aria-label="Remove field" className="text-muted-foreground hover:text-red-500">
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
          ))}
                </div>
              </div>

              <div className="flex gap-2 justify-end">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" disabled={saving||!form.name} className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Create Form
                </button>
              </div>
            </form>
          </div>
        )}
      {/* Forms list */}
      {loading ? <ListSkeleton /> :
      formsFailed ? (
        <InlineErrorState
          message={`Failed to load your forms: ${formsReason}`}
          onRetry={refetchForms}
        />
      ) : (
        <>
        {formsStale && (
          <InlineErrorState
            message={`Could not refresh, so the forms below are the last read: ${formsReason}. One you just created, published or deleted is not reflected here.`}
            onRetry={refetchForms}
          />
        )}
      {forms.length === 0 ? (
        <div className="text-center py-16 border border-dashed border-border rounded-2xl">
          <FileText className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No forms yet</p>
          <p className="text-sm text-muted-foreground mt-1">Build a lead capture form and embed it on any website in seconds</p>
          <button onClick={() => setShowCreate(true)} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto hover:bg-violet-700">
            <Plus className="w-4 h-4"/>Build First Form
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {forms.map(f => (
            <div key={f.id} className="rounded-2xl border border-border bg-card p-4 flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="flex items-center gap-4 min-w-0 flex-1">
                <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-950/40 flex items-center justify-center shrink-0">
                  <FileText className="w-5 h-5 text-blue-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold text-sm">{f.name}</p>
                    <span className={cn('text-[11px] font-bold px-2 py-0.5 rounded-full',
                      f.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-muted text-muted-foreground')}>
                      {f.is_active ? 'Active' : 'Paused'}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {f.views_count ?? 0} views · {f.submissions_count ?? f.submissions ?? 0} submissions
                    {Array.isArray(f.fields) && ` · ${f.fields.length} fields`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap sm:shrink-0">
                <button type="button" onClick={() => viewSubmissions(f)} title="View submissions"
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-violet-50 dark:bg-violet-950/40 text-violet-600 dark:text-violet-400 hover:bg-violet-100 dark:hover:bg-violet-900/60 text-xs font-medium transition-colors">
                  <FileText className="w-3.5 h-3.5" /> <span className="hidden md:inline">Submissions</span>
                </button>
                <Link href={`/tenant/forms/${f.id}/analytics`} title="Form analytics"
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-xs font-medium transition-colors">
                  <BarChart3 className="w-3.5 h-3.5" /> <span className="hidden md:inline">Analytics</span>
                </Link>
                <button type="button" onClick={() => openPublicForm(f.id)} title="View public form"
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-xs font-medium transition-colors">
                  <Eye className="w-3.5 h-3.5" /> <span className="hidden md:inline">View</span>
                </button>
                <button type="button" onClick={() => copyPublicLink(f.id)} title="Copy share link"
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-xs font-medium transition-colors">
                  <ExternalLink className="w-3.5 h-3.5" /> <span className="hidden md:inline">Share</span>
                </button>
                <button type="button" onClick={() => copyEmbed(f.id)} title="Copy embed code"
                  className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground transition-colors">
                  {copiedId === f.id ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                </button>
                <button type="button" onClick={() => toggle(f)} title={f.is_active ? 'Pause form' : 'Activate form'}
                  className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg hover:bg-accent text-muted-foreground hover:text-violet-600 transition-colors">
                  {f.is_active ? <ToggleRight className="w-5 h-5 text-violet-600" /> : <ToggleLeft className="w-5 h-5" />}
                </button>
                <div className="hidden sm:block w-px h-6 bg-border mx-1" aria-hidden="true" />
                <button type="button" onClick={() => del(f.id)} aria-label="Delete form" title="Delete form"
                  className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-red-50 text-muted-foreground hover:text-red-600 transition-colors ml-2 sm:ml-1">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}

          {/* Pagination — single instance below the list (#1116) */}
          <Pagination total={total} offset={offset} limit={limit} onChange={setOffset} />

          {/* Submissions Modal */}
          {viewingSubmissions && (
            <Dialog open={!!viewingSubmissions} onOpenChange={(open) => { if (!open) setViewingSubmissions(null); }}>
              <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col p-0 gap-0">
                <DialogHeader className="p-5 border-b">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-violet-100 dark:bg-violet-950/40 flex items-center justify-center">
                      <FileText className="w-5 h-5 text-violet-600" />
                    </div>
                    <div>
                      <DialogTitle className="font-bold text-lg">{viewingSubmissions.name}</DialogTitle>
                      <DialogDescription>Recent Submissions</DialogDescription>
                    </div>
                  </div>
                </DialogHeader>

                <div className="flex-1 overflow-y-auto p-0 scrollbar-thin">
                  {loadingSubmissions ? (
                    <div className="flex flex-col items-center justify-center py-20 gap-3">
                      <Loader2 className="w-8 h-8 animate-spin text-violet-600" />
                      <p className="text-sm text-muted-foreground font-medium">Loading submissions...</p>
                    </div>
                  ) : submissionsFailed ? (
                    <div className="p-5">
                      <InlineErrorState
                        message={`Failed to load this form's submissions: ${submissionsReason}`}
                        onRetry={refetchSubmissions}
                      />
                    </div>
                  ) : (
                    <>
                    {submissionsStale && (
                      <div className="p-5">
                        <InlineErrorState
                          message={`Could not refresh, so the submissions below are the last read: ${submissionsReason}. One that arrived since this was fetched is not in here.`}
                          onRetry={refetchSubmissions}
                        />
                      </div>
                    )}
                    {submissions.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 text-center px-10">
                      <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                        <FileText className="w-8 h-8 text-muted-foreground/40" />
                      </div>
                      <h4 className="font-bold">No submissions yet</h4>
                      <p className="text-sm text-muted-foreground mt-1 max-w-xs">Share your form link or embed it on your site to start collecting leads.</p>
                    </div>
                  ) : (
                    <div className="divide-y divide-border">
                      {submissions.map((sub, _i) => (
                        <div key={sub.id} className="p-5 hover:bg-accent/30 transition-colors">
                          <div className="flex items-start justify-between mb-3">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center text-white text-[11px] font-bold">
                                {sub.contact_email ? sub.contact_email.charAt(0).toUpperCase() : '?'}
                              </div>
                              <div>
                                <p className="text-sm font-bold">{sub.first_name || 'Anonymous'} {sub.last_name || ''}</p>
                                <p className="text-xs text-muted-foreground">{sub.contact_email || 'No email provided'}</p>
                              </div>
                            </div>
                            <span className="text-[11px] font-medium text-muted-foreground bg-muted px-2 py-1 rounded-full">
                              {formatRelativeTime(sub.created_at)}
                            </span>
                          </div>
                          
                          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                            {Object.entries(sub.data || {}).map(([key, val]) => (
                              <div key={key} className="bg-muted/50 rounded-lg p-2.5">
                                <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-0.5">{key}</p>
                                <p className="text-xs font-medium whitespace-pre-wrap break-words" title={String(val)}>
                                  {typeof val === 'boolean' ? (val ? 'Yes' : 'No') : String(val)}
                                </p>
                              </div>
                            ))}
                          </div>

                          <div className="mt-4 rounded-xl border border-border bg-background/60 p-3 space-y-3">
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Use this submission</p>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  const payload = {
                                    submission_id: sub.id,
                                    contact_id: sub.contact_id ?? null,
                                    contact_name: [sub.first_name, sub.last_name].filter(Boolean).join(' ') || null,
                                    contact_email: sub.contact_email || null,
                                    submitted_at: sub.created_at,
                                    data: sub.data ?? {},
                                  };
                                  try {
                                    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
                                    toast.success('Submission data copied');
                                  } catch {
                                    toast.error('Could not copy submission data');
                                  }
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-[11px] font-medium transition-colors"
                              >
                                <Copy className="w-3 h-3" /> Copy all data
                              </button>
                              {sub.contact_id ? (
                                <button
                                  type="button"
                                  onClick={() => { setViewingSubmissions(null); router.push(`/tenant/contacts/${sub.contact_id}`); }}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 text-[11px] font-medium transition-colors dark:border-violet-800 dark:bg-violet-950/30 dark:text-violet-300"
                                >
                                  View contact <ChevronRight className="w-3 h-3" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(JSON.stringify(sub.data ?? {}, null, 2)).catch(() => undefined);
                                    setViewingSubmissions(null);
                                    router.push('/tenant/contacts');
                                    toast.success('Submission data copied. Create or open the matching contact in Contacts.');
                                  }}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-[11px] font-medium transition-colors"
                                >
                                  Use for contact <ChevronRight className="w-3 h-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(JSON.stringify(sub.data ?? {}, null, 2)).catch(() => undefined);
                                  setViewingSubmissions(null);
                                  router.push('/tenant/leads');
                                  toast.success('Submission data copied. Create a lead from this data in Leads.');
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-[11px] font-medium transition-colors"
                              >
                                Use as lead <ChevronRight className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(JSON.stringify(sub.data ?? {}, null, 2)).catch(() => undefined);
                                  setViewingSubmissions(null);
                                  router.push('/tenant/deals');
                                  toast.success('Submission data copied. Create a deal from this data in Deals.');
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-[11px] font-medium transition-colors"
                              >
                                Use for deal <ChevronRight className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(JSON.stringify(sub.data ?? {}, null, 2)).catch(() => undefined);
                                  setViewingSubmissions(null);
                                  router.push('/tenant/tasks');
                                  toast.success('Submission data copied. Create a follow-up task in Tasks.');
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-[11px] font-medium transition-colors"
                              >
                                Create follow-up task <ChevronRight className="w-3 h-3" />
                              </button>
                            </div>
                            <p className="text-[11px] text-muted-foreground">One submission can be used in multiple ways (contact, lead, deal, task). Copy data keeps the full payload available while you work.</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                    </>
                  )}
                </div>
                
                <div className="p-5 border-t border-border bg-muted/20">
                  <p className="text-xs text-muted-foreground text-center italic">Only the 50 most recent submissions are shown here.</p>
                </div>
              </DialogContent>
            </Dialog>
          )}

          {/* Embed & Share instructions */}
          <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-3">
            <h4 className="text-sm font-semibold">How to use forms</h4>
            
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">📋 Option 1: Share Link (Easiest)</p>
              <p className="text-xs text-muted-foreground mb-2">Click <ExternalLink className="w-3 h-3 inline" /> <strong>Share</strong> on any form to copy its public link. Share this URL with anyone — they can fill it out without logging in.</p>
            </div>
            
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">👁️ Option 2: View Form</p>
              <p className="text-xs text-muted-foreground mb-2">Click <Eye className="w-3 h-3 inline" /> <strong>View</strong> to open the form in a new tab. Perfect for testing or sharing directly.</p>
            </div>
            
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">💻 Option 3: Embed on Website</p>
              <p className="text-xs text-muted-foreground mb-2">Click <Copy className="w-3 h-3 inline" /> on any form to copy its embed code, then paste into your website:</p>
              <code className="text-xs bg-muted px-3 py-2 rounded-lg block font-mono text-muted-foreground">
                {'<script src="https://yourcrm.com/api/embed/form.js" data-form-id="FORM_ID" async></script>'}
              </code>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
