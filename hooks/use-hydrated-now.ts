'use client';

import { useEffect, useState } from 'react';

export function useHydratedNow(): number | null {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    // #4108: relative-time labels only need minute granularity. A 1 Hz tick
    // re-rendered every widget (and 9 other pages) once a second for a label
    // that did not change; 30 s keeps the caveat current without the churn.
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  return now;
}
