/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * The Telegram diagnostic's checks are pure, so they are pinned here without
 * the network: a stale webhook URL, a secret mismatch and an unreachable host
 * must each produce their own actionable problem, and a healthy hook none.
 */
import { describe, it, expect } from 'vitest';
import { diagnoseWebhook, expectedWebhookUrl } from '../../scripts/telegram-webhook-info';

const APP = 'https://nucrm.example.com';
const EXPECTED = `${APP}/api/webhooks/telegram/bot`;

describe('telegram webhook diagnosis', () => {
  it('builds the expected URL from the app URL, without a trailing slash', () => {
    expect(expectedWebhookUrl('https://nucrm.example.com/')).toBe(EXPECTED);
    expect(expectedWebhookUrl(undefined)).toBeNull();
  });

  it('is quiet when the hook is registered at the expected URL with no error', () => {
    const { problems, notes } = diagnoseWebhook({ url: EXPECTED, pending_update_count: 0 }, EXPECTED, true);
    expect(problems).toEqual([]);
    expect(notes.join(' ')).toContain('no delivery error');
  });

  it('names a stale webhook URL and the command that re-registers it', () => {
    const { problems } = diagnoseWebhook({ url: 'https://old-ip.example.com/api/webhooks/telegram/bot' }, EXPECTED, true);
    expect(problems.join('\n')).toMatch(/not this deployment/);
    expect(problems.join('\n')).toMatch(/telegram:setup-webhook/);
  });

  it('names a missing webhook, a missing secret and a failed API read separately', () => {
    expect(diagnoseWebhook({ url: '' }, EXPECTED, true).problems.join('\n')).toMatch(/No webhook is registered/);
    expect(diagnoseWebhook({ url: EXPECTED }, EXPECTED, false).problems.join('\n')).toMatch(/TELEGRAM_WEBHOOK_SECRET is not set/);
    expect(diagnoseWebhook(null, EXPECTED, true).problems.join('\n')).toMatch(/getWebhookInfo did not answer/);
  });

  it('reads a 401 from Telegram as the secret mismatch it is', () => {
    const { problems } = diagnoseWebhook(
      { url: EXPECTED, last_error_message: 'Wrong response from the webhook: 401 Unauthorized' },
      EXPECTED,
      true,
    );
    expect(problems.join('\n')).toMatch(/secret mismatch/);
    expect(problems.join('\n')).toMatch(/secret_token/);
  });

  it('reads a connection failure as an address/reachability problem', () => {
    const { problems } = diagnoseWebhook(
      { url: EXPECTED, last_error_message: 'Connection timed out' },
      EXPECTED,
      true,
    );
    expect(problems.join('\n')).toMatch(/could not reach the webhook/);
  });

  it('does not call a queued update backlog healthy', () => {
    const { notes } = diagnoseWebhook({ url: EXPECTED, pending_update_count: 12 }, EXPECTED, true);
    expect(notes.join(' ')).toMatch(/12 update/);
  });
});
