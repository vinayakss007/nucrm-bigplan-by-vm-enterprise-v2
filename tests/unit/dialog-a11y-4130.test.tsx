// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ShortcutsModal } from '@/components/shared/shortcuts-modal';
import SubscriptionPlanComparison from '@/components/tenant/billing/subscription-plan-comparison';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4130: shared dialogs have names, modal semantics and keyboard behavior', () => {
  it('the shortcuts dialog is named, escapable and has a labelled close button', () => {
    const onOpenChange = vi.fn();
    render(<ShortcutsModal open onOpenChange={onOpenChange} />);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAccessibleName('Keyboard Shortcuts');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('button', { name: 'Close keyboard shortcuts' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('the plan comparison is a real dialog with focus containment and a 44px close target', () => {
    const onClose = vi.fn();
    render(
      <SubscriptionPlanComparison
        plans={[]}
        currentPrice={0}
        actionLoading={null}
        onUpgrade={vi.fn()}
        onDowngrade={vi.fn()}
        plansFailed={false}
        plansStale={false}
        plansReason=""
        onRetryPlans={vi.fn()}
        onClose={onClose}
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAccessibleName('Compare Plans');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    const close = screen.getByRole('button', { name: 'Close plan comparison' });
    expect(close.className).toMatch(/h-11 w-11/);

    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the command palette names its dialog and clears its search accessibly', () => {
    const palette = read('components', 'shared', 'command-palette.tsx');
    expect(palette).toMatch(/<DialogTitle className="sr-only">Command palette<\/DialogTitle>/);
    expect(palette).toMatch(/<DialogDescription className="sr-only">/);
    expect(palette).toMatch(/aria-label="Clear search"/);
    expect(palette).not.toMatch(/role="dialog"/);
  });

  it('no shared overlay relies on a bare labelled div', () => {
    for (const file of [
      ['components', 'shared', 'shortcuts-modal.tsx'],
      ['components', 'tenant', 'billing', 'subscription-plan-comparison.tsx'],
    ]) {
      expect(read(...file)).not.toMatch(/role="dialog"/);
    }
  });
});
