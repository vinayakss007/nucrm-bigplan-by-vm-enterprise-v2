/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { ShieldX } from 'lucide-react';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';
import SsoDomainVerificationPanel from '@/components/tenant/settings/sso-domain-verification';

interface SSOProvider {
  id: string;
  providerType: 'saml' | 'oidc';
  name: string;
  config: Record<string, unknown>;
  isActive: boolean;
}

const EMPTY_FORM = {
  name: '',
  // SAML
  entityId: '',
  ssoUrl: '',
  certificate: '',
  // OIDC
  clientId: '',
  clientSecret: '',
  issuer: '',
  authorizationEndpoint: '',
  tokenEndpoint: '',
  userinfoEndpoint: '',
  redirectUri: '',
};

export default function SSOSettingsPage() {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [providerType, setProviderType] = useState<'saml' | 'oidc'>('oidc');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [loadedProviderId, setLoadedProviderId] = useState<string | null>(null);

  // Form state
  const [form, setForm] = useState({ ...EMPTY_FORM });

  // #1328: load SSO providers via TanStack Query (was raw fetch + useEffect).
  // retry:false — the endpoint may 404 for tenants without SSO configured.
  // #5021: GET, POST, PUT and DELETE on /api/tenant/sso all require an admin (the GET returns IdP
  // configuration), so a member only ever got a 403 behind a full form. Don't fetch, show the gate.
  const { isAdmin, ready: identityReady } = useSettingsIdentity();
  const {
    data,
    isLoading: loading,
    error: ssoError,
    refetch: refetchSso,
  } = useApiQuery<{ data?: SSOProvider[] }>(
    ['tenant', 'sso'],
    '/api/tenant/sso',
    { retry: false, enabled: identityReady && isAdmin },
  );
  const providers: SSOProvider[] = data?.data ?? [];
  // #2872: only `data` and `isLoading` were read off the hook, so a failed load looked
  // exactly like a tenant that has no provider — and on this page that resemblance is
  // load-bearing, because `providers.length` is what picks the verb of the page's single
  // write (`isUpdate` below: PUT with the selected provider's id, otherwise POST). The
  // ordinary way into the refused-refresh state is this page's own Save:
  // `saveMutation.onSuccess` invalidates `['tenant', 'sso']` — the exact key, and
  // `retry: false` means the reload fails at once — so right after a successful save the
  // operator is holding the rows the server just confirmed under an error flag nobody read.
  //
  // Over `failed` the form was never seeded (`providers[0]` does not exist) and the verb
  // came out "create": POST inserts an unguarded second row while `lib/auth/sso.ts:73`
  // and `:137` resolve a sign-in by provider id, so the tenant ends up with an active
  // provider nobody configured and the real one left untouched. That is the #2922 shape —
  // a save over an unseeded form is the data-loss path, so the outage names it and the
  // submit is disabled until the read answers. Over `stale` the form holds the last read
  // plus the operator's edits and the id it saves to is a provider the read really saw,
  // so Save stays offered under the caveat.
  const failed = Boolean(ssoError) && !data;
  const stale = Boolean(ssoError) && Boolean(data);
  const reason = ssoError?.message || 'no response from the server';
  const selectedProvider = creating
    ? null
    : providers.find((p) => p.id === selectedId) ?? providers[0] ?? null;
  const isUpdate = Boolean(selectedProvider);

  // Seed the editable form from the selected provider (or keep a blank form while adding).
  useEffect(() => {
    if (!data || creating) return;
    const target = selectedProvider;
    if (!target) { setLoadedProviderId(null); return; }
    if (loadedProviderId === target.id) return;
    const cfg = (target.config ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof cfg[k] === 'string' ? (cfg[k] as string) : '');
    setProviderType(target.providerType);
    setForm({
      name: target.name || '',
      entityId: str('entityId'),
      ssoUrl: str('ssoUrl'),
      certificate: str('certificate'),
      clientId: str('clientId'),
      // #2520: the API no longer returns the OIDC client secret, so the field
      // starts empty. An empty value on save means "keep what is stored" —
      // see `keepStoredSecret` in app/api/tenant/sso/route.ts.
      clientSecret: '',
      issuer: str('issuer'),
      authorizationEndpoint: str('authorizationEndpoint'),
      tokenEndpoint: str('tokenEndpoint'),
      userinfoEndpoint: str('userinfoEndpoint'),
      redirectUri: str('redirectUri'),
    });
    setLoadedProviderId(target.id);
  }, [data, creating, selectedProvider, loadedProviderId]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const config: Record<string, string> = {};
      const trimmed = (v: string) => v.trim();
      if (providerType === 'saml') {
        // Blank optional URLs are omitted rather than sent as '' (the API rejects them).
        if (trimmed(form.entityId)) config['entityId'] = trimmed(form.entityId);
        if (trimmed(form.ssoUrl)) config['ssoUrl'] = trimmed(form.ssoUrl);
        if (trimmed(form.certificate)) config['certificate'] = trimmed(form.certificate);
      } else {
        if (trimmed(form.clientId)) config['clientId'] = trimmed(form.clientId);
        // Send the secret only when the admin actually typed one. Omitting it lets
        // the API preserve the stored value (#2520); sending '' would be a no-op
        // either way, but an explicit key is the clearer contract.
        if (form.clientSecret.trim()) config['clientSecret'] = form.clientSecret;
        if (trimmed(form.issuer)) config['issuer'] = trimmed(form.issuer);
        if (trimmed(form.authorizationEndpoint)) config['authorizationEndpoint'] = trimmed(form.authorizationEndpoint);
        if (trimmed(form.tokenEndpoint)) config['tokenEndpoint'] = trimmed(form.tokenEndpoint);
        if (trimmed(form.userinfoEndpoint)) config['userinfoEndpoint'] = trimmed(form.userinfoEndpoint);
        if (trimmed(form.redirectUri)) config['redirectUri'] = trimmed(form.redirectUri);
      }

      const payload = {
        providerType,
        name: form.name,
        config,
        isActive: selectedProvider?.isActive ?? true,
      };

      const method = isUpdate ? 'PUT' : 'POST';
      const body = isUpdate && selectedProvider ? { ...payload, id: selectedProvider.id } : payload;

      // #3408: canonical client throws on a refused save with the server's message.
      const res = await fetchJsonOrThrow<{ data?: SSOProvider }>('/api/tenant/sso', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { method, provider: res.data };
    },
    onSuccess: ({ method, provider }) => {
      setMessage({ type: 'success', text: 'SSO configuration saved successfully.' });
      if (method === 'POST') {
        setCreating(false);
        setLoadedProviderId(null);
        if (provider?.id) setSelectedId(provider.id);
      }
      queryClient.invalidateQueries({ queryKey: ['tenant', 'sso'] });
    },
    onError: (err: Error) => {
      setMessage({ type: 'error', text: err.message || 'Network error. Please try again.' });
    },
  });
  const saving = saveMutation.isPending;

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/sso?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      return id;
    },
    onSuccess: (id) => {
      setMessage({ type: 'success', text: 'SSO provider deleted.' });
      if (selectedId === id) setSelectedId(null);
      setLoadedProviderId(null);
      queryClient.invalidateQueries({ queryKey: ['tenant', 'sso'] });
    },
    onError: (err: Error) => {
      setMessage({ type: 'error', text: err.message || 'Network error. Please try again.' });
    },
  });
  const deleting = deleteMutation.isPending;

  function startCreate() {
    setCreating(true);
    setSelectedId(null);
    setLoadedProviderId('__new__');
    setProviderType('oidc');
    setForm({ ...EMPTY_FORM });
    setMessage(null);
  }

  function selectProvider(id: string) {
    setCreating(false);
    setSelectedId(id);
    setMessage(null);
  }

  function cancelCreate() {
    setCreating(false);
    setLoadedProviderId(null);
    setMessage(null);
  }

  function handleDelete(provider: SSOProvider) {
    if (failed) return;
    void confirmThen(`Delete SSO provider "${provider.name}"? Existing sign-in links using it will stop working.`, () => {
      deleteMutation.mutate(provider.id);
    });
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    // #2872: the disabled button is the visible gate; this is the same gate for a submit
    // that reaches the handler another way, because POST over an unread read creates a
    // second provider instead of updating the one on file.
    if (failed) return;
    setMessage(null);
    saveMutation.mutate();
  }

  if (!identityReady) {
    return <div className="p-6">Loading SSO settings...</div>;
  }
  if (!isAdmin) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
        <ShieldX className="w-10 h-10 text-muted-foreground/40" />
        <p className="font-medium">Admin access required</p>
        <p className="text-sm text-muted-foreground">Only workspace admins can configure single sign-on.</p>
      </div>
    );
  }
  if (loading) {
    return <div className="p-6">Loading SSO settings...</div>;
  }

  return (
    <div className="max-w-2xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Single Sign-On (SSO)</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Configure SSO to allow team members to sign in with your identity provider.
        </p>
        {/* #2872: whether this form updates or creates is derived from the read, so the page
            says which one it is — and dashes it when nothing ever answered. */}
        <p className="mt-1 text-xs text-muted-foreground">
          {failed
            ? 'Provider on file: — (this page could not read it)'
            : creating
              ? `New provider — saving creates an additional one (${providers.length} on file)`
              : providers.length === 0
                ? 'No SSO provider configured yet — saving creates the first one.'
                : `Provider on file: ${selectedProvider?.name ?? providers[0]!.name} — saving updates it`}
        </p>
      </div>

      {failed && (
        <InlineErrorState
          message={`Failed to load your SSO configuration: ${reason}. This form cannot tell whether there is a provider to update, so saving is disabled until the read answers.`}
          onRetry={refetchSso}
        />
      )}

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the provider below is the last read: ${reason}. A provider added or replaced since is not reflected here, and this form saves to the one named above.`}
          onRetry={refetchSso}
        />
      )}

      {message && (
        <div className={`rounded-md p-3 text-sm ${message.type === 'success' ? 'bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-300' : 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300'}`}>
          {message.text}
        </div>
      )}

      {providers.length > 0 && !failed && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Configured providers</p>
            {!creating && (
              <button type="button" onClick={startCreate} className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent">
                Add provider
              </button>
            )}
          </div>
          <div className="space-y-1.5">
            {providers.map((p) => {
              const active = !creating && selectedProvider?.id === p.id;
              return (
                <div key={p.id} className={`flex items-center justify-between gap-2 rounded-lg border p-2 ${active ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/20' : 'border-border'}`}>
                  <button type="button" onClick={() => selectProvider(p.id)} aria-pressed={active}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left">
                    <span className="truncate text-sm font-medium">{p.name}</span>
                    <span className="text-[11px] uppercase text-muted-foreground">{p.providerType}</span>
                    <span className={`text-[11px] ${p.isActive ? 'text-emerald-600' : 'text-muted-foreground'}`}>
                      {p.isActive ? 'active' : 'inactive'}
                    </span>
                  </button>
                  <button type="button" onClick={() => handleDelete(p)} disabled={deleting}
                    aria-label={`Delete SSO provider ${p.name}`}
                    className="shrink-0 text-xs text-red-500 hover:text-red-600 disabled:opacity-50">
                    Delete
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <SsoDomainVerificationPanel enabled={!failed} />

      {creating && (
        <div className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-xs">
          <span>Adding a new provider</span>
          <button type="button" onClick={cancelCreate} className="font-medium text-violet-600 hover:underline">
            Cancel
          </button>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* Provider Type */}
        <div>
          <label htmlFor="sso-provider-type" className="block text-sm font-medium text-muted-foreground">Provider Type</label>
          <select id="sso-provider-type"
            value={providerType}
            onChange={e => setProviderType(e.target.value as 'saml' | 'oidc')}
            className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
          >
            <option value="oidc">OpenID Connect (OIDC)</option>
            <option value="saml">SAML 2.0</option>
          </select>
        </div>

        {/* Display Name */}
        <div>
          <label htmlFor="sso-display-name" className="block text-sm font-medium text-muted-foreground">Display Name</label>
          <input id="sso-display-name"
            type="text"
            value={form.name}
            onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
            placeholder="e.g. Company Okta, Google Workspace"
            className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
          />
        </div>

        {/* SAML Fields */}
        {providerType === 'saml' && (
          <>
            <div>
              <label htmlFor="sso-entity-id" className="block text-sm font-medium text-muted-foreground">Entity ID</label>
              <input id="sso-entity-id"
                type="text"
                value={form.entityId}
                onChange={e => setForm(f => ({ ...f, entityId: e.target.value }))}
                placeholder="https://your-idp.example.com/entity"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
            </div>
            <div>
              <label htmlFor="sso-sso-url" className="block text-sm font-medium text-muted-foreground">SSO URL</label>
              <input id="sso-sso-url"
                type="url"
                value={form.ssoUrl}
                onChange={e => setForm(f => ({ ...f, ssoUrl: e.target.value }))}
                placeholder="https://your-idp.example.com/sso/saml"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
            </div>
            <div>
              <label htmlFor="sso-x-509-certificate" className="block text-sm font-medium text-muted-foreground">X.509 Certificate</label>
              <textarea id="sso-x-509-certificate"
                value={form.certificate}
                onChange={e => setForm(f => ({ ...f, certificate: e.target.value }))}
                rows={4}
                placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
            </div>
          </>
        )}

        {/* OIDC Fields */}
        {providerType === 'oidc' && (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="sso-client-id" className="block text-sm font-medium text-muted-foreground">Client ID</label>
                <input id="sso-client-id"
                  type="text"
                  value={form.clientId}
                  onChange={e => setForm(f => ({ ...f, clientId: e.target.value }))}
                  className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                />
              </div>
              <div>
                <label htmlFor="sso-client-secret" className="block text-sm font-medium text-muted-foreground">Client Secret</label>
                <input id="sso-client-secret"
                  type="password"
                  value={form.clientSecret}
                  onChange={e => setForm(f => ({ ...f, clientSecret: e.target.value }))}
                  placeholder="Leave blank to keep the current secret"
                  className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Stored secrets are never returned to the browser, so this box starts empty.
                  Type a new value only to replace it.
                </p>
              </div>
            </div>
            <div>
              <label htmlFor="sso-issuer-url" className="block text-sm font-medium text-muted-foreground">Issuer URL</label>
              <input id="sso-issuer-url"
                type="url"
                value={form.issuer}
                onChange={e => setForm(f => ({ ...f, issuer: e.target.value }))}
                placeholder="https://accounts.google.com"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
            </div>
            <div>
              <label htmlFor="sso-authorization-endpoint" className="block text-sm font-medium text-muted-foreground">Authorization Endpoint</label>
              <input id="sso-authorization-endpoint"
                type="url"
                value={form.authorizationEndpoint}
                onChange={e => setForm(f => ({ ...f, authorizationEndpoint: e.target.value }))}
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
            </div>
            <div>
              <label htmlFor="sso-token-endpoint" className="block text-sm font-medium text-muted-foreground">Token Endpoint</label>
              <input id="sso-token-endpoint"
                type="url"
                value={form.tokenEndpoint}
                onChange={e => setForm(f => ({ ...f, tokenEndpoint: e.target.value }))}
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
            </div>
            <div>
              <label htmlFor="sso-redirect-uri" className="block text-sm font-medium text-muted-foreground">Redirect URI</label>
              <input id="sso-redirect-uri"
                type="url"
                value={form.redirectUri}
                onChange={e => setForm(f => ({ ...f, redirectUri: e.target.value }))}
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-violet-500 focus:ring-violet-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
            </div>
          </>
        )}

        {/* Submit */}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || failed}
            className="rounded-md bg-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-violet-700 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:ring-offset-2 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save SSO Configuration'}
          </button>
        </div>
      </form>
    </div>
  );
}
