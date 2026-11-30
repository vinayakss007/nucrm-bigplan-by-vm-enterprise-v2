import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const recorder = vi.hoisted(() => ({ record: vi.fn() }));

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/esignature', () => ({
  getInternalSigningByToken: vi.fn(),
  writeInternalSignerEvent: vi.fn(),
  listSigningEvents: vi.fn(),
  recordInternalSignerEvent: recorder.record,
}));

import { POST } from '@/app/api/public/sign/[token]/route';

const TOKEN = 'a'.repeat(43);
const req = (body: Record<string, unknown>) => new NextRequest(`http://localhost/api/public/sign/${TOKEN}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  recorder.record.mockResolvedValue({ ok: true, status: 'signed' });
});

describe('#4117: typed signature reaches the signing audit trail', () => {
  it('passes the typed name to the event recorder', async () => {
    const res = await POST(req({ action: 'sign', signature: '  Ada Lovelace  ' }), { params: Promise.resolve({ token: TOKEN }) });
    expect(res.status).toBe(200);
    expect(recorder.record).toHaveBeenCalledWith(
      TOKEN, 'signed', expect.objectContaining({ signature: 'Ada Lovelace' }),
    );
  });

  it('rejects a one-character signature', async () => {
    const res = await POST(req({ action: 'sign', signature: 'A' }), { params: Promise.resolve({ token: TOKEN }) });
    expect(res.status).toBe(400);
    expect(recorder.record).not.toHaveBeenCalled();
  });

  it('keeps legacy callers that send only an action working', async () => {
    const res = await POST(req({ action: 'sign' }), { params: Promise.resolve({ token: TOKEN }) });
    expect(res.status).toBe(200);
    expect(recorder.record).toHaveBeenCalledWith(TOKEN, 'signed', expect.objectContaining({ signature: undefined }));
  });

  it('the signer page sends the typed name and the recorder persists it in metadata', () => {
    const page = readFileSync(join(process.cwd(), 'app', 'p', 'sign', '[token]', 'page.tsx'), 'utf8');
    const lib = readFileSync(join(process.cwd(), 'lib/esignature-internal.ts'), 'utf8');
    expect(page).toMatch(/signature: action === 'sign' \? typedName\.trim\(\) : undefined/);
    expect(lib).toMatch(/signature: meta\.signature/);
  });
});
