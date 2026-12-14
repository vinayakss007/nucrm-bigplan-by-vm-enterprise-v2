/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
"use client"

import * as React from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { clientLogError } from "@/lib/client-logger"
// #2208 — react-table v9 moved the feature map into ColumnDef's first type
// parameter and renamed useReactTable/get*RowModel to useTable/create*RowModel.
// v9 ships the v8 surface as a supported compatibility layer, so this file
// imports it from `/legacy` and re-exports `ColumnDef` under the name the nine
// consumer files already use; the native feature-slot migration is the
// follow-up. tests/unit/data-table-legacy-v9-2208.test.tsx pins the behaviour.
import {
  flexRender,
  type SortingState,
  type RowSelectionState,
  type RowData,
} from "@tanstack/react-table"
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  getFacetedRowModel,
  getFacetedUniqueValues,
  useLegacyTable as useReactTable,
  type LegacyColumnDef as ColumnDef,
} from "@tanstack/react-table/legacy"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { confirmThen } from './confirm-dialog'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Settings2,
  Search,
  X,
  AlertTriangle,
} from "lucide-react"

export { ColumnDef }
export { createSortableHeader } from "./data-table-sortable-header"

export interface DataTableProps<TData extends RowData, TValue> {
  columns: ColumnDef<TData, TValue>[]
  data: TData[]
  total?: number
  loading?: boolean
  pageSize?: number
  onPageSizeChange?: (size: number) => void
  globalFilter?: string
  onGlobalFilterChange?: (filter: string) => void
  /** Debounce for onGlobalFilterChange, in ms. Server-backed tables should not
   *  fire a request per keystroke. Defaults to 300; pass 0 for instant. */
  searchDebounceMs?: number
  enableRowSelection?: boolean
  onRowSelectionChange?: (selection: RowSelectionState) => void
  enableBulkActions?: boolean
  bulkActions?: BulkAction[]
  emptyState?: EmptyStateProps
  searchPlaceholder?: string
  enableColumnVisibility?: boolean
  enableSearch?: boolean
  enablePagination?: boolean
  manualPagination?: boolean
  pageIndex?: number
  onPaginationChange?: (page: number) => void
  virtualize?: boolean
  onRowClick?: (row: TData) => void; // row-body clicks; interactive cell content is ignored
  // Select all matching support
  matchingCount?: number
  onSelectAllMatching?: (select: boolean) => void
  selectAllMatching?: boolean
}

export interface BulkAction {
  id: string
  label: string
  icon?: React.ReactNode
  onClick: (selectedRowIds: string[], input?: string, selectAllMatching?: boolean, textInput?: string) => void | string | Promise<void | string | undefined> | undefined
  requiresConfirmation?: boolean
  confirmationMessage?: string
  disabled?: boolean
  requiresInput?: boolean
  inputPlaceholder?: string
  requiresSelect?: boolean
  selectOptions?: { value: string; label: string }[]
  /** Optional secondary free-text input shown alongside the select (#1189) */
  requiresTextInput?: boolean
  textInputPlaceholder?: string
}

export interface EmptyStateProps {
  icon?: React.ReactNode
  title: string
  description: string
  action?: {
    label: string
    onClick: () => void
    icon?: React.ReactNode
  }
}

export function DataTable<TData extends RowData, TValue>({
  columns,
  data,
  total,
  loading = false,
  pageSize = 20,
  onPageSizeChange,
  globalFilter: externalGlobalFilter,
  onGlobalFilterChange,
  searchDebounceMs = 300,
  enableRowSelection = false,
  onRowSelectionChange,
  enableBulkActions = false,
  bulkActions = [],
  emptyState,
  searchPlaceholder = "Search...",
  enableColumnVisibility = true,
  enableSearch = true,
  enablePagination = true,
  manualPagination = false,
  pageIndex: externalPageIndex,
  onPaginationChange,
  virtualize = false,
  onRowClick,
  matchingCount,
  onSelectAllMatching,
  selectAllMatching = false,
}: DataTableProps<TData, TValue>) {
  const [sorting, setSorting] = React.useState<SortingState>([])
  const [globalFilter, setGlobalFilter] = React.useState(externalGlobalFilter || "")
  const [columnVisibility, setColumnVisibility] = React.useState({})
  const [rowSelection, setRowSelection] = React.useState<RowSelectionState>({})
  const [internalPageIndex, _setInternalPageIndex] = React.useState(0)
  const [internalPageSize, setInternalPageSize] = React.useState(pageSize)
  const [bulkActionInput, setBulkActionInput] = React.useState<Record<string, string>>({})
  const [activeBulkAction, setActiveBulkAction] = React.useState<string | null>(null)
  const searchDebounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  // Drop a pending debounced search on unmount (e.g. navigating away).
  React.useEffect(() => () => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
  }, [])

  const pageIndex = externalPageIndex ?? internalPageIndex
  const currentPageSize = onPageSizeChange ? pageSize : internalPageSize

  // Handle external filter updates
  React.useEffect(() => {
    if (externalGlobalFilter !== undefined) {
      setGlobalFilter(externalGlobalFilter)
    }
  }, [externalGlobalFilter])

  // Clear selection when data changes (e.g. after bulk action, page change, or refresh)
  React.useEffect(() => {
    setRowSelection({})
  }, [data])

  // Clear select-all-matching only when the filter/page scope actually changes (ref keeps deps honest)
  const selectionScope = `${externalGlobalFilter ?? ''}|${externalPageIndex ?? ''}|${pageIndex}`
  const selectionScopeRef = React.useRef(selectionScope)
  React.useEffect(() => {
    if (selectionScopeRef.current === selectionScope) return
    selectionScopeRef.current = selectionScope
    if (selectAllMatching) onSelectAllMatching?.(false)
  }, [selectionScope, selectAllMatching, onSelectAllMatching])

  const table = useReactTable({
    data,
    // v8 typed `columns` with `any` for the value generic; v9 uses `unknown`.
    // TValue appears in callback *parameter* positions inside ColumnDef, so it is
    // invariant and a caller's ColumnDef<TData, TValue>[] is not assignable to the
    // unknown form. Widening here keeps the public DataTableProps<TData, TValue>
    // surface — and the nine consumer files built against it — unchanged.
    columns: columns as unknown as ColumnDef<TData, unknown>[],
    // These get*RowModel calls are markers, not row models: useLegacyTable reads
    // them once on mount to pick v9's feature slots (v8 re-read them every
    // render). So flipping `enablePagination`/`manualPagination` on an already
    // mounted table no longer adds or drops the paginated row model. All nine
    // consumers pass both as static attributes, so this is inert today; a dynamic
    // one is the native-v9 follow-up's job, not a silent behaviour revert.
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: enablePagination && !manualPagination ? getPaginationRowModel() : undefined,
    getSortedRowModel: getSortedRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    // #665: ALWAYS update the internal rowSelection state so `state.rowSelection`
    // (and therefore the checkboxes and the selectedIds memo) stays accurate.
    // Previously, when a parent supplied onRowSelectionChange we called ONLY the
    // parent callback and never setRowSelection — so the table's own selection
    // state never changed, breaking both the checkbox UI and bulk actions in
    // parent-controlled mode. Now we update internal state and, if present,
    // notify the parent with the resolved value.
    onRowSelectionChange: (updaterOrValue) => {
      setRowSelection((prev) => {
        const newValue = typeof updaterOrValue === 'function' ? updaterOrValue(prev) : updaterOrValue
        onRowSelectionChange?.(newValue)
        return newValue
      })
    },
    onGlobalFilterChange: onGlobalFilterChange || setGlobalFilter,
    state: {
      sorting,
      globalFilter: onGlobalFilterChange ? externalGlobalFilter : globalFilter,
      columnVisibility,
      rowSelection,
      pagination: {
        pageIndex: onPaginationChange ? (externalPageIndex ?? 0) : internalPageIndex,
        pageSize: currentPageSize,
      },
    },
    manualPagination,
    // When the parent owns the search (onGlobalFilterChange), the server has
    // already filtered the page. Re-running the filter client-side can hide
    // every returned row, because the searchable accessor keys do not always
    // exist on the row objects (e.g. deals' contact_name vs first_name).
    manualFiltering: !!onGlobalFilterChange,
    rowCount: total ?? data.length,
    enableRowSelection,
    enableMultiRowSelection: enableRowSelection,
  })

  const tableContainerRef = React.useRef<HTMLDivElement>(null)

const virtualizer = useVirtualizer({
    count: virtualize ? table.getRowModel().rows.length : 0,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => 48,
    overscan: 5,
    enabled: virtualize,
  })

  // #665: compute during render instead of memoizing. TanStack caches the
  // filtered-selected row model on the table's own state, so this reads live
  // selection and data on every pass; a `[table]` memo once went stale (stable
  // table ref → empty selectedIds for bulk actions), and memoizing on
  // [rowSelection, data] was the suppression the ratchet kept tripping.
  // Consumers only read this in render/handlers — no effect depends on the
  // array identity.
  const selectedIds = table
    .getFilteredSelectedRowModel()
    .rows.map(row => (row.original as { id: string }).id)

  // Derived values for select-all-matching feature (must be after table and selectedIds)
  const allPageSelected = table.getIsAllPageRowsSelected()
  const effectiveMatchingCount = matchingCount ?? total ?? data.length
  const showSelectAllMatchingPrompt = enableBulkActions &&
    allPageSelected &&
    selectedIds.length > 0 &&
    !selectAllMatching &&
    effectiveMatchingCount > selectedIds.length
const handleRowClick = (event: React.MouseEvent, rowOriginal: unknown) => { if (onRowClick && !(event.target as HTMLElement).closest('a, button, input, select, textarea, [role="checkbox"]')) onRowClick(rowOriginal as TData); };

  const handleBulkAction = async (action: BulkAction) => {
    if (action.requiresConfirmation) {
      let proceed = false;
      await confirmThen(
        action.confirmationMessage || `Are you sure you want to ${action.label.toLowerCase()} ${selectedIds.length} items?`,
        async () => { proceed = true; }
      )
      if (!proceed) return
    }

    try {
      const input = action.requiresSelect || action.requiresInput ? bulkActionInput[action.id] : undefined;
      const textInput = action.requiresTextInput ? bulkActionInput[`${action.id}:text`] : undefined;
      await action.onClick(selectedIds, input, selectAllMatching, textInput)
      // Clear selection after successful action
      table.toggleAllRowsSelected(false)
      onSelectAllMatching?.(false)
      setBulkActionInput(prev => { const next = { ...prev }; delete next[action.id]; delete next[`${action.id}:text`]; return next; })
    } catch (error) {
      clientLogError('data-table:bulk-action', error, { action: action.label }) // #4495: was bare console.error
    }
  }

  // Loading state - show skeletons
  if (loading) {
    return (
      <div className="w-full space-y-4">
        {(enableSearch || enableBulkActions) && (
          <div className="flex items-center justify-between">
            <Skeleton className="h-10 w-64" />
            <div className="flex items-center gap-2">
              <Skeleton className="h-10 w-32" />
              <Skeleton className="h-10 w-32" />
            </div>
          </div>
        )}
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead key={header.id}>
                      <Skeleton className="h-4 w-24" />
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {Array.from({ length: currentPageSize }).map((_, i) => (
                <TableRow key={i}>
                  {table.getAllColumns().map((_, i) => (
                    <TableCell key={i}>
                      <Skeleton className="h-6 w-full" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    )
  }

  return (
    <div className="w-full space-y-4">
      {/* Toolbar */}
      {(enableSearch || enableBulkActions || enableColumnVisibility) && (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto sm:flex-1">
            {enableSearch && (
              <div className="relative w-full sm:max-w-sm">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder || 'Search'}
                  value={globalFilter ?? ""}
                  onChange={(e) => {
                    const value = e.target.value
                    setGlobalFilter(value)
                    if (!onGlobalFilterChange) return
                    // Server-backed tables: one request after typing settles,
                    // not one per keystroke (which flashed the skeleton).
                    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
                    if (searchDebounceMs <= 0) {
                      onGlobalFilterChange(value)
                    } else {
                      searchDebounceRef.current = setTimeout(() => onGlobalFilterChange(value), searchDebounceMs)
                    }
                  }}
                  className="pl-9"
                />
                {globalFilter && (
                  <button
                    onClick={() => {
                      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
                      setGlobalFilter("")
                      onGlobalFilterChange?.("")
                    }}
                    aria-label="Clear search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            )}
            {enableBulkActions && selectedIds.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {selectAllMatching ? (
                  <div className="flex items-center gap-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-1.5">
                    <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                    <span className="text-sm font-medium text-amber-700 dark:text-amber-300">
                      All {effectiveMatchingCount} matching items selected
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onSelectAllMatching?.(false)
                        table.toggleAllRowsSelected(false)
                      }}
                      className="h-7 px-2 text-xs"
                    >
                      Clear
                    </Button>
                  </div>
                ) : showSelectAllMatchingPrompt ? (
                  <div className="flex items-center gap-2 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-1.5">
                    <span className="text-sm text-blue-700 dark:text-blue-300">
                      All {selectedIds.length} items on this page selected.
                    </span>
                    <Button
                      variant="link"
                      size="sm"
                      className="h-7 text-sm"
                      onClick={() => {
                        onSelectAllMatching?.(true)
                      }}
                    >
                      Select all {effectiveMatchingCount} matching items
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => {
                        table.toggleAllRowsSelected(false)
                      }}
                    >
                      Clear
                    </Button>
                  </div>
                ) : (
                  <>
                    <Badge variant="info" className="h-8">
                      {selectedIds.length} selected
                    </Badge>
                    {bulkActions.map((action) => (
                  <div key={action.id} className="flex items-center gap-1">
                    {(action.requiresInput || action.requiresSelect) && activeBulkAction === action.id ? (
                      <>
                        {action.requiresSelect && action.selectOptions ? (
                          <select
                            value={bulkActionInput[action.id] || ''}
                            onChange={(e) => setBulkActionInput(prev => ({ ...prev, [action.id]: e.target.value }))}
                            className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                          >
                            <option value="">Select...</option>
                            {action.selectOptions.map(opt => (
                              <option key={opt.value} value={opt.value}>{opt.label}</option>
                            ))}
                          </select>
                        ) : action.requiresInput ? (
                          <Input
                            placeholder={action.inputPlaceholder || 'Enter value...'}
                            value={bulkActionInput[action.id] || ''}
                            onChange={(e) => setBulkActionInput(prev => ({ ...prev, [action.id]: e.target.value }))}
                            className="h-8 w-40"
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleBulkAction(action)
                            }}
                          />
                        ) : null}
                        {action.requiresTextInput && (
                          <Input
                            placeholder={action.textInputPlaceholder || 'Enter value...'}
                            value={bulkActionInput[`${action.id}:text`] || ''}
                            onChange={(e) => setBulkActionInput(prev => ({ ...prev, [`${action.id}:text`]: e.target.value }))}
                            className="h-8 w-40"
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleBulkAction(action)
                            }}
                          />
                        )}
                        <Button
                          variant="default"
                          size="sm"
                          onClick={() => handleBulkAction(action)}
                          disabled={action.disabled || !bulkActionInput[action.id]}
                          className="h-8"
                        >
                          Apply
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setActiveBulkAction(null)
                            setBulkActionInput(prev => { const next = { ...prev }; delete next[action.id]; return next; })
                          }}
                          className="h-11 w-11 p-0"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (action.requiresInput || action.requiresSelect) {
                            setActiveBulkAction(action.id)
                          } else {
                            handleBulkAction(action)
                          }
                        }}
                        disabled={action.disabled}
                        className="h-8"
                      >
                        {action.icon && <span className="mr-2">{action.icon}</span>}
                        {action.label}
                      </Button>
                    )}
                  </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {enableColumnVisibility && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8">
                    <Settings2 className="h-4 w-4 mr-2" />
                    View
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-[150px]">
                  <DropdownMenuLabel>Toggle columns</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {table
                    .getAllColumns()
                    .filter((column) => typeof column.accessorFn !== "undefined" && column.getCanHide())
                    .map((column) => {
                      return (
                        <DropdownMenuCheckboxItem
                          key={column.id}
                          className="capitalize"
                          checked={column.getIsVisible()}
                          onCheckedChange={(value) => column.toggleVisibility(!!value)}
                        >
                          {column.id}
                        </DropdownMenuCheckboxItem>
                      )
                    })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {enablePagination && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8">
                    {currentPageSize} / page
                    <ChevronDown className="h-4 w-4 ml-2" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {[10, 20, 30, 50, 100].map((size) => (
                    <DropdownMenuItem
                      key={size}
                      onClick={() => {
                        onPageSizeChange?.(size)
                        setInternalPageSize(size)
                        table.setPageSize(size)
                      }}
                    >
                      {size} / page
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      )}

      {/* Table */}
      <div ref={tableContainerRef} className="rounded-md border overflow-x-auto overflow-y-auto scrollbar-thin focus:outline-none"
        style={virtualize ? { maxHeight: 600 } : undefined}>
        <div className="sm:min-w-[600px] min-w-[400px]">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    className="h-11"
                    aria-sort={
                      // aria-sort is only valid on a columnheader/rowheader; put it
                      // on the <th>, not the inner sort button (#4105). Only
                      // meaningful for sortable columns.
                      header.column.getCanSort()
                        ? header.column.getIsSorted() === "asc"
                          ? "ascending"
                          : header.column.getIsSorted() === "desc"
                            ? "descending"
                            : "none"
                        : undefined
                    }
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows?.length ? (
              virtualize ? (
                <tr>
                  <td colSpan={columns.length} style={{ padding: 0, height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>
                    {virtualizer.getVirtualItems().map((virtualRow) => {
                      const row = table.getRowModel().rows[virtualRow.index]
                      if (!row) return null
                      return (
                        <div
                          key={row.id}
                          ref={virtualizer.measureElement}
                          data-index={virtualRow.index}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: `${virtualRow.size}px`,
                            transform: `translateY(${virtualRow.start}px)`,
                          }}
                        >
                          <TableRow
                            data-state={row.getIsSelected() && "selected"}
                            data-row-index={virtualRow.index}
                            onClick={(e) => handleRowClick(e, row.original)}
                            tabIndex={onRowClick ? 0 : undefined}
                            onKeyDown={onRowClick ? (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onRowClick(row.original);
                              }
                            } : undefined}
                            className={onRowClick ? "focus:outline-none focus:bg-accent/50 cursor-pointer" : undefined}
                          >
                            {row.getVisibleCells().map((cell) => (
                              <TableCell key={cell.id}>
                                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                              </TableCell>
                            ))}
                          </TableRow>
                        </div>
                      )
                    })}
                  </td>
                </tr>
              ) : (
                table.getRowModel().rows.map((row, idx) => (
                  <TableRow
                    key={row.id}
                    data-state={row.getIsSelected() && "selected"}
                    data-row-index={idx}
                    onClick={(e) => handleRowClick(e, row.original)}
                    tabIndex={onRowClick ? 0 : undefined}
                    onKeyDown={onRowClick ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onRowClick(row.original);
                      }
                    } : undefined}
                    className={onRowClick ? "focus:outline-none focus:bg-accent/50 cursor-pointer" : undefined}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              )
            ) : (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="h-24 text-center"
                >
                  {emptyState ? (
                    <div className="flex flex-col items-center justify-center py-8">
                      {emptyState.icon && (
                        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-4">
                          {emptyState.icon}
                        </div>
                      )}
                      <h3 className="text-sm font-semibold mb-1">{emptyState.title}</h3>
                      <p className="text-sm text-muted-foreground mb-4">{emptyState.description}</p>
                      {emptyState.action && (
                        <Button onClick={emptyState.action.onClick}>
                          {emptyState.action.icon && (
                            <span className="mr-2">{emptyState.action.icon}</span>
                          )}
                          {emptyState.action.label}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                      <p className="text-sm">No results</p>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        </div>
      </div>

      {/* Pagination */}
      {enablePagination && (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="text-sm text-muted-foreground">
            {table.getFilteredSelectedRowModel().rows.length} of{" "}
            {table.getFilteredRowModel().rows.length} row(s) selected.
          </div>
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 w-full sm:w-auto">
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <p className="text-sm font-medium whitespace-nowrap">Rows per page</p>
              <select
                value={currentPageSize}
                aria-label="Rows per page"
                onChange={(e) => {
                  const size = Number(e.target.value)
                  onPageSizeChange?.(size)
                  setInternalPageSize(size)
                  table.setPageSize(size)
                }}
                className="h-8 w-[70px] rounded-md border border-input bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {[10, 20, 30, 50, 100].map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1 w-full sm:w-auto justify-between sm:justify-start">
              <Button
                variant="outline"
                className="h-11 w-11 p-0"
                onClick={() => {
                  if (onPaginationChange) {
                    onPaginationChange(0)
                  } else {
                    table.setPageIndex(0)
                  }
                }}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">Go to first page</span>
                <ChevronsLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                className="h-11 w-11 p-0"
                onClick={() => {
                  if (onPaginationChange) {
                    onPaginationChange(pageIndex - 1)
                  } else {
                    table.previousPage()
                  }
                }}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">Go to previous page</span>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <div className="flex items-center gap-1 text-sm font-medium whitespace-nowrap">
                <span>{table.getState().pagination.pageIndex + 1}/{table.getPageCount()}</span>
              </div>
              <Button
                variant="outline"
                className="h-11 w-11 p-0"
                onClick={() => {
                  if (onPaginationChange) {
                    onPaginationChange(pageIndex + 1)
                  } else {
                    table.nextPage()
                  }
                }}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">Go to next page</span>
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                className="h-11 w-11 p-0"
                onClick={() => {
                  if (onPaginationChange) {
                    onPaginationChange(table.getPageCount() - 1)
                  } else {
                    table.setPageIndex(table.getPageCount() - 1)
                  }
                }}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">Go to last page</span>
                <ChevronsRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
