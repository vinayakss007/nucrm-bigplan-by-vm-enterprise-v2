/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useEffect } from 'react';
import { clientLogWarn } from '@/lib/client-logger';

export function ServiceWorkerRegistration() {
  useEffect(() => {
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      const handler = () => {
        navigator.serviceWorker.register('/sw.js', { scope: '/' })
          .catch(err => {
            clientLogWarn('service-worker:register', 'SW registration failed', err); // #4495: non-fatal, was bare console.error
          });
      };
      window.addEventListener('load', handler);
      return () => window.removeEventListener('load', handler);
    }
  }, []);

  return null;
}
