/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
"use client"

import { useEffect, useState, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { clientLogWarn } from '@/lib/client-logger';
import { Dialog, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from '@radix-ui/react-dialog'
import {
  Building2,
  TrendingUp,
  CheckSquare,
  Calendar,
  Search,
  Plus,
  Settings,
  Bell,
  FolderOpen,
  Crown,
  Globe,
  Keyboard,
  X,
  ChevronRight,
  Clock,
  Users,
  History,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { NAV_SECTIONS } from '@/components/tenant/layout/sidebar-nav'
import { RECORD_SEARCH_MIN_CHARS } from '@/hooks/use-record-search'
import { usePaletteRecords } from './command-palette-records'

interface CommandItem {
  id: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  shortcut?: string
  /**
   * In-app destination. Preferred over `onClick` so navigation uses the Next.js
   * router (client-side transition) rather than a full-page reload (#1267).
   */
  href?: string
  /** For non-navigation actions (e.g. dispatching a custom event). */
  onClick?: () => void
  category: 'navigation' | 'create' | 'settings' | 'help' | 'record'
  keywords?: string[]
  permission?: string
  /** Secondary text (record hits only). */
  detail?: string
}

interface RecentItem {
  id: string
  label: string
  href: string
  timestamp: number
}

// Navigation items are derived from the sidebar registry so the two surfaces
// cannot drift (#4618). Only header surfaces that have no sidebar entry are
// listed explicitly.
export const NAVIGATION_ITEMS: CommandItem[] = [
  ...NAV_SECTIONS.flatMap((section) =>
    section.items.map((item): CommandItem => ({
      id: item.href,
      label: item.label,
      icon: item.icon,
      href: item.href,
      category: 'navigation',
      keywords: item.keywords?.split(' ').filter(Boolean),
    })),
  ),
  {
    id: 'notifications',
    label: 'Notifications',
    icon: Bell,
    href: '/tenant/notifications',
    category: 'navigation',
    keywords: ['alerts', 'messages'],
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: Settings,
    href: '/tenant/settings/general',
    category: 'navigation',
    keywords: ['preferences', 'configuration'],
  },
  {
    id: 'superadmin',
    label: 'Super Admin',
    icon: Crown,
    href: '/superadmin/dashboard',
    category: 'navigation',
    keywords: ['admin', 'platform'],
    permission: 'is_super_admin',
  },
]

// Create actions
const CREATE_ITEMS: CommandItem[] = [
  {
    id: 'new-contact',
    label: 'New Contact',
    icon: Plus,
    shortcut: 'N C',
    href: '/tenant/contacts?action=create',
    category: 'create',
    keywords: ['add', 'person', 'lead'],
  },
  {
    id: 'new-deal',
    label: 'New Deal',
    icon: TrendingUp,
    shortcut: 'N D',
    href: '/tenant/deals?action=create',
    category: 'create',
    keywords: ['add', 'opportunity'],
  },
  {
    id: 'new-company',
    label: 'New Company',
    icon: Building2,
    shortcut: 'N M',
    href: '/tenant/companies?action=create',
    category: 'create',
    keywords: ['add', 'organization', 'account'],
  },
  {
    id: 'new-task',
    label: 'New Task',
    icon: CheckSquare,
    shortcut: 'N T',
    href: '/tenant/tasks?action=create',
    category: 'create',
    keywords: ['add', 'todo', 'follow-up'],
  },
  {
    id: 'new-meeting',
    label: 'New Meeting',
    icon: Calendar,
    shortcut: 'N E',
    href: '/tenant/calendar?action=create',
    category: 'create',
    keywords: ['schedule', 'event', 'call'],
  },
  {
    id: 'import-contacts',
    label: 'Import Contacts',
    icon: FolderOpen,
    href: '/tenant/contacts?action=import',
    category: 'create',
    keywords: ['csv', 'upload', 'bulk'],
  },
]

// Keyboard shortcuts
const _SHORTCUT_ITEMS: CommandItem[] = [
  {
    id: 'shortcuts',
    label: 'Keyboard Shortcuts',
    icon: Keyboard,
    shortcut: '?',
    onClick: () => window.dispatchEvent(new CustomEvent('open-shortcuts-modal')),
    category: 'help',
    keywords: ['hotkeys', 'keys', 'commands'],
  },
]

// Simple fuzzy search
function fuzzyMatch(query: string, text: string): boolean {  const queryLower = query.toLowerCase()
  const textLower = text.toLowerCase()
  
  // Exact match
  if (textLower.includes(queryLower)) return true
  
  // Fuzzy match
  let queryIndex = 0
  for (let i = 0; i < textLower.length && queryIndex < queryLower.length; i++) {
    if (textLower[i] === queryLower[queryIndex]) {
      queryIndex++
    }
  }
  return queryIndex === queryLower.length
}

/**
 * Fail-closed visibility check: an item that declares a permission is hidden
 * unless the viewer actually holds it. Unknown permissions hide the item.
 */
function canSeeItem(permission: string | undefined, isSuperAdmin: boolean): boolean {
  if (!permission) return true
  if (permission === 'is_super_admin') return isSuperAdmin
  return false
}

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  isSuperAdmin: boolean; tenantId?: string
  /** Current user; with tenantId it scopes the recently viewed records. */
  userId?: string
}

export function CommandPalette({ open, onOpenChange, isSuperAdmin, tenantId, userId }: CommandPaletteProps) {
  const recentKey = tenantId ? `nucrm_recent_items:${tenantId}` : 'nucrm_recent_items'
  const [search, setSearch] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [recentItems, setRecentItems] = useState<RecentItem[]>([])
  // Record search hits and recently viewed records (command-palette-records.ts).
  const { recordSearch, recordHitItems, recentRecordItems } = usePaletteRecords(open, search, tenantId, userId)
  const router = useRouter()

  // A new query starts at the top of the new result list.
  useEffect(() => { setSelectedIndex(0) }, [search])

  // Run an item: client-side navigate when it has an href, otherwise its action.
  const runItem = useCallback((item: Pick<CommandItem, 'href' | 'onClick'>) => {
    if (item.href) {
      router.push(item.href)
    } else {
      item.onClick?.()
    }
    onOpenChange(false)
  }, [router, onOpenChange])
  // Load recent items from localStorage
  useEffect(() => {
    try {
      const saved = localStorage.getItem(recentKey)
      if (saved) {
        setRecentItems(JSON.parse(saved))
      }
    } catch (e) { clientLogWarn('command-palette:recent-read', 'recent items unreadable, starting empty', e); }
  }, [recentKey])

  // Save recent command. Record visits are stored by the detail page (useRecordVisit).
  const saveRecent = useCallback((item: CommandItem) => {
    if (item.category === 'record') return
    const newRecent: RecentItem = {
      id: item.id,
      label: item.label,
      href: item.href ?? '',
      timestamp: Date.now(),
    }

    const updated = [newRecent, ...recentItems.filter(r => r.id !== item.id)].slice(0, 5)
    setRecentItems(updated)
    try {
      localStorage.setItem(recentKey, JSON.stringify(updated))
    } catch (e) { clientLogWarn('command-palette:recent-write', 'recent items write failed', e); }
  }, [recentItems, recentKey])

  // Filter and search items
  const filteredItems = useMemo(() => {
    if (!search.trim()) {
      return []
    }

    const allItems = [...NAVIGATION_ITEMS.filter(i => canSeeItem(i.permission, isSuperAdmin)), ...CREATE_ITEMS]
    
    return allItems.filter(item => {
      // Search in label
      if (fuzzyMatch(search, item.label)) return true
      // Search in keywords
      if (item.keywords?.some(keyword => fuzzyMatch(search, keyword))) return true
      return false
    }).slice(0, 10) // Limit results
  }, [search, isSuperAdmin])

  // Group items by category
  const groupedItems = useMemo(() => {
    if (search.trim()) {
      return { results: filteredItems, records: recordHitItems }
    }

    const groups: Record<string, CommandItem[]> = {}

    if (recentRecordItems.length > 0) groups['recentRecords'] = recentRecordItems

    const visibleRecents = recentItems.filter(r =>
      canSeeItem(NAVIGATION_ITEMS.find(i => i.id === r.id)?.permission, isSuperAdmin))
    if (visibleRecents.length > 0) {
      groups['recents'] = visibleRecents.map(r => ({
        id: r.id,
        label: r.label,
        icon: NAVIGATION_ITEMS.find(i => i.id === r.id)?.icon || Globe,
        href: r.href || undefined,
        category: 'navigation' as const,
      }))
    }

    groups['navigation'] = NAVIGATION_ITEMS.filter(i => canSeeItem(i.permission, isSuperAdmin))
    groups['create'] = CREATE_ITEMS

    return groups
  }, [search, filteredItems, recordHitItems, recentRecordItems, recentItems, isSuperAdmin])

  // Flatten for keyboard navigation
  const allVisibleItems = useMemo(() => {
    return Object.values(groupedItems).flat()
  }, [groupedItems])

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!open) return

      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedIndex(prev => (prev + 1) % allVisibleItems.length)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedIndex(prev => (prev - 1 + allVisibleItems.length) % allVisibleItems.length)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const selectedItem = allVisibleItems[selectedIndex]
        if (selectedItem) {
          saveRecent(selectedItem)
          runItem(selectedItem)
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onOpenChange(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, selectedIndex, allVisibleItems, saveRecent, runItem, onOpenChange])

  // Global keyboard shortcut (⌘K / Ctrl+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        onOpenChange(true)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onOpenChange])

  // Reset search and selection when opening
  useEffect(() => {
    if (open) {
      setSearch('')
      setSelectedIndex(0)
    }
  }, [open])

  const CategoryHeader = ({ label, icon: Icon }: { label: string; icon: React.ComponentType<{ className?: string }> }) => (
    <div className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
      <Icon className="w-3 h-3" />
      {label}
    </div>
  )

  const CommandItemRow = ({ item, index }: { item: CommandItem; index: number }) => {
    const Icon = item.icon
    const isSelected = index === selectedIndex

    return (
      <button
        key={item.id}
        onClick={() => {
          saveRecent(item)
          runItem(item)
        }}
        className={cn(
          'w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors',
          isSelected
            ? 'bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-400'
            : 'hover:bg-muted text-foreground'
        )}
      >
        <Icon className={cn('w-4 h-4 shrink-0', isSelected ? 'text-violet-600 dark:text-violet-400' : 'text-muted-foreground')} />
        <span className="flex-1 text-left truncate">{item.label}</span>
        {item.detail && <span className="text-xs text-muted-foreground truncate max-w-[45%]">{item.detail}</span>}
        {item.shortcut && (
          <Badge variant="secondary" className="text-xs h-5 px-1.5">
            {item.shortcut}
          </Badge>
        )}
        {isSelected && <ChevronRight className="w-3 h-3 text-violet-600 dark:text-violet-400" />}
      </button>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50" />
        <DialogContent aria-modal="true" className="fixed top-[20%] left-1/2 -translate-x-1/2 w-[calc(100vw-2rem)] max-w-lg z-50">
          <DialogTitle className="sr-only">Command palette</DialogTitle>
          <DialogDescription className="sr-only">Search commands and navigate the app</DialogDescription>
          <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden">
            {/* Search Input */}
            <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
              <Search className="w-5 h-5 text-muted-foreground shrink-0" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Type a command or search..."
                aria-label="Type a command or search..."
                className="flex-1 bg-transparent text-sm focus:outline-none placeholder:text-muted-foreground"
                autoFocus
              />
              {search && (
                <button
                  aria-label="Clear search"
                  onClick={() => setSearch('')}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
              <kbd className="hidden sm:inline-flex h-5 items-center gap-1 rounded border border-muted-foreground/30 bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
                ESC
              </kbd>
            </div>

            {/* Results */}
            <div className="max-h-[300px] overflow-y-auto p-2 scrollbar-thin">
              {Object.entries(groupedItems).map(([category, items]) => (
                <div key={category} className="mb-2">
                  {category === 'recentRecords' && (
                    <CategoryHeader label="Recent" icon={History} />
                  )}
                  {category === 'recents' && (
                    <CategoryHeader label={recentRecordItems.length > 0 ? 'Recent commands' : 'Recent'} icon={Clock} />
                  )}
                  {category === 'navigation' && !search && (
                    <CategoryHeader label="Navigation" icon={Globe} />
                  )}
                  {category === 'create' && !search && (
                    <CategoryHeader label="Create" icon={Plus} />
                  )}
                  {category === 'results' && search && items.length > 0 && (
                    <CategoryHeader label="Results" icon={Search} />
                  )}
                  {category === 'records' && items.length > 0 && (
                    <CategoryHeader label="Records" icon={Users} />
                  )}
                  <div className="space-y-0.5">
                    {items.map((item, _index) => {
                      const globalIndex = allVisibleItems.indexOf(item)
                      return <CommandItemRow key={item.id} item={item} index={globalIndex} />
                    })}
                  </div>
                </div>
              ))}

              {search.trim().length >= RECORD_SEARCH_MIN_CHARS && recordSearch.status === 'loading' && (
                <div role="status" className="px-3 py-2 text-xs text-muted-foreground">Searching records…</div>
              )}
              {recordSearch.status === 'error' && (
                <div role="alert" className="px-3 py-2 text-xs text-destructive">Record search failed: {recordSearch.message}</div>
              )}

              {search && filteredItems.length === 0 && recordHitItems.length === 0 && recordSearch.status !== 'loading' && recordSearch.status !== 'error' && (
                <div className="text-center py-8 text-sm text-muted-foreground">
                  <Search className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <p>No results found</p>
                  <p className="text-xs mt-1">Try searching for &quot;contacts&quot;, &quot;deals&quot;, etc.</p>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between px-4 py-2.5 border-t border-border bg-muted/30">
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <kbd className="h-4 w-4 rounded border border-muted-foreground/30 bg-muted text-[9px] font-medium flex items-center justify-center">↑</kbd>
                  <kbd className="h-4 w-4 rounded border border-muted-foreground/30 bg-muted text-[9px] font-medium flex items-center justify-center">↓</kbd>
                  to navigate
                </span>
                <span className="flex items-center gap-1">
                  <kbd className="h-4 px-1 rounded border border-muted-foreground/30 bg-muted text-[9px] font-medium">↵</kbd>
                  to select
                </span>
              </div>
              <button
                onClick={() => window.dispatchEvent(new CustomEvent('open-shortcuts-modal'))}
                className="text-xs text-violet-600 hover:underline"
              >
                View all shortcuts
              </button>
            </div>
          </div>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  )
}
