// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4771 — the deals page only ever showed the default pipeline.
 *
 * The server page queried `pipelines.isDefault = true` for its stages and the
 * kanban groups deals by stage id, so a deal in any other pipeline was in no
 * column at all. The selector filters the stages to one pipeline and saves the
 * choice to the per-user preferences API.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const kanbanProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock('@/components/tenant/deals-kanban', () => ({
  default: (props: Record<string, unknown>) => {
    kanbanProps.current = props;
    return <div data-testid="kanban" />;
  },
}));
vi.mock('@/components/tenant/deals-data-table', () => ({
  default: () => <div data-testid="table" />,
}));
const errorToast = vi.fn();
vi.mock('react-hot-toast', () => ({ default: { error: (...a: unknown[]) => errorToast(...a) } }));

import DealsPageClient from '@/app/tenant/deals/deals-page-client';

const STAGES = [
  { id: 'a1', name: 'New', order: 1, pipelineId: 'pa' },
  { id: 'a2', name: 'Won', order: 2, pipelineId: 'pa' },
  { id: 'b1', name: 'Qualified', order: 1, pipelineId: 'pb' },
];
const PIPELINES = [
  { id: 'pa', name: 'Sales', isDefault: true },
  { id: 'pb', name: 'Partners', isDefault: false },
];
const BASE = {
  initialDeals: [],
  stages: STAGES,
  contacts: [],
  companies: [],
  teamMembers: [],
  permissions: { canCreate: true, canEdit: true, canDelete: true, canViewAll: true, canViewValue: true },
};

const fetchMock = vi.fn();

function renderPage(over: Record<string, unknown> = {}) {
  return render(
    <DealsPageClient {...BASE} pipelines={PIPELINES} savedPipelineId={null} defaultView="kanban" {...over} />,
  );
}

const kanbanStageIds = () => (kanbanProps.current!.stages as { id: string }[]).map((s) => s.id);

beforeEach(() => {
  kanbanProps.current = null;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deals pipeline selector (#4771)', () => {
  it('starts on the default pipeline', () => {
    renderPage();
    expect(kanbanStageIds()).toEqual(['a1', 'a2']);
  });

  it('shows another pipeline’s stages when it is selected', () => {
    renderPage();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'pb' } });
    expect(kanbanStageIds()).toEqual(['b1']);
  });

  it('persists the selection through the user preferences API', async () => {
    renderPage();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'pb' } });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/user/preferences');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ deals_pipeline_id: 'pb' });
  });

  it('starts on the saved pipeline, and falls back to the default when it is stale', () => {
    const { unmount } = renderPage({ savedPipelineId: 'pb' });
    expect(kanbanStageIds()).toEqual(['b1']);
    unmount();

    renderPage({ savedPipelineId: 'deleted-pipeline' });
    expect(kanbanStageIds()).toEqual(['a1', 'a2']);
  });

  it('keeps the choice visible when saving it fails, and says so', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'deals_pipeline_id must be a UUID' }) });
    renderPage();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'pb' } });

    expect(kanbanStageIds()).toEqual(['b1']);
    await waitFor(() => expect(errorToast).toHaveBeenCalled());
  });
});
