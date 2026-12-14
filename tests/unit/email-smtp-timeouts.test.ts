/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * SMTP sends are bounded like every HTTP provider in lib/email/service.ts
 * (AbortSignal.timeout on Resend/Brevo/SendGrid/Telegram fetches). The
 * nodemailer transport previously relied on library defaults — a 2-minute
 * connection timeout and a 10-minute socket timeout — so a wedged SMTP
 * server held sendEmail, and every cron/request caller awaiting it, for up
 * to 10 minutes. socketTimeout is inactivity-based, so a slow-but-alive
 * server mid-message is unaffected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateTransport, mockSendMail } = vi.hoisted(() => {
  const mockSendMail = vi.fn().mockResolvedValue({ messageId: 'smtp_msg_1' });
  const mockCreateTransport = vi.fn(() => ({ sendMail: mockSendMail }));
  return { mockCreateTransport, mockSendMail };
});

vi.mock('nodemailer', () => ({
  default: { createTransport: mockCreateTransport },
  createTransport: mockCreateTransport,
}));

describe('SMTP transporter timeouts', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    delete process.env.RESEND_API_KEY;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.SMTP_PORT;
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
  });

  afterEach(() => {
    delete process.env.SMTP_HOST;
    vi.restoreAllMocks();
  });

  it('production SMTP path (lib/email/service.ts) sets explicit timeouts', async () => {
    const { sendEmail } = await import('@/lib/email/service');
    const result = await sendEmail({ to: 'user@example.com', subject: 'Hi', html: '<p>x</p>' });
    expect(result).toMatchObject({ success: true, provider: 'smtp' });
    expect(mockSendMail).toHaveBeenCalled();
    expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: '127.0.0.1',
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    }));
  });

  it('mock service masks the same bounds (mailpit-style dev sink)', async () => {
    // Live mode only reaches the transporter when a Resend key exists
    // (otherwise the mock short-circuits to console logging).
    process.env.RESEND_API_KEY = 're_abc123';
    delete process.env.RESEND_TEST_MODE;
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '2525';
    process.env.SMTP_USER = 'u';
    const mod = await import('@/lib/email/mock-service');
    await mod.emailService.send({ to: 'user@example.com', subject: 'Hi', html: '<p>x</p>' });
    expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp.example.com',
      port: 2525,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    }));
  });
});
