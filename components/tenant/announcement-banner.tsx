/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
/**
 * Active platform announcements, at the top of the tenant app.
 *
 * The superadmin composer had no reader anywhere, so a published announcement
 * reached nobody. Dismissal is per-session (component state), not persisted:
 * the announcement stays until it expires or is deactivated.
 */
import { useState } from 'react';
import { useApiQuery } from '@/lib/query/client';
import { AlertTriangle, Info, Megaphone, Sparkles, X, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Announcement {
  id: string;
  title: string;
  content: string;
  type?: string | null;
}

const STYLES: Record<string, { box: string; icon: LucideIcon }> = {
  info: { box: 'border-blue-500/30 bg-blue-500/10 text-blue-800 dark:text-blue-300', icon: Info },
  warning: { box: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300', icon: AlertTriangle },
  update: { box: 'border-violet-500/30 bg-violet-500/10 text-violet-800 dark:text-violet-300', icon: Megaphone },
  feature: { box: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300', icon: Sparkles },
};

export default function AnnouncementBanner() {
  const [dismissed, setDismissed] = useState<string[]>([]);
  const { data, error } = useApiQuery<{ data?: Announcement[] }>(
    ['tenant', 'announcements'],
    '/api/tenant/announcements',
  );

  // A banner is not worth an error state of its own; the rest of the app shows
  // the outage where it matters.
  if (error) return null;

  const rows = (data?.data ?? []).filter((a) => !dismissed.includes(a.id));
  if (rows.length === 0) return null;

  return (
    <div className="space-y-2 mb-4">
      {rows.map((a) => {
        const cfg = STYLES[a.type ?? 'info'] ?? STYLES['info']!;
        const Icon = cfg.icon;
        return (
          <div key={a.id} role="status" className={cn('flex items-start gap-3 rounded-xl border px-4 py-3 text-sm', cfg.box)}>
            <Icon className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="font-semibold">{a.title}</p>
              <p className="text-xs opacity-80 whitespace-pre-wrap">{a.content}</p>
            </div>
            <button
              type="button"
              onClick={() => setDismissed((d) => [...d, a.id])}
              aria-label={`Dismiss announcement ${a.title}`}
              className="shrink-0 min-h-8 min-w-8 flex items-center justify-center rounded opacity-60 hover:opacity-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
