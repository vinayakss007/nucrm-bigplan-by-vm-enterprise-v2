/**
 * Finding 6 (finder report): `safeFetch` checked DNS, then let `fetch` resolve
 * the hostname again on its own. A rebinding name (TTL 0) could answer a public
 * IP to the check and 127.0.0.1 to the connect. The connection is now pinned to
 * the vetted IPs through a per-hop undici dispatcher.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import dns from 'node:dns';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';

const resolve4 = vi.fn();
const resolve6 = vi.fn();
vi.mock('dns/promises', () => ({ resolve4, resolve6 }));

const { safeFetch, isPrivateIpv6 } = await import('@/lib/security/ssrf');
const { createPinnedLookup } = await import('@/lib/security/ssrf-pinned-dispatcher');

let server: http.Server;
let port = 0;
let hits = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits++;
    res.end(`internal:${req.headers.host}`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.close();
});

afterEach(() => {
  vi.restoreAllMocks();
  resolve4.mockReset();
  resolve6.mockReset();
  delete process.env['SSRF_ALLOWED_HOSTS'];
});

/** The system resolver (what fetch would use on its own) now answers 127.0.0.1. */
function rebindSystemResolverToLoopback() {
  return vi.spyOn(dns, 'lookup').mockImplementation(((
    _host: string,
    opts: unknown,
    cb?: (...a: unknown[]) => void,
  ) => {
    const callback = (typeof opts === 'function' ? opts : cb) as (...a: unknown[]) => void;
    const all = typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all;
    if (all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
    else callback(null, '127.0.0.1', 4);
  }) as unknown as typeof dns.lookup);
}

describe('safeFetch DNS rebinding (finding 6)', () => {
  it('refuses a host that resolves public for the check and private for the connect', async () => {
    // The guard's lookup sees a public address ...
    resolve4.mockResolvedValue([{ address: '1.1.1.1', ttl: 0 }]);
    resolve6.mockRejectedValue(Object.assign(new Error('no AAAA'), { code: 'ENODATA' }));
    // ... and a second resolution would return loopback.
    const lookup = rebindSystemResolverToLoopback();
    hits = 0;

    await expect(
      safeFetch(`http://rebind.attacker.test:${port}/`, undefined, { timeoutMs: 1500 }),
    ).rejects.toThrow();

    // The local (internal) server was never reached and the name was never
    // resolved a second time.
    expect(hits).toBe(0);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('still connects to the vetted address and keeps the hostname in the Host header', async () => {
    const { createPinnedDispatcher } = await import('@/lib/security/ssrf-pinned-dispatcher');
    const dispatcher = createPinnedDispatcher('pinned.test', ['127.0.0.1']);
    const sysLookup = rebindSystemResolverToLoopback();
    const res = await fetch(`http://pinned.test:${port}/`, { dispatcher } as RequestInit);
    expect(await res.text()).toBe(`internal:pinned.test:${port}`);
    expect(sysLookup).not.toHaveBeenCalled();
    await dispatcher.close();
  });

  it('re-checks and re-pins every redirect hop', async () => {
    resolve4.mockImplementation(async (host: string) =>
      host === 'start.example'
        ? [{ address: '1.1.1.1', ttl: 0 }]
        : [{ address: '10.0.0.5', ttl: 0 }],
    );
    resolve6.mockRejectedValue(Object.assign(new Error('no AAAA'), { code: 'ENODATA' }));
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        status: 302,
        headers: new Headers({ location: 'http://next.example/' }),
      });
    vi.stubGlobal('fetch', mockFetch);
    try {
      await expect(safeFetch('http://start.example/')).rejects.toThrow(/DNS rebinding blocked/);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0]![1]).toHaveProperty('dispatcher');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('createPinnedLookup', () => {
  it('answers only the vetted name with only the vetted addresses', () => {
    const lookup = createPinnedLookup('Api.Example.com.', ['1.1.1.1', '2606:4700::1111']);
    const out: unknown[] = [];
    lookup('api.example.com', { all: true }, (err, addrs) => out.push(err, addrs));
    expect(out).toEqual([
      null,
      [
        { address: '1.1.1.1', family: 4 },
        { address: '2606:4700::1111', family: 6 },
      ],
    ]);

    let single: unknown[] = [];
    lookup('api.example.com', { family: 6 }, (...a) => (single = a));
    expect(single).toEqual([null, '2606:4700::1111', 6]);

    let refused: NodeJS.ErrnoException | null = null;
    lookup('evil.example.com', {}, (err) => (refused = err));
    expect(refused).not.toBeNull();
    expect(refused!.code).toBe('ENOTFOUND');
  });
});

describe('isPrivateIpv6 translated ranges', () => {
  it('judges NAT64 and 6to4 addresses by their embedded IPv4', () => {
    expect(isPrivateIpv6('64:ff9b::a9fe:a9fe')).toBe(true); // 169.254.169.254
    expect(isPrivateIpv6('64:ff9b::7f00:1')).toBe(true); // 127.0.0.1
    expect(isPrivateIpv6('2002:c0a8:0101::1')).toBe(true); // 192.168.1.1
    expect(isPrivateIpv6('64:ff9b::101:101')).toBe(false); // 1.1.1.1
    expect(isPrivateIpv6('2002:0101:0101::1')).toBe(false);
  });
});
