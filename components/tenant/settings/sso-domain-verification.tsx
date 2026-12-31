/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * SSO email-domain verification (finder3 #1, follow-up to #5447).
 *
 * An SSO provider's email domains count only after a DNS TXT proof, so every
 * provider saved before #5447 stopped routing email-based SSO sign-in. This panel
 * reads `GET /api/tenant/sso/providers` (the only route that returns the
 * `domain_verification` list) and lets an admin copy each TXT record and run the
 * check (`POST /api/tenant/sso/providers/[id]/verify-domain`) without curl.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { AlertTriangle, Check, Copy, RefreshCw } from 'lucide-react';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonSafe } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';

export interface SsoDomainVerificationView {
  domain: string;
  verified: boolean;
  verified_at: string | null;
  txt_host: string | null;
  txt_value: string | null;
}

export interface SsoProviderWithDomains {
  id: string;
  name: string;
  is_active: boolean;
  config: Record<string, unknown>;
  domain_verification: SsoDomainVerificationView[];
}

export const SSO_PROVIDERS_URL = '/api/tenant/sso/providers';
/** Under ['tenant', 'sso'], so the settings form's save also refreshes this list. */
export const SSO_PROVIDERS_QUERY = ['tenant', 'sso', 'providers'] as const;

export const DNS_NOT_FOUND_MESSAGE = 'TXT record not found yet. DNS changes can take a while to appear; try again later.';
export const DOMAIN_TAKEN_MESSAGE = 'Another workspace has already verified this domain for SSO.';

/** The message for a refused check, by status code (see the verify-domain route). */
export function verifyFailureMessage(statusCode: number | null, serverMessage: string): string {
  if (statusCode === 400) return DNS_NOT_FOUND_MESSAGE;
  if (statusCode === 409) return DOMAIN_TAKEN_MESSAGE;
  if (statusCode === 404) return 'This provider no longer lists that domain. Reload the page.';
  return serverMessage;
}

type CheckResult = { ok: boolean; text: string };

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success('Copied!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy. Select the text and copy it by hand.');
    }
  };
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-medium uppercase text-muted-foreground">{label}</p>
      <div className="mt-0.5 flex items-center gap-1.5">
        <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 font-mono text-xs">{value}</code>
        <button type="button" onClick={copy} aria-label={`Copy ${label}`}
          className="shrink-0 rounded p-1.5 transition-colors hover:bg-accent">
          {copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

function DomainRow({ providerId, entry }: { providerId: string; entry: SsoDomainVerificationView }) {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<CheckResult | null>(null);

  const check = useMutation({
    mutationFn: async () => {
      const res = await fetchJsonSafe<{ data?: { verified?: boolean } }>(
        `${SSO_PROVIDERS_URL}/${encodeURIComponent(providerId)}/verify-domain`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ domain: entry.domain }),
        },
      );
      if (res.status === 'ok') return res.data;
      if (res.status === 'aborted') throw new Error('Request aborted');
      throw new Error(verifyFailureMessage(res.statusCode, res.message));
    },
    onSuccess: () => {
      setResult({ ok: true, text: `${entry.domain} is verified. Email-based SSO sign-in is on for it.` });
      toast.success(`${entry.domain} verified`);
      void queryClient.invalidateQueries({ queryKey: SSO_PROVIDERS_QUERY });
    },
    onError: (err: Error) => {
      setResult({ ok: false, text: err.message });
      toast.error(err.message);
    },
  });

  return (
    <li className="space-y-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{entry.domain}</span>
          <Badge variant={entry.verified ? 'success' : 'warning'} className="text-[11px]">
            {entry.verified ? 'Verified' : 'Not verified'}
          </Badge>
        </div>
        {!entry.verified && entry.txt_host && (
          <button type="button" onClick={() => { setResult(null); check.mutate(); }} disabled={check.isPending}
            aria-label={`Check DNS for ${entry.domain}`}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${check.isPending ? 'animate-spin' : ''}`} />
            {check.isPending ? 'Checking...' : 'Check DNS'}
          </button>
        )}
      </div>
      {entry.verified && entry.verified_at && (
        <p className="text-xs text-muted-foreground">Verified on {new Date(entry.verified_at).toLocaleString()}</p>
      )}
      {!entry.verified && entry.txt_host && entry.txt_value && (
        <>
          <p className="text-xs text-muted-foreground">
            Add this TXT record at your DNS provider, then select Check DNS.
          </p>
          <div className="grid grid-cols-1 gap-2">
            <CopyField label={`TXT record name for ${entry.domain}`} value={entry.txt_host} />
            <CopyField label={`TXT record value for ${entry.domain}`} value={entry.txt_value} />
          </div>
        </>
      )}
      {!entry.verified && !entry.txt_host && (
        <p className="text-xs text-muted-foreground">
          This provider was saved before domain verification existed, so it has no TXT record yet.
          Generate one above.
        </p>
      )}
      {result && (
        <p role="status" className={`text-xs ${result.ok ? 'text-emerald-600' : 'text-red-600 dark:text-red-400'}`}>
          {result.text}
        </p>
      )}
    </li>
  );
}

/** PATCH body that re-saves a provider unchanged, so the server mints a token per domain. */
function resaveBody(p: SsoProviderWithDomains): Record<string, unknown> {
  const cfg = p.config ?? {};
  const str = (k: string) => (typeof cfg[k] === 'string' ? (cfg[k] as string) : undefined);
  const body: Record<string, unknown> = {
    name: p.name,
    issuer: str('issuer') ?? '',
    client_id: str('client_id') ?? '',
    email_domains: p.domain_verification.map((d) => d.domain),
    is_active: p.is_active,
  };
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    const v = str(k);
    if (v) body[k] = v;
  }
  return body;
}

function ProviderDomains({ provider }: { provider: SsoProviderWithDomains }) {
  const queryClient = useQueryClient();
  const needsToken = provider.domain_verification.some((d) => !d.verified && !d.txt_host);

  const generate = useMutation({
    mutationFn: async () => {
      const res = await fetchJsonSafe(`${SSO_PROVIDERS_URL}/${encodeURIComponent(provider.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(resaveBody(provider)),
      });
      if (res.status === 'error') throw new Error(res.message);
    },
    onSuccess: () => {
      toast.success('TXT records generated');
      void queryClient.invalidateQueries({ queryKey: SSO_PROVIDERS_QUERY });
    },
    onError: (err: Error) => toast.error(err.message || 'Could not generate the TXT records'),
  });

  return (
    <section aria-label={`Domain verification for ${provider.name}`} className="space-y-2 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Domain verification · {provider.name}</h3>
          <p className="text-xs text-muted-foreground">
            Email-based SSO sign-in works only for domains you prove you control.
          </p>
        </div>
        {needsToken && (
          <button type="button" onClick={() => generate.mutate()} disabled={generate.isPending}
            className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent disabled:opacity-50">
            {generate.isPending ? 'Generating...' : 'Generate TXT records'}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Saving this provider with the form below replaces its stored configuration, including these
        domains and their verification.
      </p>
      {provider.domain_verification.length === 0 ? (
        <p className="text-xs text-muted-foreground">This provider lists no email domains.</p>
      ) : (
        <ul className="space-y-2">
          {provider.domain_verification.map((entry) => (
            <DomainRow key={entry.domain} providerId={provider.id} entry={entry} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Banner plus one "Domain verification" section per provider. Renders nothing
 * until the list answers, and only for providers that list email domains.
 */
export default function SsoDomainVerificationPanel({ enabled }: { enabled: boolean }) {
  const { data, error, refetch } = useApiQuery<{ data?: SsoProviderWithDomains[] }>(
    SSO_PROVIDERS_QUERY,
    SSO_PROVIDERS_URL,
    { retry: false, enabled },
  );
  if (!enabled) return null;
  if (error && !data) {
    return (
      <InlineErrorState
        message={`Could not load domain verification status: ${error.message || 'no response from the server'}.`}
        onRetry={() => { void refetch(); }}
      />
    );
  }
  const providers = (data?.data ?? []).filter((p) => (p.domain_verification ?? []).length > 0);
  if (providers.length === 0) return null;
  const unverified = providers.flatMap((p) =>
    p.domain_verification.filter((d) => !d.verified).map((d) => d.domain),
  );

  return (
    <div className="space-y-3">
      {unverified.length > 0 && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Email-based SSO sign-in is off for unverified domains</AlertTitle>
          <AlertDescription>
            <p>
              People with an address at {unverified.join(', ')} cannot start SSO by entering their email
              until you verify the domain over DNS below. Existing members of only this workspace can
              still use the provider&apos;s direct sign-in link.
            </p>
          </AlertDescription>
        </Alert>
      )}
      {providers.map((p) => <ProviderDomains key={p.id} provider={p} />)}
    </div>
  );
}
