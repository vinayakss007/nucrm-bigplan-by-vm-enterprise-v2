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
import {
  Plug, Plus, Trash2, CheckCircle, XCircle, ExternalLink,
  Mail, MessageSquare, Brain, Database, Cloud, Power,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';
import { confirmThen } from '@/components/ui/confirm-dialog';
import type { ProviderDefinition, IntegrationInstance } from '@/lib/integrations/types';
import { customApiProvider } from '@/lib/integrations/providers/custom';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const ICON_MAP: Record<string, LucideIcon> = {
  Mail, MessageSquare, Brain, Database, Cloud, Plug,
};

export default function IntegrationsPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'installed' | 'available'>('installed');
  const [showAdd, setShowAdd] = useState<string | null>(null);

  // #1328: reads via TanStack Query (were parallel raw fetch + useEffect).
  //
  // #2852: two reads, and the failure handling was worse than the sentence it left
  // behind. `if (instancesError) toast.error(...)` sat in the RENDER BODY, so the
  // refusal re-announced itself on every re-render (every keystroke in an install
  // form) and "No integrations installed. Browse the available ones." stayed — with
  // the second read pointing the tenant at that tab. `providersError` was not bound
  // at all, so a refused `?type=providers` emptied the "Available" grid and left the
  // hand-rolled Custom API card as the whole list. Both reads now answer for
  // themselves, and the tab counts stop quoting a read that never answered.
  const { data: instancesData, isLoading: instancesLoading, error: instancesError, refetch } = useApiQuery<{ data?: IntegrationInstance[] }>(
    ['tenant', 'integrations', 'instances'],
    '/api/tenant/plugin-engine',
  );
  const { data: providersData, isLoading: providersLoading, error: providersError, refetch: refetchProviders } = useApiQuery<{ data?: ProviderDefinition[] }>(
    ['tenant', 'integrations', 'providers'],
    '/api/tenant/plugin-engine?type=providers',
  );
  const instances: IntegrationInstance[] = instancesData?.data ?? [];
  const providers: ProviderDefinition[] = providersData?.data ?? [];
  const loading = instancesLoading || providersLoading;
  // #2872: #2852 gave both reads an outage branch, which was the right answer to a read that never
  // happened. Removing, toggling and installing all call `load()` below, so the error that arrives here
  // is usually a refused *refresh* of a list that is still on screen — and the bare flag routed that
  // moment to the same banner, deleting the rows and leaving the tenant to re-discover which
  // integrations they had. Two reads, so two pairs of flags: the tabs answer for themselves.
  const instancesFailed = Boolean(instancesError) && !instancesData;
  const instancesStale = Boolean(instancesError) && Boolean(instancesData);
  const instancesReason = instancesError?.message || 'no response from the server';
  const providersFailed = Boolean(providersError) && !providersData;
  const providersStale = Boolean(providersError) && Boolean(providersData);
  const providersReason = providersError?.message || 'no response from the server';

  const load = () => queryClient.invalidateQueries({ queryKey: ['tenant', 'integrations'] });

  const removeMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/plugin-engine?id=${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Integration removed'); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to remove'),
  });
  const removeIntegration = async (id: string) => {
    await confirmThen('Remove this integration?', async () => { removeMutation.mutate(id); });
  };

  const toggleMutation = useMutation({
    mutationFn: async (inst: IntegrationInstance) => {
      await fetchJsonOrThrow('/api/tenant/plugin-engine', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: inst.id, enabled: !inst.enabled }),
      });
      return inst;
    },
    onSuccess: (inst) => { toast.success(inst.enabled ? 'Disabled' : 'Enabled'); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });
  const toggleIntegration = (inst: IntegrationInstance) => toggleMutation.mutate(inst);

  const installedIds = new Set(instances.map(i => i.providerId));

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2"><Plug className="w-5 h-5" />Plugin Engine</h1>
          <p className="text-sm text-muted-foreground">Connect any service with an API key</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 p-1 bg-muted rounded-lg w-fit">
        <button onClick={() => setActiveTab('installed')}
          className={cn('px-4 py-1.5 text-xs font-medium rounded-md transition-colors',
            activeTab === 'installed' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')}>
          Installed ({instancesFailed ? '—' : instances.length})
        </button>
        <button onClick={() => setActiveTab('available')}
          className={cn('px-4 py-1.5 text-xs font-medium rounded-md transition-colors',
            activeTab === 'available' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')}>
          Available ({providersFailed ? '—' : providers.length})
        </button>
      </div>

      {loading ? (
        <div className="grid gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="bg-card border border-border rounded-xl p-4 animate-pulse">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-muted" />
                <div className="flex-1"><div className="h-4 bg-muted rounded w-1/3 mb-1" /><div className="h-3 bg-muted rounded w-1/2" /></div>
              </div>
            </div>
          ))}
        </div>
      ) : activeTab === 'installed' ? (
        <>
          {instancesStale && (
            <InlineErrorState
              className="mb-1.5"
              message={`Could not refresh your installed integrations, so the list below is the last read: ${instancesReason}`}
              onRetry={refetch}
            />
          )}
          {instancesFailed ? (
          <InlineErrorState
            message={`Failed to load your installed integrations: ${instancesReason}`}
            onRetry={refetch}
          />
        ) : instances.length === 0 ? (
          <div className="text-center py-12">
            <Plug className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">No integrations installed. Browse the available ones.</p>
          </div>
        ) : (
          <div className="grid gap-3">
            {instances.map(inst => {
              const provider = providers.find(p => p.id === inst.providerId) || inst.provider;
              const Icon = ICON_MAP[provider?.icon as string] || Plug;
              return (
                <div key={inst.id} className="bg-card border border-border rounded-xl p-4 hover:border-violet-200 dark:hover:border-violet-800 transition-all">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-violet-50 dark:bg-violet-950/20 flex items-center justify-center">
                        <Icon className="w-5 h-5 text-violet-600" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold">{inst.label}</h3>
                          {inst.enabled ? <CheckCircle className="w-3.5 h-3.5 text-emerald-500" /> : <XCircle className="w-3.5 h-3.5 text-muted-foreground" />}
                        </div>
                        <p className="text-xs text-muted-foreground">{provider?.name || inst.providerId} • {inst.enabled ? 'Active' : 'Disabled'}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button onClick={() => toggleIntegration(inst)} aria-label={inst.enabled ? 'Disable integration' : 'Enable integration'}
                        className={cn('p-2 rounded-lg transition-colors',
                          inst.enabled
                            ? 'text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/20'
                            : 'text-muted-foreground hover:bg-accent')}>
                        <Power className="w-4 h-4" />
                      </button>
                      <button onClick={() => removeIntegration(inst.id)} aria-label="Remove integration"
                        className="p-2 rounded-lg text-muted-foreground hover:bg-red-50 dark:hover:bg-red-950/20 hover:text-red-600 transition-colors">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </>
      ) : (
        <>
          {providersStale && (
            <InlineErrorState
              className="mb-1.5"
              message={`Could not refresh the providers available to install, so this grid is the last read: ${providersReason}`}
              onRetry={refetchProviders}
            />
          )}
          {instancesFailed && (
            <p className="text-xs text-muted-foreground">
              Which integrations are already installed is unread right now ({instancesReason}), so a
              provider listed below may be one you have already connected.
            </p>
          )}
          {providersFailed ? (
        <InlineErrorState
          message={`Failed to load the providers available to install: ${providersReason}`}
          onRetry={refetchProviders}
        />
      ) : (
        <div className="grid gap-3">
          {providers.filter(p => !installedIds.has(p.id)).map(provider => {
            const Icon = ICON_MAP[provider.icon] || Plug;
            return (
              <div key={provider.id} className="bg-card border border-border rounded-xl p-4 hover:border-violet-200 dark:hover:border-violet-800 transition-all">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-violet-50 dark:bg-violet-950/20 flex items-center justify-center">
                      <Icon className="w-5 h-5 text-violet-600" />
                    </div>
                    <div>
                      <h3 className="font-semibold">{provider.name}</h3>
                      <p className="text-xs text-muted-foreground">{provider.description}</p>
                    </div>
                  </div>
                  <button onClick={() => setShowAdd(provider.id)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium transition-colors">
                    <Plus className="w-3 h-3" />Add
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 mt-3">
                  {provider.capabilities.map(c => (
                    <span key={c.action} className="text-[11px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{c.label}</span>
                  ))}
                  {provider.docsUrl && (
                    <a href={provider.docsUrl} target="_blank" rel="noopener noreferrer"
                      className="text-[11px] px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/20 text-sky-600 flex items-center gap-0.5">
                      Docs <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
          {/* Custom integration — ANY API key works */}
          <div className="bg-card border border-dashed border-violet-200 dark:border-violet-800 rounded-xl p-4 hover:border-violet-400 transition-all">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-100 to-fuchsia-100 dark:from-violet-950/30 dark:to-fuchsia-950/30 flex items-center justify-center">
                  <Cloud className="w-5 h-5 text-violet-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Custom API</h3>
                  <p className="text-xs text-muted-foreground">Connect any REST API with your API key — works with unknown providers via AI</p>
                </div>
              </div>
              <button onClick={() => setShowAdd('__custom__')}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-violet-200 dark:border-violet-800 text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/20 text-xs font-medium transition-colors">
                <Plus className="w-3 h-3" />Add Custom
              </button>
            </div>
          </div>
        </div>
          )}
        </>
      )}

      {/* Add integration modal */}
      {showAdd && (
        <AddIntegrationModal
          provider={showAdd === '__custom__' ? customApiProvider : providers.find(p => p.id === showAdd)!}
          onClose={() => setShowAdd(null)}
          onInstalled={() => { setShowAdd(null); load(); }}
        />
      )}
    </div>
  );
}

function AddIntegrationModal({ provider, onClose, onInstalled }: { provider: ProviderDefinition; onClose: () => void; onInstalled: () => void }) {
  const [config, setConfig] = useState<Record<string, string>>({});
  const [label, setLabel] = useState(provider.name);
  const [saving, setSaving] = useState(false);

  const install = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/plugin-engine', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_id: provider.id, name: label, config, test_only: false }),
      });
      toast.success(`${provider.name} connected!`); onInstalled();
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed to connect'); }
    setSaving(false);
  };

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg p-0 gap-0">
        <DialogHeader className="p-5 border-b">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-violet-50 dark:bg-violet-950/20 flex items-center justify-center">
              <Plug className="w-4 h-4 text-violet-600" />
            </div>
            <div>
              <DialogTitle className="font-semibold">Connect {provider.name}</DialogTitle>
              <DialogDescription>{provider.description}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form onSubmit={install} className="p-5 space-y-4">
          <div>
            <label htmlFor="integrations-integration-name" className="block text-xs font-medium text-muted-foreground mb-1">Integration Name</label>
            <input id="integrations-integration-name" required value={label} onChange={e => setLabel(e.target.value)} className={inp} placeholder="My integration" />
          </div>
          {provider.configFields.map(field => (
            <div key={field.key}>
              <label htmlFor={`integrations-cfg-${field.key}`} className="block text-xs font-medium text-muted-foreground mb-1">
                {field.label} {field.required && '*'}
              </label>
              {field.type === 'select' ? (
                <select id={`integrations-cfg-${field.key}`} value={config[field.key] || ''} onChange={e => setConfig(p => ({ ...p, [field.key]: e.target.value }))} className={inp} required={field.required}>
                  <option value="">Select...</option>
                  {field.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input id={`integrations-cfg-${field.key}`} required={field.required} value={config[field.key] || ''}
                  onChange={e => setConfig(p => ({ ...p, [field.key]: e.target.value }))}
                  className={inp} placeholder={field.placeholder}
                  type={field.secret ? 'password' : 'text'}
                />
              )}
            </div>
          ))}
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving}
              className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50 flex items-center justify-center gap-1.5">
              {saving ? 'Connecting...' : <><Plug className="w-3.5 h-3.5" /> Connect</>}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
