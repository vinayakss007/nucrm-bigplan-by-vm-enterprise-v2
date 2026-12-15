/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useEffect, useState } from 'react';
import { fetchJsonSafe } from '@/lib/fetch-json';

/**
 * Sidebar count for Next Actions (#4708), refreshed once a minute.
 *
 * Returns null until the first successful read; a failed read keeps the last
 * value (the page owns the failure state, the badge is only a hint).
 */
export function useNextActionsCount(): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const res = await fetchJsonSafe<{ data?: { total?: number } }>(
        '/api/tenant/next-actions',
        { credentials: 'include' },
      );
      if (alive && res.status === 'ok') setCount(res.data?.data?.total ?? 0);
    };
    void load();
    const timer = setInterval(() => { void load(); }, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  return count;
}
