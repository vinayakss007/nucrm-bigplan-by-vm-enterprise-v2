/**
 * Finding 4 (finder report): the sign-in second factor had no account lockout
 * and no replay guard, in POST_login and in the deprecated /api/v1/auth/login.
 *
 * - A wrong TOTP or backup code returned 401 without recordFailedAttempt, so
 *   only the 10-per-15-min per-IP limiter slowed a guesser.
 * - recordSuccessfulLogin ran right after the password check, so every failed
 *   2FA attempt was logged as a successful login.
 * - verifyTOTP accepts ±1 step and nothing stored the last used step, so an
 *   observed code could sign in again for about 90 s.
 *
 * Both routes now call verifyLoginSecondFactor (lib/auth/totp-login.ts), record
 * every refusal as a failed attempt, and record success only after it passes.
 * The harness runs the real TOTP math and the real claim helper; the fake users
 * table applies the claim's predicate (stored step < matched step) in JS, and
 * the fake brute-force store blocks an email after 5 failures like the real one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'crypto';
import bcrypt from 'bcryptjs';

process.env['JWT_SECRET'] = process.env['JWT_SECRET'] || 'totp-lockout-replay-audit-secret';

const H = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  // users.totp_verified_at as stored by the step claim.
  storedStepAt: null as Date | null,
  claimThrows: false,
  failures: new Map<string, number>(),
  events: [] as string[],
}));

const fakeTx = {
  select: (fields?: Record<string, unknown>) => {
    const b: Record<string, unknown> = {};
    for (const k of ['from', 'innerJoin', 'where', 'orderBy']) b[k] = () => b;
    b.limit = async () => (fields && 'settings' in fields ? [] : H.user ? [H.user] : []);
    return b;
  },
  delete: () => ({ where: async () => [] }),
  insert: () => ({ values: async () => [] }),
  update: () => ({
    set: (values: Record<string, unknown>) => ({
      where: () => ({
        returning: async () => {
          if (H.claimThrows) throw new Error('simulated write failure');
          const next = values['totpVerifiedAt'];
          if (!(next instanceof Date)) return [];
          const step = (d: Date) => Math.floor(d.getTime() / 30_000);
          // The claim's WHERE: totp_verified_at IS NULL OR its step < the matched step.
          if (H.storedStepAt && step(H.storedStepAt) >= step(next)) return [];
          H.storedStepAt = next;
          H.events.push('claim');
          return [{ id: H.user?.['id'] }];
        },
      }),
    }),
  }),
};

vi.mock('@/drizzle/db', () => ({ db: { transaction: async (cb: (tx: unknown) => unknown) => cb(fakeTx) } }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ set: vi.fn(), get: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock('@/lib/db/rls', () => ({
  isMockClient: (c: { execute?: unknown }) => typeof c?.execute !== 'function',
  setTokenIssueContext: vi.fn(),
  setUserContext: vi.fn(),
  withSecurityContext: vi.fn(),
  withTenantContext: vi.fn(),
  setTenantContext: vi.fn(),
  withAuthResolutionContext: vi.fn(),
  withUserContext: async (_id: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
  withAuthLookupContext: async (fn: (tx: unknown) => unknown) => fn(fakeTx),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => null),
  limiters: { auth: { check: async () => ({ allowed: true, reset: 1 }) }, passwordReset: { check: async () => ({ allowed: true }) } },
  getRateLimitHeaders: vi.fn(() => ({})),
}));
vi.mock('@/lib/security/brute-force', () => {
  const blocked = (key: string) => (H.failures.get(key) ?? 0) >= 5;
  return {
    isBlocked: vi.fn(async () => ({ blocked: false })),
    findLoginBlocks: vi.fn(async (ip: string, email: string) => ({
      ip: { blocked: blocked(`ip:${ip}`), blockedUntil: new Date(Date.now() + 60_000) },
      email: { blocked: blocked(`email:${email}`), blockedUntil: new Date(Date.now() + 60_000) },
    })),
    recordFailedAttempt: vi.fn(async (email: string, ip: string, _ua?: string, reason?: string) => {
      for (const k of [`email:${email}`, `ip:${ip}`]) H.failures.set(k, (H.failures.get(k) ?? 0) + 1);
      H.events.push(`fail:${reason}`);
    }),
    recordSuccessfulLogin: vi.fn(async () => { H.events.push('success'); }),
  };
});
vi.mock('@/lib/ip-whitelist', () => ({
  checkLoginIpAllowed: vi.fn(async () => ({ allowed: true, reason: 'no-whitelist' })),
  invalidateIpWhitelistCache: vi.fn(),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/client-ip', () => ({ getClientIp: () => '203.0.113.9' }));
vi.mock('@/lib/dev-logger', () => ({ devLogger: { auth: vi.fn(), log: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/modules/auto-install', () => ({ installDefaultModules: vi.fn() }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(), sendWebhookNotification: vi.fn(), sendTelegram: vi.fn(), sendTelegramToUser: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/telegram-admin', () => ({ sendAdminTelegram: vi.fn(async () => undefined) }));

const SECRET = 'JBSWY3DPEHPK3PXP';
const PASSWORD = 'pw-Correct-Horse-1';
const HASH = bcrypt.hashSync(PASSWORD, 4);

/** RFC 6238 code for `step`, computed independently of lib/auth/totp.ts. */
function totpAt(step: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0;
  const key: number[] = [];
  for (const c of SECRET) {
    val = (val << 5) | alphabet.indexOf(c);
    bits += 5;
    if (bits >= 8) { key.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', Buffer.from(key)).update(counter).digest();
  const off = mac[mac.length - 1]! & 15;
  const bin = ((mac[off]! & 127) << 24) | (mac[off + 1]! << 16) | (mac[off + 2]! << 8) | mac[off + 3]!;
  return String(bin % 1_000_000).padStart(6, '0');
}
const nowStep = () => Math.floor(Date.now() / 30_000);
/** A six-digit code that is valid for no step in the ±1 window. */
function wrongCode(): string {
  const valid = new Set([-1, 0, 1].map((d) => totpAt(nowStep() + d)));
  for (let n = 0; ; n++) { const c = String(n).padStart(6, '0'); if (!valid.has(c)) return c; }
}

type Route = (body: Record<string, unknown>) => Promise<Response>;
const routes: [string, Route][] = [
  ['POST_login', async (body) => {
    const { POST_login } = await import('@/lib/auth/api-handlers');
    return POST_login(new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
      body: JSON.stringify({ email: 'member@acme.test', password: PASSWORD, ...body }),
    }) as never);
  }],
  ['/api/v1/auth/login', async (body) => {
    const { POST } = await import('@/app/api/v1/auth/route');
    return POST(new Request('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
      body: JSON.stringify({ email: 'member@acme.test', password: PASSWORD, ...body }),
    }) as never);
  }],
];

beforeEach(() => {
  // Mid-step, so no test straddles a 30 s boundary.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date((59_000_000 * 30 + 15) * 1000));
  H.user = {
    id: '11111111-1111-1111-1111-111111111111', email: 'member@acme.test', fullName: 'Member',
    passwordHash: HASH, isSuperAdmin: false, emailVerified: true,
    totpEnabled: true, totpSecret: SECRET, totpBackupCodes: null,
    lastTenantId: null, deletedAt: null,
  };
  H.storedStepAt = null;
  H.claimThrows = false;
  H.failures = new Map();
  H.events = [];
});
afterEach(() => { vi.useRealTimers(); });

describe.each(routes)('%s: the TOTP step counts toward lockout and refuses replays (finding 4)', (_name, login) => {
  it('password alone asks for the code and records neither success nor failure', async () => {
    const res = await login({});
    expect(await res.json()).toMatchObject({ requires_2fa: true });
    expect(H.events).toEqual([]);
  });

  it('a wrong code is a failed attempt, and success is never recorded', async () => {
    const res = await login({ totp_token: wrongCode() });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'Invalid 2FA code', requires_2fa: true });
    expect(H.events).toEqual(['fail:Invalid 2FA code']);
    expect(H.failures.get('email:member@acme.test')).toBe(1);
    expect(H.failures.get('ip:203.0.113.9')).toBe(1);
  });

  it('five wrong codes lock the account, so even the right code is then refused', async () => {
    for (let i = 0; i < 5; i++) expect((await login({ totp_token: wrongCode() })).status).toBe(401);
    const res = await login({ totp_token: totpAt(nowStep()) });
    expect(res.status).toBe(429);
    expect(H.events).not.toContain('success');
    expect(H.storedStepAt).toBeNull();
  });

  it('a valid code signs in and records success only after the step claim', async () => {
    const res = await login({ totp_token: totpAt(nowStep()) });
    expect(res.status).toBe(200);
    expect(H.events).toEqual(['claim', 'success']);
    expect(Math.floor(H.storedStepAt!.getTime() / 30_000)).toBe(nowStep());
  });

  it('the same code a second time is refused as a replay and counted', async () => {
    const code = totpAt(nowStep());
    expect((await login({ totp_token: code })).status).toBe(200);
    const res = await login({ totp_token: code });
    expect(res.status).toBe(401);
    expect(H.events).toEqual(['claim', 'success', 'fail:Replayed 2FA code']);
  });

  it('an older code from the window is refused once a later step was used', async () => {
    expect((await login({ totp_token: totpAt(nowStep()) })).status).toBe(200);
    const res = await login({ totp_token: totpAt(nowStep() - 1) });
    expect(res.status).toBe(401);
    expect(H.events.at(-1)).toBe('fail:Replayed 2FA code');
  });

  it('fails closed: if the step cannot be stored, the login is refused', async () => {
    H.claimThrows = true;
    const res = await login({ totp_token: totpAt(nowStep()) });
    expect(res.status).toBe(401);
    expect(H.events).toEqual(['fail:Replayed 2FA code']);
  });
});

describe('matchTOTPStep', () => {
  it('returns the matched step, or null', async () => {
    const { matchTOTPStep, verifyTOTP } = await import('@/lib/auth/totp');
    const s = nowStep();
    expect(matchTOTPStep(SECRET, totpAt(s))).toBe(s);
    expect(matchTOTPStep(SECRET, totpAt(s - 1))).toBe(s - 1);
    expect(matchTOTPStep(SECRET, totpAt(s + 2))).toBeNull();
    expect(matchTOTPStep(SECRET, 'abc123')).toBeNull();
    expect(verifyTOTP(SECRET, totpAt(s))).toBe(true);
  });
});

describe('claimTotpStep SQL', () => {
  it('only wins when the stored step is earlier than the matched one', async () => {
    const { readFileSync } = await import('fs');
    const src = readFileSync('lib/auth/totp-login.ts', 'utf8');
    expect(src).toMatch(/IS NULL OR floor\(extract\(epoch from \$\{users\.totpVerifiedAt\}\) \/ \$\{TOTP_STEP_SECONDS\}\) < \$\{step\}/);
  });
});
