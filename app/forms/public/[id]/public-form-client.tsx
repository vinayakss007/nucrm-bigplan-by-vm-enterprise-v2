/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import { Loader2, CheckCircle, AlertCircle } from 'lucide-react';
import { buildPublicFormSchema, validateForm, type PublicFormFieldDef } from '@/lib/validation/forms';
import { getFieldIdentity } from '@/lib/forms/field-shape';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

interface FormSettings {
  success_message?: string;
  submit_button_text?: string;
  theme_color?: string;
}

interface FormProps {
  id: string;
  fields: unknown;
  settings?: FormSettings;
}

export default function PublicFormClient({ form }: { form: FormProps }) {
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  // #4845: checkboxes answer a boolean (their checked state); every other
  // field answers a string.
  const [formData, setFormData] = useState<Record<string, string | boolean>>({});
  const containerRef = useRef<HTMLFormElement>(null);

  // #1066: target the embedding page's specific origin instead of '*'.
  // The form is embedded on customer sites, so the origin isn't known at build
  // time — we derive it from document.referrer (the embedder). If it can't be
  // determined, we skip posting rather than broadcasting to any origin.
  const getEmbedderOrigin = (): string | null => {
    if (typeof document === 'undefined' || !document.referrer) return null;
    try {
      return new URL(document.referrer).origin;
    } catch {
      return null;
    }
  };

  // Resize reporting for iframes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height;
      const targetOrigin = getEmbedderOrigin();
      if (height && targetOrigin && window.parent !== window) {
        window.parent.postMessage({ 
          type: 'nucrm-resize', 
          formId: form.id, 
          height: height + 64 // extra padding
        }, targetOrigin);
      }
    });
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [form.id, success]);

  const fields = useMemo(
    () => (Array.isArray(form.fields) ? form.fields : []),
    [form.fields]
  );
  const settings = form.settings || {};

  const validationSchema = useMemo(
    () => buildPublicFormSchema(fields as PublicFormFieldDef[]),
    [fields]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const validation = validateForm(validationSchema, formData);
    if (!validation.success) {
      const firstError =
        validation.errors._form || Object.values(validation.errors)[0] || 'Please complete the required fields.';
      setError(firstError);
      return;
    }

    setLoading(true);

    try {
      // #3408: canonical client throws on a refused submit with the server's message.
      await fetchJsonOrThrow('/api/forms/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          form_id: form.id,
          data: formData,
        }),
      });

      setSuccess(true);
      
      // Notify parent about success — target the embedder's origin, not '*'.
      const targetOrigin = getEmbedderOrigin();
      if (targetOrigin && window.parent !== window) {
        window.parent.postMessage({ type: 'nucrm-submit-success', formId: form.id }, targetOrigin);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (key: string, value: string | boolean) => {
    setFormData(prev => ({ ...prev, [key]: value }));
  };

  // Text-ish inputs read from the same record as checkboxes; a boolean there
  // has no textual meaning.
  const textValue = (key: string) => {
    const value = formData[key];
    return typeof value === 'string' ? value : '';
  };

  if (success) {
    return (
      <div className="text-center py-8 space-y-4 animate-in fade-in zoom-in duration-300">
        <div className="w-20 h-20 bg-emerald-100 rounded-full flex items-center justify-center mx-auto">
          <CheckCircle className="w-10 h-10 text-emerald-600" />
        </div>
        <h2 className="text-2xl font-bold text-foreground">Done!</h2>
        <p className="text-muted-foreground max-w-sm mx-auto">
          {settings.success_message || 'Your submission has been received.'}
        </p>
        <button 
          onClick={() => setSuccess(false)}
          className="text-sm font-medium text-violet-600 hover:underline"
        >
          Submit another response
        </button>
      </div>
    );
  }

  return (
    <form ref={containerRef} onSubmit={handleSubmit} className="space-y-5">
      {fields.map((field, index) => {
        // #2287: key the value by the field identity (key ?? id ?? name), the
        // same rule the public submit validator uses, so API-created forms
        // (id-shaped fields) validate correctly client- and server-side.
        const fid = getFieldIdentity(field) || `field_${index}`;
        return (
        <div key={field.id ?? fid}>
          <label htmlFor={`public-form-field-${fid}`} className="block text-sm font-semibold mb-1.5">
            {field.label} {field.required && <span className="text-red-500">*</span>}
          </label>
          
          {field.type === 'textarea' ? (
            <textarea id={`public-form-field-${fid}`}
              required={field.required}
              placeholder={field.placeholder}
              value={textValue(fid)}
              onChange={(e) => handleChange(fid, e.target.value)}
              className="w-full px-4 py-3 rounded-xl border border-border bg-muted/20 focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all min-h-[120px]"
            />
          ) : field.type === 'select' ? (
            <select
              id={`public-form-field-${fid}`}
              required={field.required}
              value={textValue(fid)}
              onChange={(e) => handleChange(fid, e.target.value)}
              className="w-full px-4 py-3 rounded-xl border border-border bg-muted/20 focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all"
            >
              <option value="">Select an option...</option>
              {(field.options || []).map((opt: string) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          ) : field.type === 'checkbox' ? (
            // #4845: store the CHECKED state, not e.target.value (the value
            // attribute, '' here) — that made a required checkbox permanently
            // "missing" and unsubmittable.
            <input
              id={`public-form-field-${fid}`}
              type="checkbox"
              required={field.required}
              checked={formData[fid] === true}
              onChange={(e) => handleChange(fid, e.target.checked)}
              className="h-4 w-4 rounded border-border text-violet-600 focus:ring-violet-500"
            />
          ) : (
            <input
              id={`public-form-field-${fid}`}
              type={field.type}
              required={field.required}
              placeholder={field.placeholder}
              value={textValue(fid)}
              onChange={(e) => handleChange(fid, e.target.value)}
              className="w-full px-4 py-3 rounded-xl border border-border bg-muted/20 focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all"
            />
          )}
        </div>
        );
      })}

      {error && (
        <div className="flex items-center gap-2 p-4 rounded-xl bg-red-50 text-red-600 text-sm animate-shake">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        style={{ backgroundColor: settings.theme_color || '#7c3aed' }}
        className="w-full py-4 rounded-2xl text-white font-bold shadow-lg shadow-violet-500/25 hover:opacity-90 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
      >
        {loading && <Loader2 className="w-5 h-5 animate-spin" />}
        {settings.submit_button_text || 'Submit'}
      </button>

      <p className="text-[10px] text-center text-muted-foreground uppercase tracking-widest pt-4">
        Your data is secure and encrypted
      </p>
    </form>
  );
}
