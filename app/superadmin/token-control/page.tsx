/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';
import {
  Coins,
  TrendingUp,
  AlertTriangle,
  CheckCircle,
  RotateCw,
  Key,
  Download,
  Zap,
  Loader2,
} from 'lucide-react';

interface TokenBudget {
  id: string;
  service?: string | null;
  current_month_cents?: number | null;
  monthly_budget_cents?: number | null;
  hard_cap_enabled?: boolean | null;
  alert_at_50pct?: boolean | null;
  alert_at_80pct?: boolean | null;
  alert_at_100pct?: boolean | null;
}

interface TopTenant {
  tenant_id: string;
  tenant_name?: string | null;
  openai_cents?: number | null;
  whatsapp_cents?: number | null;
  voice_cents?: number | null;
  total_cents?: number | null;
  pct_of_total?: number | null;
}

interface UsageAlert {
  id: string;
  acknowledged?: boolean | null;
  alert_type: string;
  target_type?: string | null;
  service?: string | null;
  message?: string | null;
  created_at: string;
}

interface TokenApiKey {
  id: string;
  service?: string | null;
  key_prefix?: string | null;
  is_primary?: boolean | null;
  is_active?: boolean | null;
  current_month_cents?: number | null;
  last_used_at?: string | null;
}

export default function SuperAdminTokenControl() {
  const [activeTab, setActiveTab] = useState<'budgets' | 'tenants' | 'keys' | 'alerts'>('budgets');
  const [limitsTenant, setLimitsTenant] = useState<TopTenant | null>(null);
  const [limitForm, setLimitForm] = useState({ openai: '', whatsapp: '', voice: '', total: '' });
  const [savingLimits, setSavingLimits] = useState(false);

  // #1328: parallel reads via TanStack Query (were raw fetch + useEffect). The
  // manual Refresh button refetches all four queries.
  const budgetsQuery = useApiQuery<{ budgets?: TokenBudget[] }>(
    ['superadmin', 'token-control', 'budgets'], '/api/superadmin/token-control/budgets',
  );
  const spendersQuery = useApiQuery<{ tenants?: TopTenant[] }>(
    ['superadmin', 'token-control', 'top-spenders'], '/api/superadmin/token-control/report/top-spenders',
  );
  const alertsQuery = useApiQuery<{ alerts?: UsageAlert[] }>(
    ['superadmin', 'token-control', 'alerts'], '/api/superadmin/token-control/alerts?limit=20',
  );
  const keysQuery = useApiQuery<{ keys?: TokenApiKey[] }>(
    ['superadmin', 'token-control', 'keys'], '/api/superadmin/token-control/keys',
  );

  const budgets: TokenBudget[] = budgetsQuery.data?.budgets ?? [];
  const topTenants: TopTenant[] = spendersQuery.data?.tenants ?? [];
  const alerts: UsageAlert[] = alertsQuery.data?.alerts ?? [];
  const apiKeys: TokenApiKey[] = keysQuery.data?.keys ?? [];
  const loading =
    budgetsQuery.isLoading || spendersQuery.isLoading || alertsQuery.isLoading || keysQuery.isLoading;

  const loadAll = () => {
    budgetsQuery.refetch();
    spendersQuery.refetch();
    alertsQuery.refetch();
    keysQuery.refetch();
  };

  const postAction = async (action: string, data: Record<string, unknown>) => {
    await fetchJsonOrThrow('/api/superadmin/token-control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, data }),
    });
    loadAll();
  };

  const acknowledgeAlert = (alertId: string) => {
    postAction('ack_alert', { alert_id: alertId })
      .then(() => toast.success('Alert acknowledged'))
      .catch((e: Error) => toast.error(e.message || 'Could not acknowledge the alert'));
  };

  const openLimits = (t: TopTenant) => {
    setLimitsTenant(t);
    setLimitForm({ openai: '', whatsapp: '', voice: '', total: '' });
  };

  const saveLimits = async () => {
    if (!limitsTenant) return;
    setSavingLimits(true);
    try {
      const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
      const fields: Record<string, number> = {};
      if (num(limitForm.openai) !== undefined) fields.openai_monthly_limit = num(limitForm.openai)!;
      if (num(limitForm.whatsapp) !== undefined) fields.whatsapp_monthly_msgs = num(limitForm.whatsapp)!;
      if (num(limitForm.voice) !== undefined) fields.voice_monthly_mins = num(limitForm.voice)!;
      if (num(limitForm.total) !== undefined) fields.total_monthly_cost = num(limitForm.total)!;
      await postAction('update_tenant_limit', { tenant_id: limitsTenant.tenant_id, ...fields });
      toast.success('AI limits updated');
      setLimitsTenant(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the limits');
    } finally {
      setSavingLimits(false);
    }
  };

  const exportReport = () => {
    const lines = ['section,key,value'];
    for (const b of budgets) lines.push(`budget,${b.service ?? ''},${b.current_month_cents ?? 0}`);
    for (const t of topTenants) lines.push(`tenant,${(t.tenant_name ?? t.tenant_id).replace(/,/g, ' ')},${t.total_cents ?? 0}`);
    for (const a of alerts) lines.push(`alert,${a.alert_type},${a.created_at}`);
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `token-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /* #2841: three of this page's four reads had no failure branch, so a refused
     or dead read reported ₹0 spent, no budgets, no keys and — worst — a green
     checkmark saying "everything is within budget". An unread array is not a
     zero. Where the page asserts a number it now shows '—', and where it would
     show an empty list it names the request that failed. */
  const budgetsUnread = Boolean(budgetsQuery.error);
  const alertsUnread = Boolean(alertsQuery.error);
  const keysUnread = Boolean(keysQuery.error);
  const spendersUnread = Boolean(spendersQuery.error);
  /* #2872: only a refusal that left nothing behind may be reported as an absence. */
  const spendersUnanswered = spendersUnread && !spendersQuery.data;
  const alertsUnanswered = alertsUnread && !alertsQuery.data;

  const formatCurrency = (cents: number) => {
    const rupees = cents / 100;
    return `₹${rupees.toLocaleString('en-IN')}`;
  };

  const totalSpent = budgets.reduce((sum, b) => sum + (b.current_month_cents || 0), 0);
  const totalBudget = budgets.reduce((sum, b) => sum + (b.monthly_budget_cents || 0), 0);

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Coins className="w-7 h-7 text-yellow-400" />
            Token & Usage Control
          </h1>
          <p className="text-gray-400 mt-1">Manage AI budgets, API keys, and per-tenant limits</p>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={() => loadAll()} className="px-3 py-2 text-sm bg-gray-800 hover:bg-gray-700 rounded-lg flex items-center gap-2">
            <RotateCw className="w-4 h-4" /> Refresh
          </button>
          <button onClick={exportReport} className="px-3 py-2 text-sm bg-gray-800 hover:bg-gray-700 rounded-lg flex items-center gap-2">
            <Download className="w-4 h-4" /> Export Report
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <SummaryCard
          icon={<Coins className="w-5 h-5" />}
          label="Total Spent"
          value={budgetsUnread ? '—' : formatCurrency(totalSpent)}
          subtext={budgetsUnread ? 'spend not read' : `of ${formatCurrency(totalBudget)} budget`}
          color={totalSpent / totalBudget > 0.8 ? 'red' : 'blue'}
        />
        <SummaryCard
          icon={<TrendingUp className="w-5 h-5" />}
          label="OpenAI"
          value={budgetsUnread ? '—' : formatCurrency(budgets.find(b => b.service === 'openai')?.current_month_cents || 0)}
          subtext={budgetsUnread ? 'not read' : `${budgets.find(b => b.service === 'openai')?.monthly_budget_cents ? formatCurrency(budgets.find(b => b.service === 'openai')?.monthly_budget_cents || 0) : 'No budget'}`}
          color="purple"
        />
        <SummaryCard
          icon={<Zap className="w-5 h-5" />}
          label="WhatsApp"
          value={budgetsUnread ? '—' : formatCurrency(budgets.find(b => b.service === 'whatsapp')?.current_month_cents || 0)}
          subtext={budgetsUnread ? 'not read' : `of ${formatCurrency(budgets.find(b => b.service === 'whatsapp')?.monthly_budget_cents || 0)}`}
          color="green"
        />
        <SummaryCard
          icon={<AlertTriangle className="w-5 h-5" />}
          label="Active Alerts"
          value={alertsUnread ? '—' : String(alerts.filter(a => !a.acknowledged).length)}
          subtext={alertsUnread ? 'alerts not read' : `${alerts.length} total`}
          color="amber"
        />
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-900 p-1 rounded-lg w-fit max-w-full overflow-x-auto">
        {[
          { id: 'budgets' as const, label: 'Budgets', icon: <Coins className="w-4 h-4" /> },
          { id: 'tenants' as const, label: 'Top Spenders', icon: <TrendingUp className="w-4 h-4" /> },
          { id: 'keys' as const, label: 'API Keys', icon: <Key className="w-4 h-4" /> },
          { id: 'alerts' as const, label: 'Alerts', icon: <AlertTriangle className="w-4 h-4" /> },
        ].map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2 rounded-md text-sm font-medium flex items-center gap-2 transition-colors shrink-0 whitespace-nowrap ${
              activeTab === tab.id ? 'bg-yellow-600 text-white' : 'text-gray-400 hover:text-white hover:bg-gray-800'
            }`}
          >
            {tab.icon} {tab.label}
          </button>
        ))}
      </div>

      {loading && (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-8 h-8 animate-spin text-yellow-500" />
        </div>
      )}

      {/* ── Budgets Tab ─────────────────────────────────────────────────── */}
      {!loading && activeTab === 'budgets' && (
        <div className="space-y-4">
          {budgetsUnread && (
            <ReadFailure what="token budgets" error={budgetsQuery.error} data={budgetsQuery.data}
              emptyMeans="no service has a budget" onRetry={() => void budgetsQuery.refetch()} />
          )}
          {budgets.map(budget => {
            const monthlyBudget = budget.monthly_budget_cents ?? 0;
            const currentMonth = budget.current_month_cents ?? 0;
            const pct = monthlyBudget > 0
              ? Math.min(100, (currentMonth / monthlyBudget) * 100)
              : 0;
            const isWarning = pct >= 80;
            const isDanger = pct >= 100;

            return (
              <div key={budget.id} className={`bg-gray-900 border rounded-xl p-5 ${
                isDanger ? 'border-red-800' : isWarning ? 'border-amber-800' : 'border-gray-800'
              }`}>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className={`p-2 rounded-lg ${
                      isDanger ? 'bg-red-900/50' : isWarning ? 'bg-amber-900/50' : 'bg-gray-800'
                    }`}>
                      <Coins className={`w-5 h-5 ${isDanger ? 'text-red-400' : isWarning ? 'text-amber-400' : 'text-gray-400'}`} />
                    </div>
                    <div>
                      <h3 className="text-white font-medium capitalize">{budget.service}</h3>
                      <p className="text-sm text-gray-400">
                        {budget.hard_cap_enabled ? 'Hard cap ON' : 'Hard cap OFF'} · 
                        Alerts at {budget.alert_at_50pct ? '50%' : ''} {budget.alert_at_80pct ? '80%' : ''} {budget.alert_at_100pct ? '100%' : ''}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-bold text-white">{formatCurrency(currentMonth)}</p>
                    <p className="text-xs text-gray-500">of {formatCurrency(monthlyBudget)}</p>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="w-full bg-gray-800 rounded-full h-3 mb-2">
                  <div
                    className={`h-3 rounded-full transition-all ${
                      isDanger ? 'bg-red-500' : isWarning ? 'bg-amber-500' : 'bg-green-500'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="flex items-center justify-between text-sm">
                  <span className={isDanger ? 'text-red-400' : isWarning ? 'text-amber-400' : 'text-gray-500'}>
                    {pct.toFixed(0)}% used
                  </span>
                  <div className="flex items-center gap-2">
                    {isDanger && budget.hard_cap_enabled && (
                      <span className="px-2 py-0.5 bg-red-900/50 text-red-300 rounded text-xs">BLOCKED — Budget exhausted</span>
                    )}
                    {isWarning && (
                      <span className="px-2 py-0.5 bg-amber-900/50 text-amber-300 rounded text-xs">⚠ Approaching limit</span>
                    )}
                    {!isWarning && (
                      <span className="px-2 py-0.5 bg-green-900/50 text-green-300 rounded text-xs">✓ OK</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Top Spenders Tab ────────────────────────────────────────────── */}
      {!loading && activeTab === 'tenants' && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-x-auto">
          {spendersUnread && (
            <ReadFailure what="top spenders" error={spendersQuery.error} data={spendersQuery.data}
              emptyMeans="no tenant has spending recorded" onRetry={() => void spendersQuery.refetch()} />
          )}
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-gray-800">
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">#</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Tenant</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">OpenAI</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">WhatsApp</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Voice</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Total</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">% of Total</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800/50">
              {topTenants.map((t, i) => (
                <tr key={t.tenant_id} className="hover:bg-gray-800/30">
                  <td className="px-4 py-3 text-sm text-gray-500">{i + 1}</td>
                  <td className="px-4 py-3 text-sm font-medium text-white">{t.tenant_name || t.tenant_id?.slice(0, 8)}</td>
                  <td className="px-4 py-3 text-sm text-purple-300">{formatCurrency(t.openai_cents || 0)}</td>
                  <td className="px-4 py-3 text-sm text-green-300">{formatCurrency(t.whatsapp_cents || 0)}</td>
                  <td className="px-4 py-3 text-sm text-blue-300">{formatCurrency(t.voice_cents || 0)}</td>
                  <td className="px-4 py-3 text-sm font-bold text-white">{formatCurrency(t.total_cents || 0)}</td>
                  <td className="px-4 py-3 text-sm text-gray-300">{t.pct_of_total?.toFixed(1)}%</td>
                  <td className="px-4 py-3">
                    <button onClick={() => openLimits(t)} className="px-2 py-1 text-xs bg-gray-800 hover:bg-gray-700 rounded text-white">
                      Set Limits
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* #2823: "No spending data yet" is a claim about the tenants, so a read
              that did not succeed says so instead of making it. (#2880 wrote the
              handler this URL has been calling since #1328; before that the branch
              below was the only thing this tab ever rendered on a real install.)
              #2872: the naming banner is the shared ReadFailure above the table,
              which now words a refused refresh apart from a read that never
              answered — and offers the retry this tab did not have. */}
          {topTenants.length === 0 && !spendersUnanswered && (
            <div className="text-center py-12 text-gray-500">No spending data yet</div>
          )}
        </div>
      )}

      {/* ── API Keys Tab ────────────────────────────────────────────────── */}
      {!loading && activeTab === 'keys' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white">Active API Keys</h2>
          </div>

          <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-gray-800">
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Service</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Key</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Spent</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Last Used</th>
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
                  </tr>
                ))}
                {keysUnread && (
                  <tr><td colSpan={6} className="p-0"><ReadFailure what="API keys" error={keysQuery.error}
                    data={keysQuery.data} emptyMeans="no key is live"
                    onRetry={() => void keysQuery.refetch()} /></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Alerts Tab ──────────────────────────────────────────────────── */}
      {!loading && activeTab === 'alerts' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white">Usage Alerts</h2>
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-400">{alertsUnread ? 'alerts not read' : `${alerts.filter(a => !a.acknowledged).length} unacknowledged`}</span>
            </div>
          </div>

          {alertsUnread && (
            <ReadFailure what="usage alerts" error={alertsQuery.error} data={alertsQuery.data}
              emptyMeans="no budget has been exceeded" onRetry={() => void alertsQuery.refetch()} />
          )}
          <div className="space-y-2">
            {alerts.map(alert => (
              <div key={alert.id} className={`bg-gray-900 border rounded-xl p-4 flex items-center justify-between ${
                !alert.acknowledged ? 'border-amber-800' : 'border-gray-800 opacity-60'
              }`}>
                <div className="flex items-center gap-3">
                  {alert.acknowledged ? (
                    <CheckCircle className="w-5 h-5 text-green-400" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-amber-400" />
                  )}
                  <div>
                    <p className="text-sm font-medium text-white capitalize">
                      {alert.alert_type.replace(/_/g, ' ')}
                    </p>
                    <p className="text-xs text-gray-400">
                      {alert.target_type === 'tenant' ? 'Tenant' : 'Platform'} · {alert.service}
                      {alert.message && ` — ${alert.message}`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-gray-500">{new Date(alert.created_at).toLocaleString()}</span>
                  {!alert.acknowledged && (
                    <button onClick={() => acknowledgeAlert(alert.id)} className="px-2 py-1 text-xs bg-green-900/50 text-green-300 rounded hover:bg-green-900/70">
                      Acknowledge
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {alerts.length === 0 && !alertsUnanswered && (
            <div className="text-center py-12 bg-gray-900 rounded-xl border border-gray-800">
              <CheckCircle className="w-12 h-12 text-green-600 mx-auto mb-3" />
              <p className="text-gray-400">No alerts — everything is within budget</p>
            </div>
          )}
        </div>
      )}

      {limitsTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => !savingLimits && setLimitsTenant(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="limits-title" className="w-full max-w-md rounded-2xl border border-gray-800 bg-gray-900 p-5" onClick={(e) => e.stopPropagation()}>
            <h3 id="limits-title" className="text-white font-semibold">AI limits</h3>
            <p className="text-xs text-gray-400 mt-1 mb-4">{limitsTenant.tenant_name || limitsTenant.tenant_id}</p>
            <div className="grid grid-cols-2 gap-3">
              {([
                ['openai', 'OpenAI tokens'],
                ['whatsapp', 'WhatsApp msgs'],
                ['voice', 'Voice minutes'],
                ['total', 'Total cost (cents)'],
              ] as const).map(([field, label]) => (
                <label key={field} className="text-xs text-gray-400">
                  {label}
                  <input
                    type="number"
                    min="0"
                    value={limitForm[field]}
                    onChange={(e) => setLimitForm((f) => ({ ...f, [field]: e.target.value }))}
                    placeholder="unlimited"
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-gray-700 bg-gray-800 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-yellow-500"
                  />
                </label>
              ))}
            </div>
            <p className="text-[11px] text-gray-500 mt-3">Empty means unlimited. Values are the monthly caps for this tenant.</p>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setLimitsTenant(null)} disabled={savingLimits} className="px-3 py-2 text-sm rounded-lg bg-gray-800 hover:bg-gray-700 text-white disabled:opacity-50">Cancel</button>
              <button onClick={() => void saveLimits()} disabled={savingLimits} className="px-3 py-2 text-sm rounded-lg bg-yellow-600 hover:bg-yellow-700 text-white disabled:opacity-50">
                {savingLimits ? 'Saving…' : 'Save limits'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * #2841 — the shape #2823 introduced for the Top Spenders tab, reused for the
 * three reads on this page that had no failure branch at all.
 *
 * #2872 — `useApiQuery` keeps the previous `data` when a revalidation rejects, so
 * `error` alone cannot say whether this page ever saw an answer. Refusing to
 * refresh a list that is still on screen is not the same fact as never having
 * read it, and the banner used to claim the latter over the former. The `—` the
 * summary cards print stays for both states: the page will not present a figure
 * it can no longer vouch for as current.
 */
function ReadFailure({ what, error, data, emptyMeans, onRetry }: {
  what: string; error: Error | null; data: unknown; emptyMeans: string; onRetry: () => void;
}) {
  const reason = error?.message || 'no response from the server';
  const stale = Boolean(error) && Boolean(data);
  return (
    <div role="alert" className="m-4 rounded-lg border border-red-800 bg-red-900/20 p-4 text-sm text-red-300 flex items-start justify-between gap-3">
      <span>
        {stale
          ? `Could not refresh the ${what}, so what is on screen is the last read: ${reason}. That read succeeded, so what it shows is real — just not current.`
          : `Failed to load ${what}: ${reason}. An empty list would mean ${emptyMeans}; this message means the request did not succeed.`}
      </span>
      <button onClick={onRetry} className="underline shrink-0">Try again</button>
    </div>
  );
}

function SummaryCard({ icon, label, value, subtext, color }: {
  icon: React.ReactNode; label: string; value: string; subtext: string; color: string;
}) {
  const colorMap: Record<string, string> = {
    blue: 'from-blue-500/20 to-blue-600/5 border-blue-800',
    red: 'from-red-500/20 to-red-600/5 border-red-800',
    green: 'from-green-500/20 to-green-600/5 border-green-800',
    amber: 'from-amber-500/20 to-amber-600/5 border-amber-800',
    purple: 'from-purple-500/20 to-purple-600/5 border-purple-800',
  };

  return (
    <div className={`bg-gradient-to-br ${colorMap[color] || colorMap['blue']} border rounded-lg p-4`}>
      <div className="flex items-center gap-2 text-gray-400 mb-1">
        {icon}
        <span className="text-xs uppercase tracking-wider">{label}</span>
      </div>
      <p className="text-2xl font-bold text-white">{value}</p>
      <p className="text-xs text-gray-500 mt-1">{subtext}</p>
    </div>
  );
}
