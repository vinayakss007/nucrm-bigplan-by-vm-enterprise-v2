/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { NAV_LOCK_TEXT, type NavLockReason } from '@/lib/navigation/lock';
import type { NavItem } from './sidebar-nav';

/**
 * The pages merged into a sidebar door (Calendar → Meetings, Inbox → Emails,
 * Apps → Plugins, …), shown as indented links while the door or one of them
 * is the current page. A locked page keeps its lock and reason (#4619).
 */
export default function SidebarDoorLinks({ door, links, pathname, onNavigate }: {
  door: string;
  links: (NavItem & { locked?: NavLockReason })[];
  pathname: string;
  onNavigate?: () => void;
}) {
  const here = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  if (!links.length || !(here(door) || links.some(l => here(l.href)))) return null;
  return (
    <div className="ml-7 pl-2 border-l border-border space-y-0.5" aria-label="More in this section">
      {links.map(({ href, label, icon: Icon, locked }) => {
        if (locked && locked !== 'module') {
          return (
            <div key={href} aria-disabled="true" title={NAV_LOCK_TEXT[locked]}
              className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-muted-foreground cursor-not-allowed">
              <Icon className="w-4 h-4 shrink-0" /><span className="flex-1 truncate">{label}</span><Lock className="w-3 h-3" />
            </div>
          );
        }
        const active = here(href);
        return (
          <Link prefetch={false} key={href} href={locked ? '/tenant/modules' : href} onClick={onNavigate}
            title={locked ? NAV_LOCK_TEXT[locked] : undefined}
            aria-current={active ? 'page' : undefined}
            className={cn('flex items-center gap-2 px-2 py-1.5 rounded-md text-sm transition-colors',
              active ? 'text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/30' : 'text-foreground/80 hover:bg-accent hover:text-foreground',
              locked && 'text-muted-foreground')}>
            <Icon className="w-4 h-4 shrink-0" /><span className="flex-1 truncate">{label}</span>
            {locked && <Lock className="w-3 h-3" />}
          </Link>
        );
      })}
    </div>
  );
}
