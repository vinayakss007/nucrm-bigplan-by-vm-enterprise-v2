// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * The Razorpay checkout loader.
 *
 * The billing page opens checkout only after this resolves, so the loader has
 * to (a) skip the network when the global already exists, (b) share one script
 * across concurrent clicks, and (c) leave a retry possible after a failed
 * load. The last one had a real defect: the failed <script> stayed in the DOM,
 * and the next call attached listeners to it instead of injecting a fresh one,
 * so the retry never settled.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const SRC = 'https://checkout.razorpay.com/v1/checkout.js';

type WindowWithRazorpay = Window & { Razorpay?: new () => { open: () => void } };
const win = () => window as unknown as WindowWithRazorpay;
const scripts = () => document.querySelectorAll<HTMLScriptElement>(`script[src="${SRC}"]`);
const latestScript = () => scripts()[scripts().length - 1] ?? null;

beforeEach(() => {
  vi.resetModules();
  delete win().Razorpay;
  for (const s of Array.from(scripts())) s.remove();
});

afterEach(() => {
  delete win().Razorpay;
  for (const s of Array.from(scripts())) s.remove();
});

describe('loadRazorpayCheckout', () => {
  it('resolves immediately when the global is already present', async () => {
    win().Razorpay = class { open() {} };
    const { loadRazorpayCheckout } = await import('@/lib/billing/razorpay-checkout');

    await expect(loadRazorpayCheckout()).resolves.toBe(true);
    expect(scripts()).toHaveLength(0);
  });

  it('injects one script and shares it between concurrent calls', async () => {
    const { loadRazorpayCheckout } = await import('@/lib/billing/razorpay-checkout');

    const first = loadRazorpayCheckout();
    const second = loadRazorpayCheckout();
    expect(scripts()).toHaveLength(1);

    win().Razorpay = class { open() {} };
    latestScript()!.onload!(new Event('load'));

    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
  });

  it('removes a failed script so the next call can retry', async () => {
    const { loadRazorpayCheckout } = await import('@/lib/billing/razorpay-checkout');

    const failed = loadRazorpayCheckout();
    const failedScript = latestScript()!;
    failedScript.onerror!(new Event('error'));
    await expect(failed).resolves.toBe(false);
    expect(failedScript.isConnected).toBe(false);

    const retried = loadRazorpayCheckout();
    expect(scripts()).toHaveLength(1);
    expect(latestScript()).not.toBe(failedScript);

    win().Razorpay = class { open() {} };
    latestScript()!.onload!(new Event('load'));
    await expect(retried).resolves.toBe(true);
  });
});
