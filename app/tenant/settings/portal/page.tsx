/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useRef, useId, useCallback } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Globe, Save, Loader2, Plus, Trash2, CheckCircle, Users, ShieldX } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import { cn } from '@/lib/utils';
import SettingsEmptyState from '@/components/shared/settings-empty-state';
import InlineErrorState from '@/components/shared/inline-error-state';

interface PortalConfig {
  enabled: boolean;
  allow_quotes: boolean;
  allow_invoices: boolean;
  allow_cases: boolean;
  custom_message: string;
}

interface PortalClient {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

const DEFAULT_CONFIG: PortalConfig = {
  enabled: false,
  allow_quotes: true,
  allow_invoices: true,
  allow_cases: true,
  custom_message: '',
};

export default function PortalSettingsPage() {
  const queryClient = useQueryClient();
  const [config, setConfig] = useState<PortalConfig>(DEFAULT_CONFIG);
  const [seeded, setSeeded] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [newClient, setNewClient] = useState({ name: '', email: '' });
  // #4488: dialog semantics + focus trap + Escape on the Add Client modal.
  const createDialogRef = useRef<HTMLDivElement>(null);
  const createTitleId = useId();
  const restoreCreateFocus = useFocusRestore(createDialogRef);
  const closeCreate = useCallback(() => { setShowCreate(false); restoreCreateFocus(); }, [restoreCreateFocus]);
  useEscapeKey(closeCreate);
  useFocusTrap(createDialogRef);

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  // Both portal reads are admin-only: skip them for everyone else, and gate before the
  // failed-read branch (a non-admin used to see "Failed to load your portal settings").
  const isAdmin = meData?.is_admin ?? false;
  // #1328: load config + clients via TanStack Query (was raw fetch + useEffect).
  const { data: configData, isLoading: configLoading, error: configError, refetch: refetchConfig } = useApiQuery<{ data?: PortalConfig }>(
    ['tenant', 'portal', 'config'],
    '/api/tenant/portal/config',
    { enabled: isAdmin },
  );
  const { data: clientsData, isLoading: clientsLoading, error: clientsError, refetch: refetchClients } = useApiQuery<{ data?: PortalClient[] }>(
    ['tenant', 'portal', 'clients'],
    '/api/tenant/portal/clients',
    { enabled: isAdmin },
  );
  const loading = configLoading || clientsLoading;
  const clients: PortalClient[] = clientsData?.data ?? [];
  // #2872: two reads, and TanStack Query keeps `data` for either of them when a
  // revalidation of a read that already succeeded fails. Both branched on the bare
  // flag. The config one is the worse: `if (configError) return (…banner…)` replaced
  // the entire page — including the roster — after `saveConfig`'s own
  // `invalidateQueries` turned refused, so a settings save whose reload failed left the
  // operator with an outage card and no way to see what had actually been stored. The
  // roster one hid the client list and read "Client Access (—)" above nothing.
  const configFailed = Boolean(configError) && !configData;
  const configStale = Boolean(configError) && Boolean(configData);
  const clientsFailed = Boolean(clientsError) && !clientsData;
  const clientsStale = Boolean(clientsError) && Boolean(clientsData);
  const configReason = configError?.message || 'no response from the server';
  const clientsReason = clientsError?.message || 'no response from the server';

  // Seed the editable config once from the query.
  useEffect(() => {
    if (seeded || !configData) return;
    if (configData.data) setConfig(configData.data);
    setSeeded(true);
  }, [configData, seeded]);

  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/portal/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
    },
    onSuccess: () => {
      toast.success('Settings saved');
      queryClient.invalidateQueries({ queryKey: ['tenant', 'portal', 'config'] });
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to save'),
  });
  const saving = saveConfigMutation.isPending;
  const saveConfig = () => saveConfigMutation.mutate();

  const createClientMutation = useMutation({
    mutationFn: async () => {
      const d = await fetchJsonOrThrow<{ data: PortalClient & { login_url?: string; email_sent?: boolean } }>('/api/tenant/portal/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newClient),
      });
      return d.data;
    },
    onSuccess: async (created) => {
      toast.success(created?.email_sent ? 'Client created and emailed their sign-in link' : 'Client created (the invite email was not sent)');
      setShowCreate(false);
      setNewClient({ name: '', email: '' });
      queryClient.invalidateQueries({ queryKey: ['tenant', 'portal', 'clients'] });
      if (created?.login_url) {
        await navigator.clipboard.writeText(created.login_url);
        toast.success('Login URL copied to clipboard');
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const creating = createClientMutation.isPending;

  const createClient = () => {
    if (!newClient.name || !newClient.email) {
      toast.error('Name and email required');
      return;
    }
    createClientMutation.mutate();
  };

  const deleteClientMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow('/api/tenant/portal/clients', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
    },
    onSuccess: () => {
      toast.success('Client removed');
      queryClient.invalidateQueries({ queryKey: ['tenant', 'portal', 'clients'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteClient = async (id: string) => {
    await confirmThen('Remove this client access?', async () => {
      deleteClientMutation.mutate(id);
    });
  };

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return <div className="flex flex-col items-center justify-center py-24 gap-3 text-center"><ShieldX className="w-10 h-10 text-muted-foreground/40" /><p className="font-medium">Admin access required</p><p className="text-sm text-muted-foreground">Only administrators can manage portal settings.</p></div>;

  if (loading) {
    return <div className="flex items-center justify-center p-8"><Loader2 className="w-6 h-6 animate-spin" /></div>;
  }

  // `config` starts at DEFAULT_CONFIG (enabled: false) and is only overwritten once the read
  // lands, so a refused read renders the portal as switched off, hides the permissions and
  // client roster, and lets the first toggle save defaults over the real settings (#2829).
  if (configFailed) {
    return (
      <div className="flex items-center justify-center p-8">
        <InlineErrorState
          message={`Failed to load your portal settings: ${configReason}`}
          onRetry={refetchConfig}
        />
      </div>
    );
  }


  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="text-lg font-bold flex items-center gap-2">
          <Globe className="w-5 h-5" />Client Portal
        </h1>
        <p className="text-sm text-muted-foreground">Allow external clients to view their quotes, invoices, and cases</p>
      </div>

      {configStale && (
        <InlineErrorState
          message={`Could not refresh, so the portal settings below are the last read: ${configReason}. Saving now writes over settings this page has not seen.`}
          onRetry={refetchConfig}
        />
      )}

      {/* Enable/Disable */}
      <div className="admin-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold">Portal Status</p>
            <p className="text-xs text-muted-foreground">Enable or disable client portal access</p>
          </div>
          <button
            onClick={() => setConfig({ ...config, enabled: !config.enabled })}
            className={cn("relative inline-flex h-6 w-11 items-center rounded-full transition-colors", config.enabled ? "bg-violet-600" : "bg-muted")}
          >
            <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white transition-transform", config.enabled ? "translate-x-6" : "translate-x-1")} />
          </button>
        </div>

        {config.enabled && (
          <div className="p-4 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 rounded-xl">
            <p className="text-sm text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
              <CheckCircle className="w-4 h-4" />
              Client portal is live at your portal URL
            </p>
          </div>
        )}
      </div>

      {/* Permissions */}
      {config.enabled && (
        <div className="admin-card p-5 space-y-4">
          <p className="text-sm font-semibold">Client Permissions</p>
          <div className="space-y-3">
            {[
              { key: 'allow_quotes', label: 'Allow Quotes', desc: 'Clients can view and accept quotes' },
              { key: 'allow_invoices', label: 'Allow Invoices', desc: 'Clients can view and pay invoices' },
              { key: 'allow_cases', label: 'Allow Support Cases', desc: 'Clients can submit support tickets' },
            ].map(opt => (
              <div key={opt.key} className="flex items-center justify-between p-3 bg-muted/30 rounded-xl">
                <div>
                  <p className="text-sm font-medium">{opt.label}</p>
                  <p className="text-xs text-muted-foreground">{opt.desc}</p>
                </div>
                <button
                  onClick={() => setConfig({ ...config, [opt.key]: !config[opt.key as keyof PortalConfig] })}
                  className={cn("relative inline-flex h-5 w-9 items-center rounded-full transition-colors", config[opt.key as keyof PortalConfig] ? "bg-violet-600" : "bg-muted")}
                >
                  <span className={cn("inline-block h-3 w-3 transform rounded-full bg-white transition-transform", config[opt.key as keyof PortalConfig] ? "translate-x-5" : "translate-x-1")} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
          <button
            onClick={saveConfig}
            disabled={saving}
            className="w-full py-2 rounded-lg bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save Settings
          </button>
      </div>

      {/* Clients */}
      {config.enabled && (
        <div className="admin-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold flex items-center gap-2">
              <Users className="w-4 h-4" />Client Access ({clientsFailed ? '—' : clients.length})
            </p>
            <button
              onClick={() => setShowCreate(true)}
              className="px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-medium hover:bg-violet-700 flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />Add Client
            </button>
          </div>

          {clientsStale && (
            <InlineErrorState
              message={`Could not refresh, so the roster below is the last read: ${clientsReason}. A client added or revoked since this was fetched is not reflected here.`}
              onRetry={refetchClients}
            />
          )}

          {clientsFailed ? (
            <InlineErrorState
              message={`Failed to load portal clients: ${clientsReason}`}
              onRetry={refetchClients}
            />
          ) : clients.length === 0 ? (
            <SettingsEmptyState icon={Users} title="No clients yet" description="Add your first client to the portal" />
          ) : (
            <div className="space-y-2">
              {clients.map(client => (
                <div key={client.id} className="flex items-center justify-between p-3 bg-muted/30 rounded-xl">
                  <div>
                    <p className="text-sm font-medium">{client.name}</p>
                    <p className="text-xs text-muted-foreground">{client.email}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={cn("text-xs px-2 py-0.5 rounded-full", client.isActive ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground")}>
                      {client.isActive ? 'Active' : 'Inactive'}
                    </span>
                    <button onClick={() => deleteClient(client.id)} aria-label="Delete portal client" className="text-red-500 hover:text-red-600">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Client Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.6)' }}>
          <div ref={createDialogRef} role="dialog" aria-modal="true" aria-labelledby={createTitleId} className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md p-5 space-y-4">
            <h3 id={createTitleId} className="font-bold">Add Client</h3>
            <div className="space-y-3">
              <div>
                <label htmlFor="portal-name" className="block text-xs text-muted-foreground mb-1">Name</label>
                <input id="portal-name"
                  value={newClient.name}
                  onChange={e => setNewClient({ ...newClient, name: e.target.value })}
                  className={inp}
                  placeholder="Company name"
                />
              </div>
              <div>
                <label htmlFor="portal-email" className="block text-xs text-muted-foreground mb-1">Email</label>
                <input id="portal-email"
                  type="email"
                  value={newClient.email}
                  onChange={e => setNewClient({ ...newClient, email: e.target.value })}
                  className={inp}
                  placeholder="contact@company.com"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setShowCreate(false)} className="flex-1 py-2 rounded-lg border border-border text-sm">Cancel</button>
              <button onClick={createClient} disabled={creating} className="flex-1 py-2 rounded-lg bg-violet-600 text-white text-sm flex items-center justify-center gap-2">
                {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Create'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}