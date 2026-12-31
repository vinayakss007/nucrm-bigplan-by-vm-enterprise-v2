/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
"use client"

import { useState, useCallback, useMemo, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useOpenCreateParam } from '@/hooks/use-open-create-param'
import { taskPrefillFromSearch } from '@/components/tenant/next-step-prompts'; import { useCompanyFilter, CompanyFilterChip } from '@/components/tenant/company-filter'
import { useEntityBulkOptions } from '@/hooks/use-entity-bulk-options'
import { Plus, MoreHorizontal, Edit, Trash2, CheckCircle, AlertTriangle, Columns, UserPlus, Flag, Calendar as CalendarIcon, RotateCcw, Archive } from 'lucide-react'
import { cn, formatDate, formatRelativeTime } from '@/lib/utils'
import { DataTable, ColumnDef, createSortableHeader } from '@/components/ui/data-table'
import InlineErrorState from '@/components/shared/inline-error-state'
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import Link from 'next/link'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import toast from 'react-hot-toast'

import { useDeleteWithUndo } from '@/lib/use-delete-with-undo'

const PRIORITY_CFG = {
  high: { label: 'High', dot: 'bg-red-500', badge: 'text-red-600 bg-red-100 dark:bg-red-900/20 dark:text-red-400' },
  medium: { label: 'Medium', dot: 'bg-amber-500', badge: 'text-amber-600 bg-amber-100 dark:bg-amber-900/20 dark:text-amber-400' },
  low: { label: 'Low', dot: 'bg-slate-400', badge: 'text-slate-500 bg-slate-100 dark:bg-slate-800 dark:text-slate-400' },
}

interface Task {
  id: string
  title: string
  description: string | null
  priority: string
  due_date: string | null
  completed: boolean
  completed_at: string | null
  first_name: string | null; last_name: string | null
  deal_title: string | null
  assignee_name: string | null
  created_at: string
}

interface ContactOpt { id: string; first_name: string; last_name: string }
interface DealOpt { id: string; title: string }
interface TeamMemberOpt { user_id: string; full_name: string }

interface Props {
  initialTasks: Task[]
  contacts: ContactOpt[]
  deals: DealOpt[]
  teamMembers: TeamMemberOpt[]
  permissions: { canCreate: boolean; canEdit: boolean; canDelete: boolean; canAssign: boolean }
}

export default function TasksDataTable({ initialTasks, contacts, deals, teamMembers, permissions }: Props) {
  const router = useRouter()
  const [tasks, setTasks] = useState(initialTasks)
  const [total, setTotal] = useState(initialTasks.length)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  // ?action=create (⌘K, "+ New", next-step prompts) opens the form; the form state below reads ?deal_id=&contact_id=.
  useOpenCreateParam(() => setShowAdd(true))
  const [globalFilter, setGlobalFilter] = useState('')
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [form, setForm] = useState(() => ({
    title: '', description: '', priority: 'medium', due_date: '', contact_id: '', deal_id: '', assigned_to: '',
    ...taskPrefillFromSearch(typeof window === 'undefined' ? '' : window.location.search, { contactIds: contacts.map(c => c.id), dealIds: deals.map(d => d.id) }),
  }))
  const companyFilter = useCompanyFilter() // ?company_id= from the company page's "View all"
  const [saving, setSaving] = useState(false)
  const [selectAllMatching, setSelectAllMatching] = useState(false)

  const loadData = useCallback(async (page = 0, filterOverride?: string, pageSizeOverride?: number) => {
    setLoading(true)
    const size = pageSizeOverride ?? pagination.pageSize
    const q = filterOverride !== undefined ? filterOverride : globalFilter
    const params = new URLSearchParams({
      limit: String(size),
      offset: String(page * size),
    })
    if (q) params.set('q', q)
    if (companyFilter.companyId) params.set('company_id', companyFilter.companyId)
    // #3408: a failed refresh must not render "No tasks yet" over an outage.
    const result = await fetchJsonSafe<{ data?: typeof tasks; total?: number }>(`/api/tenant/tasks?${params}`)
    if (result.status === 'ok') { setTasks(result.data.data ?? []); setTotal(result.data.total ?? 0); setLoadError(null); }
    else if (result.status === 'error') setLoadError(result.message)
    setLoading(false)
  }, [pagination.pageSize, globalFilter, companyFilter.companyId])

  // The server render is unfiltered: re-read once the filter is known, and again when the chip clears it.
  const lastCompany = useRef<string | null>(null)
  useEffect(() => {
    if (!companyFilter.ready || lastCompany.current === companyFilter.companyId) return
    lastCompany.current = companyFilter.companyId
    setPagination(prev => ({ ...prev, pageIndex: 0 })); loadData(0)
  }, [companyFilter.ready, companyFilter.companyId, loadData])

  const { deleteEntity } = useDeleteWithUndo('task', loadData)

  const handlePaginationChange = useCallback((page: number) => { setPagination(prev => ({ ...prev, pageIndex: page })); loadData(page) }, [loadData])

  const handlePageSizeChange = useCallback((size: number) => { setPagination(prev => ({ ...prev, pageSize: size, pageIndex: 0 })); loadData(0, undefined, size) }, [loadData])

  const handleGlobalFilterChange = useCallback((filter: string) => { setGlobalFilter(filter); loadData(0, filter) }, [loadData])

  const toggleTaskComplete = async (taskId: string, completed: boolean) => {
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, completed } : t))
    try {
      await fetchJsonOrThrow(`/api/tenant/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed }),
      })
      toast.success(completed ? 'Task completed' : 'Task reopened')
    } catch (err) {
      setTasks(prev => prev.map(t => t.id === taskId ? { ...t, completed: !completed } : t))
      toast.error(err instanceof Error ? err.message : 'Failed to update task')
    }
  }

  const addTask = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      await fetchJsonOrThrow('/api/tenant/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          contact_id: form.contact_id || null,
          deal_id: form.deal_id || null,
          assigned_to: form.assigned_to || null,
        }),
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create task')
      setSaving(false)
      return
    }
    toast.success('Task created')
    setShowAdd(false)
    setForm({ title: '', description: '', priority: 'medium', due_date: '', contact_id: '', deal_id: '', assigned_to: '' })
    loadData(pagination.pageIndex)
    setSaving(false)
  }

  const today = new Date().toISOString().split('T')[0] || ''

  const columns: ColumnDef<Task>[] = useMemo(() => [
    {
      id: 'select',
      header: ({ table }) => (
        <Checkbox
          checked={table.getIsAllPageRowsSelected() || (table.getIsSomePageRowsSelected() && 'indeterminate')}
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
          aria-label="Select all"
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label="Select row"
        />
      ),
      enableSorting: false,
      enableHiding: false,
    },
    {
      id: 'complete',
      header: '',
      cell: ({ row }) => (
        <Checkbox
          checked={row.original.completed}
          onCheckedChange={(value) => toggleTaskComplete(row.original.id, value === true)}
          aria-label={row.original.completed ? `Mark incomplete: ${row.original.title}` : `Mark complete: ${row.original.title}`}
        />
      ),
      enableSorting: false,
      enableHiding: false,
    },
    {
      accessorKey: 'title',
      header: ({ column }) => createSortableHeader('Title', 'title').header({ column }),
      cell: ({ row }) => (
        <Link href={`/tenant/tasks/${row.original.id}`} aria-label={`View task ${row.original.title}`} className={cn('font-medium truncate max-w-[200px] block hover:text-violet-600 transition-colors', row.original.completed && 'line-through text-muted-foreground')}>
          {row.original.title}
        </Link>
      ),
    },
    {
      accessorKey: 'priority',
      header: ({ column }) => createSortableHeader('Priority', 'priority').header({ column }),
      cell: ({ row }) => {
        const priority = PRIORITY_CFG[row.original.priority as keyof typeof PRIORITY_CFG] || PRIORITY_CFG.medium
        return (
          <Badge className={cn('text-xs font-semibold flex items-center gap-1.5 w-fit', priority.badge)}>
            <div className={cn('w-1.5 h-1.5 rounded-full', priority.dot)} />
            {priority.label}
          </Badge>
        )
      },
    },
    {
      accessorKey: 'due_date',
      header: ({ column }) => createSortableHeader('Due Date', 'due_date').header({ column }),
      cell: ({ row }) => {
        const dueDate = row.original.due_date
        const isOverdue = dueDate && dueDate < today && !row.original.completed
        return (
          <div className={cn('text-sm whitespace-nowrap flex items-center gap-1.5', isOverdue && 'text-red-600 font-semibold')}>
            {isOverdue && <AlertTriangle className="w-3 h-3" />}
            {dueDate ? formatDate(dueDate) : '—'}
          </div>
        )
      },
    },
    {
      id: 'related_to',
      header: 'Related To',
      cell: ({ row }) => {
        const contact = [row.original.first_name, row.original.last_name].filter(Boolean).join(' ') || null
        const deal = row.original.deal_title
        return (
          <div className="text-sm text-muted-foreground">
            {contact ? `👤 ${contact}` : deal ? `💼 ${deal}` : '—'}
          </div>
        )
      },
    },
    {
      accessorKey: 'assignee_name',
      header: ({ column }) => createSortableHeader('Assignee', 'assignee_name').header({ column }),
      cell: ({ row }) => (
        <div className="text-sm text-muted-foreground">{row.original.assignee_name ?? '—'}</div>
      ),
    },
    {
      accessorKey: 'created_at',
      header: ({ column }) => createSortableHeader('Created', 'created_at').header({ column }),
      cell: ({ row }) => (
        <div className="text-xs text-muted-foreground">{formatRelativeTime(row.original.created_at)}</div>
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const task = row.original
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="min-h-11 min-w-11 p-0" aria-label={`Actions for ${task.title}`}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => toggleTaskComplete(task.id, !task.completed)}>
                <CheckCircle className="mr-2 h-4 w-4" />
                Mark {task.completed ? 'Incomplete' : 'Complete'}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => router.push(`/tenant/tasks/${task.id}`)}>
                <Edit className="mr-2 h-4 w-4" />
                Edit
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-red-600 dark:text-red-400"
                onClick={async () => {
                  await deleteEntity(task.id, `Delete "${task.title}"?`)
                }}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )
      },
    },
  ], [deleteEntity, today, router])

  // ── Bulk actions ──────────────────────────────────────────
  const { customFields, segments, optionErrors, retry: retryOptions } = useEntityBulkOptions('task')

  const bulkActions = useMemo(() => {
    const buildBody = (action: string, selectedIds: string[], payload?: Record<string, unknown>, isSelectAll = false) => {
      if (isSelectAll) {
        const filters: Record<string, string> = {};
        if (globalFilter) filters.q = globalFilter;
        return { action, selectAll: true, filters, ...(payload ? { payload } : {}) };
      }
      return { action, task_ids: selectedIds, ...(payload ? { payload } : {}) };
    };

    const exec = async (action: string, ids: string[], payload?: Record<string, unknown>, isSelectAllMatching?: boolean) => {
      try {
        const data = await fetchJsonOrThrow<{ action?: string; affected?: number }>('/api/tenant/tasks/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildBody(action, ids, payload, isSelectAllMatching)),
        })
        toast.success(`${data.action}: ${data.affected} task(s)`)
        loadData(pagination.pageIndex)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `Failed to ${action} tasks`)
      }
    };

    return [
      {
        id: 'complete',
        label: 'Mark Complete',
        icon: <CheckCircle className="w-3.5 h-3.5" />,
        onClick: async (ids: string[], _input?: string, isSelectAllMatching?: boolean) => exec('complete', ids, undefined, isSelectAllMatching),
      },
      {
        id: 'reopen',
        label: 'Reopen',
        icon: <RotateCcw className="w-3.5 h-3.5" />,
        onClick: async (ids: string[], _input?: string, isSelectAllMatching?: boolean) => exec('reopen', ids, undefined, isSelectAllMatching),
      },
      {
        id: 'priority',
        label: 'Priority',
        icon: <Flag className="w-3.5 h-3.5" />,
        requiresSelect: true,
        selectOptions: [
          { value: 'urgent', label: 'Urgent' },
          { value: 'high',   label: 'High' },
          { value: 'medium', label: 'Medium' },
          { value: 'low',    label: 'Low' },
        ],
        onClick: async (ids: string[], input?: string, isSelectAllMatching?: boolean) => {
          if (!input) return toast.error('Pick a priority')
          await exec('priority', ids, { priority: input }, isSelectAllMatching)
        },
      },
      ...(teamMembers.length > 0 ? [{
        id: 'assign',
        label: 'Assign',
        icon: <UserPlus className="w-3.5 h-3.5" />,
        requiresSelect: true,
        selectOptions: teamMembers.map((m) => ({ value: m.user_id, label: m.full_name })),
        onClick: async (ids: string[], input?: string, isSelectAllMatching?: boolean) => {
          if (!input) return toast.error('Pick a teammate')
          await exec('assign', ids, { assigned_to: input }, isSelectAllMatching)
        },
      }] : []),
      {
        id: 'due',
        label: 'Set Due Date',
        icon: <CalendarIcon className="w-3.5 h-3.5" />,
        requiresInput: true,
        inputPlaceholder: 'YYYY-MM-DD',
        onClick: async (ids: string[], input?: string, isSelectAllMatching?: boolean) => {
          if (!input?.trim()) return toast.error('Pick a date (YYYY-MM-DD)')
          await exec('due', ids, { due_date: input.trim() }, isSelectAllMatching)
        },
      },
      {
        id: 'update_field',
        label: 'Update Field',
        icon: <Flag className="w-3.5 h-3.5" />,
        requiresSelect: true,
        selectOptions: customFields.map(f => ({ value: f.fieldKey, label: f.fieldLabel })),
        requiresTextInput: true,
        textInputPlaceholder: 'New value',
        onClick: async (ids: string[], fieldKey?: string, isSelectAllMatching?: boolean, textInput?: string) => {
          if (!fieldKey) return toast.error('Select a field')
          const value = (textInput ?? '').trim()
          if (!value) return toast.error('Enter a value for the field')
          await exec('update_field', ids, { field_key: fieldKey, field_value: value }, isSelectAllMatching)
        },
      },
      {
        id: 'archive',
        label: 'Archive',
        icon: <Archive className="w-3.5 h-3.5" />,
        requiresConfirmation: true,
        confirmationMessage: 'Archive the selected tasks? They will be hidden from active views.',
        onClick: async (ids: string[], _input?: string, isSelectAllMatching?: boolean) => exec('archive', ids, undefined, isSelectAllMatching),
      },
      {
        id: 'restore',
        label: 'Restore',
        icon: <RotateCcw className="w-3.5 h-3.5" />,
        requiresConfirmation: true,
        confirmationMessage: 'Restore the selected tasks from archive?',
        onClick: async (ids: string[], _input?: string, isSelectAllMatching?: boolean) => exec('restore', ids, undefined, isSelectAllMatching),
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: <Trash2 className="w-3.5 h-3.5" />,
        requiresConfirmation: true,
        confirmationMessage: 'Soft-delete the selected tasks? They can be restored from Trash.',
        onClick: async (ids: string[], _input?: string, isSelectAllMatching?: boolean) => exec('delete', ids, undefined, isSelectAllMatching),
      },
      ...(segments.length > 0 ? [{
        id: 'add_to_segment',
        label: 'Add to Segment',
        requiresSelect: true,
        selectOptions: segments.map(s => ({ value: s.id, label: s.name })),
        onClick: async (ids: string[], input?: string, isSelectAllMatching?: boolean) => {
          if (!input) return toast.error('Select a segment')
          await exec('add_to_segment', ids, { segment_id: input }, isSelectAllMatching)
        },
      }] : []),
    ]
  }, [teamMembers, customFields, segments, globalFilter, loadData, pagination.pageIndex])

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold">Tasks</h1>
          <p className="text-sm text-muted-foreground">{total.toLocaleString()} total</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/tenant/tasks/kanban" className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border text-sm font-medium hover:bg-accent transition-all">
            <Columns className="w-4 h-4" />
            <span className="hidden sm:inline">Kanban</span>
          </Link>
          {permissions.canCreate && (
            <Button onClick={() => setShowAdd(!showAdd)}>
              <Plus className="w-4 h-4 mr-2" />
              Add Task
            </Button>
          )}
        </div>
      </div>

      {/* Add Task Form */}
      {showAdd && (
        <div className="rounded-xl border border-border bg-card p-5 space-y-4">
          <h3 className="font-semibold">New Task</h3>
          <form onSubmit={addTask} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="col-span-2">
              <label htmlFor="tdt-title" className="block text-xs font-medium text-muted-foreground mb-1">Title *</label>
              <input id="tdt-title"
                value={form.title}
                onChange={(e) => setForm(f => ({ ...f, title: e.target.value }))}
                required
                className={inp}
                placeholder="e.g., Follow up with John Doe"
              />
            </div>
            <div className="col-span-2">
              <label htmlFor="tdt-description" className="block text-xs font-medium text-muted-foreground mb-1">Description</label>
              <textarea id="tdt-description"
                value={form.description}
                onChange={(e) => setForm(f => ({ ...f, description: e.target.value }))}
                className={inp}
                placeholder="Add details..."
                rows={3}
              />
            </div>
            <div>
              <label htmlFor="tdt-priority" className="block text-xs font-medium text-muted-foreground mb-1">Priority</label>
              <select id="tdt-priority"
                value={form.priority}
                onChange={(e) => setForm(f => ({ ...f, priority: e.target.value }))}
                className={inp}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
            <div>
              <label htmlFor="tdt-due-date" className="block text-xs font-medium text-muted-foreground mb-1">Due Date</label>
              <input id="tdt-due-date"
                type="date"
                value={form.due_date}
                onChange={(e) => setForm(f => ({ ...f, due_date: e.target.value }))}
                className={inp}
              />
            </div>
            <div>
              <label htmlFor="tdt-contact" className="block text-xs font-medium text-muted-foreground mb-1">Contact</label>
              <select id="tdt-contact"
                value={form.contact_id}
                onChange={(e) => setForm(f => ({ ...f, contact_id: e.target.value }))}
                className={inp}
              >
                <option value="">No contact</option>
                {(contacts || []).map((c) => (
                  <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="tdt-deal" className="block text-xs font-medium text-muted-foreground mb-1">Deal</label>
              <select id="tdt-deal"
                value={form.deal_id}
                onChange={(e) => setForm(f => ({ ...f, deal_id: e.target.value }))}
                className={inp}
              >
                <option value="">No deal</option>
                {(deals || []).map((d) => (
                  <option key={d.id} value={d.id}>{d.title}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="tdt-assigned-to" className="block text-xs font-medium text-muted-foreground mb-1">Assigned To</label>
              <select id="tdt-assigned-to"
                value={form.assigned_to}
                onChange={(e) => setForm(f => ({ ...f, assigned_to: e.target.value }))}
                className={inp}
              >
                <option value="">Unassigned</option>
                {(teamMembers || []).map((m) => (
                  <option key={m.user_id} value={m.user_id}>{m.full_name}</option>
                ))}
              </select>
            </div>
            <div className="col-span-2 flex gap-2 justify-end pt-1">
              <Button type="button" variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button type="submit" disabled={saving}>{saving ? 'Creating...' : 'Create Task'}</Button>
            </div>
          </form>
        </div>
      )}

      <CompanyFilterChip filter={companyFilter} />
      {loadError&&<div role="alert" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-300">Could not load tasks, so this list may be missing some. Reload the page to try again.</div>}
      {Object.keys(optionErrors).length > 0 && (
        <div className="mb-3">
          <InlineErrorState
            message={`Bulk action options could not be loaded (${Object.keys(optionErrors).join(', ')}), so those pickers are unavailable.`}
            onRetry={retryOptions}
          />
        </div>
      )}
      <DataTable
        columns={columns}
        data={tasks}
        total={total}
        loading={loading}
        pageSize={pagination.pageSize}
        onPageSizeChange={handlePageSizeChange}
        globalFilter={globalFilter}
        onGlobalFilterChange={handleGlobalFilterChange}
        enableRowSelection
        enableBulkActions
        bulkActions={bulkActions}
        matchingCount={total}
        selectAllMatching={selectAllMatching}
        onSelectAllMatching={setSelectAllMatching}
        searchPlaceholder="Search tasks by title, contact, or deal..."
        manualPagination
        onRowClick={(task) => router.push(`/tenant/tasks/${task.id}`)}
        pageIndex={pagination.pageIndex}
        onPaginationChange={handlePaginationChange}
        emptyState={{
          icon: <CheckCircle className="w-6 h-6 text-muted-foreground" />,
          title: loadError ? "Task list unavailable" : "No tasks yet",
          description: loadError ? "The task list could not be read." : "Create your first task to stay on top of your follow-ups",
          action: loadError ? undefined : permissions.canCreate ? {
            label: "Add Task",
            onClick: () => setShowAdd(true),
            icon: <Plus className="w-4 h-4 mr-2" />,
          } : undefined,
        }}
      />
    </div>
  )
}
