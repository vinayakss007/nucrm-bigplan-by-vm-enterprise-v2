// @vitest-environment jsdom
/**
 * 2026-12-31 multi-user sim: industry template fields (e.g. real_estate's
 * "Listing URL") could be defined but no record page showed or edited them.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/fetch-json', () => ({ fetchJsonOrThrow: (...a: unknown[]) => fetchMock(...a) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import CustomFieldsPanel from '@/components/tenant/records/custom-fields-panel';

const FIELDS = {
  fields: {
    listing_url: { label: 'Listing URL', type: 'text', value: 'https://a.example' },
    property_type: { label: 'Property Type', type: 'select', options: ['House', 'Condo'], value: null },
    commission: { label: 'Commission', type: 'number', value: 900, calculated: true },
  },
};

beforeEach(() => { fetchMock.mockReset(); });

describe('CustomFieldsPanel', () => {
  it('shows the record\'s field values', async () => {
    fetchMock.mockResolvedValueOnce(FIELDS);
    render(<CustomFieldsPanel entityType="deal" entityId="d1" />);
    expect(await screen.findByText('Listing URL')).toBeTruthy();
    expect(screen.getByText('https://a.example')).toBeTruthy();
    expect(screen.getByText('900')).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toContain('action=values');
    expect(fetchMock.mock.calls[0][0]).toContain('entityType=deal');
  });

  it('renders nothing when the record has no fields', async () => {
    fetchMock.mockResolvedValueOnce({ fields: {} });
    const { container } = render(<CustomFieldsPanel entityType="contact" entityId="c1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="custom-fields-panel"]')).toBeNull();
  });

  it('saves only the changed values through set-bulk, and never sends calculated fields', async () => {
    fetchMock.mockResolvedValueOnce(FIELDS).mockResolvedValueOnce({}).mockResolvedValueOnce(FIELDS);
    render(<CustomFieldsPanel entityType="deal" entityId="d1" />);
    fireEvent.click(await screen.findByLabelText('Edit fields'));
    fireEvent.change(screen.getByLabelText('Property Type'), { target: { value: 'Condo' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toContain('action=set-bulk');
    expect(JSON.parse(init.body)).toEqual({ entityType: 'deal', entityId: 'd1', fields: { property_type: 'Condo' } });
  });
});
