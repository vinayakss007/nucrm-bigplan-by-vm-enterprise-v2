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
    if (!('serviceWorker' in navigator) || process.env.NODE_ENV !== 'production') return;

    // A new worker calls skipWaiting + clients.claim. If the page keeps running
    // after that, it can mix freshly served HTML with JS chunks from the old
    // build (the old worker cached them), which crashes hydration with
    // "Something went wrong". Reload once when control changes.
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    const onControllerChange = () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    const handler = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .catch(err => {
          clientLogWarn('service-worker:register', 'SW registration failed', err); // #4495: non-fatal, was bare console.error
        });
    };
    window.addEventListener('load', handler);

    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      window.removeEventListener('load', handler);
    };
  }, []);

  return null;
}
