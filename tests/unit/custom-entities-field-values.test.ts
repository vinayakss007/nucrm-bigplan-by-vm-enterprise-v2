/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { coerceFieldValue } from '@/lib/custom-entities/field-values';

describe('coerceFieldValue (#4627)', () => {
  it('turns a numeric string into a number and leaves an invalid one for the server to reject', () => {
    expect(coerceFieldValue('number', ' 42 ')).toBe(42);
    expect(coerceFieldValue('number', 'abc')).toBe('abc');
  });

  it('reads booleans from the select and passes checkbox booleans through', () => {
    expect(coerceFieldValue('boolean', 'true')).toBe(true);
    expect(coerceFieldValue('boolean', 'false')).toBe(false);
    expect(coerceFieldValue('boolean', true)).toBe(true);
  });

  it('parses JSON when it can and keeps the raw text when it cannot', () => {
    expect(coerceFieldValue('json', '{"a":1}')).toEqual({ a: 1 });
    expect(coerceFieldValue('json', '{not json')).toBe('{not json');
  });

  it('keeps text as typed, and an empty control as an empty string', () => {
    expect(coerceFieldValue('text', 'Acme Ltd')).toBe('Acme Ltd');
    expect(coerceFieldValue('email', '   ')).toBe('');
  });
});
