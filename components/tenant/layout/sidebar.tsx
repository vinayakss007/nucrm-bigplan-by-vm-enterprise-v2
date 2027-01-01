/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Crown, ChevronDown, X, Menu, Search,
  Star, Filter, Settings, Command, Lock,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n/provider';
import { clientLogError } from '@/lib/client-logger';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useModules } from '@/lib/modules/client-gate';
import type { TenantInfo, ProfileInfo } from './types';
import { NAV_SECTIONS, SETTINGS_QUICK, NAV_LABEL_KEYS as LABEL_KEYS, type NavItem } from './sidebar-nav';
import { sidebarRows, doorLinks, migrateOpenSections, migratePinned, migrateHidden } from '@/lib/navigation/nav-doors';
import SidebarDoorLinks from './sidebar-door-links';
import { navLockReason, NAV_LOCK_TEXT, type NavLockReason } from '@/lib/navigation/lock';
import { useNextActionsCount } from '@/hooks/use-next-actions-count';

/** A nav entry plus why it cannot be used, if it cannot (#4619). */
type SidebarItem = NavItem & { locked?: NavLockReason };

interface Props {
  tenant:TenantInfo; profile:ProfileInfo; roleSlug:string;
  permissions:Record<string,boolean>; isAdmin:boolean; isSuperAdmin:boolean;
  collapsed?: boolean; onToggle?: () => void; onMobileClose?: () => void;
  _profile?: ProfileInfo;
  _roleSlug?: string;
}

const PIN_KEY = 'nucrm.sidebar.pinned';
const FILTER_KEY = 'nucrm.sidebar.query';
const SECTION_KEY = 'nucrm.sidebar.sections';

const ALL_ITEMS = NAV_SECTIONS.flatMap(s => s.items);
// Saved state predates the regroup: map it on every read (#ui-nav).
const readPins = (raw: unknown, hidden: string[]) => migratePinned(raw, ALL_ITEMS, hidden);
const readSections = (raw: unknown) => ({ ...DEFAULT_OPEN_SECTIONS, ...migrateOpenSections(raw as Record<string, boolean>) });

const DEFAULT_OPEN_SECTIONS = Object.fromEntries(
  NAV_SECTIONS.map(sec => [sec.id, !!sec.defaultOpen])
);

export default function TenantSidebar({ tenant, profile, _profile, _roleSlug, permissions, isAdmin, isSuperAdmin, collapsed=false, onToggle, onMobileClose }: Props) {
  const pathname = usePathname();
  const { hasModule } = useModules();
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [pinned, setPinned] = useState<string[]>([]);
  // Render the default sections on the first paint. Waiting for preferences or
  // an API round-trip before rendering any navigation makes the sidebar look
  // empty and then reflow after it has already loaded.
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(() => ({ ...DEFAULT_OPEN_SECTIONS }));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const nextCount = useNextActionsCount();
  const initialHidden = (() => {
    try {
      const prefs = _profile?.metadata?.prefs ?? profile.metadata?.prefs;
      if (Array.isArray(prefs?.hidden_nav_items)) return migrateHidden(prefs.hidden_nav_items);
    } catch (e) { clientLogError('sidebar', e); }
    return [];
  })();
  const [hiddenItems, setHiddenItems] = useState<string[]>(initialHidden);
  const mountHidden = useRef(initialHidden);

  // ── Hydrate state: local cache first (instant), then server reconciles ──
  useEffect(() => {
    // Apply locally saved pinned/sections/filter/hidden items immediately.
    // Previously these waited for the /preferences round-trip, so pinned
    // shortcuts and saved section states popped in (and the sidebar looked
    // like it was still loading) long after first paint. The server values
    // fetched below still win when present; local values are only a first
    // paint, never the final word.
    try {
      const p = localStorage.getItem(PIN_KEY);
      if (p) setPinned(readPins(JSON.parse(p), mountHidden.current));
      const s = localStorage.getItem(SECTION_KEY);
      if (s) setOpenSections(readSections(JSON.parse(s)));
      const q0 = sessionStorage.getItem(FILTER_KEY);
      if (q0) setQuery(q0);
      const cached0 = sessionStorage.getItem('nucrm.prefs.cache');
      if (cached0) {
        const prefs0 = JSON.parse(cached0);
        if (Array.isArray(prefs0?.hidden_nav_items)) setHiddenItems(migrateHidden(prefs0.hidden_nav_items));
      }
    } catch (e) { clientLogError('sidebar', e); }

    const abort = new AbortController();
    (async () => {
      // Record what the server actually returned so the local fallback below
      // fills gaps instead of overwriting hydrated state. Reading `pinned` /
      // `openSections` here would always see the mount values (`[]` / `{}`),
      // because the async body cannot observe state set earlier in itself.
      let serverPinned: string[] | null = null;
      let serverSections: Record<string, boolean> | null = null;
      try {
        const result = await fetchJsonSafe<{
          data?: { pinned?: string[]; sections?: Record<string, boolean> };
        }>('/api/tenant/user/preferences', { signal: abort.signal });
        if (result.status === 'aborted') return;
        if (result.status === 'ok') {
          const data = result.data.data;
          if (Array.isArray(data?.pinned) && data.pinned.length) serverPinned = data.pinned;
          if (data?.sections && Object.keys(data.sections).length) serverSections = data.sections;
        }
      } catch (e) { clientLogError('sidebar', e); }

      // localStorage fallback for whatever the server did not provide
      try {
        if (serverPinned) setPinned(readPins(serverPinned, mountHidden.current));
        else {
          const p = localStorage.getItem(PIN_KEY);
          if (p) setPinned(readPins(JSON.parse(p), mountHidden.current));
        }
        const q = sessionStorage.getItem(FILTER_KEY);
        if (q) setQuery(q);
        if (serverSections) setOpenSections(readSections(serverSections));
        else {
          const s = localStorage.getItem(SECTION_KEY);
          if (s) setOpenSections(readSections(JSON.parse(s)));
          else setOpenSections({ ...DEFAULT_OPEN_SECTIONS });
        }

        const cached = sessionStorage.getItem('nucrm.prefs.cache');
        if (cached) {
          const prefs = JSON.parse(cached);
          if (Array.isArray(prefs?.hidden_nav_items)) setHiddenItems(migrateHidden(prefs.hidden_nav_items));
        }
      } catch (e) { if (e instanceof DOMException && e.name === 'AbortError') return; clientLogError('sidebar', e); }
    })();
    return () => abort.abort();
  }, []);

  // React to live preference changes (Save on Preferences page emits this)
  useEffect(() => {
    const handler = () => {
      try {
        const cached = sessionStorage.getItem('nucrm.prefs.cache');
        if (cached) {
          const prefs = JSON.parse(cached);
          setHiddenItems(migrateHidden(prefs?.hidden_nav_items));
        }
      } catch (e) { clientLogError('sidebar', e); }
    };
    window.addEventListener('nucrm:prefs-changed', handler);
    return () => window.removeEventListener('nucrm:prefs-changed', handler);
  }, []);

  // Persist filter
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (query) sessionStorage.setItem(FILTER_KEY, query);
    else sessionStorage.removeItem(FILTER_KEY);
  }, [query]);

  // Auto-open sections that contain a match while filtering
  useEffect(() => {
    if (!query) return;
    const q = query.toLowerCase();
    // Merge via the functional updater so `openSections` itself never needs
    // to be a dependency (it only changes through our own setStates here).
    setOpenSections(prev => {
      const next = { ...prev };
      NAV_SECTIONS.forEach(sec => {
        const hasMatch = sec.items.some(i =>
          i.label.toLowerCase().includes(q) || (i.keywords ?? '').toLowerCase().includes(q)
        );
        if (hasMatch) next[sec.id] = true;
      });
      return next;
    });
  }, [query]);

  // Auto-open settings when on a settings page
  useEffect(() => {
    if (pathname.startsWith('/tenant/settings')) setSettingsOpen(true);
  }, [pathname]);

  const persistSidebarPrefs = useCallback(async (prefs: { pinned?: string[]; sections?: Record<string, boolean> }) => {
    try {
      await fetchJsonOrThrow('/api/tenant/user/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prefs),
      });
    } catch (e) { clientLogError('sidebar', e); }
  }, []);

  const toggleSection = (id: string) => {
    // Keep persistence outside the React state updater. Updaters must be pure;
    // Strict Mode may invoke them twice, which would duplicate localStorage
    // writes and PUT requests for one user click.
    const next = { ...openSections, [id]: !openSections[id] };
    setOpenSections(next);
    try { localStorage.setItem(SECTION_KEY, JSON.stringify(next)); } catch (e) { clientLogError('sidebar', e); }
    void persistSidebarPrefs({ sections: next });
  };

  const togglePin = useCallback((href: string) => {
    // As with sections, keep network and storage side effects outside setState.
    const next = pinned.includes(href) ? pinned.filter(h => h !== href) : [...pinned, href];
    setPinned(next);
    try { localStorage.setItem(PIN_KEY, JSON.stringify(next)); } catch (e) { clientLogError('sidebar', e); }
    void persistSidebarPrefs({ pinned: next });
  }, [persistSidebarPrefs, pinned]);

  // #4619: a missing module/permission no longer deletes the item. It stays
  // visible, locked, with the reason, so the feature can be discovered and the
  // fix (enable the module, ask an admin) is one click away.
  const isShown = useCallback((item: NavItem) => !hiddenItems.includes(item.href), [hiddenItems]);

  const lockReason = useCallback((item: NavItem): NavLockReason | null =>
    navLockReason(item, { hasModule, isAdmin, permissions }), [hasModule, isAdmin, permissions]);

  const withLock = useCallback((item: NavItem): SidebarItem => ({
    ...item,
    locked: lockReason(item) ?? undefined,
  }), [lockReason]);

  const matchesQuery = useCallback((item: NavItem, query: string) =>
    !query || item.label.toLowerCase().includes(query) || (item.keywords ?? '').toLowerCase().includes(query), []);

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : href !== '/tenant/dashboard' && pathname.startsWith(href);
  const isExact = (href: string) => pathname === href;
  const _matches = (item: NavItem) => !q || item.label.toLowerCase().includes(q) || (item.keywords ?? '').toLowerCase().includes(q);

  // ── Apply filter ────────────────────────────────────────────
  const q = query.trim().toLowerCase();

  // Merged pages (`via`) are links under their door, not rows, unless the
  // door is unusable. The nav filter still finds them.
  const rowHrefs = useMemo(() => new Set(sidebarRows(ALL_ITEMS, i => isShown(i) && !lockReason(i)).map(i => i.href)), [isShown, lockReason]);
  const visibleSections = useMemo(() =>
    NAV_SECTIONS.map(sec => ({
      ...sec,
      items: sec.items.filter(i => (q || rowHrefs.has(i.href)) && isShown(i) && matchesQuery(i, q)).map(withLock),
    })).filter(sec => sec.items.length > 0)
  , [q, rowHrefs, isShown, matchesQuery, withLock]);

  // ── Resolve pinned items ────────────────────────────────────
  const pinnedItems = useMemo(() => {
    return pinned
      .map(href => ALL_ITEMS.find(i => i.href === href))
      .filter((i): i is NavItem => !!(i && isShown(i) && matchesQuery(i, q)))
      .map(withLock);
  }, [pinned, q, isShown, matchesQuery, withLock]);

  // ── Collapsed mini sidebar ──────────────────────────────────
  if (collapsed) {
    const flatTop = NAV_SECTIONS.filter(s => s.defaultOpen).flatMap(s => s.items).filter(i => rowHrefs.has(i.href) && isShown(i) && !lockReason(i));
    return (
      <aside className="tenant-sidebar w-[3.25rem] shrink-0 h-full flex flex-col items-center py-3 gap-1 transition-colors duration-200 overflow-hidden border-r border-border">
        <button onClick={onToggle} aria-label="Expand sidebar" className="min-h-11 min-w-11 flex items-center justify-center rounded-lg hover:bg-accent text-muted-foreground transition-colors mb-1">
          <Menu className="w-4 h-4" />
        </button>
        {flatTop.map(({href, icon:Icon, label, exact}) => {
          const active = isActive(href, exact);
          return (
            <Link prefetch={false} key={href} href={href} title={t(LABEL_KEYS[label] ?? label)}
          className={cn('w-9 h-9 flex items-center justify-center rounded-lg transition-colors duration-200',
                 active ? 'bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-400 shadow-sm shadow-violet-500/20' : 'text-foreground/80 hover:bg-accent hover:text-foreground')}>
              <Icon className="w-5 h-5" />
            </Link>
          );
        })}
        <div className="flex-1" />
        {isSuperAdmin && (
          <Link prefetch={false} href="/superadmin/dashboard" title="Super Admin" className="w-9 h-9 flex items-center justify-center rounded-lg text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/20 transition-colors">
            <Crown className="w-5 h-5" />
          </Link>
        )}
      </aside>
    );
  }

  const navItem = (item: SidebarItem) => {
    const { href, label, icon: Icon, shortcut, exact, locked } = item;

    // A locked entry keeps its place (and its reason) instead of disappearing.
    // Module locks lead to the Modules page; permission/admin locks are inert.
    if (locked) {
      const reason = NAV_LOCK_TEXT[locked];
      const shared = 'flex items-center gap-2.5 px-2.5 py-2.5 md:py-1.5 rounded-lg text-[15px] font-extrabold text-muted-foreground';
      if (locked === 'module') {
        return (
          <div key={href} className="group relative flex items-stretch">
            <Link prefetch={false} href="/tenant/modules" onClick={onMobileClose}
              title={reason} aria-label={`${label} (locked: ${reason})`}
              className={cn(shared, 'flex-1 hover:bg-accent transition-colors')}>
              <Icon className="w-5 h-5 shrink-0" />
              <span className="flex-1 truncate">{t(LABEL_KEYS[label] ?? label)}</span>
              <Lock className="w-3.5 h-3.5 shrink-0" />
            </Link>
          </div>
        );
      }
      return (
        <div key={href} aria-disabled="true" title={reason}
          className={cn(shared, 'cursor-not-allowed')}>
          <Icon className="w-5 h-5 shrink-0" />
          <span className="flex-1 truncate">{t(LABEL_KEYS[label] ?? label)}</span>
          <Lock className="w-3.5 h-3.5 shrink-0" />
        </div>
      );
    }

    const active = exact ? isExact(href) : isActive(href) || doorLinks(ALL_ITEMS, href).some(c => isActive(c.href));
    const isPinned = pinned.includes(href);
    return (
      <div key={href} className="group relative flex items-stretch">
        <Link prefetch={false} href={href} onClick={onMobileClose}
          aria-current={active ? 'page' : undefined}
          className={cn('flex-1 flex items-center gap-2.5 px-2.5 py-2.5 md:py-1.5 pr-12 rounded-lg text-[15px] font-extrabold transition-colors duration-200',
            active
              ? 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 shadow-sm shadow-violet-500/20'
              : 'text-foreground hover:bg-accent hover:shadow-sm hover:shadow-violet-500/10')}>
          <Icon className={cn('w-5 h-5 shrink-0', active && 'text-violet-600 dark:text-violet-400')} />
          <span className="flex-1 truncate">{t(LABEL_KEYS[label] ?? label)}</span>
          {(href === '/tenant/next' || href === '/tenant/tasks') && nextCount ? <span aria-label={`${nextCount} pending actions`} className="min-w-5 h-5 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">{nextCount > 99 ? '99+' : nextCount}</span> : null}
          {shortcut && !isPinned && (
            <span className="text-xs font-bold text-foreground/60 group-hover:text-foreground/80 transition-colors">
              {shortcut}
            </span>
          )}
        </Link>
        <button
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); togglePin(href); }}
          aria-label={isPinned ? `Remove ${label} from favorites` : `Add ${label} to favorites`}
          className={cn(
            'absolute right-1 top-1/2 -translate-y-1/2 min-h-11 min-w-11 flex items-center justify-center rounded transition-opacity',
            isPinned
              ? 'opacity-100 text-amber-500'
              : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 text-muted-foreground/40 hover:text-amber-500'
          )}
        >
          <Star className={cn('w-3 h-3', isPinned && 'fill-current')} />
        </button>
      </div>
    );
  };

  // ── Full sidebar ────────────────────────────────────────────
  return (
    <aside className="tenant-sidebar w-[14.375rem] max-w-[calc(100vw-2rem)] shrink-0 h-full flex flex-col transition-colors duration-200 border-r border-border">
      {/* Brand */}
      <div className="h-12 flex items-center gap-2.5 px-3 border-b border-border shrink-0">
        <div className="w-8 h-8 rounded-lg flex items-center justify-center text-white text-sm font-bold shrink-0 shadow-sm" style={{ background: tenant?.primary_color || '#7c3aed' }}>
          {tenant?.name?.charAt(0)?.toUpperCase() ?? 'W'}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-extrabold truncate leading-tight">{tenant?.name ?? 'Workspace'}</h1>
        </div>
        {onToggle && (
          <button onClick={onToggle} className="shrink-0 min-h-11 min-w-11 flex items-center justify-center rounded-md hover:bg-accent text-muted-foreground transition-colors" aria-label="Collapse sidebar">
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Inline filter */}
      <div className="px-2 pt-2 shrink-0">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-foreground/60" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Filter nav…"
            aria-label="Filter sidebar navigation"
              className="w-full pl-8 pr-7 py-2 text-sm bg-muted/40 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500/40 focus:bg-background transition-colors"
          />
          {query && (
            <button onClick={() => setQuery('')} aria-label="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 min-h-11 min-w-11 flex items-center justify-center text-foreground/60 hover:text-foreground">
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable nav */}
      <nav aria-label="Main navigation" className="flex-1 px-2 py-2 overflow-y-auto scrollbar-thin space-y-0.5">
        {/* Favorites (pinned shortcuts) */}
        {pinnedItems.length > 0 && (
          <div className="mb-2">
            <h2 className="px-2.5 py-1 text-xs font-bold text-amber-600/80 dark:text-amber-400/80 uppercase tracking-wider flex items-center gap-1.5">
              <Star className="w-3 h-3 fill-current" /> Favorites
            </h2>
            {pinnedItems.map(navItem)}
            <div className="h-px bg-border my-2" />
          </div>
        )}

        {/* Empty filter state */}
        {q && visibleSections.length === 0 && (
          <div className="px-3 py-6 text-center">
            <Filter className="w-5 h-5 text-muted-foreground/40 mx-auto mb-2" />
            <p className="text-xs text-muted-foreground">No matches for "{query}"</p>
          </div>
        )}

        {/* Sections */}
        {visibleSections.map(section => {
          const isOpen = q ? true : (openSections[section.id] ?? false);
          return (
            <div key={section.id} className="mb-1">
              <button onClick={() => !q && toggleSection(section.id)}
                aria-expanded={isOpen}
                aria-controls={`section-${section.id}`}
                className={cn(
                  'flex items-center gap-1.5 w-full px-2.5 py-2 md:py-1.5 rounded-md text-sm font-extrabold uppercase tracking-wider transition-colors duration-200',
                  q ? 'text-violet-600 dark:text-violet-400' : 'text-foreground/80 hover:text-foreground hover:bg-accent/50'
                )}>
                {!q && <ChevronDown className={cn('w-3 h-3 transition-transform', isOpen ? 'rotate-0' : '-rotate-90')} />}
                <span className="flex-1 text-left">{section.label}</span>
                <span suppressHydrationWarning className="text-sm text-foreground/80 font-bold normal-case">{section.items.length}</span>
              </button>
              {isOpen && (
                <div id={`section-${section.id}`} className="space-y-0.5 mt-0.5">
                  {section.items.map(item => [navItem(item), !q && !item.locked && (
                    <SidebarDoorLinks key={`${item.href}:links`} links={doorLinks(ALL_ITEMS, item.href).filter(isShown).map(withLock)}
                      door={item.href} pathname={pathname} onNavigate={onMobileClose} />
                  )])}
                </div>
              )}
            </div>
          );
        })}

        {/* Settings (special, always at bottom of nav) */}
        {!q && (
          <>
            <div className="h-px bg-border my-2" />
            <div>
              <button onClick={() => setSettingsOpen(o => !o)}
                role="heading"
                aria-level={2}
                className={cn('flex items-center gap-1.5 w-full px-2.5 py-1.5 rounded-lg text-sm font-semibold transition-colors duration-200',
                  pathname.startsWith('/tenant/settings')
                    ? 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300'
                    : 'text-foreground/90 hover:bg-accent hover:text-foreground')}>
                <Settings className="w-4 h-4 shrink-0" />
                <span className="flex-1 text-left">Settings</span>
                <ChevronDown className={cn('w-3 h-3 transition-transform', settingsOpen && 'rotate-180')} />
              </button>
              {settingsOpen && (
                <div className="ml-2 mt-0.5 space-y-0.5">
                  {SETTINGS_QUICK.filter(i => !i.adminOnly || isAdmin).map(item => {
                    const active = pathname === item.href;
                    return (
                      <Link prefetch={false} key={item.href} href={item.href} onClick={onMobileClose}
                        className={cn('block px-2.5 py-1.5 rounded-md text-sm font-bold transition-colors duration-200',
                          active
                            ? 'text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/30'
                            : 'text-foreground hover:text-foreground hover:bg-accent')}>
                        {item.label}
                      </Link>
                    );
                  })}
                  <Link prefetch={false} href="/tenant/settings" onClick={onMobileClose}
                    className="block px-2.5 py-1.5 rounded-md text-sm font-bold text-violet-600 hover:underline">
                    All settings →
                  </Link>
                </div>
              )}
            </div>
          </>
        )}
      </nav>

      {/* Footer */}
      <div className="p-2 border-t border-border space-y-0.5 shrink-0">
        {isSuperAdmin && (
          <Link prefetch={false} href="/superadmin/dashboard"
            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-sm font-bold text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/20 transition-colors">
            <Crown className="w-4 h-4" />Super Admin
          </Link>
        )}
        <div className="flex items-center gap-2 px-2.5 py-1 text-xs text-foreground/80 font-semibold">
          <Command className="w-3.5 h-3.5" />K  Quick search
        </div>
      </div>
    </aside>
  );
}
