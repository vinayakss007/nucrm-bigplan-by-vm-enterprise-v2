/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useEffect, useRef } from 'react';

/**
 * Window event the header's "+ New" menu dispatches when the user is already
 * on the target list page. `router.push` to the same path with `?action=create`
 * does not remount the page, so the mount-time URL check below never re-runs;
 * the event lets the already-mounted page open its form instead.
 */
export const OPEN_CREATE_EVENT = 'nucrm:open-create';

export interface OpenCreateEventDetail {
  /** Pathname of the list page whose form should open, e.g. `/tenant/leads`. */
  path: string;
  /** The `action` value the page listens for (defaults to 'create'). */
  action?: string;
}

/**
 * Opens a list page's "create" form when the URL carries `?action=create`.
 *
 * The ⌘K command palette links its "New Contact / Deal / Company / Task /
 * Meeting" actions to `/tenant/<entity>?action=create`, but historically no
 * list page read that param — so the palette navigated but the create form
 * never opened (a silently broken quick-create). This hook closes that gap.
 *
 * On mount (and whenever the URL search string changes) it checks for
 * `action=create`; if present it calls `open()` once, then strips the param via
 * history.replaceState so a refresh / back-forward doesn't re-trigger the form
 * and the URL stays clean. `paramValue` defaults to 'create' but can be
 * overridden if a page wants a different trigger.
 *
 * Note: reads window.location directly (not useSearchParams) so it works
 * without a Suspense boundary and can safely strip the param in place.
 */
export function useOpenCreateParam(open: () => void, paramValue: string = 'create'): void {
  const opener = useRef(open);
  opener.current = open;
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    if (typeof window === 'undefined') return;

    const url = new URL(window.location.href);
    if (url.searchParams.get('action') !== paramValue) return;

    handled.current = true;
    opener.current();

    // Strip ?action= so a reload / share / back-nav doesn't reopen the form.
    url.searchParams.delete('action');
    const clean = url.pathname + (url.searchParams.toString() ? `?${url.searchParams}` : '') + url.hash;
    window.history.replaceState(window.history.state, '', clean);
  }, [paramValue]);

  // Same-page request from the "+ New" menu (see OPEN_CREATE_EVENT).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<OpenCreateEventDetail>).detail;
      if (!detail || detail.path !== window.location.pathname) return;
      if ((detail.action ?? 'create') !== paramValue) return;
      opener.current();
    };
    window.addEventListener(OPEN_CREATE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CREATE_EVENT, onOpen);
  }, [paramValue]);
}
