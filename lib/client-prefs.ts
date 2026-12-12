/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { logError } from '@/lib/errors-client';

let cachedPrefs: Record<string, unknown> | null = null;
let prefsPromise: Promise<Record<string, unknown> | null> | null = null;

async function fetchPrefs(): Promise<Record<string, unknown>> {
  if (cachedPrefs) return cachedPrefs;
  if (!prefsPromise) {
    // Deadline: callers await this on user-action paths (e.g. confirming a
    // destructive action reads the pref first) — a hung preferences fetch
    // would freeze the action, not just the preferences.
    prefsPromise = fetch('/api/user/preferences', { signal: AbortSignal.timeout(30_000) })
      .then(r => r.ok ? r.json() : { preferences: {} })
      .then(d => {
        cachedPrefs = d.preferences ?? {};
        return cachedPrefs;
      })
      .catch((err) => {
        // Falling back to empty prefs is the right UX (the app stays usable and
        // callers apply their own defaults), but a fetch failure here previously
        // left no trace at all, so a broken /api/user/preferences looked
        // identical to "user has configured nothing".
        logError({ error: err, context: 'client-prefs:fetchPrefs' });
        // Do not cache the outage as "no preferences" for the rest of the session.
        prefsPromise = null;
        return {};
      });
  }
  const result = await prefsPromise;
  return result ?? {};
}

export async function getConfirmDestructivePref(): Promise<string> {
  const prefs = await fetchPrefs();
  const val = prefs.confirm_destructive;
  if (val === 'never' || val === 'danger_only') return val as string;
  return 'always';
}

export function clearPrefsCache(): void {
  cachedPrefs = null;
  prefsPromise = null;
}

if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  const channel = new BroadcastChannel('nucrm_auth');
  channel.addEventListener('message', (e) => {
    if (e.data === 'logout') clearPrefsCache();
  });
}

export async function getPref(key: string): Promise<unknown> {
  const prefs = await fetchPrefs();
  return prefs[key];
}
