/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
/**
 * UserPreferencesApplier
 * On mount: fetch /api/user/preferences and apply font_size, ui_density,
 * accent_color, reduce_motion, high_contrast as data-* attributes on <html>.
 * Listens for window event "nucrm:prefs-changed" so the Preferences page can
 * trigger a refresh without a full reload.
 */
import { useEffect } from 'react';
import { useTheme } from 'next-themes';
import { fetchJsonSafe } from '@/lib/fetch-json';
import { clientLogWarn } from '@/lib/client-logger';

const _KEYS = ['theme', 'font_size', 'ui_density', 'accent_color', 'reduce_motion', 'high_contrast', 'sidebar_default'] as const;

interface UserPrefs {
  theme?: string;
  font_size?: string;
  ui_density?: string;
  accent_color?: string;
  reduce_motion?: boolean;
  high_contrast?: boolean;
  sidebar_default?: string;
}

function applyToHtml(prefs: UserPrefs, setTheme?: (theme: string) => void) {
  if (prefs.theme && setTheme) setTheme(prefs.theme);
  if (typeof document === 'undefined') return;
  const html = document.documentElement;

  if (prefs.font_size)     html.setAttribute('data-font-size', String(prefs.font_size));
  if (prefs.ui_density)    html.setAttribute('data-density',   String(prefs.ui_density));
  // 'brand' (the default) clears the attribute so the BRAND tokens in
  // tailwind.config.ts apply; any other value is an explicit preset.
  if (prefs.accent_color === 'brand') html.removeAttribute('data-accent');
  else if (prefs.accent_color) html.setAttribute('data-accent', String(prefs.accent_color));

  // Boolean prefs always written so toggling off clears them
  html.setAttribute('data-reduce-motion', prefs.reduce_motion === true ? 'true' : 'false');
  html.setAttribute('data-high-contrast', prefs.high_contrast === true ? 'true' : 'false');

  // Sidebar default — applied ONCE per session if user hasn't manually toggled
  try {
    if (prefs.sidebar_default && !sessionStorage.getItem('nucrm.sidebar.touched')) {
      const wantCollapsed = prefs.sidebar_default === 'collapsed';
      localStorage.setItem('sidebar_collapsed', String(wantCollapsed));
    }
  } catch (e) { clientLogWarn('user-preferences:sidebar-storage', 'storage write failed, default kept', e); }
}

async function fetchAndApply(signal?: AbortSignal, setTheme?: (theme: string) => void) {
  try {
    const result = await fetchJsonSafe<{ preferences?: UserPrefs }>('/api/user/preferences', { cache: 'no-store', signal });
    if (result.status !== 'ok' || signal?.aborted) return;
    applyToHtml(result.data.preferences ?? {}, setTheme);
    // Cache a tiny copy so reload feels instant before the next fetch
    try { sessionStorage.setItem('nucrm.prefs.cache', JSON.stringify(result.data.preferences ?? {})); } catch (e) { clientLogWarn('user-preferences:cache-write', 'prefs cache write failed', e); }
  } catch (e) { clientLogWarn('user-preferences:fetch-apply', 'preferences fetch/apply failed', e); }
}

export default function UserPreferencesApplier() {
  const { setTheme } = useTheme();
  useEffect(() => {
    // Apply cached prefs immediately to avoid a flash
    try {
      const cached = sessionStorage.getItem('nucrm.prefs.cache');
      if (cached) applyToHtml(JSON.parse(cached), setTheme);
    } catch (e) { clientLogWarn('user-preferences:cache-read', 'cached preferences unreadable, defaults kept', e); }

    const controller = new AbortController();
    fetchAndApply(controller.signal, setTheme);

    const handler = () => fetchAndApply(undefined, setTheme);
    window.addEventListener('nucrm:prefs-changed', handler);
    return () => { window.removeEventListener('nucrm:prefs-changed', handler); controller.abort(); };
  }, [setTheme]);

  return null;
}
