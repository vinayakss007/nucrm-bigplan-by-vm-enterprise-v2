// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import SubscriptionCancelDialog from '@/components/tenant/billing/subscription-cancel-dialog';

function renderDialog(onClose = vi.fn()) {
  render(
    <SubscriptionCancelDialog
      reason=""
      feedback=""
      onReasonChange={vi.fn()}
      onFeedbackChange={vi.fn()}
      submitting={false}
      onClose={onClose}
      onCancel={vi.fn()}
    />,
  );
  return onClose;
}

describe('#4103 SubscriptionCancelDialog dialog semantics', () => {
  it('renders a labelled dialog with associated form labels', async () => {
    renderDialog();

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Cancel Subscription' })).toBeTruthy();
    expect(screen.getByText('This action cannot be undone')).toBeTruthy();

    const reasonSelect = screen.getByLabelText('Reason for cancellation');
    const feedbackTextarea = screen.getByLabelText('Additional feedback (optional)');
    expect(reasonSelect.id).toBeTruthy();
    expect(feedbackTextarea.id).toBeTruthy();

    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it('calls onClose when Keep Subscription is activated', async () => {
    const onClose = renderDialog();
    screen.getByRole('button', { name: 'Keep Subscription' }).click();
    expect(onClose).toHaveBeenCalled();
  });
});
