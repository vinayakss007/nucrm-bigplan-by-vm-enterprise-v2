#!/usr/bin/env node
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * Diagnose the Telegram bot connection.
 *
 * Answers "why can't Telegram connect?" from the one place that knows the
 * truth: api.telegram.org's own `getMe` / `getWebhookInfo`, compared with the
 * URL this deployment expects. It never prints the bot token.
 *
 * Usage (on the deployed box, where the bot env is set):
 *   npm run telegram:webhook-info
 *
 * Reads TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and
 * WEBHOOK_URL / NEXT_PUBLIC_APP_URL. Exit code 1 when the connection needs
 * attention, 0 when it is healthy.
 */

export type WebhookInfo = {
  url?: string;
  pending_update_count?: number;
  last_error_date?: number;
  last_error_message?: string;
  max_connections?: number;
};

/** What the deployment expects Telegram to call. */
export function expectedWebhookUrl(appUrl: string | undefined): string | null {
  if (!appUrl) return null;
  return `${appUrl.replace(/\/$/, '')}/api/webhooks/telegram/bot`;
}

/**
 * Pure diagnosis: the problems (exit 1) and notes (informational) for one
 * `getWebhookInfo` answer. Kept pure so the wording and the checks are tested
 * without the network.
 */
export function diagnoseWebhook(
  info: WebhookInfo | null,
  expectedUrl: string | null,
  hasSecret: boolean,
): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];

  if (!hasSecret) {
    problems.push('TELEGRAM_WEBHOOK_SECRET is not set: the webhook route answers 403 and rejects every update.');
  }
  if (!info) {
    problems.push('getWebhookInfo did not answer: check TELEGRAM_BOT_TOKEN and outbound access to api.telegram.org.');
    return { problems, notes };
  }
  if (!info.url) {
    problems.push('No webhook is registered: run `npm run telegram:setup-webhook` (it needs WEBHOOK_URL or NEXT_PUBLIC_APP_URL).');
    return { problems, notes };
  }
  if (expectedUrl && info.url !== expectedUrl) {
    problems.push(
      `The registered webhook (${info.url}) is not this deployment (${expectedUrl}). ` +
      'A moved host or IP leaves Telegram posting to the old address. Re-register with ' +
      '`WEBHOOK_URL=<current public url> npm run telegram:setup-webhook`.',
    );
  }
  if (info.last_error_message) {
    const when = info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : 'unknown time';
    if (/401|403|unauthorized|forbidden/i.test(info.last_error_message)) {
      problems.push(
        `Telegram's last delivery failed with a secret mismatch (${info.last_error_message}, ${when}): ` +
        'TELEGRAM_WEBHOOK_SECRET must equal the secret_token passed to setWebhook.',
      );
    } else if (/timeout|timed out|refused|unreachable|failed to connect|502|503|504|404/i.test(info.last_error_message)) {
      problems.push(
        `Telegram could not reach the webhook (${info.last_error_message}, ${when}): the URL must be public HTTPS ` +
        'and the host up. Check the address and firewall, then re-register.',
      );
    } else {
      problems.push(`Telegram reported a delivery error (${info.last_error_message}, ${when}).`);
    }
  }
  if ((info.pending_update_count ?? 0) > 0) {
    notes.push(`${info.pending_update_count} update(s) queued: Telegram is retrying, so the webhook is failing or slow.`);
  }
  if (problems.length === 0) {
    notes.push('Webhook registered at the expected URL with no delivery error.');
  }
  return { problems, notes };
}

async function telegram(method: string, token: string): Promise<{ ok: boolean; result?: unknown; description?: string }> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { signal: AbortSignal.timeout(10_000) });
  return res.json() as Promise<{ ok: boolean; result?: unknown; description?: string }>;
}

async function main(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.error('✖ TELEGRAM_BOT_TOKEN is not set.');
    process.exit(1);
  }
  const hasSecret = Boolean(process.env.TELEGRAM_WEBHOOK_SECRET);
  const expected = expectedWebhookUrl(process.env.WEBHOOK_URL || process.env.NEXT_PUBLIC_APP_URL);
  if (!expected) {
    console.error('✖ WEBHOOK_URL or NEXT_PUBLIC_APP_URL is required to know the expected webhook address.');
    process.exit(1);
  }

  const me = await telegram('getMe', token);
  if (!me.ok) {
    console.error(`✖ getMe failed: ${me.description ?? 'no description'} (the bot token is wrong or revoked)`);
    process.exit(1);
  }
  const bot = me.result as { username?: string };

  const hook = await telegram('getWebhookInfo', token);
  const info = hook.ok ? (hook.result as WebhookInfo) : null;

  console.log(`Bot: @${bot.username ?? '(no username)'}`);
  console.log(`Expected webhook: ${expected}`);
  console.log(`Registered webhook: ${info?.url || '(none)'}`);
  console.log(`Queued updates: ${info?.pending_update_count ?? 0}`);
  if (info?.last_error_message) {
    console.log(`Last delivery error: ${info.last_error_message}${info.last_error_date ? ` at ${new Date(info.last_error_date * 1000).toISOString()}` : ''}`);
  }

  const { problems, notes } = diagnoseWebhook(info, expected, hasSecret);
  for (const note of notes) console.log(`ℹ ${note}`);
  for (const problem of problems) console.error(`✖ ${problem}`);
  process.exit(problems.length > 0 ? 1 : 0);
}

if (process.argv[1]?.includes('telegram-webhook-info')) void main();
