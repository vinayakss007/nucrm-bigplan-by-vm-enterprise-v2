/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useId, useState } from 'react';
import { CheckCircle, AlertCircle, Loader2, Building2, Mail, Phone, User } from 'lucide-react';
import { simpleLeadFormSchema, validateForm } from '@/lib/validation/forms';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

export default function LeadCaptureForm({
  tenantId,
  formId,
}: {
  tenantId: string;
  formId?: string;
}) {
  const idPrefix = useId();
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  const [formData, setFormData] = useState({
    first_name: '',
    last_name: '',
    email: '',
    phone: '',
    company: '',
    message: '',
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const validation = validateForm(simpleLeadFormSchema, formData);
    if (!validation.success) {
      const firstError =
        validation.errors._form || Object.values(validation.errors)[0] || 'Please check the form and try again.';
      setError(firstError);
      return;
    }

    setLoading(true);

    try {
      // #3408: canonical client throws on a refused submit with the server's message.
      await fetchJsonOrThrow('/api/leads/public', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...formData,
          source: 'Website Form',
          tenant_id: tenantId,
          ...(formId ? { form_id: formId } : {}),
        }),
      });

      setSuccess(true);
      setFormData({
        first_name: '',
        last_name: '',
        email: '',
        phone: '',
        company: '',
        message: '',
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value,
    });
  };

  if (success) {
    return (
      <div role="status" className="max-w-md mx-auto p-8 rounded-2xl border border-emerald-500/20 bg-emerald-500/5">
        <div className="flex flex-col items-center text-center">
          <div className="w-16 h-16 rounded-full bg-emerald-500/20 flex items-center justify-center mb-4">
            <CheckCircle className="w-8 h-8 text-emerald-500" />
          </div>
          <h3 className="text-xl font-bold text-emerald-600 mb-2">Thank You!</h3>
          <p className="text-emerald-600/70">
            We've received your information and will be in touch soon.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-md mx-auto p-6 rounded-2xl border border-border bg-card shadow-xl">
      <div className="text-center mb-6">
        <h2 className="text-2xl font-bold">Get in Touch</h2>
        <p className="text-sm text-muted-foreground mt-2">
          Fill out the form below and we'll get back to you shortly.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Name Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${idPrefix}-first-name`} className="block text-xs font-medium text-muted-foreground mb-1.5">
              First Name *
            </label>
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                id={`${idPrefix}-first-name`}
                type="text"
                name="first_name"
                autoComplete="given-name"
                value={formData.first_name}
                onChange={handleChange}
                required
                className="w-full pl-10 pr-3 py-2.5 rounded-lg border border-border bg-muted/20 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all"
                placeholder="John"
              />
            </div>
          </div>
          <div>
            <label htmlFor={`${idPrefix}-last-name`} className="block text-xs font-medium text-muted-foreground mb-1.5">
              Last Name *
            </label>
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                id={`${idPrefix}-last-name`}
                type="text"
                name="last_name"
                autoComplete="family-name"
                value={formData.last_name}
                onChange={handleChange}
                required
                className="w-full pl-10 pr-3 py-2.5 rounded-lg border border-border bg-muted/20 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all"
                placeholder="Doe"
              />
            </div>
          </div>
        </div>

        {/* Email */}
        <div>
          <label htmlFor={`${idPrefix}-email`} className="block text-xs font-medium text-muted-foreground mb-1.5">
            Email Address *
          </label>
          <div className="relative">
            <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              id={`${idPrefix}-email`}
              type="email"
              name="email"
              autoComplete="email"
              value={formData.email}
              onChange={handleChange}
              required
              className="w-full pl-10 pr-3 py-2.5 rounded-lg border border-border bg-muted/20 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all"
              placeholder="john@example.com"
            />
          </div>
        </div>

        {/* Phone */}
        <div>
          <label htmlFor={`${idPrefix}-phone`} className="block text-xs font-medium text-muted-foreground mb-1.5">
            Phone Number
          </label>
          <div className="relative">
            <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              id={`${idPrefix}-phone`}
              type="tel"
              name="phone"
              autoComplete="tel"
              value={formData.phone}
              onChange={handleChange}
              className="w-full pl-10 pr-3 py-2.5 rounded-lg border border-border bg-muted/20 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all"
              placeholder="+1-555-1234"
            />
          </div>
        </div>

        {/* Company */}
        <div>
          <label htmlFor={`${idPrefix}-company`} className="block text-xs font-medium text-muted-foreground mb-1.5">
            Company
          </label>
          <div className="relative">
            <Building2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              id={`${idPrefix}-company`}
              type="text"
              name="company"
              autoComplete="organization"
              value={formData.company}
              onChange={handleChange}
              className="w-full pl-10 pr-3 py-2.5 rounded-lg border border-border bg-muted/20 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all"
              placeholder="Acme Corp"
            />
          </div>
        </div>

        {/* Message */}
        <div>
          <label htmlFor={`${idPrefix}-message`} className="block text-xs font-medium text-muted-foreground mb-1.5">
            Message
          </label>
          <textarea
            id={`${idPrefix}-message`}
            name="message"
            value={formData.message}
            onChange={handleChange}
            rows={3}
            className="w-full px-3 py-2.5 rounded-lg border border-border bg-muted/20 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 transition-all resize-none"
            placeholder="How can we help you?"
          />
        </div>

        {/* Error Message */}
        {error && (
          <div role="alert" className="flex items-center gap-2 text-sm text-red-500 bg-red-500/5 p-3 rounded-lg">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={loading}
          className="w-full py-3 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2 transition-all shadow-lg shadow-violet-500/25"
        >
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Submitting...
            </>
          ) : (
            'Submit'
          )}
        </button>

        {/* Privacy Notice */}
        <p className="text-xs text-muted-foreground text-center">
          We respect your privacy. Your information is safe with us.
        </p>
      </form>
    </div>
  );
}
