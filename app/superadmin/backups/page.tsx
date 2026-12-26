/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useHydratedNow } from '@/hooks/use-hydrated-now';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { clientLogError } from '@/lib/client-logger';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Clock,
  Calendar,
  Shield,
  Trash2,
  RefreshCw,
  Play,
  CheckCircle,
  AlertTriangle,
  Search,
  RotateCcw,
  BarChart3,
  Settings,
  Loader2,
  Plus,
  Eye,
} from 'lucide-react';

// ── Types ────────────────────────────────────────────────────────────────────

interface BackupSchedule {
  id: string;
  // API returns camelCase (drizzle select aliases); keep snake_case optional for safety.
  tenantId?: string | null;
  tenant_id?: string | null;
  scheduleType?: 'daily' | 'weekly' | 'monthly';
  schedule_type?: 'daily' | 'weekly' | 'monthly';
  backupType?: 'full' | 'critical_only';
  backup_type?: 'full' | 'critical_only';
  retentionDays?: number;
  retention_days?: number;
  enabled: boolean;
  lastRunAt?: string | null;
  last_run_at?: string | null;
  nextRunAt?: string | null;
  next_run_at?: string | null;
}

interface BackupRecord {
  id: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  // The list API answers camelCase (initiatedAuto from the backup row) and
  // has no table/record counts: those live in metadata when a run records them.
  initiatedAuto: boolean;
  sizeBytes: number | null;
  createdAt: string;
  expiresAt: string | null;
  metadata: Record<string, unknown> | null;
}

interface CriticalBackup {
  id: string;
  tenantId?: string;
  tenant_id?: string;
  tableName?: string;
  table_name?: string;
  recordId?: string;
  record_id?: string;
  backupData?: Record<string, unknown>;
  backup_data?: Record<string, unknown>;
  operation: 'insert' | 'update' | 'delete';
  backedUpAt?: string;
  backed_up_at?: string;
  retainedUntil?: string;
  retained_until?: string;
  deletedBy?: string;
  deleted_by?: string;
  canRestore?: boolean;
  can_restore?: boolean;
}

interface CriticalStats {
  totalBackups?: number;
  total_backups?: number;
  restorable: number;
  deletedRecords?: number;
  deleted_records?: number;
  updatedRecords?: number;
  updated_records?: number;
  byTable?: { tableName?: string; table_name?: string; count: number }[];
  by_table?: { tableName?: string; table_name?: string; count: number }[];
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function SuperAdminBackups() {
  const now = useHydratedNow();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'schedules' | 'history' | 'deleted'>('schedules');
  const [_showScheduleModal, setShowScheduleModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [selectedBackup, setSelectedBackup] = useState<CriticalBackup | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [backupError, setBackupError] = useState<string | null>(null);

  // #1328: parallel on-mount reads via TanStack Query (were raw fetch +
  // useEffect). Refresh buttons and mutations invalidate these keys.
  const SCHEDULES_QUERY = ['superadmin', 'backups', 'schedules'] as const;
  const BACKUPS_QUERY = ['superadmin', 'backups', 'recent'] as const;
  const CRITICAL_QUERY = ['superadmin', 'backups', 'critical'] as const;

  const schedulesQuery = useApiQuery<{ data?: BackupSchedule[]; schedules?: BackupSchedule[] }>(
    SCHEDULES_QUERY, '/api/superadmin/backups',
  );
  const backupsQuery = useApiQuery<{ data?: BackupRecord[]; backups?: BackupRecord[] }>(
    BACKUPS_QUERY, '/api/superadmin/backups?list=recent',
  );
  const criticalQuery = useApiQuery<{ deleted?: CriticalBackup[]; stats?: CriticalStats }>(
    CRITICAL_QUERY, '/api/superadmin/backups?critical=true',
  );

  // #1300: prefer the standardized { data } envelope, fall back to legacy key.
  const schedules: BackupSchedule[] = schedulesQuery.data?.data ?? schedulesQuery.data?.schedules ?? [];
  const backups: BackupRecord[] = backupsQuery.data?.data ?? backupsQuery.data?.backups ?? [];
  const deletedData: CriticalBackup[] = criticalQuery.data?.deleted ?? [];
  const criticalStats: CriticalStats | null = criticalQuery.data?.stats ?? null;

  const loadBackups = () => queryClient.invalidateQueries({ queryKey: BACKUPS_QUERY });
  const loadCriticalData = () => queryClient.invalidateQueries({ queryKey: CRITICAL_QUERY });

  const manualBackupMutation = useMutation({
    mutationFn: async () => {
      // #1090: do not console.log the backup result — it leaks backup metadata
      // into the browser console in production. Surface a status instead. The
      // canonical client throws with the server's message, so a deployment-level
      // refusal (no BYPASSRLS dump role, off-site storage rejected) stays actionable.
      await fetchJsonOrThrow('/api/superadmin/backups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup_type: 'full' }),
      });
    },
    onSuccess: () => { setBackupError(null); loadBackups(); },
    onError: (e: Error) => { setBackupError(e.message || 'Manual backup failed. Check your connection and try again.'); },
  });
  const runningBackup = manualBackupMutation.isPending;
  const runManualBackup = () => manualBackupMutation.mutate();

  const toggleScheduleMutation = useMutation({
    mutationFn: async ({ scheduleId, enabled }: { scheduleId: string; enabled: boolean }) => {
      await fetchJsonOrThrow('/api/superadmin/backups', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduleId, enabled }),
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SCHEDULES_QUERY }),
    onError: (err) => clientLogError('backups:toggle-schedule', err),
  });
  const toggleSchedule = (scheduleId: string, enabled: boolean) => {
    toggleScheduleMutation.mutate({ scheduleId, enabled });
  };

  const restoreMutation = useMutation({
    mutationFn: async (backupId: string) => {
      const data = await fetchJsonOrThrow<{ success?: boolean }>('/api/superadmin/backups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore', backupId }),
      });
      if (!data.success) throw new Error('Restore failed');
      return data;
    },
    onSuccess: () => {
      setShowRestoreModal(false);
      setSelectedBackup(null);
      loadCriticalData();
    },
    onError: (err) => clientLogError('backups:restore', err),
  });
  const restoreDeletedData = (backupId: string) => restoreMutation.mutate(backupId);

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  };

  const timeAgo = (dateStr: string | null | undefined) => {
    if (!dateStr || now === null) return '—';
    const diff = now - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(dateStr).toLocaleDateString();
  };

  const daysUntilExpiry = (dateStr: string | null | undefined) => {
    if (!dateStr || now === null) return 999;
    const diff = new Date(dateStr).getTime() - now;
    return Math.ceil(diff / 86400000);
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Shield className="w-7 h-7 text-green-400" />
            Backup & Data Protection
          </h1>
          <p className="text-gray-400 mt-1">Automated backups, 90-day retention, deleted data recovery</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={runManualBackup}
            disabled={runningBackup}
            className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-green-800 disabled:opacity-50 rounded-lg text-white font-medium flex items-center gap-2"
          >
            {runningBackup ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            Run Backup Now
          </button>
          {backupError && (
            <span className="text-sm text-red-400" role="alert">{backupError}</span>
          )}
        </div>
      </div>

      {/* Critical Data Stats */}
      {criticalStats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard icon={<Shield className="w-5 h-5" />} label="Total Backups" value={criticalStats.totalBackups ?? criticalStats.total_backups ?? 0} color="blue" />
          <StatCard icon={<CheckCircle className="w-5 h-5" />} label="Restorable" value={criticalStats.restorable} color="green" />
          <StatCard icon={<Trash2 className="w-5 h-5" />} label="Deleted Records" value={criticalStats.deletedRecords ?? criticalStats.deleted_records ?? 0} color="amber" />
          <StatCard icon={<RefreshCw className="w-5 h-5" />} label="Updated Records" value={criticalStats.updatedRecords ?? criticalStats.updated_records ?? 0} color="purple" />
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-900 p-1 rounded-lg w-fit max-w-full overflow-x-auto">
        {[
          { id: 'schedules' as const, label: 'Schedules', icon: <Calendar className="w-4 h-4" /> },
          { id: 'history' as const, label: 'Backup History', icon: <Clock className="w-4 h-4" /> },
          { id: 'deleted' as const, label: 'Deleted Data', icon: <Trash2 className="w-4 h-4" /> },
        ].map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2 rounded-md text-sm font-medium flex items-center gap-2 transition-colors shrink-0 whitespace-nowrap ${
              activeTab === tab.id
                ? 'bg-blue-600 text-white'
                : 'text-gray-400 hover:text-white hover:bg-gray-800'
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── Schedules Tab ─────────────────────────────────────────────────── */}
      {activeTab === 'schedules' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
              <Settings className="w-5 h-5" />
              Backup Schedules
            </h2>
            <button
              onClick={() => setShowScheduleModal(true)}
              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 rounded-lg text-sm text-white flex items-center gap-1"
            >
              <Plus className="w-4 h-4" />
              Add Schedule
            </button>
          </div>

          {schedules.length === 0 ? (
            schedulesQuery.error ? (
              // #2829: this is the panel that answers "are we backing anything
              // up?". A refused read may not answer it with an empty schedule.
              <InlineErrorState message="Could not load the backup schedules — an empty list here is a failed request, not an unconfigured backup." onRetry={() => void schedulesQuery.refetch()} />
            ) : (
            <div className="text-center py-12 bg-gray-900 rounded-xl border border-gray-800">
              <Calendar className="w-12 h-12 text-gray-600 mx-auto mb-3" />
              <p className="text-gray-400">No backup schedules configured</p>
              <p className="text-gray-500 text-sm mt-1">Default monthly backup will run automatically</p>
            </div>
            )
          ) : (
            <div className="space-y-3">
              {schedules.map(schedule => {
                const tenantId = schedule.tenantId ?? schedule.tenant_id;
                const scheduleType = schedule.scheduleType ?? schedule.schedule_type ?? 'daily';
                const backupType = schedule.backupType ?? schedule.backup_type ?? 'full';
                const retentionDays = schedule.retentionDays ?? schedule.retention_days ?? 0;
                const nextRunAt = schedule.nextRunAt ?? schedule.next_run_at;
                const lastRunAt = schedule.lastRunAt ?? schedule.last_run_at;
                return (
                <div key={schedule.id} className="bg-gray-900 border border-gray-800 rounded-xl p-4 flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className={`p-2 rounded-lg ${schedule.enabled ? 'bg-green-900/50' : 'bg-gray-800'}`}>
                      <Calendar className={`w-5 h-5 ${schedule.enabled ? 'text-green-400' : 'text-gray-500'}`} />
                    </div>
                    <div>
                      <p className="text-white font-medium">
                        {tenantId ? 'Per-Tenant Backup' : 'Global Backup (All Tenants)'}
                      </p>
                      <div className="flex items-center gap-3 mt-1 text-sm text-gray-400">
                        <span className="capitalize">{scheduleType}</span>
                        <span>•</span>
                        <span className="capitalize">{backupType.replace('_', ' ')}</span>
                        <span>•</span>
                        <span>{retentionDays}-day retention</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="text-right text-sm text-gray-400">
                      {nextRunAt && (
                        <p>Next: {timeAgo(nextRunAt)}</p>
                      )}
                      {lastRunAt && (
                        <p>Last: {timeAgo(lastRunAt)}</p>
                      )}
                    </div>
                    <button
                      onClick={() => toggleSchedule(schedule.id, !schedule.enabled)}
                      className={`px-3 py-1.5 rounded-lg text-sm font-medium ${
                        schedule.enabled
                          ? 'bg-green-900/50 text-green-300 hover:bg-green-900/70'
                          : 'bg-gray-800 text-gray-400 hover:bg-gray-700'
                      }`}
                    >
                      {schedule.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          )}

          {/* Retention Info */}
          <div className="bg-amber-900/20 border border-amber-800/50 rounded-xl p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-amber-300 font-medium">90-Day Data Retention Policy</h3>
              <p className="text-amber-400/80 text-sm mt-1">
                All deleted critical data is automatically backed up and retained for <strong>90 days minimum</strong>.
                Even if a user or admin deletes data, it can be fully restored within this window.
                Backups are automatically purged after the retention period expires.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── Backup History Tab ────────────────────────────────────────────── */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
              <Clock className="w-5 h-5" />
              Recent Backups
            </h2>
            <button onClick={() => loadBackups()} aria-label="Refresh backups" className="p-2 hover:bg-gray-800 rounded-lg">
              <RefreshCw className="w-4 h-4 text-gray-400" />
            </button>
          </div>

          {backups.length === 0 ? (
            backupsQuery.error ? (
              <InlineErrorState message="Could not list the recent backups — the runs below are not absent, the request failed." onRetry={() => void backupsQuery.refetch()} />
            ) : (
            <div className="text-center py-12 bg-gray-900 rounded-xl border border-gray-800">
              <Clock className="w-12 h-12 text-gray-600 mx-auto mb-3" />
              <p className="text-gray-400">No backups yet</p>
              <p className="text-gray-500 text-sm mt-1">Run a manual backup or wait for the scheduled run</p>
            </div>
            )
          ) : (
            <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Type</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Tables</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Records</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Size</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Created</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Expires</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800/50">
                  {backups.map(backup => (
                    <tr key={backup.id} className="hover:bg-gray-800/30">
                      <td className="px-4 py-3">
                        <BackupStatusBadge status={backup.status} />
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-300">
                        {backup.initiatedAuto ? (
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" /> Auto
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <Play className="w-3 h-3" /> Manual
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-300">{(backup.metadata?.['table_count'] as number | undefined) ?? '—'}</td>
                      <td className="px-4 py-3 text-sm text-gray-300">{(backup.metadata?.['record_count'] as number | undefined)?.toLocaleString() ?? '—'}</td>
                      <td className="px-4 py-3 text-sm text-gray-300">{formatSize(backup.sizeBytes || 0)}</td>
                      <td className="px-4 py-3 text-xs text-gray-500">{timeAgo(backup.createdAt)}</td>
                      <td className="px-4 py-3 text-xs">
                        {backup.expiresAt ? (
                          <span className={daysUntilExpiry(backup.expiresAt) < 7 ? 'text-red-400' : 'text-gray-500'}>
                            {daysUntilExpiry(backup.expiresAt)}d left
                          </span>
                        ) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── Deleted Data Tab ──────────────────────────────────────────────── */}
      {activeTab === 'deleted' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
              <Trash2 className="w-5 h-5" />
              Deleted Data Recovery
            </h2>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
                <input aria-label="Search deleted records"
                  type="text"
                  placeholder="Search deleted records…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10 pr-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white text-sm placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <button onClick={() => loadCriticalData()} aria-label="Refresh deleted data" className="p-2 hover:bg-gray-800 rounded-lg">
                <RefreshCw className="w-4 h-4 text-gray-400" />
              </button>
            </div>
          </div>

          {/* By Table Breakdown */}
          {(() => {
            const byTable = criticalStats?.byTable ?? criticalStats?.by_table ?? [];
            if (byTable.length === 0) return null;
            return (
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
              <h3 className="text-sm font-medium text-gray-400 mb-3 flex items-center gap-2">
                <BarChart3 className="w-4 h-4" />
                Deleted Records by Table
              </h3>
              <div className="flex flex-wrap gap-2">
                {byTable.map((item) => {
                  const tableName = item.tableName ?? item.table_name ?? 'unknown';
                  return (
                  <span key={tableName} className="px-3 py-1.5 bg-gray-800 rounded-lg text-sm text-gray-300 flex items-center gap-2">
                    {tableName}
                    <span className="text-white font-medium">{item.count}</span>
                  </span>
                  );
                })}
              </div>
            </div>
            );
          })()}

          {/* Deleted Records List */}
          {deletedData.length === 0 ? (
            criticalQuery.error ? (
              <InlineErrorState message="Could not read the deleted-data report — nothing here is evidence that critical data is intact." onRetry={() => void criticalQuery.refetch()} />
            ) : (
            <div className="text-center py-12 bg-gray-900 rounded-xl border border-gray-800">
              <CheckCircle className="w-12 h-12 text-green-600 mx-auto mb-3" />
              <p className="text-gray-400">No deleted data in backup</p>
              <p className="text-gray-500 text-sm mt-1">All critical data is intact</p>
            </div>
            )
          ) : (
            <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead>
                  <tr className="border-b border-gray-800">
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Table</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Record ID</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Operation</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Deleted</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Retained Until</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800/50">
                  {deletedData
                    .filter((d) => {
                      const tableName = d.tableName ?? d.table_name ?? '';
                      const recordId = d.recordId ?? d.record_id ?? '';
                      return !searchQuery ||
                        tableName.toLowerCase().includes(searchQuery.toLowerCase()) ||
                        recordId.toLowerCase().includes(searchQuery.toLowerCase());
                    })
                    .map(backup => {
                      const tableName = backup.tableName ?? backup.table_name ?? '';
                      const recordId = backup.recordId ?? backup.record_id ?? '';
                      const backedUpAt = backup.backedUpAt ?? backup.backed_up_at;
                      const retainedUntil = backup.retainedUntil ?? backup.retained_until;
                      const canRestore = backup.canRestore ?? backup.can_restore ?? false;
                      return (
                      <tr key={backup.id} className="hover:bg-gray-800/30">
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 bg-blue-900/50 text-blue-300 rounded text-xs font-mono">
                            {tableName}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-400 font-mono">{recordId.slice(0, 8)}…</td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded text-xs ${
                            backup.operation === 'delete' ? 'bg-red-900/50 text-red-300' :
                            backup.operation === 'update' ? 'bg-amber-900/50 text-amber-300' :
                            'bg-green-900/50 text-green-300'
                          }`}>
                            {backup.operation}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-500">{timeAgo(backedUpAt)}</td>
                        <td className="px-4 py-3 text-xs">
                          {daysUntilExpiry(retainedUntil) > 0 ? (
                            <span className={daysUntilExpiry(retainedUntil) < 7 ? 'text-red-400' : 'text-gray-500'}>
                              {daysUntilExpiry(retainedUntil)} days
                            </span>
                          ) : (
                            <span className="text-red-400">Expired</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => { setSelectedBackup(backup); setShowRestoreModal(true); }}
                              disabled={!canRestore}
                              className="p-1.5 hover:bg-gray-700 rounded disabled:opacity-30 disabled:cursor-not-allowed"
                              title="Preview & Restore"
                            >
                              <RotateCcw className="w-4 h-4 text-green-400" />
                            </button>
                            <button
                              onClick={() => { setSelectedBackup(backup); }}
                              className="p-1.5 hover:bg-gray-700 rounded"
                              title="View Data"
                            >
                              <Eye className="w-4 h-4 text-blue-400" />
                            </button>
                          </div>
                        </td>
                      </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── Restore Modal ─────────────────────────────────────────────────── */}
      {showRestoreModal && selectedBackup && (
        <Dialog open={showRestoreModal && !!selectedBackup} onOpenChange={(open) => { if (!open) { setShowRestoreModal(false); setSelectedBackup(null); } }}>
          <DialogContent className="bg-gray-900 border-gray-700 max-w-2xl max-h-[80vh] overflow-y-auto p-6 gap-0">
            <DialogHeader>
              <DialogTitle className="text-lg font-semibold text-white flex items-center gap-2">
                <RotateCcw className="w-5 h-5 text-green-400" />
                Restore Deleted Record
              </DialogTitle>
            </DialogHeader>

            {/* Record Info */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(() => {
                const tableName = selectedBackup.tableName ?? selectedBackup.table_name ?? '';
                const recordId = selectedBackup.recordId ?? selectedBackup.record_id ?? '';
                const backedUpAt = selectedBackup.backedUpAt ?? selectedBackup.backed_up_at ?? '';
                const retainedUntil = selectedBackup.retainedUntil ?? selectedBackup.retained_until ?? '';
                return (<>
              <InfoField label="Table" value={tableName} />
              <InfoField label="Record ID" value={recordId} />
              <InfoField label="Deleted At" value={backedUpAt ? new Date(backedUpAt).toLocaleString() : '—'} />
              <InfoField label="Retained Until" value={retainedUntil ? new Date(retainedUntil).toLocaleString() : '—'} />
              <InfoField label="Operation" value={selectedBackup.operation} />
              <InfoField label="Days Remaining" value={String(daysUntilExpiry(retainedUntil))} />
                </>);
              })()}
            </div>

            {/* Data Preview */}
            <div>
              <label className="text-xs text-gray-500 uppercase mb-2 block">Saved Data Snapshot</label>
              <pre className="bg-gray-800 border border-gray-700 rounded-lg p-4 text-xs text-gray-300 overflow-auto max-h-60">
                {JSON.stringify(selectedBackup.backupData ?? selectedBackup.backup_data ?? {}, null, 2)}
              </pre>
            </div>

            <div className="bg-amber-900/20 border border-amber-800/50 rounded-lg p-3 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
              <p className="text-amber-300 text-sm">
                This will re-insert the record into the <strong>{selectedBackup.tableName ?? selectedBackup.table_name ?? ''}</strong> table.
                If a record with this ID already exists, it will be skipped.
              </p>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => { setShowRestoreModal(false); setSelectedBackup(null); }}
                className="flex-1 px-4 py-2.5 bg-gray-800 hover:bg-gray-700 rounded-lg text-white"
              >
                Cancel
              </button>
              <button
                onClick={() => restoreDeletedData(selectedBackup.id)}
                className="flex-1 px-4 py-2.5 bg-green-600 hover:bg-green-700 rounded-lg text-white font-medium flex items-center justify-center gap-2"
              >
                <RotateCcw className="w-4 h-4" />
                Restore This Record
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ── Sub-components ───────────────────────────────────────────────────────────

function StatCard({ icon, label, value, color }: { icon: React.ReactNode; label: string; value: number | string; color: string }) {
  const colorMap: Record<string, string> = {
    blue: 'from-blue-500/20 to-blue-600/5 border-blue-800',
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
    </div>
  );
}

function BackupStatusBadge({ status }: { status: string }) {
  const config: Record<string, { bg: string; text: string; label: string }> = {
    completed: { bg: 'bg-green-900/50', text: 'text-green-300', label: 'Completed' },
    running: { bg: 'bg-blue-900/50', text: 'text-blue-300', label: 'Running' },
    failed: { bg: 'bg-red-900/50', text: 'text-red-300', label: 'Failed' },
    pending: { bg: 'bg-gray-800', text: 'text-gray-400', label: 'Pending' },
  };
  const c = config[status] || { bg: 'bg-gray-800', text: 'text-gray-400', label: 'Pending' };
  return (
    <span className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 ${c.bg} ${c.text}`}>
      {status === 'running' && <Loader2 className="w-3 h-3 animate-spin" />}
      {status === 'completed' && <CheckCircle className="w-3 h-3" />}
      {status === 'failed' && <AlertTriangle className="w-3 h-3" />}
      {c.label}
    </span>
  );
}

function InfoField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <label className="text-xs text-gray-500 uppercase">{label}</label>
      <p className="text-sm text-white bg-gray-800 px-3 py-1.5 rounded mt-1 font-mono">{value}</p>
    </div>
  );
}
