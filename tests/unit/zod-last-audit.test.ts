/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch zod-last): the last five routes that read a body without a
 * schema. For each: an invalid body gets the standard 400 (or, for a
 * webhook, the status its provider expects) and writes nothing; a valid body
 * keeps its old status. Webhooks still refuse a bad signature or secret
 * before their payload is parsed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '77777777-7777-4777-8777-777777777777';
const WF = '44444444-4444-4444-8444-444444444444';
const QUOTE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PIPELINE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({
  writes: [] as string[],
  updates: [] as Record<string, unknown>[],
  inserts: [] as Record<string, unknown>[],
  logs: [] as string[],
}));

function recorder() {
  return {
    insert: () => ({ values: (rows: Row | Row[]) => { H.writes.push('insert'); H.inserts.push(...(Array.isArray(rows) ? rows : [rows])); return Promise.resolve([]); } }),
    delete: () => ({ where: async () => { H.writes.push('delete'); } }),
    update: () => ({ set: (values: Row) => { H.writes.push('update'); H.updates.push(values); return { where: () => ({ returning: async () => [{ id: WF }] }) }; } }),
  };
}

vi.mock('@/drizzle/db', () => ({
  db: {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(recorder()),
    query: { workflows: { findFirst: async () => ({ nodes: [] }) } },
    select: () => ({ from: () => ({ where: async () => [{ count: 1 }] }) }),
    update: () => ({ set: (values: Row) => { H.writes.push('update'); H.updates.push(values); return { where: async () => [] }; } }),
  },
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn(), can: () => true };
});
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/rate-limit-simple', () => ({ checkPublicRateLimit: () => null }));
vi.mock('@/lib/api/with-api-route', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/with-api-route')>('@/lib/api/with-api-route');
  return {
    ...actual,
    withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
    withTenantScope: <T>(fn: () => T) => fn(),
  };
});
vi.mock('@/lib/errors-server', () => ({
  logError: async (e: { context?: string }) => { H.logs.push(String(e?.context)); },
}));
vi.mock('@/lib/sms', () => ({
  validateTwilioSignature: vi.fn(() => true),
  handleIncomingSMS: vi.fn(async () => { H.writes.push('sms-insert'); return { messageId: 'm1', contactId: null }; }),
  updateDeliveryStatus: vi.fn(async () => { H.writes.push('sms-update'); return { updated: true, status: 'delivered' }; }),
}));
vi.mock('@/lib/payu', () => ({
  isPayUConfigured: () => true,
  verifyPayUResponse: vi.fn(() => true),
}));
vi.mock('@/lib/db/quote-webhook-context', () => ({
  withQuoteWebhookLookupContext: vi.fn(async () => { H.writes.push('quote-lookup'); return [{ id: QUOTE_ID, tenantId: TENANT }]; }),
}));
vi.mock('@/lib/db/rls', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db/rls')>('@/lib/db/rls');
  // PayU's write transaction: the quote re-read, then no invoice.
  let reads = 0;
  const chain = (rows: () => unknown[]) => {
    const c: Record<string, unknown> = {
      from: () => c, where: () => c, limit: () => c, orderBy: () => c, for: () => c,
      then: (ok: (r: unknown[]) => unknown) => Promise.resolve(rows()).then(ok),
    };
    return c;
  };
  const tx = {
    select: () => chain(() => ((reads += 1) % 2 === 1 ? [{ id: QUOTE_ID, tenantId: TENANT, status: 'sent', metadata: {} }] : [])),
    update: () => ({ set: (v: Row) => { H.writes.push('update'); H.updates.push(v); return { where: async () => [] }; } }),
    insert: () => ({ values: async () => { H.writes.push('insert'); } }),
  };
  return {
    ...actual,
    withTenantContext: vi.fn(async (_t: string, _u: string, fn: (t: unknown) => unknown) => fn(tx)),
    withAuthLookupContext: vi.fn(async () => { H.writes.push('user-lookup'); return []; }),
  };
});

const { requireAuth } = await import('@/lib/auth/middleware');
const sms = await import('@/lib/sms');
const payu = await import('@/lib/payu');
const workflowRoute = await import('@/app/api/tenant/workflows/[id]/route');
const prefsRoute = await import('@/app/api/user/preferences/route');
const smsRoute = await import('@/app/api/tenant/sms/webhook/route');
const payuRoute = await import('@/app/api/webhooks/payu/route');
const telegramRoute = await import('@/app/api/webhooks/telegram/bot/route');

function jsonRequest(path: string, method: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:3000'), {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
function formRequest(path: string, fields: Record<string, string>, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:3000'), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}
async function expectStandard400(res: Response) {
  expect(res.status).toBe(400);
  const body = await res.json();
  expect(body.error).toBe('Validation failed');
  expect(Array.isArray(body.details)).toBe(true);
  return body as { details: { field: string }[] };
}

beforeEach(() => {
  H.writes = [];
  H.updates = [];
  H.inserts = [];
  H.logs = [];
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: USER, tenantId: TENANT, roleSlug: 'admin',
    permissions: { all: true }, isAdmin: true, isSuperAdmin: false,
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('PATCH /api/tenant/workflows/[id]', () => {
  const patch = (body: unknown) => workflowRoute.PATCH(jsonRequest(`/api/tenant/workflows/${WF}`, 'PATCH', body), { params: Promise.resolve({ id: WF }) });

  it.each([
    [{ name: 42 }, 'name'],
    [{ name: '   ' }, 'name'],
    [{ nodes: 'not-an-array' }, 'nodes'],
    [{ edges: { a: 1 } }, 'edges'],
    [{ trigger_config: [] }, 'trigger_config'],
    [{ actions: [{ action_type: 5 }] }, 'actions.0.action_type'],
    [{ actions: 'x' }, 'actions'],
    [{ is_active: 'yes' }, 'is_active'],
    [{ description: 7 }, 'description'],
  ])('%j -> standard 400 naming %s, nothing written', async (body, field) => {
    const res = await patch(body);
    const { details } = await expectStandard400(res);
    expect(details.map((d) => d.field)).toContain(field);
    expect(H.writes).toEqual([]);
  });

  it('keeps its own vocabulary 400s for status and trigger_type', async () => {
    const res = await patch({ status: 'live' });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/status must be one of/);
    const res2 = await patch({ trigger_type: 'deal.won' });
    expect(res2.status).toBe(400);
    expect(await res2.text()).toMatch(/trigger_type must be one of/);
    expect(H.writes).toEqual([]);
  });

  it('a valid edit is still 200 and writes the same columns; omitted keys stay untouched', async () => {
    const res = await patch({
      name: 'Renamed', description: null, trigger_type: 'event', trigger_config: { entity: 'deal', event: 'won' },
      actions: [{ action_type: 'send_email', action_config: { to: 'x' }, condition_type: 'always', condition_config: {} }],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, message: 'Workflow updated' });
    expect(H.updates[0]).toMatchObject({ name: 'Renamed', description: null, triggerType: 'event' });
    expect(H.updates[0]).not.toHaveProperty('nodes');
    expect(H.updates[0]).not.toHaveProperty('edges');
    expect(H.inserts).toEqual([expect.objectContaining({ actionType: 'send_email', config: { to: 'x' }, orderIndex: 1 })]);
    expect(JSON.stringify(H.inserts)).not.toContain('condition_type');
  });
});

describe('PATCH /api/user/preferences', () => {
  const patch = (body: unknown) => prefsRoute.PATCH(jsonRequest('/api/user/preferences', 'PATCH', body));
  const prefsWritten = () => {
    const meta = H.updates[0]?.['metadata'] as { queryChunks?: unknown[] } | undefined;
    const json = meta?.queryChunks?.find((c) => typeof c === 'string' && c.startsWith('{'));
    return json ? JSON.parse(json as string) : undefined;
  };

  it.each([
    [{ theme: 'neon' }, 'theme'],
    [{ accent_color: 'copper' }, 'accent_color'],
    [{ default_landing: '/tenant/secret' }, 'default_landing'],
    [{ default_page_size: 33 }, 'default_page_size'],
    [{ default_meeting_duration: 'ten' }, 'default_meeting_duration'],
    [{ locale: 'english' }, 'locale'],
    [{ email_signature: 'x'.repeat(5001) }, 'email_signature'],
    [{ deals_pipeline_id: 'not-a-uuid' }, 'deals_pipeline_id'],
    [{ reduce_motion: 'yes' }, 'reduce_motion'],
    [{ hidden_nav_items: [1] }, 'hidden_nav_items.0'],
  ])('%j -> standard 400 naming %s, nothing written', async (body, field) => {
    const res = await patch(body);
    const { details } = await expectStandard400(res);
    expect(details.map((d) => d.field)).toContain(field);
    expect(H.writes).toEqual([]);
  });

  it('every value the route accepted before is still accepted and stored the same way', async () => {
    const res = await patch({
      theme: 'dark', locale: 'en-US', accent_color: 'brand', default_landing: '/tenant/tickets',
      default_page_size: '50', default_meeting_duration: 45, reduce_motion: true, high_contrast: null,
      email_signature: 'Thanks', deals_pipeline_id: PIPELINE, hidden_nav_items: ['/tenant/leads ', '/other'],
      unknown_key: 'ignored',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(H.updates[0]).toMatchObject({ theme: 'dark', locale: 'en-US' });
    expect(prefsWritten()).toEqual({
      theme: 'dark', accent_color: 'brand', default_landing: '/tenant/tickets',
      default_page_size: 50, default_meeting_duration: 45, reduce_motion: true, high_contrast: false,
      email_signature: 'Thanks', deals_pipeline_id: PIPELINE, hidden_nav_items: ['/tenant/leads'],
    });
  });

  it("'' still clears the deals pipeline, and an empty body is still NO_FIELDS_TO_UPDATE", async () => {
    expect((await patch({ deals_pipeline_id: '' })).status).toBe(200);
    expect(prefsWritten()).toEqual({ deals_pipeline_id: '' });
    H.updates = [];
    H.writes = [];
    const res = await patch({});
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('NO_FIELDS_TO_UPDATE');
    expect(H.writes).toEqual([]);
  });
});

describe('POST /api/tenant/sms/webhook (Twilio)', () => {
  const post = (fields: Record<string, string>) => smsRoute.POST(formRequest('/api/tenant/sms/webhook', fields, { 'x-twilio-signature': 'sig' }));
  beforeEach(() => {
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'tok');
    (sms.validateTwilioSignature as ReturnType<typeof vi.fn>).mockReturnValue(true);
  });

  it('a bad signature is still 403 before the payload is parsed', async () => {
    (sms.validateTwilioSignature as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const res = await post({ From: '', TenantId: 'junk' });
    expect(res.status).toBe(403);
    expect(H.writes).toEqual([]);
    expect(H.logs).not.toContain('sms-webhook payload');
  });

  it('the signature is checked on the params exactly as posted', async () => {
    await post({ MessageSid: 'SM1', MessageStatus: 'sent', Extra: 'kept' });
    expect(sms.validateTwilioSignature).toHaveBeenCalledWith('sig', expect.any(String), { MessageSid: 'SM1', MessageStatus: 'sent', Extra: 'kept' });
  });

  it.each([
    [{ From: '+15550001' }],
    [{ From: '+15550001', Body: 'hi', TenantId: 'not-a-uuid' }],
    [{ MessageStatus: 'x'.repeat(40), MessageSid: 'SM1' }],
  ])('%j -> 400 (as before for unusable payloads), logged, nothing written', async (fields) => {
    const res = await post(fields);
    expect(res.status).toBe(400);
    expect(H.writes).toEqual([]);
    expect(H.logs).toContain('sms-webhook payload');
  });

  it('valid status callbacks and inbound messages keep their 200 answers', async () => {
    const res = await post({ MessageSid: 'SM1', MessageStatus: 'delivered' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: true, status: 'delivered' });
    const res2 = await post({ From: '+15550001', To: '+15550002', Body: 'hi', MessageSid: 'SM2', TenantId: TENANT });
    expect(res2.status).toBe(200);
    expect(res2.headers.get('content-type')).toContain('text/xml');
    expect(sms.handleIncomingSMS).toHaveBeenLastCalledWith(expect.objectContaining({ From: '+15550001', Body: 'hi' }), TENANT);
    expect(H.writes).toEqual(['sms-update', 'sms-insert']);
  });
});

describe('POST /api/webhooks/payu', () => {
  const base = {
    key: 'k', txnid: `NUCRM_${QUOTE_ID}_r4nd`, amount: '100.00', productinfo: 'Quote', firstname: 'A',
    email: 'a@example.test', status: 'failure', hash: 'h',
  };
  const post = (fields: Record<string, string>) => payuRoute.POST(formRequest('/api/webhooks/payu', fields));
  beforeEach(() => { (payu.verifyPayUResponse as ReturnType<typeof vi.fn>).mockReturnValue(true); });

  it('a bad hash is still 400 HASH_VERIFICATION_FAILED before the payload is parsed', async () => {
    (payu.verifyPayUResponse as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const res = await post({ ...base, txnid: 'x'.repeat(500) });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('HASH_VERIFICATION_FAILED');
    expect(H.writes).toEqual([]);
    expect(H.logs).not.toContain('webhooks/payu payload');
  });

  it('a verified but invalid callback is acknowledged (200, no PayU retry), logged, nothing written', async () => {
    const res = await post({ ...base, txnid: 'x'.repeat(500) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, processed: false, reason: 'invalid_payload' });
    expect(H.writes).toEqual([]);
    expect(H.logs).toContain('webhooks/payu payload');
  });

  it('a valid callback keeps its old 200 and is processed', async () => {
    const res = await post(base);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, processed: true, quoteId: QUOTE_ID, status: 'failure' });
    expect(H.writes).toEqual(['quote-lookup', 'update']);
  });
});

describe('POST /api/webhooks/telegram/bot', () => {
  const post = (body: unknown, secret = 'shh') => telegramRoute.POST(jsonRequest('/api/webhooks/telegram/bot', 'POST', body, { 'x-telegram-bot-api-secret-token': secret }));
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'bot');
    vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', 'shh');
    vi.stubEnv('TELEGRAM_CHAT_ID', '999');
    fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  it('a wrong secret is still 401 before the body is read', async () => {
    const res = await post('{not json', 'nope');
    expect(res.status).toBe(401);
    expect(H.writes).toEqual([]);
    expect(H.logs).toEqual([]);
  });

  it.each([
    [{ message: { chat: { id: 'abc' }, text: '/start' } }],
    [{ message: { text: '/start' } }],
    [{ update_id: 'x' }],
    ['{not json'],
  ])('%j -> 200 ok (Telegram would retry anything else), logged, no lookup or reply', async (body) => {
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(H.writes).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(H.logs.some((l) => l.startsWith('webhooks/telegram/bot'))).toBe(true);
  });

  it('a valid update keeps its 200 and is answered', async () => {
    const res = await post({ update_id: 1, message: { message_id: 3, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: '/start' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(H.writes).toEqual(['user-lookup']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('other update kinds still pass through as a no-op 200', async () => {
    const res = await post({ update_id: 2, edited_message: { chat: { id: 555 } } });
    expect(res.status).toBe(200);
    expect(H.writes).toEqual([]);
    expect(H.logs).toEqual([]);
  });
});
