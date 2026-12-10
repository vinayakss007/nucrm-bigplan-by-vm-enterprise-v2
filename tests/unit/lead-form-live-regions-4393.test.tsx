// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4393 — the public lead form's outcome must be announced, not only painted.
 *
 * The validation/refusal error rendered as a plain <div>, so a screen-reader
 * user who submitted the form heard nothing; the success panel likewise
 * replaced the form with a bare heading. Both now carry live-region roles:
 * `role="alert"` for the error, `role="status"` for the confirmation.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/fetch-json', () => ({
  fetchJsonOrThrow: fetchMock,
}));

import LeadCaptureForm from '@/components/shared/simple-lead-form';

const TENANT_ID = '10000000-0000-4000-8000-000000000001';

function fillValidForm() {
  fireEvent.change(screen.getByLabelText(/First Name/), { target: { value: 'Ada' } });
  fireEvent.change(screen.getByLabelText(/Last Name/), { target: { value: 'Lovelace' } });
  fireEvent.change(screen.getByLabelText(/Email/), { target: { value: 'ada@example.com' } });
}

function submit(container: HTMLElement) {
  const form = container.querySelector('form');
  expect(form).not.toBeNull();
  fireEvent.submit(form as HTMLFormElement);
}

describe('#4393 lead form live regions', () => {
  it('announces a validation failure through an alert region', () => {
    const { container } = render(<LeadCaptureForm tenantId={TENANT_ID} />);
    submit(container);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('First name is required');
  });

  it('announces a refused submit with the server message', async () => {
    fetchMock.mockRejectedValue(new Error('This organization is not accepting leads'));
    const { container } = render(<LeadCaptureForm tenantId={TENANT_ID} />);
    fillValidForm();
    submit(container);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This organization is not accepting leads');
  });

  it('announces success through a status region', async () => {
    fetchMock.mockResolvedValue({});
    const { container } = render(<LeadCaptureForm tenantId={TENANT_ID} />);
    fillValidForm();
    submit(container);
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('Thank You!');
  });
});
