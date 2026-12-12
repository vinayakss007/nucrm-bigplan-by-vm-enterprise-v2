import { describe, it, expect, afterEach } from 'vitest';
import { allowUnverifiedWebhooks } from '@/lib/webhooks/verification-skip';
import { verifyWebhookSignature } from '@/lib/plugins/webhook-handler';

// #4505: the unverified-webhook bypass keys off an explicit operator opt-in
// (ALLOW_INSECURE_WEBHOOKS=true), never off the NODE_ENV name — vitest runs
// with NODE_ENV=test, so every default-case assertion below also proves the
// old name-based bypass is gone.
const ORIGINAL = process.env['ALLOW_INSECURE_WEBHOOKS'];

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env['ALLOW_INSECURE_WEBHOOKS'];
  else process.env['ALLOW_INSECURE_WEBHOOKS'] = ORIGINAL;
});

describe('allowUnverifiedWebhooks (#4505)', () => {
  it('is false when the flag is unset, even outside production', () => {
    delete process.env['ALLOW_INSECURE_WEBHOOKS'];
    expect(process.env.NODE_ENV).not.toBe('production');
    expect(allowUnverifiedWebhooks()).toBe(false);
  });

  it('is true only for the exact string "true"', () => {
    process.env['ALLOW_INSECURE_WEBHOOKS'] = 'true';
    expect(allowUnverifiedWebhooks()).toBe(true);
    for (const value of ['1', 'TRUE', 'yes', ' true', '']) {
      process.env['ALLOW_INSECURE_WEBHOOKS'] = value;
      expect(allowUnverifiedWebhooks(), value).toBe(false);
    }
  });
});

describe('plugin webhook verification without a secret (#4505)', () => {
  it('fails closed by default', () => {
    delete process.env['ALLOW_INSECURE_WEBHOOKS'];
    expect(verifyWebhookSignature('{}', 'whres_abc', null)).toBe(false);
  });

  it('allows unverified payloads only under the explicit opt-in', () => {
    process.env['ALLOW_INSECURE_WEBHOOKS'] = 'true';
    expect(verifyWebhookSignature('{}', null, null)).toBe(true);
  });

  it('still verifies when a secret is configured, opt-in or not', () => {
    process.env['ALLOW_INSECURE_WEBHOOKS'] = 'true';
    expect(verifyWebhookSignature('{}', 'deadbeef', 's3cret')).toBe(false);
    delete process.env['ALLOW_INSECURE_WEBHOOKS'];
    expect(verifyWebhookSignature('{}', 'deadbeef', 's3cret')).toBe(false);
  });
});
