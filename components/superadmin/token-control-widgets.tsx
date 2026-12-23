/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, type ReactNode } from 'react';
import { csvRow } from '@/lib/csv';

/** Presentational pieces of the token-control page, split out to stay under
 *  the 500-line ceiling without a file-size baseline entry. */

export function TokenLimitDialog({ tenant, onClose, onSave }: {
  tenant: { tenant_id: string; tenant_name?: string | null };
  onClose: () => void;
  onSave: (tenantId: string, fields: Record<string, number>) => Promise<void>;
}) {
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const fields = [
    ['openai', 'OpenAI tokens'],
    ['whatsapp', 'WhatsApp msgs'],
    ['voice', 'Voice minutes'],
    ['total', 'Total cost (cents)'],
  ] as const;

  const save = async () => {
    const out: Record<string, number> = {};
    for (const [field] of fields) {
      const v = form[field];
      if (v !== undefined && v.trim() !== '') out[field === 'total' ? 'total_monthly_cost' : field === 'openai' ? 'openai_monthly_limit' : field === 'whatsapp' ? 'whatsapp_monthly_msgs' : 'voice_monthly_mins'] = Number(v);
    }
    setSaving(true);
    try {
      await onSave(tenant.tenant_id, out);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="limits-title" className="w-full max-w-md rounded-2xl border border-gray-800 bg-gray-900 p-5" onClick={(e) => e.stopPropagation()}>
        <h3 id="limits-title" className="text-white font-semibold">AI limits</h3>
        <p className="text-xs text-gray-400 mt-1 mb-4">{tenant.tenant_name || tenant.tenant_id}</p>
        <div className="grid grid-cols-2 gap-3">
          {fields.map(([field, label]) => (
            <label key={field} className="text-xs text-gray-400">
              {label}
              <input
                type="number"
                min="0"
                value={form[field] ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, [field]: e.target.value }))}
                placeholder="unlimited"
                className="mt-1 w-full px-3 py-2 rounded-lg border border-gray-700 bg-gray-800 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-yellow-500"
              />
            </label>
          ))}
        </div>
        <p className="text-[11px] text-gray-500 mt-3">Empty means unlimited. Values are the monthly caps for this tenant.</p>
        <div className="flex justify-end gap-2 mt-5">
          <button onClick={onClose} disabled={saving} className="px-3 py-2 text-sm rounded-lg bg-gray-800 hover:bg-gray-700 text-white disabled:opacity-50">Cancel</button>
          <button onClick={() => void save()} disabled={saving} className="px-3 py-2 text-sm rounded-lg bg-yellow-600 hover:bg-yellow-700 text-white disabled:opacity-50">
            {saving ? 'Saving…' : 'Save limits'}
          </button>
        </div>
      </div>
    </div>
  );
}


export function SummaryCard({ icon, label, value, subtext, color }: {
  icon: ReactNode; label: string; value: string; subtext: string; color: string;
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

/**
 * Download the console's token report. Rows go through csvRow() so a value
 * starting with = + - @ can never become a spreadsheet formula (#2340).
 */
export function downloadTokenReport(
  budgets: { service?: string | null; current_month_cents?: number | null }[],
  tenants: { tenant_id: string; tenant_name?: string | null; total_cents?: number | null }[],
  alerts: { alert_type: string; created_at: string }[],
): void {
  const lines = [csvRow(['section', 'key', 'value'])];
  for (const b of budgets) lines.push(csvRow(['budget', b.service ?? '', b.current_month_cents ?? 0]));
  for (const t of tenants) lines.push(csvRow(['tenant', t.tenant_name ?? t.tenant_id, t.total_cents ?? 0]));
  for (const a of alerts) lines.push(csvRow(['alert', a.alert_type, a.created_at]));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `token-report-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
