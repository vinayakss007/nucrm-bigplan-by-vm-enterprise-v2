/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import type { WidgetProps } from '@/types/dashboard';
import { TrendingUp } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { StatCard } from './stat-card';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

export default function StatsPipelineWidget({ data }: WidgetProps) {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  return (
    <StatCard
      icon={TrendingUp}
      label="Open Pipeline"
      value={formatCurrency(data?.total ?? 0, workspaceCurrency)}
      sub={`${data?.openDealsCount ?? '—'} active deals`}
      color="bg-amber-50 dark:bg-amber-950/30 text-amber-600"
      href="/tenant/deals"
    />
  );
}
