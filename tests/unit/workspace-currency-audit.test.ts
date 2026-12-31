/**
 * finder2 #9: the workspace currency (tenants.settings.default_currency, set by
 * POST /api/tenant/currency) was stored and never read. Every invoice took the
 * column default 'USD', the invoice HTML/PDF hard-coded USD and the quote HTML
 * printed a literal `$` with toLocaleString() (`$1,234.5`).
 *
 * Now new invoices and quotes are denominated in the workspace currency
 * (quotes record it in metadata.currency, having no column), and every
 * renderer formats amounts in the document's own currency. Stored amounts are
 * never converted.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p: string) => readFileSync(join(REPO, p), 'utf8');

const H = vi.hoisted(() => ({
  settings: { default_currency: 'EUR' } as Record<string, unknown> | null,
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  texts: [] as string[],
}));

// A drizzle-shaped fake: a select that asks for `settings` gets the tenant
// settings row; any other select gets the invoice/quote MAX(number) row.
vi.mock('@/drizzle/db', () => {
  const tableName = (t: unknown) =>
    (t as { [k: symbol]: string })[Symbol.for('drizzle:Name')] ?? '';
  const tx = {
    execute: async () => undefined,
    select: (fields?: Record<string, unknown>) => ({
      from: () => ({
        where: () =>
          Promise.resolve(fields && 'settings' in fields ? [{ settings: H.settings }] : [{ maxNum: 3 }]),
      }),
    }),
    insert: (table: unknown) => ({
      values: (v: unknown) => {
        const rows = Array.isArray(v) ? v : [v];
        for (const row of rows) H.inserts.push({ table: tableName(table), row: row as Record<string, unknown> });
        return { returning: async () => [{ id: 'doc-1', ...(rows[0] as Record<string, unknown>) }] };
      },
    }),
  };
  return {
    db: {
      select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      transaction: async (cb: (t: typeof tx) => unknown) => cb(tx),
    },
  };
});
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ tenantId: 'a1111111-1111-4111-8111-111111111111', userId: 'u-1', isSuperAdmin: false }),
  requireCsrf: () => null,
  requireModule: async () => null,
  requirePerm: () => null,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: async () => undefined }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(h: T) => h }));

// Records every string pdfkit is asked to draw.
vi.mock('pdfkit', () => {
  class FakeDoc {
    x = 50;
    y = 50;
    page = { width: 595, height: 842, margins: { top: 50, bottom: 50, left: 50, right: 50 } };
    private handlers: Record<string, Array<(arg?: unknown) => void>> = {};
    constructor() {
      return new Proxy(this, {
        get(target, prop, receiver) {
          if (prop in target) return Reflect.get(target, prop, receiver);
          return () => receiver;
        },
      });
    }
    text(value: unknown) { H.texts.push(String(value)); return this; }
    heightOfString() { return 12; }
    on(event: string, fn: (arg?: unknown) => void) { (this.handlers[event] ??= []).push(fn); return this; }
    end() {
      for (const fn of this.handlers['data'] ?? []) fn(Buffer.from('%PDF-fake'));
      for (const fn of this.handlers['end'] ?? []) fn();
    }
  }
  return { default: FakeDoc };
});

import {
  formatMoney,
  normalizeCurrencyCode,
  quoteCurrencyFromMetadata,
  workspaceCurrencyFromSettings,
} from '@/lib/currency';
import { renderInvoicePdf, renderQuotePdf } from '@/lib/pdf/render';
import { mapInvoiceToPdfData, mapQuoteToPdfData } from '@/lib/pdf/mappers';

beforeEach(() => {
  H.settings = { default_currency: 'EUR' };
  H.inserts = [];
  H.texts = [];
});

function post(url: string, body: unknown) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

describe('currency helpers', () => {
  it('normalises only supported ISO codes', () => {
    expect(normalizeCurrencyCode('eur')).toBe('EUR');
    expect(normalizeCurrencyCode(' INR ')).toBe('INR');
    expect(normalizeCurrencyCode('XYZ')).toBeNull();
    expect(normalizeCurrencyCode('')).toBeNull();
    expect(normalizeCurrencyCode(null)).toBeNull();
    expect(normalizeCurrencyCode(42)).toBeNull();
  });

  it('reads the workspace currency from tenants.settings.default_currency', () => {
    expect(workspaceCurrencyFromSettings({ default_currency: 'INR' })).toBe('INR');
    expect(workspaceCurrencyFromSettings({ default_currency: 'bogus' })).toBe('USD');
    expect(workspaceCurrencyFromSettings({})).toBe('USD');
    expect(workspaceCurrencyFromSettings(null)).toBe('USD');
  });

  it('a quote uses metadata.currency, else the workspace currency', () => {
    expect(quoteCurrencyFromMetadata({ currency: 'GBP' }, 'EUR')).toBe('GBP');
    expect(quoteCurrencyFromMetadata({}, 'EUR')).toBe('EUR');
    expect(quoteCurrencyFromMetadata(null, 'EUR')).toBe('EUR');
    expect(quoteCurrencyFromMetadata({ currency: 'nope' }, 'nope')).toBe('USD');
  });

  it('formats in the given currency with its own decimals', () => {
    expect(formatMoney('1234.5', 'EUR')).toBe('€1,234.50');
    expect(formatMoney(1234.5, 'USD')).toBe('$1,234.50');
    expect(formatMoney('1234.5', 'INR')).toBe('₹1,234.50');
    expect(formatMoney(1234, 'JPY')).toBe('¥1,234');
    expect(formatMoney(null, 'EUR')).toBe('€0.00');
    expect(formatMoney('abc', 'EUR')).toBe('€0.00');
    expect(formatMoney(5, 'XYZ')).toBe('$5.00');
  });
});

describe('PDF renderer uses the document currency', () => {
  it('an EUR invoice prints euro amounts with two decimals, and no dollars', async () => {
    await renderInvoicePdf(mapInvoiceToPdfData(
      { invoiceNumber: 'INV-1', subtotal: '1234.5', totalAmount: '1234.5', currency: 'EUR' },
      [{ description: 'Seat', quantity: '1', unitPrice: '1234.5', total: '1234.5' }],
      'Jane',
    ));
    const amounts = H.texts.filter((t) => /\d/.test(t) && /[€$]/.test(t));
    expect(amounts).toContain('€1,234.50');
    expect(amounts.some((t) => t.includes('$'))).toBe(false);
  });

  it('a quote prints its own currency', async () => {
    await renderQuotePdf(mapQuoteToPdfData(
      { id: '00000000-0000-4000-8000-000000000000', title: 'Q', totalAmount: '99', currency: 'GBP' },
      [{ description: 'x', quantity: '1', unitPrice: '99', total: '99' }],
    ));
    expect(H.texts).toContain('£99.00');
  });

  it('falls back to the ISO code where Helvetica has no glyph (rupee)', async () => {
    await renderInvoicePdf(mapInvoiceToPdfData(
      { totalAmount: '1500', currency: 'INR' }, [], '',
    ));
    expect(H.texts.some((t) => /^INR\s1,500\.00$/.test(t))).toBe(true);
    expect(H.texts.some((t) => t.includes('₹'))).toBe(false);
  });

  it('an invoice without a currency still renders as USD', async () => {
    await renderInvoicePdf(mapInvoiceToPdfData({ totalAmount: '10' }, [], ''));
    expect(H.texts).toContain('$10.00');
  });
});

describe('create routes default to the workspace currency', () => {
  it('POST /api/tenant/invoices stores currency = workspace currency', async () => {
    const { POST } = await import('@/app/api/tenant/invoices/route');
    const res = await POST(post('http://localhost/api/tenant/invoices', {
      issue_date: '2026-01-05',
      line_items: [{ description: 'Seat', quantity: 1, unit_price: 100 }],
    }));
    expect(res.status).toBe(201);
    const header = H.inserts.find((i) => i.table === 'invoices')!;
    expect(header.row.currency).toBe('EUR');
    // amounts are stored as computed, never converted
    expect(header.row.totalAmount).toBe('100.00');
  });

  it('POST /api/tenant/invoices falls back to USD when the workspace has none', async () => {
    H.settings = {};
    const { POST } = await import('@/app/api/tenant/invoices/route');
    await POST(post('http://localhost/api/tenant/invoices', {
      issue_date: '2026-01-05',
      line_items: [{ description: 'Seat', quantity: 1, unit_price: 100 }],
    }));
    expect(H.inserts.find((i) => i.table === 'invoices')!.row.currency).toBe('USD');
  });

  it('POST /api/tenant/quotes records the workspace currency in metadata', async () => {
    H.settings = { default_currency: 'INR' };
    const { POST } = await import('@/app/api/tenant/quotes/route');
    const res = await POST(post('http://localhost/api/tenant/quotes', {
      title: 'Annual plan',
      line_items: [{ description: 'Seat', quantity: 2, unit_price: 50 }],
    }));
    expect(res.status).toBeLessThan(300);
    const quote = H.inserts.find((i) => i.table === 'quotes')!;
    expect(quote.row.metadata).toEqual({ currency: 'INR' });
  });

  it('quote conversion and won-deal invoices carry the quote or workspace currency', () => {
    const convert = src('app/api/tenant/quotes/[id]/convert-to-invoice/route.ts');
    expect(convert).toContain('currency: quoteCurrencyFromMetadata(quote.metadata, workspaceCurrencyFromSettings(tenantRow?.settings))');
    const deal = src('lib/billing/deal-invoice.ts');
    expect(deal).toContain('quoteCurrencyFromMetadata(acceptedQuote.metadata, workspaceCurrency)');
    expect(deal).toMatch(/invoiceNumber,\n\s+currency,/);
  });
});

describe('HTML views no longer hard-code USD', () => {
  it('the invoice HTML view formats in invoice.currency', () => {
    const s = src('app/api/tenant/invoices/[id]/pdf/route.ts');
    expect(s).not.toContain("currency: 'USD'");
    expect(s).toContain('formatMoney(amount, currency)');
  });

  it('the quote HTML view drops the literal $ and toLocaleString()', () => {
    const s = src('app/api/tenant/quotes/[id]/pdf/route.ts');
    expect(s).not.toMatch(/\$\$\{/);
    expect(s).not.toContain('.toLocaleString()}');
    expect(s).toContain('quoteCurrencyFromMetadata(quote.metadata, workspaceCurrencyFromSettings(tenant?.settings))');
  });

  it('the portal invoice PDF selects invoices.currency', () => {
    expect(src('app/api/public/invoices/[id]/pdf/route.ts')).toContain('currency: invoices.currency');
  });
});
