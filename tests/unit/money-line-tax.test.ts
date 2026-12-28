import { describe, it, expect } from 'vitest';
import { sumLineTax, sumLineItems, documentTotal } from '@/lib/money';

describe('sumLineTax (quote/invoice line taxes must reach the document total)', () => {
  const lines = [
    { quantity: 1, unit_price: 500000, tax_rate: 18 },
    { quantity: 1, unit_price: 25000, tax_rate: 18 },
  ];

  it('sums per-line tax: 525000 at 18% = 94500', () => {
    expect(sumLineTax(lines)).toBe(94500);
  });

  it('feeds documentTotal so the total is 619500, not 525000', () => {
    expect(documentTotal(sumLineItems(lines), 0, sumLineTax(lines))).toBe(619500);
  });

  it('handles mixed rates, quantities and rounding to cents', () => {
    expect(sumLineTax([{ quantity: 3, unit_price: 33.33, tax_rate: 5 }, { quantity: 1, unit_price: 100, tax_rate: 0 }])).toBe(5);
  });

  it('is 0 for lines with no tax rate and for no lines', () => {
    expect(sumLineTax([{ quantity: 2, unit_price: 10 }])).toBe(0);
    expect(sumLineTax([])).toBe(0);
  });
});
