/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4765 — the transcription pipeline persists into the existing columns and
 * the route stays tenant/owner scoped.
 *
 * The db double is a matcher: every predicate the pipeline builds is rendered
 * by drizzle's own dialect and the in-memory row is returned only when its own
 * column values satisfy it. A canned "found!" reader would pass even with the
 * tenant or owner term missing, which is exactly the regression this guards.
 * STT and the AI gateway are mocked: no provider is ever called.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { getTableName, SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const MINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CALL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONTACT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RECORDING_URL = 'https://recordings.example.test/call-1.mp3';

const dialect = new PgDialect({} as never);

interface Rendered { sql: string; params: unknown[] }
interface WriteRecord { kind: 'update' | 'insert'; table: string; rendered: Record<string, unknown>; pred?: Rendered }
interface CallRow {
  id: string; tenantId: string; userId: string; contactId: string | null;
  recordedUrl: string | null; duration: number; direction: string;
  metadata: Record<string, unknown>; deletedAt: Date | null;
}
type AnyRow = Record<string, unknown> & { id: string };

let call: CallRow | null;
let recordings: AnyRow[];
let notes: AnyRow[];
let metrics: AnyRow[];
let writes: WriteRecord[];
let selectPreds: Rendered[];

function render(predicate: unknown): Rendered {
  const q = dialect.sqlToQuery(predicate as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

function renderValues(values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) out[k] = v instanceof SQL ? render(v) : v;
  return out;
}

/** Does a row's own data satisfy the predicate the code actually built? */
function satisfies(pred: Rendered | undefined, row: Record<string, unknown>): boolean {
  if (!pred) return true;
  const fields: [RegExp, string][] = [
    [/"id"/, 'id'],
    [/"tenant_id"/, 'tenantId'],
    [/"user_id"/, 'userId'],
    [/"contact_id"/, 'contactId'],
    [/"recording_url"/, 'recordingUrl'],
    [/"call_id"/, 'callId'],
  ];
  for (const [re, prop] of fields) {
    if (re.test(pred.sql) && prop in row && !pred.params.includes(row[prop])) return false;
  }
  if (/"deleted_at" IS NULL/i.test(pred.sql) && row['deletedAt']) return false;
  return true;
}

function rowsFor(projection: Record<string, unknown> | undefined, table: string, pred: Rendered | undefined): unknown[] {
  if (table === 'call_logs') {
    if (!call || !satisfies(pred, call as unknown as Record<string, unknown>)) return [];
    if (projection && 'totalCalls' in projection) {
      return [{ totalCalls: 3, totalSeconds: 300, lastCallAt: new Date('2026-01-02T00:00:00.000Z') }];
    }
    return [call];
  }
  if (table === 'call_recordings') return recordings.filter((r) => satisfies(pred, r));
  if (table === 'call_notes') return notes.filter((r) => satisfies(pred, r));
  if (table === 'conversation_metrics') return metrics.filter((r) => satisfies(pred, r));
  return [];
}

function makeSelect(projection?: Record<string, unknown>) {
  const state: { table: string; pred?: Rendered } = { table: '' };
  const builder: Record<string, unknown> = {};
  builder['from'] = (table: unknown) => { state.table = getTableName(table as never); return builder; };
  for (const m of ['leftJoin', 'innerJoin', 'orderBy', 'offset', 'groupBy']) builder[m] = () => builder;
  builder['where'] = (pred: unknown) => {
    state.pred = render(pred);
    selectPreds.push(state.pred);
    return builder;
  };
  builder['limit'] = async () => rowsFor(projection, state.table, state.pred);
  builder['then'] = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(rowsFor(projection, state.table, state.pred)).then(resolve);
  return builder;
}

function applyUpdate(table: string, values: Record<string, unknown>, rendered: Record<string, unknown>, pred?: Rendered) {
  const apply = (row: AnyRow) => {
    for (const [k, v] of Object.entries(values)) {
      if (v instanceof SQL) {
        const r = rendered[k] as Rendered;
        const patch = r.params.find((p) => typeof p === 'string' && p.startsWith('{'));
        if (patch) row[k] = { ...((row[k] as Record<string, unknown>) ?? {}), ...(JSON.parse(patch) as Record<string, unknown>) };
      } else {
        row[k] = v;
      }
    }
  };
  if (table === 'call_logs') {
    if (call && satisfies(pred, call as unknown as Record<string, unknown>)) apply(call as unknown as AnyRow);
    return;
  }
  const rows = table === 'call_recordings' ? recordings : table === 'call_notes' ? notes : table === 'conversation_metrics' ? metrics : [];
  for (const row of rows) if (satisfies(pred, row)) { apply(row); break; }
}

function makeUpdate(table: unknown) {
  const tableName = getTableName(table as never);
  const state: { values: Record<string, unknown>; pred?: Rendered } = { values: {} };
  const execute = () => {
    const rendered = renderValues(state.values);
    writes.push({ kind: 'update', table: tableName, rendered, pred: state.pred });
    applyUpdate(tableName, state.values, rendered, state.pred);
  };
  const builder: Record<string, unknown> = {
    set: (values: Record<string, unknown>) => { state.values = values; return builder; },
    where: (pred: unknown) => { state.pred = render(pred); return builder; },
    returning: async () => { execute(); return []; },
    then: (resolve: (v: unknown) => unknown) => Promise.resolve().then(() => { execute(); return resolve(undefined); }),
  };
  return builder;
}

function makeInsert(table: unknown) {
  const tableName = getTableName(table as never);
  return {
    values: async (values: Record<string, unknown>) => {
      writes.push({ kind: 'insert', table: tableName, rendered: renderValues(values) });
      const row = { id: `new-${writes.length}`, deletedAt: null, ...values } as AnyRow;
      if (tableName === 'call_recordings') recordings.push(row);
      else if (tableName === 'call_notes') notes.push(row);
      else if (tableName === 'conversation_metrics') metrics.push(row);
      return [row];
    },
  };
}

const mockDb = {
  select: vi.fn((projection?: Record<string, unknown>) => makeSelect(projection)),
  update: vi.fn((table: unknown) => makeUpdate(table)),
  insert: vi.fn((table: unknown) => makeInsert(table)),
};

vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/ai/speech-to-text', () => ({ transcribeRecording: vi.fn() }));
vi.mock('@/lib/ai/conversation-intelligence', () => ({ analyzeConversation: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C,>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});

const { requireAuth } = await import('@/lib/auth/middleware');
const { transcribeRecording } = await import('@/lib/ai/speech-to-text');
const { analyzeConversation } = await import('@/lib/ai/conversation-intelligence');
const { checkRateLimit } = await import('@/lib/rate-limit');
const { logError } = await import('@/lib/errors-server');
const route = await import('@/app/api/tenant/calls/[id]/transcribe/route');

const INTELLIGENCE = {
  summary: 'Customer accepted the renewal and asked for the order.',
  sentiment: { score: 0.5, label: 'positive' },
  nextSteps: ['Send the signed order'],
  source: 'ai' as const,
  provider: 'openai',
  model: 'gpt-4o-mini',
};

function ctx(permissions: Record<string, boolean>): AuthContext {
  return {
    userId: MINE, tenantId: TENANT, roleSlug: 'rep', permissions,
    isAdmin: false, isSuperAdmin: false,
  } as unknown as AuthContext;
}

const REP = { 'contacts.view': true, 'contacts.edit': true };
const MANAGER = { ...REP, 'contacts.view_all': true };

function setup(permissions: Record<string, boolean> = REP, as: 'mine' | 'other' = 'mine') {
  call = {
    id: CALL, tenantId: TENANT, userId: as === 'mine' ? MINE : OTHER, contactId: CONTACT,
    recordedUrl: RECORDING_URL, duration: 120, direction: 'outbound', metadata: {}, deletedAt: null,
  };
  recordings = []; notes = []; metrics = []; writes = []; selectPreds = [];
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue(ctx(permissions));
  (checkRateLimit as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  (transcribeRecording as ReturnType<typeof vi.fn>).mockResolvedValue({
    ok: true, text: 'Thanks for the call. I will send the order tomorrow.', model: 'whisper-1', latencyMs: 12,
  });
  (analyzeConversation as ReturnType<typeof vi.fn>).mockResolvedValue(INTELLIGENCE);
}

async function post(id: string = CALL): Promise<Response> {
  return (route.POST as (r: NextRequest, c: { params: Promise<{ id: string }> }) => Promise<Response>)(
    new NextRequest(new URL(`http://localhost:3000/api/tenant/calls/${id}/transcribe`), {
      method: 'POST', headers: { 'x-forwarded-for': '127.0.0.1' },
    }),
    { params: Promise.resolve({ id }) },
  );
}

async function get(id: string = CALL): Promise<Response> {
  return (route.GET as (r: NextRequest, c: { params: Promise<{ id: string }> }) => Promise<Response>)(
    new NextRequest(new URL(`http://localhost:3000/api/tenant/calls/${id}/transcribe`), {
      headers: { 'x-forwarded-for': '127.0.0.1' },
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setup();
});

describe('the pipeline resolves the call under tenant + owner scope (#4765)', () => {
  it('another rep\'s call is 404 and never reaches the provider', async () => {
    setup(REP, 'other');
    const res = await post();
    expect(res.status).toBe(404);
    expect(transcribeRecording).not.toHaveBeenCalled();
    const lookup = selectPreds[0]!;
    expect(lookup.sql).toMatch(/"call_logs"\."tenant_id"/);
    expect(lookup.sql).toMatch(/"call_logs"\."user_id"/);
    expect(lookup.params).toContain(TENANT);
    expect(lookup.params).toContain(MINE);
  });

  it('a contacts.view_all holder reaches any call in the tenant', async () => {
    setup(MANAGER, 'other');
    const res = await post();
    expect(res.status, await res.text()).toBe(200);
  });

  it('an unknown call is 404 and writes nothing', async () => {
    call = null;
    const res = await post();
    expect(res.status).toBe(404);
    expect(writes).toHaveLength(0);
  });
});

describe('the pipeline persists into the existing columns (#4765)', () => {
  it('stores the transcript, summary, sentiment and next steps', async () => {
    setup();
    const res = await post();
    const resText = await res.text();
    expect(res.status, resText).toBe(200);
    const body = JSON.parse(resText) as { data: { transcript: string; intelligence: typeof INTELLIGENCE } };
    expect(body.data.transcript).toContain('Thanks for the call');
    expect(body.data.intelligence.summary).toBe(INTELLIGENCE.summary);

    const recordingWrite = writes.find((w) => w.kind === 'insert' && w.table === 'call_recordings');
    expect(recordingWrite?.rendered['transcription']).toBe('Thanks for the call. I will send the order tomorrow.');

    const noteWrite = writes.find((w) => w.kind === 'insert' && w.table === 'call_notes');
    expect(noteWrite?.rendered['summary']).toBe(INTELLIGENCE.summary);
    expect(noteWrite?.rendered['sentiment']).toBe('positive');
    expect(noteWrite?.rendered['actionItems']).toEqual(['Send the signed order']);

    const metricWrite = writes.find((w) => w.kind === 'insert' && w.table === 'conversation_metrics');
    expect(metricWrite?.rendered['sentimentScore']).toBe('0.5000');
    expect(metricWrite?.rendered['totalCalls']).toBe(3);
    expect(metricWrite?.rendered['avgDurationSeconds']).toBe('100.00');

    const metaWrite = writes.filter((w) => w.kind === 'update' && w.table === 'call_logs').pop()!;
    const patch = JSON.parse((metaWrite.rendered['metadata'] as Rendered).params[0] as string) as {
      conversation_intelligence: { status: string; summary: string; sentiment: string };
    };
    expect(patch.conversation_intelligence.status).toBe('completed');
    expect(patch.conversation_intelligence.summary).toBe(INTELLIGENCE.summary);
    expect(patch.conversation_intelligence.sentiment).toBe('positive');
  });

  it('a second run updates the existing rows instead of duplicating them', async () => {
    setup();
    recordings = [{ id: 'rec-1', tenantId: TENANT, contactId: CONTACT, recordingUrl: RECORDING_URL, transcription: 'old', deletedAt: null }];
    notes = [{ id: 'note-1', tenantId: TENANT, contactId: CONTACT, callId: CALL, summary: 'old', deletedAt: null }];
    metrics = [{ id: 'metric-1', tenantId: TENANT, contactId: CONTACT, totalCalls: 0, deletedAt: null }];

    const res = await post();
    expect(res.status, await res.text()).toBe(200);

    for (const table of ['call_recordings', 'call_notes', 'conversation_metrics']) {
      expect(writes.some((w) => w.kind === 'update' && w.table === table), `${table} was not updated`).toBe(true);
      expect(writes.some((w) => w.kind === 'insert' && w.table === table), `${table} was duplicated`).toBe(false);
    }
    expect(recordings[0]!['transcription']).toContain('Thanks for the call');
    expect(metrics[0]!['sentimentScore']).toBe('0.5000');
  });
});

describe('a transcription failure is reported, logged and retryable (#4765)', () => {
  it('returns 502 with the provider code while the call log survives', async () => {
    setup();
    (transcribeRecording as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false, code: 'provider_error', message: 'transcription provider answered 500', retryable: true,
    });

    const res = await post();
    expect(res.status).toBe(502);
    const body = await res.json() as { error: { code: string; details: { retryable: boolean } } };
    expect(body.error.code).toBe('transcription_failed');
    expect(body.error.details.retryable).toBe(true);
    expect(call).not.toBeNull();
    expect(logError).toHaveBeenCalled();

    const metaWrite = writes.find((w) => w.kind === 'update' && w.table === 'call_logs')!;
    const patch = JSON.parse((metaWrite.rendered['metadata'] as Rendered).params[0] as string) as {
      conversation_intelligence: { status: string; code: string; retryable: boolean };
    };
    expect(patch.conversation_intelligence).toMatchObject({ status: 'failed', code: 'provider_error', retryable: true });
  });

  it('a call with no recording URL answers 422 without calling the provider', async () => {
    setup();
    call!.recordedUrl = null;
    const res = await post();
    expect(res.status).toBe(422);
    expect(transcribeRecording).not.toHaveBeenCalled();
  });
});

describe('the route keeps the sibling call routes\' gates (#4765)', () => {
  it('403s a caller without contacts.edit', async () => {
    setup({ 'contacts.view': true });
    const res = await post();
    expect(res.status).toBe(403);
    expect(transcribeRecording).not.toHaveBeenCalled();
  });

  it('returns the rate limiter\'s 429 as-is', async () => {
    setup();
    (checkRateLimit as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      NextResponse.json({ error: 'Rate limit exceeded. Try again later.' }, { status: 429 }),
    );
    const res = await post();
    expect(res.status).toBe(429);
    expect(requireAuth).not.toHaveBeenCalled();
  });

  it('GET returns the stored transcript and intelligence', async () => {
    setup();
    recordings = [{ id: 'rec-1', tenantId: TENANT, contactId: CONTACT, recordingUrl: RECORDING_URL, transcription: 'stored transcript', deletedAt: null }];
    call!.metadata = { conversation_intelligence: { status: 'completed', summary: 'stored summary' } };

    const res = await get();
    const resText = await res.text();
    expect(res.status, resText).toBe(200);
    const body = JSON.parse(resText) as { data: { transcript: string; intelligence: { summary: string } } };
    expect(body.data.transcript).toBe('stored transcript');
    expect(body.data.intelligence.summary).toBe('stored summary');
  });

  it('GET is owner scoped and 404s a foreign call', async () => {
    setup(REP, 'other');
    const res = await get();
    expect(res.status).toBe(404);
  });
});
