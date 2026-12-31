/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect, useCallback } from 'react';
import { TrendingUp, Calendar, Target, BarChart3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';

// #2757 — the keys GET /api/tenant/deals/[id]/forecast actually answers: it is a raw
// `db.select().from(dealForecasts)` (app/api/tenant/deals/[id]/forecast/route.ts:58-60,70),
// so it carries Drizzle's column properties. win_probability and predicted_value are
// numeric and no pg type parser is registered in this app, so they arrive as strings;
// predicted_close_date is a date, so it arrives as 'YYYY-MM-DD'. The POST body below
// keeps the snake_case vocabulary forecastSchema declares (route.ts:18-23) — only the
// response is camelCase.
interface Forecast {
  id: string;
  predictedCloseDate: string | null;
  winProbability: string | null;
  predictedValue: string | null;
  confidenceLevel: string | null;
}

export default function DealForecast({ dealId }: { dealId: string }) {
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    expected_close_date: '',
    probability: '50',
    forecast_amount: '',
    confidence_level: 'medium',
  });

  const fetchForecast = useCallback(async (signal?: AbortSignal) => {
    const result = await fetchJsonSafe<{ data?: Forecast | null }>(
      `/api/tenant/deals/${dealId}/forecast`, { signal });
    if (result.status === 'aborted') return;
    if (result.status === 'ok') {
      const f = result.data.data;
      if (f) {
        setForecast(f);
        setForm({
          expected_close_date: f.predictedCloseDate ?? '',
          probability: String(f.winProbability === null ? 50 : Number(f.winProbability)),
          forecast_amount: f.predictedValue === null ? '' : String(Number(f.predictedValue)),
          confidence_level: f.confidenceLevel || 'medium',
        });
      }
      setLoadError(false);
    } else {
      // A refused read is not the same as a deal with no forecast.
      setLoadError(true);
    }
    setLoading(false);
  }, [dealId]);

  useEffect(() => {
    const controller = new AbortController();
    fetchForecast(controller.signal);
    return () => controller.abort();
  }, [fetchForecast]);

  const handleSave = async () => {
    try {
      // #3408: canonical client throws on a refused save with the server's message.
      await fetchJsonOrThrow(`/api/tenant/deals/${dealId}/forecast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expected_close_date: form.expected_close_date || undefined,
          probability: Number(form.probability) || 50,
          forecast_amount: form.forecast_amount ? Number(form.forecast_amount) : undefined,
          confidence_level: form.confidence_level,
        }),
      });
      toast.success('Forecast updated');
      setEditing(false);
      fetchForecast();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save forecast');
    }
  };

  const confidenceColors: Record<string, string> = {
    low: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
    medium: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
    high: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  };

  if (loading) return <div className="animate-pulse space-y-3"><div className="h-6 bg-muted rounded w-40" /><div className="h-20 bg-muted rounded" /></div>;

  if (!forecast && !editing) {
    return (
      <div className="text-center py-6" role={loadError ? 'alert' : undefined}>
        <TrendingUp className="w-10 h-10 mx-auto mb-3 text-muted-foreground/40" />
        <p className={`text-sm mb-3 ${loadError ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}>
          {loadError ? 'Forecast could not be loaded, so an existing forecast may not be shown. Reload the page to try again.' : 'No forecast for this deal yet'}
        </p>
        <Button size="sm" onClick={() => setEditing(true)}>Create Forecast</Button>
      </div>
    );
  }

  if (editing) {
    return (
      <div className="space-y-4">
        <h3 className="text-sm font-semibold">Edit Forecast</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="df-expected-close-date" className="text-xs text-muted-foreground block mb-1">Expected Close Date</label>
            <input id="df-expected-close-date" type="date" className="w-full px-3 py-2 border rounded-lg bg-background text-sm" value={form.expected_close_date} onChange={e => setForm({ ...form, expected_close_date: e.target.value })} />
          </div>
          <div>
            <label htmlFor="df-probability" className="text-xs text-muted-foreground block mb-1">Probability (%)</label>
            <input id="df-probability" type="number" min="0" max="100" className="w-full px-3 py-2 border rounded-lg bg-background text-sm" value={form.probability} onChange={e => setForm({ ...form, probability: e.target.value })} />
          </div>
          <div>
            <label htmlFor="df-forecast-amount" className="text-xs text-muted-foreground block mb-1">Forecast Amount ($)</label>
            <input id="df-forecast-amount" type="number" min="0" className="w-full px-3 py-2 border rounded-lg bg-background text-sm" placeholder="e.g. 50000" value={form.forecast_amount} onChange={e => setForm({ ...form, forecast_amount: e.target.value })} />
          </div>
          <div>
            <label htmlFor="df-confidence" className="text-xs text-muted-foreground block mb-1">Confidence</label>
            <select id="df-confidence" className="w-full px-3 py-2 border rounded-lg bg-background text-sm" value={form.confidence_level} onChange={e => setForm({ ...form, confidence_level: e.target.value })}>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </div>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={handleSave}>Save Forecast</Button>
          <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold flex items-center gap-2"><BarChart3 className="w-4 h-4" /> Forecast</h3>
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-muted-foreground" />
          <div>
            <p className="text-xs text-muted-foreground">Expected Close</p>
            <p className="text-sm font-medium">{forecast?.predictedCloseDate ? new Date(forecast.predictedCloseDate).toLocaleDateString() : 'Not set'}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Target className="w-4 h-4 text-muted-foreground" />
          <div>
            <p className="text-xs text-muted-foreground">Probability</p>
            <p className="text-sm font-medium">{Number(forecast?.winProbability ?? 0)}%</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-muted-foreground" />
          <div>
            <p className="text-xs text-muted-foreground">Forecast Amount</p>
            <p className="text-sm font-medium">{forecast?.predictedValue ? `$${Number(forecast.predictedValue).toLocaleString()}` : 'Not set'}</p>
          </div>
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">Confidence</p>
          <span className={`px-2 py-0.5 rounded text-xs font-medium capitalize ${confidenceColors[forecast?.confidenceLevel || 'medium']}`}>
            {forecast?.confidenceLevel || 'medium'}
          </span>
        </div>
      </div>
    </div>
  );
}
