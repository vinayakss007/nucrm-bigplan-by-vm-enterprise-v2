/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GitBranch, ExternalLink, Loader2, Send, Settings2, Check } from 'lucide-react';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { useApiQuery } from '@/lib/query/client';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';

export interface GitHubErrorStatus {
  configured: boolean;
  tokenConfigured: boolean;
  repo: string;
  repoValid: boolean;
  minLevel: 'warning' | 'error' | 'fatal';
  autoReport: boolean;
}

interface ReportResponse {
  ok?: boolean;
  outcome?: 'created' | 'deduped-existing' | 'deduped-in-flight' | 'manual-fallback';
  url?: string;
  fallbackUrl?: string | null;
  configured?: boolean;
}

interface BatchResponse {
  ok?: boolean;
  outcome?: string;
  created?: number;
  existing?: number;
  failed?: number;
}

export function GitHubReportingBar({
  failed,
  hasUnreported,
  levelFilter,
  onRefresh,
}: {
  failed: boolean;
  hasUnreported: boolean;
  levelFilter?: string;
  onRefresh: () => void;
}) {
  const queryClient = useQueryClient();
  const githubQueryKey = ['superadmin', 'errors', 'github'] as const;
  const { data: github } = useApiQuery<GitHubErrorStatus>(
    githubQueryKey,
    '/api/superadmin/errors/github',
    { retry: false },
  );
  const [configOpen, setConfigOpen] = useState(false);
  const [repo, setRepo] = useState(github?.repo ?? '');
  const [minLevel, setMinLevel] = useState<'warning' | 'error' | 'fatal'>(github?.minLevel ?? 'error');
  const [autoReport, setAutoReport] = useState(github?.autoReport ?? true);
  const [saving, setSaving] = useState(false);
  const [batching, setBatching] = useState(false);

  useEffect(() => {
    if (!github) return;
    setRepo(github.repo);
    setMinLevel(github.minLevel);
    setAutoReport(github.autoReport);
  }, [github]);

  const saveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/superadmin/errors/github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'configure', repo: repo.trim(), minLevel, autoReport }),
      });
      toast.success('GitHub reporting settings updated');
      setConfigOpen(false);
      queryClient.invalidateQueries({ queryKey: githubQueryKey });
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save GitHub settings');
    } finally {
      setSaving(false);
    }
  };

  const reportBatch = async () => {
    setBatching(true);
    try {
      const res = await fetchJsonOrThrow<BatchResponse>('/api/superadmin/errors/github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'report_batch',
          ...(levelFilter ? { level: levelFilter } : {}),
          limit: 10,
        }),
      });
      if (res.outcome === 'manual-fallback') {
        toast.error('GITHUB_ISSUES_TOKEN is not set on server — use individual "Report to GitHub" links');
      } else {
        toast.success(`GitHub sync: ${res.created ?? 0} created, ${res.existing ?? 0} already linked`);
        onRefresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Batch GitHub report failed');
    } finally {
      setBatching(false);
    }
  };

  if (!github && failed) return null;

  return (
    <div className="rounded-xl border border-border bg-card/60 px-4 py-3 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2.5 flex-wrap">
          <GitBranch className="w-4 h-4 text-violet-400 shrink-0" />
          <span className="text-xs font-semibold text-foreground">GitHub Issue Reporting</span>
          {github ? (
            <span
              className={cn(
                'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border',
                github.configured
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                  : 'bg-amber-500/10 text-amber-400 border-amber-500/20',
              )}
            >
              <span className={cn('w-1.5 h-1.5 rounded-full', github.configured ? 'bg-emerald-400' : 'bg-amber-400')} />
              {github.configured ? `API Connected (${github.repo})` : `Manual Link Mode (${github.repo || 'no repo'})`}
            </span>
          ) : (
            <span className="text-[11px] text-muted-foreground">Checking status...</span>
          )}
          {github && (
            <span className="text-[11px] text-muted-foreground">
              Auto-file: <strong className="text-foreground/80">{github.autoReport ? `${github.minLevel}+` : 'OFF'}</strong>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {github?.configured && hasUnreported && !failed && (
            <button
              type="button"
              onClick={reportBatch}
              disabled={batching}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-violet-600/20 border border-violet-500/30 text-violet-300 text-xs font-medium hover:bg-violet-600/30 transition-colors disabled:opacity-50"
            >
              {batching ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
              {batching ? 'Reporting...' : 'Report Unreported'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfigOpen((v) => !v)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <Settings2 className="w-3 h-3" />
            Configure
          </button>
        </div>
      </div>

      {configOpen && (
        <form onSubmit={saveConfig} className="pt-2 border-t border-border/60 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div className="sm:col-span-2">
            <label htmlFor="error-github-p-target-repository-owner-repo" className="block text-[10px] font-medium text-muted-foreground mb-1">Target Repository (owner/repo)</label>
            <input id="error-github-p-target-repository-owner-repo"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="owner/repo"
              className="w-full px-3 py-1.5 rounded-lg border border-border bg-muted/30 text-xs text-foreground focus:outline-none focus:border-violet-500"
            />
          </div>
          <div>
            <label htmlFor="error-github-p-auto-file-min-level" className="block text-[10px] font-medium text-muted-foreground mb-1">Auto-File Min Level</label>
            <select id="error-github-p-auto-file-min-level"
              value={minLevel}
              onChange={(e) => setMinLevel(e.target.value as 'warning' | 'error' | 'fatal')}
              className="w-full px-3 py-1.5 rounded-lg border border-border bg-muted/30 text-xs text-foreground focus:outline-none focus:border-violet-500"
            >
              <option value="warning">Warning &amp; above</option>
              <option value="error">Error &amp; Fatal</option>
              <option value="fatal">Fatal only</option>
            </select>
          </div>
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={autoReport}
                onChange={(e) => setAutoReport(e.target.checked)}
                className="rounded border-border"
              />
              Auto-file
            </label>
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function ErrorGitHubButton({
  errorId,
  githubIssueUrl,
  onReported,
}: {
  errorId: string;
  githubIssueUrl?: string | null;
  onReported: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);

  if (githubIssueUrl) {
    return (
      <a
        href={githubIssueUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-violet-500/30 bg-violet-500/10 text-[10px] font-medium text-violet-300 hover:bg-violet-500/20 transition-colors"
        title="View linked GitHub Issue"
      >
        <GitBranch className="w-3 h-3" />
        GitHub
        <ExternalLink className="w-2.5 h-2.5" />
      </a>
    );
  }

  const report = async (ev: React.MouseEvent) => {
    ev.stopPropagation();
    setSubmitting(true);
    try {
      const res = await fetchJsonOrThrow<ReportResponse>('/api/superadmin/errors/github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'report', id: errorId }),
      });

      if (res.outcome === 'manual-fallback') {
        if (res.fallbackUrl) {
          window.open(res.fallbackUrl, '_blank', 'noopener,noreferrer');
          toast.success('Opened pre-filled GitHub issue form');
        } else {
          toast.error('Configure a valid owner/repo in GitHub settings first');
        }
        return;
      }

      toast.success(
        res.outcome === 'deduped-existing' || res.outcome === 'deduped-in-flight'
          ? 'Linked existing GitHub issue'
          : 'Reported to GitHub Issues',
      );
      onReported();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to report to GitHub');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={report}
      disabled={submitting}
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-violet-500/25 text-[10px] font-medium text-violet-300 hover:bg-violet-500/10 transition-colors disabled:opacity-40"
      title="Create or link a GitHub Issue for this error"
    >
      {submitting ? <Loader2 className="w-3 h-3 animate-spin" /> : <GitBranch className="w-3 h-3" />}
      {submitting ? 'Filing...' : 'Report to GitHub'}
    </button>
  );
}
