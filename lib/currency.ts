/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Multi-Currency Engine
 *
 * Provides currency conversion, exchange rate fetching, formatting,
 * and supported currencies list. Rates are cached in-memory with 1h TTL.
 */

export interface ExchangeRateCache {
  rates: Record<string, number>;
  baseCurrency: string;
  fetchedAt: number;
}

export interface CurrencyInfo {
  code: string;
  name: string;
  symbol: string;
  decimalPlaces: number;
}

// In-memory cache with 1h TTL
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
let rateCache: ExchangeRateCache | null = null;

/**
 * Supported currencies (30+ major currencies)
 */
export const SUPPORTED_CURRENCIES: CurrencyInfo[] = [
  { code: 'USD', name: 'US Dollar', symbol: '$', decimalPlaces: 2 },
  { code: 'EUR', name: 'Euro', symbol: '\u20AC', decimalPlaces: 2 },
  { code: 'GBP', name: 'British Pound', symbol: '\u00A3', decimalPlaces: 2 },
  { code: 'INR', name: 'Indian Rupee', symbol: '\u20B9', decimalPlaces: 2 },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimalPlaces: 2 },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$', decimalPlaces: 2 },
  { code: 'JPY', name: 'Japanese Yen', symbol: '\u00A5', decimalPlaces: 0 },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '\u00A5', decimalPlaces: 2 },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', decimalPlaces: 2 },
  { code: 'NZD', name: 'New Zealand Dollar', symbol: 'NZ$', decimalPlaces: 2 },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', decimalPlaces: 2 },
  { code: 'HKD', name: 'Hong Kong Dollar', symbol: 'HK$', decimalPlaces: 2 },
  { code: 'SEK', name: 'Swedish Krona', symbol: 'kr', decimalPlaces: 2 },
  { code: 'NOK', name: 'Norwegian Krone', symbol: 'kr', decimalPlaces: 2 },
  { code: 'DKK', name: 'Danish Krone', symbol: 'kr', decimalPlaces: 2 },
  { code: 'ZAR', name: 'South African Rand', symbol: 'R', decimalPlaces: 2 },
  { code: 'MXN', name: 'Mexican Peso', symbol: '$', decimalPlaces: 2 },
  { code: 'BRL', name: 'Brazilian Real', symbol: 'R$', decimalPlaces: 2 },
  { code: 'AED', name: 'UAE Dirham', symbol: 'AED', decimalPlaces: 2 },
  { code: 'SAR', name: 'Saudi Riyal', symbol: 'SAR', decimalPlaces: 2 },
  { code: 'KRW', name: 'South Korean Won', symbol: '\u20A9', decimalPlaces: 0 },
  { code: 'THB', name: 'Thai Baht', symbol: '\u0E3F', decimalPlaces: 2 },
  { code: 'MYR', name: 'Malaysian Ringgit', symbol: 'RM', decimalPlaces: 2 },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', decimalPlaces: 0 },
  { code: 'PHP', name: 'Philippine Peso', symbol: '\u20B1', decimalPlaces: 2 },
  { code: 'PLN', name: 'Polish Zloty', symbol: 'z\u0142', decimalPlaces: 2 },
  { code: 'TRY', name: 'Turkish Lira', symbol: '\u20BA', decimalPlaces: 2 },
  { code: 'RUB', name: 'Russian Ruble', symbol: '\u20BD', decimalPlaces: 2 },
  { code: 'CZK', name: 'Czech Koruna', symbol: 'K\u010D', decimalPlaces: 2 },
  { code: 'HUF', name: 'Hungarian Forint', symbol: 'Ft', decimalPlaces: 0 },
  { code: 'ILS', name: 'Israeli Shekel', symbol: '\u20AA', decimalPlaces: 2 },
  { code: 'CLP', name: 'Chilean Peso', symbol: '$', decimalPlaces: 0 },
  { code: 'ARS', name: 'Argentine Peso', symbol: '$', decimalPlaces: 2 },
];

/**
 * Get supported currencies list
 */
export function getSupportedCurrencies(): CurrencyInfo[] {
  return SUPPORTED_CURRENCIES;
}

/**
 * Fetch latest exchange rates from external API
 */
export async function fetchLatestRates(baseCurrency: string = 'USD'): Promise<Record<string, number>> {
  const apiKey = process.env['EXCHANGE_RATE_API_KEY'] || 'demo';
  const url = `https://v6.exchangerate-api.com/v6/${apiKey}/latest/${baseCurrency}`;

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      throw new Error(`Exchange rate API returned ${response.status}`);
    }
    const data = await response.json();
    if (data.result !== 'success') {
      throw new Error(`Exchange rate API error: ${data['error-type'] || 'unknown'}`);
    }

    const rates: Record<string, number> = data.conversion_rates || {};

    // Update cache
    rateCache = {
      rates,
      baseCurrency,
      fetchedAt: Date.now(),
    };

    return rates;
  } catch (error) {
    // If fetch fails, return cached rates if available
    if (rateCache && rateCache.baseCurrency === baseCurrency) {
      return rateCache.rates;
    }
    throw error;
  }
}

/**
 * Get exchange rate between two currencies.
 * Uses in-memory cache with 1h TTL.
 */
export async function getExchangeRate(from: string, to: string): Promise<number> {
  if (from === to) return 1;

  // Check cache freshness
  const now = Date.now();
  if (!rateCache || (now - rateCache.fetchedAt) > CACHE_TTL_MS) {
    await fetchLatestRates('USD');
  }

  if (!rateCache) {
    throw new Error('Unable to fetch exchange rates');
  }

  const fromRate = rateCache.rates[from];
  const toRate = rateCache.rates[to];

  if (!fromRate || !toRate) {
    throw new Error(`Unsupported currency pair: ${from}/${to}`);
  }

  // Cross-rate calculation: to_rate / from_rate
  return toRate / fromRate;
}

/**
 * Convert amount from one currency to another
 */
export async function convertAmount(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  _date?: string
): Promise<{ convertedAmount: number; rate: number }> {
  if (fromCurrency === toCurrency) {
    return { convertedAmount: amount, rate: 1 };
  }

  const rate = await getExchangeRate(fromCurrency, toCurrency);

  // Look up the target currency's decimal places for correct rounding
  const targetCurrency = SUPPORTED_CURRENCIES.find(c => c.code === toCurrency);
  const decimalPlaces = targetCurrency?.decimalPlaces ?? 2;
  const factor = Math.pow(10, decimalPlaces);
  const convertedAmount = Math.round(amount * rate * factor) / factor;

  return { convertedAmount, rate };
}

/**
 * Format currency amount with locale-aware formatting
 */
export function formatCurrency(
  amount: number,
  currencyCode: string,
  locale: string = 'en-US'
): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currencyCode,
    }).format(amount);
  } catch {
    // Fallback to default on corrupted storage data
    const info = SUPPORTED_CURRENCIES.find(c => c.code === currencyCode);
    const symbol = info?.symbol || currencyCode;
    return `${symbol}${amount.toFixed(info?.decimalPlaces ?? 2)}`;
  }
}

/** Currency used when neither the document nor the workspace names one. */
export const DEFAULT_CURRENCY = 'USD';

/**
 * Upper-cases a stored or submitted currency code and returns it only when it
 * is one of SUPPORTED_CURRENCIES; anything else (null, '', 'usd ', 'XYZ')
 * gives null so callers fall back instead of rendering a bad code.
 */
export function normalizeCurrencyCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return SUPPORTED_CURRENCIES.some(c => c.code === code) ? code : null;
}

/**
 * The workspace currency: `tenants.settings.default_currency`, the single
 * stored key (#5402). POST /api/tenant/currency, the general settings page
 * (PATCH /api/tenant/workspace) and the localization page
 * (PATCH /api/tenant/admin/localization) all write it. New invoices and quotes
 * are denominated in it (finder2 #9).
 *
 * Before #5402 the general page wrote `settings.currency` and the localization
 * page wrote `settings.localization.currency`, which nothing priced in. There
 * is no data migration: while `default_currency` is unset, this reads the old
 * keys instead (localization first, as that page labelled its field "Used for
 * new deals and invoices", then the general one). The next save from any of
 * the three writers sets `default_currency`, after which the old keys are
 * ignored. Falls back to USD when nothing valid is stored.
 */
export function workspaceCurrencyFromSettings(settings: unknown): string {
  if (!settings || typeof settings !== 'object') return DEFAULT_CURRENCY;
  const s = settings as Record<string, unknown>;
  const current = normalizeCurrencyCode(s['default_currency']);
  if (current) return current;
  if (s['default_currency'] !== undefined && s['default_currency'] !== null) return DEFAULT_CURRENCY;
  const loc = s['localization'];
  const legacyLoc = loc && typeof loc === 'object' ? (loc as Record<string, unknown>)['currency'] : undefined;
  return normalizeCurrencyCode(legacyLoc) ?? normalizeCurrencyCode(s['currency']) ?? DEFAULT_CURRENCY;
}

/**
 * A quote's currency. The quotes table has no currency column, so a quote
 * records it in `metadata.currency` when it is created. Older quotes without
 * one use the workspace currency (`fallback`).
 */
export function quoteCurrencyFromMetadata(metadata: unknown, fallback: string): string {
  const stored = metadata && typeof metadata === 'object'
    ? (metadata as Record<string, unknown>)['currency']
    : undefined;
  return normalizeCurrencyCode(stored) ?? normalizeCurrencyCode(fallback) ?? DEFAULT_CURRENCY;
}

/**
 * Formats a document amount in the document's own currency. Accepts the
 * string form Postgres decimals arrive in; null or unparseable amounts render
 * as 0. An unknown code falls back to USD rather than throwing.
 */
export function formatMoney(amount: unknown, currency: string | null | undefined, locale = 'en-US'): string {
  const num = typeof amount === 'number' ? amount : parseFloat(String(amount ?? '0'));
  const safe = Number.isFinite(num) ? num : 0;
  return formatCurrency(safe, normalizeCurrencyCode(currency) ?? DEFAULT_CURRENCY, locale);
}

/**
 * Clear the rate cache (useful for testing)
 */
export function clearRateCache(): void {
  rateCache = null;
}

/**
 * Set rate cache directly (useful for testing and seeding)
 */
export function setRateCache(cache: ExchangeRateCache): void {
  rateCache = cache;
}
