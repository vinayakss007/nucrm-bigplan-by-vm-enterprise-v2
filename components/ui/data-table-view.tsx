/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
"use client"

import * as React from "react"
import { flexRender, type RowData } from "@tanstack/react-table"
import type { LegacyReactTable } from "@tanstack/react-table/legacy"
import type { Virtualizer } from "@tanstack/react-virtual"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"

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

export interface DataTableViewProps<TData extends RowData> {
  table: LegacyReactTable<TData>
  columnCount: number
  virtualize: boolean
  virtualizer: Virtualizer<HTMLDivElement, Element>
  containerRef: React.RefObject<HTMLDivElement | null>
  onRowClick?: (row: TData) => void
  emptyState?: EmptyStateProps
  /** A/B (#4994): render the phone card list below md, the table from md: up. */
  showCards: boolean
}

const handleRowClick = (
  event: React.MouseEvent,
  rowOriginal: unknown,
  onRowClick?: (row: unknown) => void
) => {
  if (onRowClick && !(event.target as HTMLElement).closest('a, button, input, select, textarea, [role="checkbox"]')) {
    onRowClick(rowOriginal)
  }
}

function EmptyBlock({ emptyState, columnCount }: { emptyState?: EmptyStateProps; columnCount: number }) {
  return (
    <TableCell colSpan={columnCount} className="h-24 text-center">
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
              {emptyState.action.icon && <span className="mr-2">{emptyState.action.icon}</span>}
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
  )
}

/**
 * Phone layout for a DataTable: one card per row, one line per visible column
 * with the column header as its label. Purely presentational; the toolbar,
 * pagination and bulk actions stay shared with the table.
 */
function DataTableCards<TData extends RowData>({
  table,
  columnCount,
  onRowClick,
  emptyState,
}: Pick<DataTableViewProps<TData>, 'table' | 'columnCount' | 'onRowClick' | 'emptyState'>) {
  const rows = table.getRowModel().rows
  if (!rows.length) {
    return (
      <div className="rounded-md border">
        <table><tbody><tr><EmptyBlock emptyState={emptyState} columnCount={columnCount} /></tr></tbody></table>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {rows.map((row) => (
        <div
          key={row.id}
          data-state={row.getIsSelected() && 'selected'}
          {...(onRowClick ? {
            role: 'button',
            tabIndex: 0,
            onClick: (e: React.MouseEvent) => handleRowClick(e, row.original, onRowClick as (row: unknown) => void),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick(row.original) }
            },
            className: 'rounded-xl border border-border bg-card p-3 space-y-1 cursor-pointer focus:outline-none focus:bg-accent/50',
          } : {
            className: 'rounded-xl border border-border bg-card p-3 space-y-1',
          })}
        >
          {row.getVisibleCells().map((cell) => {
            const header = cell.column.columnDef.header
            const label = typeof header === 'string' ? header : cell.column.id
            return (
              <div key={cell.id} className="flex items-start justify-between gap-3 text-sm">
                <span className="text-muted-foreground shrink-0">{label}</span>
                <span className="min-w-0 text-right break-words">
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </span>
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/** The table itself (header, body, virtual rows, empty state). */
export function DataTableView<TData extends RowData>({
  table,
  columnCount,
  virtualize,
  virtualizer,
  containerRef,
  onRowClick,
  emptyState,
  showCards,
}: DataTableViewProps<TData>) {
  const tableMarkup = (
    <div
      ref={containerRef}
      className="rounded-md border overflow-x-auto overflow-y-auto scrollbar-thin focus:outline-none"
      style={virtualize ? { maxHeight: 600 } : undefined}
    >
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
                  <td colSpan={columnCount} style={{ padding: 0, height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>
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
                            onClick={(e) => handleRowClick(e, row.original, onRowClick as (row: unknown) => void)}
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
                    onClick={(e) => handleRowClick(e, row.original, onRowClick as (row: unknown) => void)}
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
                <EmptyBlock emptyState={emptyState} columnCount={columnCount} />
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )

  if (!showCards) return tableMarkup

  return (
    <>
      <div className="md:hidden">
        <DataTableCards table={table} columnCount={columnCount} onRowClick={onRowClick} emptyState={emptyState} />
      </div>
      <div className="hidden md:block">{tableMarkup}</div>
    </>
  )
}
