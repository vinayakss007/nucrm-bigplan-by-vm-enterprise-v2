/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { useParams } from 'next/navigation';
import { FileText, CheckCircle, Loader2, AlertCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { getFieldIdentity } from '@/lib/forms/field-shape';
import InlineErrorState from '@/components/shared/inline-error-state';

interface PublicForm { name?: string; description?: string; settings?: { success_message?: string }; fields?: PublicFormField[] }
interface PublicFormField {
  key?: string;
  id?: string;
  name?: string;
  label: string;
  type?: string;
  required?: boolean;
  options?: string[];
}

export default function PublicFormPage() {
  const params = useParams();
  const formId = params['id'] as string;
  const [submitted, setSubmitted] = useState(false);
  const [values, setValues] = useState<Record<string, unknown>>({});

  const { data: form, isLoading: loading, error, refetch } = useApiQuery<PublicForm>(
    ['forms', 'public', formId],
    `/api/tenant/forms/public/${formId}`,
  );

  const failed = !form && !loading;
  const stale = Boolean(error) && Boolean(form);
  const reason = error?.message || 'no response from the server';
  const errorStatus = (error as { status?: number } | null)?.status ?? null;
  const errorCode = ((error as { info?: { code?: string } } | null)?.info?.code) ?? null;
  const isNotFound = failed && errorStatus === 404;
  const isUnavailable = failed && errorStatus === 403 && errorCode === 'TENANT_NOT_ACTIVE';

  const submitMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/forms/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ form_id: formId, values }),
      });
    },
    onSuccess: () => { setSubmitted(true); toast.success('Form submitted successfully!'); },
    onError: (err: Error) => toast.error(err.message || 'Failed to submit form'),
  });
  const submitting = submitMutation.isPending;
  const submit = (e: React.FormEvent) => { e.preventDefault(); submitMutation.mutate(); };
  const updateValue = (key: string, value: unknown) => setValues((v) => ({ ...v, [key]: value }));
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  if (loading) return <div className="min-h-dvh flex items-center justify-center"><div className="text-center space-y-4"><Loader2 className="w-8 h-8 animate-spin mx-auto text-violet-600" /><p className="text-muted-foreground">Loading form...</p></div></div>;

  if (!form) {
    if (isNotFound) return <div className="min-h-dvh flex items-center justify-center p-4"><div className="text-center space-y-4 max-w-md p-6"><AlertCircle className="w-12 h-12 mx-auto text-red-500" /><h1 className="text-xl font-bold">Form Not Found</h1><p className="text-muted-foreground">This form may have been deleted or is no longer active.</p></div></div>;
    if (isUnavailable) return <div className="min-h-dvh flex items-center justify-center p-4"><div className="text-center space-y-4 max-w-md p-6"><AlertCircle className="w-12 h-12 mx-auto text-amber-500" /><h1 className="text-xl font-bold">This form is temporarily unavailable</h1><p className="text-muted-foreground">Nothing is wrong with this form or with your link — the organization it belongs to is not open for responses right now. Please try again later.</p></div></div>;
    return <div className="min-h-dvh flex items-center justify-center p-4"><div className="max-w-md w-full space-y-3"><div className="w-12 h-12 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 flex items-center justify-center mx-auto"><FileText className="w-6 h-6 text-white" /></div><h1 className="text-xl font-bold text-center">This form is not on your screen yet</h1><InlineErrorState message={`This form could not be read: ${reason}.`} onRetry={refetch} /></div></div>;
  }

  if (submitted) return <div className="min-h-dvh flex items-center justify-center p-4"><div className="max-w-md w-full bg-card border border-border rounded-2xl p-5 sm:p-8 text-center space-y-4"><CheckCircle className="w-16 h-16 mx-auto text-emerald-500" /><h1 className="text-2xl font-bold">{form.settings?.success_message || 'Thank you!'}</h1><p className="text-muted-foreground">Your response has been recorded.</p></div></div>;

  return (
    <div className="min-h-dvh bg-gradient-to-br from-violet-50 via-white to-indigo-50 dark:from-slate-950 dark:via-slate-900 dark:to-violet-950 flex items-center justify-center p-4">
      <div className="max-w-lg w-full bg-card border border-border rounded-2xl shadow-xl p-4 sm:p-6 space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 flex items-center justify-center mx-auto"><FileText className="w-6 h-6 text-white" /></div>
          <h1 className="text-2xl font-bold">{form.name}</h1>
          {form.description && <p className="text-sm text-muted-foreground">{form.description}</p>}
        </div>
        {stale && <InlineErrorState message={`Could not refresh, so the questions below are the last read: ${reason}.`} onRetry={refetch} />}
        <form onSubmit={submit} className="space-y-4">
          {form.fields?.map((field, index) => {
            const fid = getFieldIdentity(field) ?? `field_${index}`;
            return (
              <div key={index}>
                <label htmlFor={`form-field-${fid}`} className="block text-sm font-medium mb-1">{field.label}{field.required && <span className="text-red-500 ml-1">*</span>}</label>
                {field.type === 'textarea' ? (
                  <textarea id={`form-field-${fid}`} value={String(values[fid] || '')} onChange={e => updateValue(fid, e.target.value)} className={inp} rows={4} required={field.required} />
                ) : field.type === 'select' ? (
                  <select id={`form-field-${fid}`} value={String(values[fid] || '')} onChange={e => updateValue(fid, e.target.value)} className={inp} required={field.required}>
                    <option value="">Select...</option>
                    {field.options?.map((opt: string, i: number) => (<option key={i} value={opt}>{opt}</option>))}
                  </select>
                ) : field.type === 'checkbox' ? (
                  <label className="flex items-center gap-2 cursor-pointer"><input id={`form-field-${fid}`} type="checkbox" checked={Boolean(values[fid])} onChange={e => updateValue(fid, e.target.checked)} className="w-4 h-4 rounded border-border text-violet-600" required={field.required} /><span className="text-sm">{field.label}</span></label>
                ) : (
                  <input id={`form-field-${fid}`} type={field.type || 'text'} value={String(values[fid] || '')} onChange={e => updateValue(fid, e.target.value)} className={inp} required={field.required} />
                )}
              </div>
            );
          })}
          <button type="submit" disabled={submitting} className="w-full py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 shadow-lg shadow-violet-500/25">
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            {submitting ? 'Submitting...' : 'Submit'}
          </button>
        </form>
        <p className="text-xs text-center text-muted-foreground">Powered by <span className="font-semibold">NuCRM</span></p>
      </div>
    </div>
  );
}
