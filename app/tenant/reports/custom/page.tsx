/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';

const PAGE_SIZE = 50; // pagination: 50 per page instead of 500-row DOM pass
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { FilePlus, Play, Save, Trash2, Download, Plus, X, Filter, Columns, Sparkles, Loader2 } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import { csvRow } from '@/lib/csv';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';

import { REPORT_COLUMNS } from '@/lib/reports/report-columns';
import {
  fromStoredFilters,
  isTimestampColumnValue,
  toStoredFilters,
  REPORT_FILTER_OPS,
  type ReportFilterRow,
  type StoredFilters,
} from '@/lib/reports/report-filters';
import type { AiReportPlan } from '@/lib/reports/ai-plan';

// The column list is the API's, not a copy kept in sync by hand: the pickers
// used to offer deals.value, companies.size and tasks.completed while the
// report returned other keys, so those columns were blank for every customer
// who chose them.
const REPORT_LABELS = {
  contacts: 'Contacts',
  deals: 'Deals',
  leads: 'Leads',
  companies: 'Companies',
  tasks: 'Tasks',
} as const;

type ReportTypeId = keyof typeof REPORT_LABELS;

const REPORT_TYPES: { id: ReportTypeId; label: string; columns: string[] }[] =
  (Object.entries(REPORT_LABELS) as [ReportTypeId, string][]).map(([id, label]) => ({
    id,
    label,
    columns: REPORT_COLUMNS[id],
  }));

function columnsFor(id: ReportTypeId): string[] {
  return REPORT_TYPES.find(r => r.id === id)?.columns ?? [];
}

interface SavedReport {
  id: string;
  name: string;
  type: ReportTypeId;
  description: string;
  // Both shapes occur: this page wrote the array form until it was changed to
  // the record the run endpoint actually consumes.
  filters: StoredFilters | ReportFilter[];
  columns: string[];
  groupBy?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

type ReportFilter = ReportFilterRow;

type ReportRow = Record<string, string | number | boolean | null | undefined>;

const CUSTOM_REPORTS_QUERY = ['tenant', 'reports', 'custom'] as const;

export default function CustomReportBuilder() {
  const queryClient = useQueryClient();
  const [reportType, setReportType] = useState<ReportTypeId>('contacts');
  const [selectedColumns, setSelectedColumns] = useState<string[]>(() => columnsFor('contacts').slice(0, 5));
  const [filters, setFilters] = useState<ReportFilter[]>([]);
  const [results, setResults] = useState<ReportRow[]>([]);
  const [page, setPage] = useState(0);
  const [reportName, setReportName] = useState('');
  const [showSaved, setShowSaved] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);

  const currentType = REPORT_TYPES.find(r => r.id === reportType)!;

  // #1328: saved reports via TanStack Query (was raw fetch + useEffect).
  //
  // #2829: this read destructured `data` and nothing else — no `error`, no
  // `isLoading`. A refusal therefore had no channel at all, and it showed up twice:
  // the header button counting "Saved Reports (0)", and inside the panel "No saved
  // reports yet". Both are claims about configurations the page never saw.
  const { data: savedData, error: savedError, refetch: refetchSaved } = useApiQuery<{ data?: SavedReport[] }>(
    CUSTOM_REPORTS_QUERY,
    '/api/tenant/reports/custom',
  );
  const savedReports: SavedReport[] = savedData?.data ?? [];
  const loadSaved = () => queryClient.invalidateQueries({ queryKey: CUSTOM_REPORTS_QUERY });
  // #2872: saving a report invalidates CUSTOM_REPORTS_QUERY, so "the read that fed this panel
  // failed while its rows are still on screen" is the state right after the operator pressed
  // Save. Keying the branch off `savedError` alone ate the panel's own list and turned the
  // header's honest count into `—`.
  const failed = Boolean(savedError) && !savedData;
  const stale = Boolean(savedError) && Boolean(savedData);
  const reason = savedError?.message || 'no response from the server';

  // Picking a type swaps the column picker, so the visible columns have to be
  // reseeded. As an effect keyed on reportType this also fired when a *saved*
  // report set the type, throwing away the columns that report had stored.
  const pickReportType = (next: ReportTypeId) => {
    setReportType(next);
    setSelectedColumns(REPORT_TYPES.find(r => r.id === next)!.columns.slice(0, 5));
  };

  const toggleColumn = (col: string) => {
    setSelectedColumns(prev => prev.includes(col) ? prev.filter(c => c !== col) : [...prev, col]);
  };

  const addFilter = () => setFilters(prev => [...prev, { column: currentType?.columns[0] || '', op: 'equals', value: '' }]);

  const updateFilter = (i: number, key: string, value: string) => {
    setFilters(prev => prev.map((f, j) => j === i ? { ...f, [key]: value } as ReportFilter : f));
  };

  const removeFilter = (i: number) => setFilters(prev => prev.filter((_, j) => j !== i));

  const runMutation = useMutation({
    mutationFn: async () => {
      const d = await fetchJsonOrThrow<{ data?: ReportRow[] }>('/api/tenant/reports/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          report_type: reportType,
          // The operator the user picked has to travel with the value. This used
          // to send `{ [column]: value }`, so "contains" and "in" were silently
          // downgraded on the way to the server.
          filters: toStoredFilters(filters),
          limit: 500,
        }),
      });
      return (d.data || []).map((row: ReportRow) => {
        const filtered: ReportRow = {};
        selectedColumns.forEach(col => { filtered[col] = row[col]; });
        return filtered;
      }) as ReportRow[];
    },
    onSuccess: (data) => {
      setResults(data);
      if (!data.length) toast('No data found', { icon: '📊' });
    },
    onError: (err: Error) => toast.error(err.message || 'Unknown error'),
  });
  const loading = runMutation.isPending;

  const runReport = () => {
    if (selectedColumns.length === 0) { toast.error('Select at least one column'); return; }
    runMutation.mutate();
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/reports/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: reportName,
          type: reportType,
          columns: selectedColumns,
          // Stored in the same shape that is sent to /run, so saving a report
          // and running it cannot drift apart.
          filters: toStoredFilters(filters),
        }),
      });
    },
    onSuccess: () => { toast.success('Report saved'); loadSaved(); },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });

  const saveReport = () => {
    if (!reportName.trim()) { toast.error('Enter a report name'); return; }
    saveMutation.mutate();
  };

  const loadReport = (r: SavedReport) => {
    setReportType(r.type);
    setSelectedColumns(r.columns || []);
    setFilters(fromStoredFilters(r.filters));
    setReportName(r.name);
    setShowSaved(false);
  };

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow('/api/tenant/reports/custom', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    },
    onSuccess: () => { toast.success('Deleted'); loadSaved(); },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });

  const deleteSaved = async (id: string) => {
    const report = savedReports.find(r => r.id === id);
    await confirmThen(`Delete saved report "${report?.name || 'this report'}"?`, async () => {
      deleteMutation.mutate(id);
    });
  };

  const downloadCSV = () => {
    if (!results.length) { toast.error('No data'); return; }
    const headers = selectedColumns;
    // #2340: the old inline quoter ignored '\r'/'\n' entirely, so a multi-line
    // lead message split one record into two rows; csvRow quotes all breaks.
    const rows = results.map((row) => csvRow(headers.map((h) => row[h])));
    const csv = [csvRow(headers), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${reportName || reportType}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click(); URL.revokeObjectURL(url);
    toast.success(`Exported ${results.length} rows`);
  };

  const pageCount = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = results.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  // #4691: the model fills this form; the deterministic runner still executes it.
  const askAi = async () => {
    const q = aiPrompt.trim();
    if (!q) return;
    setAiBusy(true);
    try {
      const res = await fetchJsonOrThrow<{ data: AiReportPlan }>('/api/tenant/reports/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q }),
      });
      const plan = res.data;
      if (plan.ai) {
        setReportType(plan.type);
        setSelectedColumns(plan.columns);
        setFilters(plan.filters);
        setReportName(plan.name);
        setAiNote(`AI plan applied: ${plan.type} · ${plan.columns.length} columns · ${plan.filters.length} filters`);
      } else {
        setAiNote('AI is unavailable right now — your current setup is unchanged.');
      }
    } catch (e) {
      setAiNote(e instanceof Error ? e.message : 'AI report failed');
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2"><FilePlus className="w-5 h-5" />Custom Report Builder</h1>
          <p className="text-sm text-muted-foreground">Select columns, add filters, and generate custom reports</p>
        </div>
        <button onClick={() => setShowSaved(!showSaved)}
          aria-expanded={showSaved}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border hover:bg-accent text-xs font-medium transition-colors">
          <Save className="w-3.5 h-3.5" />Saved Reports ({failed ? '—' : savedReports.length})
        </button>
      </div>

      {/* Natural-language report (#4691) */}
      <div className="admin-card p-3 flex flex-wrap items-center gap-2">
        <Sparkles className="w-4 h-4 text-violet-500 shrink-0" />
        <input
          value={aiPrompt}
          onChange={(e) => setAiPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void askAi(); } }}
          placeholder="Describe the report: won deals this quarter, contacts by country…"
          aria-label="Describe the report"
          className="flex-1 min-w-[220px] px-3 py-2 text-sm bg-background border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500/40"
        />
        <button onClick={() => { void askAi(); }} disabled={aiBusy || !aiPrompt.trim()}
          className="px-3 py-2 rounded-lg bg-violet-600 text-white text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5">
          {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {aiBusy ? 'Thinking…' : 'Build with AI'}
        </button>
        {aiNote && <span className="text-xs text-muted-foreground w-full">{aiNote}</span>}
      </div>

      {showSaved && (
        <div className="admin-card p-4 space-y-2">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Saved Reports</p>
          {stale && (
            <InlineErrorState
              message={`Could not refresh, so the list below is the last read: ${reason}`}
              onRetry={refetchSaved}
            />
          )}
          {failed ? (
            <InlineErrorState
              message={`Failed to load your saved reports: ${reason}`}
              onRetry={refetchSaved}
            />
          ) : savedReports.length === 0 ? (
            <p className="text-sm text-muted-foreground">No saved reports yet</p>
          ) : savedReports.map(r => (
            <div key={r.id} className="flex items-center justify-between py-2 border-t border-border">
              <button onClick={() => loadReport(r)} className="text-sm font-medium hover:text-violet-600 transition-colors text-left">
                {r.name} <span className="text-xs text-muted-foreground font-normal">({r.type})</span>
              </button>
              <button onClick={() => deleteSaved(r.id)} aria-label={`Delete saved report ${r.name}`} className="p-1 rounded hover:bg-red-50 dark:hover:bg-red-950/20 text-muted-foreground hover:text-red-600">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Left: Configuration */}
        <div className="space-y-4">
          {/* Report type */}
          <div className="admin-card p-4">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Report Type</p>
            <div className="space-y-1">
              {REPORT_TYPES.map(r => (
                <button key={r.id} onClick={() => pickReportType(r.id)}
                  className={cn('w-full px-3 py-2 rounded-lg text-xs text-left transition-colors',
                    reportType === r.id ? 'bg-violet-50 dark:bg-violet-950/30 text-violet-600 font-semibold' : 'hover:bg-accent')}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          {/* Columns */}
          <div className="admin-card p-4">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3 flex items-center gap-1.5">
              <Columns className="w-3.5 h-3.5" />Columns ({selectedColumns.length})
            </p>
            <div className="space-y-1 max-h-48 overflow-y-auto scrollbar-thin">
              {currentType.columns.map(col => (
                <label key={col} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent cursor-pointer text-xs">
                  <input type="checkbox" checked={selectedColumns.includes(col)} onChange={() => toggleColumn(col)}
                    className="rounded border-border text-violet-600 focus:ring-violet-500" />
                  <span className="capitalize">{col.replace(/_/g, ' ')}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Filters */}
          <div className="admin-card p-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5" />Filters
              </p>
              <button onClick={addFilter} className="flex items-center gap-1 text-violet-600 text-xs font-medium">
                <Plus className="w-3 h-3" />Add
              </button>
            </div>
            {filters.length === 0 ? (
              <p className="text-xs text-muted-foreground">No filters — all records included</p>
            ) : (
              <div className="space-y-2">
                {filters.map((f, i) => (
                  <div key={i} className="flex gap-1.5 items-start">
                    <select value={f.column} onChange={e => updateFilter(i, 'column', e.target.value)}
                      aria-label={`Filter column for filter ${i + 1}`}
                      className="flex-1 px-2 py-1.5 rounded-lg border border-border bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-violet-500">
                      {currentType.columns.map(c => <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>)}
                    </select>
                    <select value={f.op} onChange={e => updateFilter(i, 'op', e.target.value)}
                      aria-label={`Filter operator for filter ${i + 1}`}
                      className="w-24 px-2 py-1.5 rounded-lg border border-border bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-violet-500">
                      {REPORT_FILTER_OPS.map(op => <option key={op.id} value={op.id}>{op.label}</option>)}
                    </select>
                    <input value={f.value} onChange={e => updateFilter(i, 'value', e.target.value)}
                      aria-label={`Filter value for filter ${i + 1}`}
                      className="flex-1 px-2 py-1.5 rounded-lg border border-border bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-violet-500" placeholder="Value" />
                    <button type="button" onClick={() => removeFilter(i)} aria-label={`Remove filter ${i + 1}`} className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/20 text-muted-foreground hover:text-red-600 ml-1">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="space-y-2">
            <button onClick={runReport} disabled={loading} aria-label={loading ? 'Running report...' : 'Run report'}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors">
              <Play className={cn('w-4 h-4', loading && 'animate-spin')} />{loading ? 'Running...' : 'Run Report'}
            </button>
            <div className="flex gap-2">
              <input value={reportName} onChange={e => setReportName(e.target.value)}
                aria-label="Report name"
                className="flex-1 px-3 py-2 rounded-xl border border-border bg-transparent text-xs focus:outline-none focus:ring-2 focus:ring-violet-500" placeholder="Report name..." />
              <button onClick={saveReport} aria-label="Save report"
                className="px-4 py-2 rounded-xl border border-border hover:bg-accent text-xs font-medium transition-colors">
                <Save className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Right: Results */}
        <div className="lg:col-span-2">
          {results.length === 0 ? (
            <div className="admin-card flex flex-col items-center justify-center py-20">
              <FilePlus className="w-12 h-12 text-muted-foreground/30 mb-4" />
              <p className="font-semibold mb-1">Configure and run your report</p>
              <p className="text-sm text-muted-foreground">Select columns, add filters, then click Run</p>
            </div>
          ) : (
            <div className="admin-card overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                <p className="text-sm font-semibold">{results.length} records</p>
                <button onClick={downloadCSV} disabled={!results.length} aria-label="Export results as CSV"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border hover:bg-accent text-xs font-medium disabled:opacity-40 transition-colors">
                  <Download className="w-3.5 h-3.5" />Export CSV
                </button>
              </div>
              <div className="overflow-x-auto max-h-[600px] overflow-y-auto scrollbar-thin">
                <table className="w-full text-sm min-w-[640px]">
                  <thead className="sticky top-0 bg-muted/80 backdrop-blur-sm z-10">
                    <tr>
                      {selectedColumns.map(h => (
                        <th key={h} className="px-4 py-2.5 text-left text-xs font-semibold text-muted-foreground capitalize whitespace-nowrap">
                          {h.replace(/_/g, ' ')}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((row, i) => (
                      <tr key={i} className="border-t border-border hover:bg-accent/30 transition-colors">
                        {selectedColumns.map(col => (
                          <td key={col} className="px-4 py-2 text-xs text-muted-foreground max-w-[200px] truncate">
                            {row[col] === null || row[col] === undefined ? '—' :
                              typeof row[col] === 'number' && (row[col] as number) > 1000 ? `$${(row[col] as number).toLocaleString()}` :
                              isTimestampColumnValue(row[col]) ? formatDate(String(row[col])) :
                              String(row[col])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {pageCount > 1 && (
                  <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-border text-xs text-muted-foreground">
                    <span>{safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, results.length)} of {results.length}</span>
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => setPage(p => Math.max(0, p - 1))} disabled={safePage === 0} className="px-2 py-1 rounded border border-border hover:bg-accent disabled:opacity-50">Prev</button>
                      <span>Page {safePage + 1} / {pageCount}</span>
                      <button type="button" onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))} disabled={safePage >= pageCount - 1} className="px-2 py-1 rounded border border-border hover:bg-accent disabled:opacity-50">Next</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
