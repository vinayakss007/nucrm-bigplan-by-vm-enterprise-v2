/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
"use client"

import { useState, useCallback, useMemo } from 'react'
import { MoreHorizontal, Download, Trash2, RefreshCw, Database, Cloud, HardDrive, CheckCircle, Clock, AlertTriangle } from 'lucide-react'
import { confirmThen } from '@/components/ui/confirm-dialog'
import { cn, formatDate, formatRelativeTime } from '@/lib/utils'
import { DataTable, ColumnDef, createSortableHeader } from '@/components/ui/data-table'
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json'
import InlineErrorState from '@/components/shared/inline-error-state'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import toast from 'react-hot-toast';

const STATUS_COLORS: Record<string, string> = {
  completed: 'bg-emerald-500/15 text-emerald-400',
  running: 'bg-blue-500/15 text-blue-400',
  failed: 'bg-red-500/15 text-red-400',
  pending: 'bg-amber-500/15 text-amber-400',
}

const TYPE_COLORS: Record<string, string> = {
  full: 'bg-violet-500/15 text-violet-400',
  incremental: 'bg-blue-500/15 text-blue-400',
  manual: 'bg-amber-500/15 text-amber-400',
}

interface BackupRecord {
  id: string
  type: string
  status: string
  size_bytes: number
  file_path: string | null
  storage_type: string
  started_at: string
  completed_at: string | null
  error_message: string | null
  created_by: string | null
}

interface Props {
  initialBackups: BackupRecord[]
}

export default function BackupsDataTable({ initialBackups }: Props) {
  const [backups, setBackups] = useState(initialBackups)
  const [total, setTotal] = useState(initialBackups.length)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [globalFilter, setGlobalFilter] = useState('')
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [statusFilter, setStatusFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('')

  const loadData = useCallback(async (page = 0, filter = globalFilter, pageSize = pagination.pageSize) => {
    setLoading(true)
    const params = new URLSearchParams({
      limit: String(pageSize),
      offset: String(page * pageSize),
    })
    if (filter) params.set('q', filter)
    if (statusFilter) params.set('status', statusFilter)
    if (typeFilter) params.set('type', typeFilter)
    // #3408: a failed refresh used to set backups=[], total=0 and render
    // "No backups found" — the worst answer on a disaster-recovery page.
    const result = await fetchJsonSafe<{ data?: typeof backups; total?: number }>(
      '/api/superadmin/backups?' + params)
    if (result.status === 'ok') {
      setBackups(result.data.data ?? [])
      setTotal(result.data.total ?? 0)
      setLoadError(null)
    } else if (result.status === 'error') {
      setLoadError(result.message) // keep the last known backups on screen
    }
    setLoading(false)
  }, [pagination.pageSize, globalFilter, statusFilter, typeFilter])

  const handlePaginationChange = useCallback((page: number) => {
    setPagination(prev => ({ ...prev, pageIndex: page }))
    loadData(page)
  }, [loadData])

  const handlePageSizeChange = useCallback((size: number) => {
    setPagination(prev => ({ ...prev, pageSize: size, pageIndex: 0 }))
    // pageSize changes alter the request; reload page 0 with the new size
    // (setPagination is async and `loadData` would otherwise read the old size).
    loadData(0, globalFilter, size)
  }, [loadData, globalFilter])

  const handleGlobalFilterChange = useCallback((filter: string) => {
    setGlobalFilter(filter)
    loadData(0, filter)
  }, [loadData])

  const runBackup = async () => {
    try {
      await fetchJsonOrThrow('/api/superadmin/backups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'manual' }),
      })
      toast.success('Backup started')
      loadData(0)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start backup')
    }
  }

  const deleteBackup = useCallback(async (id: string) => {
    await confirmThen('Delete this backup record? The archive itself stays in storage until retention removes it.', async () => {
      try {
        await fetchJsonOrThrow(`/api/superadmin/backups/${id}`, { method: 'DELETE' })
        toast.success('Backup deleted')
        loadData(pagination.pageIndex)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to delete')
      }
    })
  }, [loadData, pagination.pageIndex])

  const downloadBackup = async (id: string, _filePath: string) => {
    // No success toast: the route refuses (409) a backup that was written to
    // the app volume instead of object storage, and this line used to claim
    // "Download started" before the request had even gone out.
    window.open(`/api/superadmin/backups/${id}/download`, '_blank')
  }

  const formatSize = (bytes: number) => {
    if (!bytes) return '—'
    const gb = bytes / (1024 * 1024 * 1024)
    if (gb >= 1) return `${gb.toFixed(2)} GB`
    const mb = bytes / (1024 * 1024)
    return `${mb.toFixed(0)} MB`
  }

  const columns: ColumnDef<BackupRecord>[] = useMemo(() => [
    {
      accessorKey: 'type',
      header: ({ column }) => createSortableHeader('Type', 'type').header({ column }),
      cell: ({ row }) => {
        const type = row.original.type
        const cfg = TYPE_COLORS[type] || TYPE_COLORS["manual"]
        return (
          <Badge className={cn('text-xs font-semibold capitalize', cfg)}>
            {type}
          </Badge>
        )
      },
    },
    {
      accessorKey: 'status',
      header: ({ column }) => createSortableHeader('Status', 'status').header({ column }),
      cell: ({ row }) => {
        const status = row.original.status
        const cfg = STATUS_COLORS[status] || STATUS_COLORS["pending"]
        return (
          <Badge className={cn('text-xs font-semibold capitalize', cfg)}>
            {status === 'running' && <Clock className="w-3 h-3 mr-1 animate-pulse" />}
            {status === 'completed' && <CheckCircle className="w-3 h-3 mr-1" />}
            {status === 'failed' && <AlertTriangle className="w-3 h-3 mr-1" />}
            {status}
          </Badge>
        )
      },
    },
    {
      accessorKey: 'size_bytes',
      header: ({ column }) => createSortableHeader('Size', 'size_bytes').header({ column }),
      cell: ({ row }) => (
        <div className="font-mono text-sm">{formatSize(row.original.size_bytes)}</div>
      ),
    },
    {
      accessorKey: 'storage_type',
      header: 'Storage',
      cell: ({ row }) => {
        const type = row.original.storage_type
        return (
          <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
            {type === 's3' && <Cloud className="w-3 h-3" />}
            {type === 'local' && <HardDrive className="w-3 h-3" />}
            {type}
          </div>
        )
      },
    },
    {
      accessorKey: 'started_at',
      header: ({ column }) => createSortableHeader('Started', 'started_at').header({ column }),
      cell: ({ row }) => (
        <div className="text-xs text-muted-foreground">
          {formatDate(row.original.started_at)}
        </div>
      ),
    },
    {
      accessorKey: 'completed_at',
      header: 'Completed',
      cell: ({ row }) => (
        <div className="text-xs text-muted-foreground">
          {row.original.completed_at ? formatRelativeTime(row.original.completed_at) : '—'}
        </div>
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const backup = row.original
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {backup.file_path && backup.status === 'completed' && (
                <DropdownMenuItem onClick={() => downloadBackup(backup.id, backup.file_path!)}>
                  <Download className="mr-2 h-4 w-4" />
                  Download
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-red-600 dark:text-red-400"
                onClick={() => deleteBackup(backup.id)}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )
      },
    },
  ], [deleteBackup])

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-white flex items-center gap-2">
            <Database className="w-5 h-5 text-violet-400" />
            Database Backups
          </h1>
          <p className="text-xs text-white/40">{total.toLocaleString()} backups</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 rounded-lg border border-white/10 bg-white/5 px-3 text-sm text-white focus:outline-none focus:border-violet-500"
          >
            <option value="">All Status</option>
            <option value="completed">Completed</option>
            <option value="running">Running</option>
            <option value="failed">Failed</option>
            <option value="pending">Pending</option>
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="h-9 rounded-lg border border-white/10 bg-white/5 px-3 text-sm text-white focus:outline-none focus:border-violet-500"
          >
            <option value="">All Types</option>
            <option value="full">Full</option>
            <option value="incremental">Incremental</option>
            <option value="manual">Manual</option>
          </select>
          <Button onClick={runBackup}>
            <RefreshCw className="w-4 h-4 mr-2" />
            Run Backup
          </Button>
        </div>
      </div>

      {/* DataTable */}
      {loadError && (
        <div className="p-3">
          <InlineErrorState
            message={`Could not load backups — an empty list here would be a lie. (${loadError})`}
            onRetry={() => void loadData(pagination.pageIndex)}
          />
        </div>
      )}

      <div className="table-responsive rounded-xl border border-white/5">
        <DataTable
          columns={columns}
          data={backups}
          total={total}
          loading={loading}
          pageSize={pagination.pageSize}
          onPageSizeChange={handlePageSizeChange}
          globalFilter={globalFilter}
          onGlobalFilterChange={handleGlobalFilterChange}
          searchPlaceholder="Search backups..."
          manualPagination
          pageIndex={pagination.pageIndex}
          onPaginationChange={handlePaginationChange}
          emptyState={{
            icon: <Database className="w-6 h-6 text-white/30" />,
            title: loadError ? "Backup list unavailable" : "No backups found",
            description: loadError ? "The backup catalog could not be read." : "Run your first backup to get started",
            action: loadError ? undefined : {
              label: "Run Backup",
              onClick: runBackup,
              icon: <RefreshCw className="w-4 h-4 mr-2" />,
            },
          }}
        />
      </div>
    </div>
  )
}
