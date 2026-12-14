/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * #4495: this module used to carry its own divergent ErrorBoundary
 * implementation. The single implementation now lives in
 * components/shared/error-boundary.tsx (AppErrorBoundary — onError callback,
 * Next error digest, clientLogError routing); this file re-exports it under
 * the name existing imports use, plus the withErrorBoundary HOC.
 */
import type { ComponentType, ReactNode } from 'react';
import { AppErrorBoundary } from '@/components/shared/error-boundary';

export { AppErrorBoundary as ErrorBoundary } from '@/components/shared/error-boundary';

export function withErrorBoundary<P extends object>(
  ComponentToWrap: ComponentType<P>,
  fallback?: ReactNode
) {
  return function WrappedComponent(props: P) {
    return (
      <AppErrorBoundary fallback={fallback}>
        <ComponentToWrap {...props} />
      </AppErrorBoundary>
    );
  };
}
