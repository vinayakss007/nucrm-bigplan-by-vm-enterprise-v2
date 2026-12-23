'use client';
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCw, Shield, CheckCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

export interface TokenApiKey {
  id: string;
  service?: string | null;
  key_prefix?: string | null;
  is_primary?: boolean | null;
  is_active?: boolean | null;
  current_month_cents?: number | null;
  last_used_at?: string | null;
}

const KEYS_QUERY = ['superadmin', 'token-control', 'keys'] as const;
const inputCls = 'px-3 py-2 rounded-lg border border-gray-700 bg-gray-800 text-white text-sm focus:outline-none focus:ring-1 focus:ring-yellow-500';

/**
 * The API Keys tab (#4992): the registry has real endpoints now, so Add,
 * Rotate and Toggle do what they say. The plaintext secret is sent once and
 * only its fingerprint comes back.
 */
export default function TokenKeysTab({ apiKeys, formatCurrency }: {
  apiKeys: TokenApiKey[];
  formatCurrency: (cents: number) => string;
}) {
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ service: '', key_name: '', secret: '', budget: '' });
  const [rotateTarget, setRotateTarget] = useState<TokenApiKey | null>(null);
  const [rotateSecret, setRotateSecret] = useState('');

  const refresh = () => queryClient.invalidateQueries({ queryKey: KEYS_QUERY });

  const createKey = useMutation({
    mutationFn: async () => fetchJsonOrThrow('/api/superadmin/token-control/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service: form.service.trim(),
        key_name: form.key_name.trim(),
        secret: form.secret,
        ...(form.budget ? { monthly_budget_cents: Math.round(Number(form.budget) * 100) } : {}),
      }),
    }),
    onSuccess: () => {
      toast.success('API key added');
      setShowAdd(false);
      setForm({ service: '', key_name: '', secret: '', budget: '' });
      void refresh();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to add key'),
  });

  const patchKey = useMutation({
    mutationFn: async (body: Record<string, unknown>) => fetchJsonOrThrow('/api/superadmin/token-control/keys', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    onSuccess: () => {
      toast.success('API key updated');
      setRotateTarget(null);
      setRotateSecret('');
      void refresh();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to update key'),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">Active API Keys</h2>
        <button
          onClick={() => setShowAdd((open) => !open)}
          className="px-3 py-2 text-sm bg-yellow-600 hover:bg-yellow-700 rounded-lg text-white flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" /> Add Key
        </button>
      </div>

      {showAdd && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 items-end">
          <label className="text-xs text-gray-400">
            Service
            <input aria-label="Service" className={`${inputCls} w-full mt-1`} value={form.service} onChange={(e) => setForm((f) => ({ ...f, service: e.target.value }))} placeholder="openai" />
          </label>
          <label className="text-xs text-gray-400">
            Key name
            <input aria-label="Key name" className={`${inputCls} w-full mt-1`} value={form.key_name} onChange={(e) => setForm((f) => ({ ...f, key_name: e.target.value }))} placeholder="Production" />
          </label>
          <label className="text-xs text-gray-400">
            Secret
            <input aria-label="Secret" type="password" className={`${inputCls} w-full mt-1`} value={form.secret} onChange={(e) => setForm((f) => ({ ...f, secret: e.target.value }))} placeholder="sk-…" />
          </label>
          <label className="text-xs text-gray-400">
            Monthly budget (optional)
            <input aria-label="Monthly budget" type="number" min="0" className={`${inputCls} w-full mt-1`} value={form.budget} onChange={(e) => setForm((f) => ({ ...f, budget: e.target.value }))} />
          </label>
          <div className="sm:col-span-2 lg:col-span-4 flex justify-end gap-2">
            <button onClick={() => setShowAdd(false)} className="px-3 py-2 text-sm text-gray-300 hover:text-white">Cancel</button>
            <button
              onClick={() => createKey.mutate()}
              disabled={createKey.isPending || !form.service.trim() || !form.key_name.trim() || form.secret.length < 8}
              className="px-4 py-2 text-sm bg-yellow-600 hover:bg-yellow-700 rounded-lg text-white disabled:opacity-50"
            >
              {createKey.isPending ? 'Adding…' : 'Add key'}
            </button>
          </div>
        </div>
      )}

      {rotateTarget && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 flex flex-wrap gap-2 items-end">
          <label className="text-xs text-gray-400 flex-1 min-w-52">
            New secret for {rotateTarget.service || 'this service'} ({rotateTarget.key_prefix || 'no prefix'})
            <input aria-label="New secret" type="password" className={`${inputCls} w-full mt-1`} value={rotateSecret} onChange={(e) => setRotateSecret(e.target.value)} />
          </label>
          <button onClick={() => setRotateTarget(null)} className="px-3 py-2 text-sm text-gray-300 hover:text-white">Cancel</button>
          <button
            onClick={() => patchKey.mutate({ id: rotateTarget.id, secret: rotateSecret })}
            disabled={patchKey.isPending || rotateSecret.length < 8}
            className="px-4 py-2 text-sm bg-yellow-600 hover:bg-yellow-700 rounded-lg text-white disabled:opacity-50"
          >
            {patchKey.isPending ? 'Rotating…' : 'Rotate'}
          </button>
        </div>
      )}

      <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="border-b border-gray-800">
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Service</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Key</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Spent</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Last Used</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800/50">
            {apiKeys.map(key => (
              <tr key={key.id} className="hover:bg-gray-800/30">
                <td className="px-4 py-3 text-sm font-medium text-white capitalize">{key.service}</td>
                <td className="px-4 py-3">
                  <code className="px-2 py-0.5 bg-gray-800 rounded text-xs text-yellow-300 font-mono">
                    {key.key_prefix || '••••••••'}
                  </code>
                </td>
                <td className="px-4 py-3">
                  {key.is_primary ? (
                    <span className="px-2 py-0.5 bg-green-900/50 text-green-300 rounded text-xs flex items-center gap-1 w-fit">
                      <CheckCircle className="w-3 h-3" /> Primary
                    </span>
                  ) : key.is_active ? (
                    <span className="px-2 py-0.5 bg-gray-800 text-gray-300 rounded text-xs">Backup</span>
                  ) : (
                    <span className="px-2 py-0.5 bg-red-900/50 text-red-300 rounded text-xs">Inactive</span>
                  )}
                </td>
                <td className="px-4 py-3 text-sm text-gray-300">{formatCurrency(key.current_month_cents || 0)}</td>
                <td className="px-4 py-3 text-xs text-gray-500">{key.last_used_at ? new Date(key.last_used_at).toLocaleDateString() : 'Never'}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1">
                    <button onClick={() => { setRotateTarget(key); setRotateSecret(''); }} className="p-1.5 hover:bg-gray-700 rounded" title="Rotate Key" aria-label={`Rotate key for ${key.service}`}>
                      <RotateCw className="w-4 h-4 text-blue-400" />
                    </button>
                    <button
                      onClick={() => patchKey.mutate({ id: key.id, is_active: !key.is_active })}
                      disabled={patchKey.isPending}
                      className="p-1.5 hover:bg-gray-700 rounded disabled:opacity-50"
                      title={key.is_active ? 'Disable key' : 'Enable key'}
                      aria-label={`${key.is_active ? 'Disable' : 'Enable'} key for ${key.service}`}
                    >
                      <Shield className="w-4 h-4 text-gray-400" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
