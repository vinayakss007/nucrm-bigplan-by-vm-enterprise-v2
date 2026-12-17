// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4845 — a required checkbox on the public form could never validate.
 *
 * The public renderer sent every field through one generic <input> and stored
 * `e.target.value`. For a checkbox that is the value ATTRIBUTE ('' here), not
 * the checked state, so checking the box stored '' and both the client schema
 * and the server required check read it as missing. The tenant page and embed
 * widget post a boolean instead, and the server counted `false` as present, so
 * an unchecked required checkbox passed there.
 *
 * The contract fixed here:
 *   - the public renderer stores the checked state (boolean) for checkboxes;
 *   - a required checkbox validates only when checked, and an unchecked one is
 *     rejected with the field's label;
 *   - the server required check is type-aware: `false` / '' / [] are missing,
 *     while `0` stays a real answer for a number field.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { findMissingRequiredFields } from '@/lib/forms/field-shape';
import { buildPublicFormSchema, validateForm } from '@/lib/validation/forms';

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/fetch-json', () => ({
  fetchJsonOrThrow: fetchMock,
}));

import PublicFormClient from '@/app/forms/public/[id]/public-form-client';

const FORM_ID = '0f9d0000-0000-4000-8000-000000000001';

const checkboxForm = {
  id: FORM_ID,
  fields: [
    { key: 'name', label: 'Name', type: 'text', required: true },
    { key: 'agree', label: 'I agree', type: 'checkbox', required: true },
  ],
};

function submit(container: HTMLElement) {
  const form = container.querySelector('form');
  expect(form).not.toBeNull();
  fireEvent.submit(form as HTMLFormElement);
}

function fillName() {
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Ada' } });
}

describe('#4845 public form required checkbox', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true });
  });

  it('posts the checked state (true), not the value attribute', async () => {
    const { container } = render(<PublicFormClient form={checkboxForm} />);
    fillName();
    fireEvent.click(screen.getByLabelText(/I agree/));
    submit(container);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toBe('/api/forms/submit');
    expect(JSON.parse(init.body)).toEqual({
      form_id: FORM_ID,
      data: { name: 'Ada', agree: true },
    });
  });

  it('rejects an unchecked required checkbox with the field name and never posts', () => {
    const { container } = render(<PublicFormClient form={checkboxForm} />);
    fillName();
    submit(container);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText('I agree is required')).toBeTruthy();
  });
});

describe('#4845 buildPublicFormSchema checkbox shapes', () => {
  const schema = buildPublicFormSchema([
    { key: 'agree', label: 'I agree', type: 'checkbox', required: true },
    { key: 'newsletter', label: 'Newsletter', type: 'checkbox', required: false },
  ]);

  it('accepts a checked required checkbox', () => {
    expect(schema.safeParse({ agree: true }).success).toBe(true);
  });

  it('rejects an unchecked/missing/empty required checkbox with the label', () => {
    for (const values of [{}, { agree: false }, { agree: '' }]) {
      const res = validateForm(schema, values);
      expect(res.success).toBe(false);
      if (!res.success) expect(res.errors.agree).toBe('I agree is required');
    }
  });

  it('leaves an optional checkbox optional', () => {
    expect(schema.safeParse({ agree: true }).success).toBe(true);
    expect(schema.safeParse({ agree: true, newsletter: false }).success).toBe(true);
    expect(schema.safeParse({ agree: true, newsletter: true }).success).toBe(true);
  });
});

describe('#4845 findMissingRequiredFields is type-aware', () => {
  it('counts an unchecked required checkbox as missing, a checked one as present', () => {
    const fields = [{ key: 'agree', label: 'I agree', type: 'checkbox', required: true }];
    expect(findMissingRequiredFields(fields, {})).toEqual(['I agree']);
    expect(findMissingRequiredFields(fields, { agree: false })).toEqual(['I agree']);
    expect(findMissingRequiredFields(fields, { agree: true })).toEqual([]);
  });

  it('keeps 0 as a real answer for a required number', () => {
    const fields = [{ key: 'count', label: 'Count', type: 'number', required: true }];
    expect(findMissingRequiredFields(fields, { count: 0 })).toEqual([]);
  });

  it('counts an empty multi-value answer as missing', () => {
    const fields = [{ key: 'topics', label: 'Topics', type: 'multiselect', required: true }];
    expect(findMissingRequiredFields(fields, { topics: [] })).toEqual(['Topics']);
    expect(findMissingRequiredFields(fields, { topics: ['billing'] })).toEqual([]);
  });
});
