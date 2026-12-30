/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useCallback } from 'react';
import { WidgetGrid } from '@/components/tenant/dashboard/widget-grid';
import { getPlanDefaultLayout } from '@/lib/dashboard/layout-defaults';
import { fetchJsonSafe } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import type { DashboardLayout } from '@/types/dashboard';
import { Users, Handshake, FileText, Zap, ArrowRight } from 'lucide-react';
import Link from 'next/link';

function DashboardEmptyState() {
  // UX audit (flow ★1): each button opens its create flow, not the bare list.
  const quickActions = [
    { label: 'Add your first contact', href: '/tenant/contacts?action=create', icon: Users, color: 'bg-violet-50 dark:bg-violet-950/30 text-violet-600' },
    { label: 'Create a deal', href: '/tenant/deals?action=create', icon: Handshake, color: 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600' },
    { label: 'Draft a quote', href: '/tenant/quotes?new=1', icon: FileText, color: 'bg-amber-50 dark:bg-amber-950/30 text-amber-600' },
    { label: 'Set up an automation', href: '/tenant/automation/builder', icon: Zap, color: 'bg-blue-50 dark:bg-blue-950/30 text-blue-600' },
  ];
  return (
    <div className="admin-card p-8 flex flex-col items-center justify-center gap-4 text-center">
      <div className="w-14 h-14 rounded-2xl bg-muted/40 flex items-center justify-center">
        <Zap className="w-7 h-7 text-muted-foreground/50" />
      </div>
      <div>
        <h2 className="text-lg font-bold">Welcome to your CRM</h2>
        <p className="text-sm text-muted-foreground/70 mt-1 max-w-md">
          Your dashboard is empty. Get started by adding contacts, creating deals, or setting up automations.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2 w-full max-w-lg">
        {quickActions.map((action) => (
          <Link
            key={action.href}
            href={action.href}
            className="flex items-center gap-3 p-3 rounded-lg border border-border/50 hover:border-border hover:bg-muted/20 transition-all group"
          >
            <div className={`w-9 h-9 rounded-lg flex items-center justify-center shadow-inner ${action.color}`}>
              <action.icon className="w-4 h-4" />
            </div>
            <span className="text-xs font-semibold text-foreground/80 group-hover:text-foreground transition-colors">{action.label}</span>
            <ArrowRight className="w-3 h-3 text-muted-foreground/40 ml-auto group-hover:text-foreground/60 transition-colors" />
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function DashboardClient({ tenantId, userId, planName, isAdmin }: {
  tenantId: string; userId: string; planName: string; isAdmin: boolean;
}) {
  const [layout, setLayout] = useState<DashboardLayout | null>(null);
  const [loadingLayout, setLoadingLayout] = useState(true);
  const [isEmpty, setIsEmpty] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchLayout = useCallback(async (signal?: AbortSignal) => {
    const result = await fetchJsonSafe<{ layout?: DashboardLayout }>(
      '/api/tenant/dashboard/layout', { credentials: 'include', signal });
    if (result.status === 'ok' && result.data.layout) {
      setLayout(result.data.layout);
    } else {
      // #3408: a refused read is not "no saved layout". Use the plan default,
      // but keep the failure visible in the banner.
      setLayout(getPlanDefaultLayout(planName));
      if (result.status === 'error') setLoadError(result.message);
    }
    setLoadingLayout(false);
  }, [planName]);

  const fetchStats = useCallback(async (signal?: AbortSignal) => {
    const result = await fetchJsonSafe<{ data?: { count?: number; companyCount?: number } }>(
      '/api/tenant/dashboard/widgets/stats/contacts', { credentials: 'include', signal });
    if (result.status === 'ok') {
      const d = (result.data.data ?? result.data) as { count?: number; companyCount?: number };
      setIsEmpty((d?.count ?? 0) === 0 && (d?.companyCount ?? 0) === 0);
    } else if (result.status === 'error') {
      // #3408: an error body used to fall through to count=0, rendering the
      // "no contacts yet" onboarding screen over an outage.
      setLoadError(result.message);
      setIsEmpty(null);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchLayout(controller.signal);
    fetchStats(controller.signal);
    return () => controller.abort();
  }, [fetchLayout, fetchStats]);

  useEffect(() => {
    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        fetchLayout();
        fetchStats();
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, [fetchLayout, fetchStats]);

  if (loadingLayout) {
    return (
      <div className="space-y-4 animate-fade-in w-full">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">Dashboard</h1>
          <p className="text-sm font-semibold text-foreground/70 capitalize">{planName} plan</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-32 rounded-lg bg-muted/30 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 animate-fade-in w-full">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">Dashboard</h1>
        <p className="text-sm font-semibold text-foreground/70 capitalize">{planName} plan</p>
      </div>
      {/* #5252: no first-run onboarding UI; new users land on a clean dashboard. */}
      {loadError ? (
        <InlineErrorState
          message={`Could not load dashboard data — this is a failed request, not an empty workspace. (${loadError})`}
          onRetry={() => { setLoadError(null); void fetchLayout(); void fetchStats(); }}
        />
      ) : isEmpty === true ? (
        <DashboardEmptyState />
      ) : (
        <WidgetGrid
          layout={layout ?? []}
          tenantId={tenantId}
          userId={userId}
          isAdmin={isAdmin}
        />
      )}
    </div>
  );
}
