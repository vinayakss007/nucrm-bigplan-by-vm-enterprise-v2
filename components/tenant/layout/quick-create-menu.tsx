/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Plus, Users, Building2, TrendingUp, UserCheck, CheckSquare, LifeBuoy, FileText, Receipt,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useModules } from '@/lib/modules/client-gate';
import { OPEN_CREATE_EVENT, type OpenCreateEventDetail } from '@/hooks/use-open-create-param';
import { quickCreateHref, visibleQuickCreateItems } from '@/lib/navigation/quick-create';
import { OPEN_QUICK_CREATE_EVENT } from '@/components/shared/use-hotkeys';

const ICONS: Record<string, LucideIcon> = {
  contact: Users, company: Building2, deal: TrendingUp, lead: UserCheck,
  task: CheckSquare, ticket: LifeBuoy, quote: FileText, invoice: Receipt,
};

export default function QuickCreateMenu({ permissions, isAdmin }: {
  permissions?: Record<string, boolean> | null; isAdmin?: boolean;
}) {
  const router = useRouter();
  const { hasModule } = useModules();
  const [open, setOpen] = useState(false);

  const items = useMemo(
    () => visibleQuickCreateItems({ hasModule, isAdmin: !!isAdmin, permissions }),
    [hasModule, isAdmin, permissions],
  );

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_QUICK_CREATE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_QUICK_CREATE_EVENT, onOpen);
  }, []);

  if (items.length === 0) return null;

  const choose = (path: string, href: string) => {
    // Already on the list page: a push to the same path does not remount it,
    // so ask the mounted page to open its form instead.
    if (window.location.pathname === path) {
      window.dispatchEvent(new CustomEvent<OpenCreateEventDetail>(OPEN_CREATE_EVENT, { detail: { path } }));
    } else {
      router.push(href);
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Create new record"
          title="Create new (N N)"
          data-testid="quick-create-trigger"
          className="min-h-11 min-w-11 sm:min-w-0 flex items-center justify-center gap-1.5 sm:px-3 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">New</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Create new</DropdownMenuLabel>
        {items.map(item => {
          const Icon = ICONS[item.id] ?? Plus;
          return (
            <DropdownMenuItem
              key={item.id}
              data-testid={`quick-create-${item.id}`}
              onSelect={() => choose(item.path, quickCreateHref(item))}
              className="gap-2 cursor-pointer"
            >
              <Icon className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
              {item.label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
