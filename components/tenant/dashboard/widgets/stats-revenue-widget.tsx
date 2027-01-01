/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import type { WidgetProps } from '@/types/dashboard';
import { DollarSign } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { StatCard } from './stat-card';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

export default function StatsRevenueWidget({ data }: WidgetProps) {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  return (
    <StatCard
      icon={DollarSign}
      label="Won This Month"
      value={formatCurrency(data?.wonThisMonth ?? 0, workspaceCurrency)}
      sub="Revenue closed"
      color="bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600"
      href="/tenant/deals"
    />
  );
}
