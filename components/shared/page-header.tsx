/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface PageHeaderProps {
  /** The page title. Rendered as the page's single `<h1>`. */
  title: ReactNode;
  /** One line under the title saying what the page is for. */
  description?: ReactNode;
  /** Lucide icon shown in a tile beside the title. Decorative. */
  icon?: LucideIcon;
  /** A count or short label shown as a pill after the title (e.g. the record total). */
  badge?: ReactNode;
  /** Buttons and links for the page's main actions, right-aligned on wide screens. */
  actions?: ReactNode;
  /** Optional breadcrumb trail rendered above the title row. */
  breadcrumb?: ReactNode;
  /** Extra content under the description, e.g. an inline error for the page's read. */
  children?: ReactNode;
  className?: string;
}

/**
 * Shared title row for tenant pages (#5342). Every list page used to build its own
 * title, subtitle and action row (29 class combinations across ~170 `<h1>`s), so
 * pages looked unrelated. Colours come from the theme tokens (`primary`,
 * `muted-foreground`), so the tenant brand applies here without per-page classes.
 *
 * Render it once per page: it owns the page's only `<h1>`.
 */
export function PageHeader({
  title,
  description,
  icon: Icon,
  badge,
  actions,
  breadcrumb,
  children,
  className,
}: PageHeaderProps) {
  return (
    <header className={cn('space-y-2', className)}>
      {breadcrumb}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          {Icon && (
            <div
              data-testid="page-header-icon"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-xl font-bold tracking-tight text-foreground">{title}</h1>
              {badge !== undefined && badge !== null && (
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                  {badge}
                </span>
              )}
            </div>
            {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
