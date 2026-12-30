// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/analytics/client', () => ({ track: vi.fn() }));
vi.mock('@/lib/fetch-json', () => ({
  fetchJsonSafe: vi.fn(async () => ({ status: 'ok', data: {} })),
  fetchJsonOrThrow: vi.fn(async () => ({})),
}));

import AuthLayout from '@/app/auth/layout';
import LoginForm from '@/app/auth/login/login-form';
import SignupPage from '@/app/auth/signup/page';

afterEach(() => cleanup());

describe('auth landmark and labels', () => {
  it('provides the main-content target used by the skip link', () => {
    render(<AuthLayout><p>Sign in form</p></AuthLayout>);
    const main = screen.getByRole('main');
    expect(main.id).toBe('main-content');
    expect(main.tabIndex).toBe(-1);
  });

  it('associates login labels with their inputs', () => {
    render(<LoginForm />);
    expect(screen.getByLabelText('Email address').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Password').tagName).toBe('INPUT');
  });

  it('associates signup labels with their inputs', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SignupPage />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText(/^Workspace name/).tagName).toBe('INPUT');
    expect(screen.getByLabelText('Full name').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Work email').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Password').tagName).toBe('INPUT');
  });
});
