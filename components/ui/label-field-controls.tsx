/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { Children, cloneElement, isValidElement, type ReactNode } from 'react';

/**
 * Pair a settings `Field`'s <label htmlFor> with the control it wraps (#4104).
 * Native controls receive the matching `id`; composite controls (select
 * wrappers, segmented button groups) receive an accessible name instead.
 */
export function labelFieldControl(id: string, label: string, children: ReactNode) {
  return Children.map(children, child => {
    if (!isValidElement<{ id?: string; 'aria-label'?: string; role?: string }>(child)) return child;
    if (typeof child.type === 'string' && ['input', 'select', 'textarea'].includes(child.type)) {
      return cloneElement(child, { id: child.props.id ?? id });
    }
    return cloneElement(child, {
      'aria-label': child.props['aria-label'] ?? label,
      role: child.props.role ?? 'group',
    });
  });
}
