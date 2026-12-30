/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';
import { ChevronRight, Home } from 'lucide-react';

/**
 * Automatic breadcrumb navigation based on URL path.
 *
 * Usage:
 *   <Breadcrumb /> — auto-generates from current URL
 *   <Breadcrumb items={[{ label: 'Contacts', href: '/tenant/contacts' }, { label: 'John Doe' }]} />
 *
 * Record names: the auto-generated trail shows a record id as "Detail". A
 * detail page names its own crumb with `useBreadcrumbLabel(name)` (client) or
 * `<BreadcrumbLabel label={name} />` (server page), so the trail reads
 * "Deals › Acme renewal". The label is held for the page's path only and is
 * cleared when the page unmounts, so it never leaks onto another route.
 */

interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface BreadcrumbProps {
  items?: BreadcrumbItem[];
  className?: string;
}

const PATH_LABELS: Record<string, string> = {
  tenant: 'Home',
  dashboard: 'Dashboard',
  contacts: 'Contacts',
  companies: 'Companies',
  deals: 'Deals',
  tasks: 'Tasks',
  leads: 'Leads',
  calendar: 'Calendar',
  invoices: 'Invoices',
  orders: 'Orders',
  contracts: 'Contracts',
  quotes: 'Quotes',
  subscriptions: 'Subscriptions',
  reports: 'Reports',
  analytics: 'Analytics',
  settings: 'Settings',
  automation: 'Automation',
  sequences: 'Sequences',
  tickets: 'Tickets',
  kb: 'Knowledge Base',
  meetings: 'Meetings',
  docs: 'API Docs',
  integrations: 'Integrations',
  modules: 'Modules',
  notifications: 'Notifications',
  search: 'Search',
  services: 'Services',
  forms: 'Forms',
  trash: 'Trash',
  general: 'General',
  profile: 'Profile',
  team: 'Team',
  billing: 'Billing',
  security: 'Security',
  roles: 'Roles',
  'api-keys': 'API Keys',
  webhooks: 'Webhooks',
  'custom-fields': 'Custom Fields',
  audit: 'Audit Log',
  backup: 'Backup',
  pipelines: 'Pipelines',
  builder: 'Builder',
  forecast: 'Forecast',
};

// ── Record-name override (one at a time: the mounted detail page) ──────────
export interface BreadcrumbLabelOverride {
  /** Path of the crumb to rename, e.g. `/tenant/deals/<id>`. */
  path: string;
  label: string;
}

const LABEL_MAX = 80;
let override: BreadcrumbLabelOverride | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const getOverride = () => override;
const getServerOverride = (): BreadcrumbLabelOverride | null => null;

/** Name the crumb for `path`. A blank label clears nothing and sets nothing. */
export function setBreadcrumbLabel(path: string, label: string | null | undefined): void {
  const clean = (label ?? '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
  if (!clean) return;
  if (override?.path === path && override.label === clean) return;
  override = { path, label: clean };
  notify();
}

/** Drop the override, but only if it still belongs to `path`. */
export function clearBreadcrumbLabel(path: string): void {
  if (override?.path !== path) return;
  override = null;
  notify();
}

/** Give the current page's crumb a display name (falls back to the URL-derived label). */
export function useBreadcrumbLabel(label: string | null | undefined): void {
  const pathname = usePathname();
  useEffect(() => {
    if (!pathname) return;
    setBreadcrumbLabel(pathname, label);
    return () => clearBreadcrumbLabel(pathname);
  }, [pathname, label]);
}

/** {@link useBreadcrumbLabel} for server-rendered pages. Renders nothing. */
export function BreadcrumbLabel({ label }: { label: string | null | undefined }) {
  useBreadcrumbLabel(label);
  return null;
}

/**
 * The auto-generated trail for `pathname`, with the override applied to the
 * crumb whose href matches its path. Without a matching override every crumb
 * keeps its URL-derived label ("Detail" for ids).
 */
export function resolveBreadcrumbs(pathname: string, labelOverride: BreadcrumbLabelOverride | null): BreadcrumbItem[] {
  const items = generateFromPath(pathname);
  if (!labelOverride) return items;
  return items.map(item => (item.href === labelOverride.path ? { ...item, label: labelOverride.label } : item));
}

/**
 * Settings pages render their own, richer trail (SettingsBreadcrumb in
 * app/tenant/settings/layout.tsx), so the global one stays out of the way.
 */
export function hasOwnBreadcrumb(pathname: string): boolean {
  return pathname === '/tenant/settings' || pathname.startsWith('/tenant/settings/');
}

export function Breadcrumb({ items, className = '' }: BreadcrumbProps) {
  const pathname = usePathname();
  const labelOverride = useSyncExternalStore(subscribe, getOverride, getServerOverride);

  // Auto-generate from pathname if no items provided
  if (!items && hasOwnBreadcrumb(pathname)) return null;
  const breadcrumbs = items || resolveBreadcrumbs(pathname, labelOverride);

  // Don't show breadcrumbs on dashboard (root)
  if (breadcrumbs.length <= 1) return null;

  return (
    <nav aria-label="Breadcrumb" className={`flex items-center gap-1.5 text-xs text-muted-foreground mb-4 ${className}`}>
      <Link
        href="/tenant/dashboard"
        aria-label="Dashboard home"
        className="flex items-center gap-1 hover:text-foreground transition-colors p-1 -ml-1 rounded"
      >
        <Home className="w-3 h-3" />
      </Link>

      {breadcrumbs.map((item, i) => (
        <span key={i} className="flex items-center gap-1.5">
          <ChevronRight className="w-3 h-3 text-muted-foreground/40" />
          {item.href && i < breadcrumbs.length - 1 ? (
            <Link
              href={item.href}
              className="hover:text-foreground transition-colors font-medium"
            >
              {item.label}
            </Link>
          ) : (
            <span className="text-foreground font-semibold truncate max-w-[200px]">
              {item.label}
            </span>
          )}
        </span>
      ))}
    </nav>
  );
}

function generateFromPath(pathname: string): BreadcrumbItem[] {
  const segments = pathname.split('/').filter(Boolean);

  // Skip 'tenant' prefix
  const startIndex = segments[0] === 'tenant' ? 1 : 0;
  const items: BreadcrumbItem[] = [];

  for (let i = startIndex; i < segments.length; i++) {
    const segment = segments[i]!;
    const label = PATH_LABELS[segment] || formatSegment(segment);
    const href = '/' + segments.slice(0, i + 1).join('/');

    items.push({ label, href });
  }

  return items;
}

function formatSegment(segment: string): string {
  // UUID-like segments → show as "Detail"
  if (segment.length > 20 && segment.includes('-')) return 'Detail';
  // Capitalize and replace dashes
  return segment
    .replace(/-/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}
