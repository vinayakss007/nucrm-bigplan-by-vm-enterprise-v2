/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import { getConfirmDestructivePref } from '@/lib/client-prefs';
import { confirmThen } from '@/components/ui/confirm-dialog';

export function useConfirmDestructive() {
  const [preference, setPreference] = useState<string>('always');
  const [loaded, setLoaded] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    getConfirmDestructivePref()
      .then(pref => {
        if (!mountedRef.current) return;
        setPreference(pref);
        setLoaded(true);
      })
      .catch(() => {
        // A failed prefs read must not leave confirmations disabled forever.
        if (!mountedRef.current) return;
        setPreference('always');
        setLoaded(true);
      });
    return () => { mountedRef.current = false; };
  }, []);

  const confirm = useCallback(async (
    message: string,
    action: () => void | Promise<void>,
    riskLevel: 'always' | 'danger_only' = 'danger_only'
  ): Promise<boolean> => {
    if (preference === 'never') {
      await action();
      return true;
    }
    if (preference === 'danger_only' && riskLevel === 'always') {
      await action();
      return true;
    }
    return confirmThen(message, action, riskLevel);
  }, [preference]);

  return { confirm, preference, loaded };
}
