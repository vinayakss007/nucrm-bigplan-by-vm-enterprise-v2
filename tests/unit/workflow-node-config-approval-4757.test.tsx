// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4757 — the approval node's config panel.
 *
 * Rendered directly instead of through the builder: @xyflow/react does not
 * emit measurable nodes under jsdom (see workflow-builder-api-shape-2805), and
 * the panel is the part that owns the approval fields.
 */
import { describe, it, expect, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WorkflowNodeConfigPanel } from '@/components/tenant/workflow-node-config';

const approvalNode = {
  id: 'ap',
  data: {
    label: 'Approval',
    nodeType: 'approval',
    config: { title: 'Big discount', approverRole: 'manager' },
  },
};

function renderPanel() {
  const onConfigChange = vi.fn();
  const onLabelChange = vi.fn();
  render(
    <WorkflowNodeConfigPanel
      node={approvalNode}
      onLabelChange={onLabelChange}
      onConfigChange={onConfigChange}
      onDelete={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  return { onConfigChange, onLabelChange };
}

describe('approval node config panel (#4757)', () => {
  it('shows the stored approval title and approver role', () => {
    renderPanel();
    expect(screen.getByLabelText('Approval title')).toHaveValue('Big discount');
    expect(screen.getByLabelText('Approver role')).toHaveValue('manager');
  });

  it('reports edits for each approval field', () => {
    const { onConfigChange } = renderPanel();

    fireEvent.change(screen.getByLabelText('Approval title'), { target: { value: 'Refund' } });
    expect(onConfigChange).toHaveBeenCalledWith('title', 'Refund');

    fireEvent.change(screen.getByLabelText('Approver role'), { target: { value: 'finance' } });
    expect(onConfigChange).toHaveBeenCalledWith('approverRole', 'finance');

    fireEvent.change(screen.getByLabelText('Approver user (optional)'), { target: { value: 'user-1' } });
    expect(onConfigChange).toHaveBeenCalledWith('approverUser', 'user-1');
  });

  it('does not render approval fields for another node kind', () => {
    render(
      <WorkflowNodeConfigPanel
        node={{ id: 'w', data: { label: 'Wait', nodeType: 'wait', config: {} } }}
        onLabelChange={vi.fn()}
        onConfigChange={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Approval title')).toBeNull();
    expect(screen.getByLabelText('Wait (seconds)')).toBeInTheDocument();
  });
});
