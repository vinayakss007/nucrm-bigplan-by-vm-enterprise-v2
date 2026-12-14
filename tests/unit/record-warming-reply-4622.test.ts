/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4622 — an inbound WhatsApp answer to a warming touch becomes a raw reply row.
 *
 * The AI analysis is deliberately NOT in this path: the existing lead-warming
 * cron picks up `ai_analyzed = false` rows. These tests pin the matching rule
 * (same tenant, contact and channel, recent, not deleted) and the stored shape.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { recordWarmingReplyFromInbound } from '@/lib/replies/record-warming-reply';

const TENANT = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const dialect = new PgDialect();

type Capture = {
  where?: unknown;
  orderBy?: unknown[];
  limit?: number;
  values?: Record<string, unknown>;
  insertTable?: string;
};

let capture: Capture;
let selectRows: unknown[];
let returningRows: unknown[];

function txMock() {
  return {
    select: () => ({
      from: (table: unknown) => {
        capture.insertTable ??= String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? table);
        return {
          where: (where: unknown) => {
            capture.where = where;
            return {
              orderBy: (...orderBy: unknown[]) => {
                capture.orderBy = orderBy;
                return {
                  limit: async (limit: number) => {
                    capture.limit = limit;
                    return selectRows;
                  },
                };
              },
            };
          },
        };
      },
    }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        capture.insertTable = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? table);
        capture.values = values;
        return { returning: async () => returningRows };
      },
    }),
  };
}

beforeEach(() => {
  capture = {};
  selectRows = [{ id: 'warming-message-1' }];
  returningRows = [{ id: 'reply-1' }];
});

describe('recordWarmingReplyFromInbound (#4622)', () => {
  it('matches the latest warming message in this tenant/contact/channel and stores the reply', async () => {
    const id = await recordWarmingReplyFromInbound(txMock() as never, {
      tenantId: TENANT,
      contactId: CONTACT,
      channel: 'whatsapp',
      content: 'Yes, send pricing',
      externalMessageId: 'wamid.1',
    });

    expect(id).toBe('reply-1');

    const query = dialect.sqlToQuery(capture.where as never);
    expect(query.sql).toMatch(/"tenant_id"\s*=\s*\$/i);
    expect(query.sql).toMatch(/"contact_id"\s*=\s*\$/i);
    expect(query.sql).toMatch(/"channel"\s*=\s*\$/i);
    expect(query.sql).toMatch(/"created_at"\s*>=\s*\$/i);
    expect(query.params).toEqual(expect.arrayContaining([TENANT, CONTACT, 'whatsapp']));
    expect(capture.limit).toBe(1);

    const order = dialect.sqlToQuery(capture.orderBy![0] as never);
    expect(order.sql).toMatch(/desc/i);

    expect(capture.values).toMatchObject({
      tenantId: TENANT,
      messageId: 'warming-message-1',
      contactId: CONTACT,
      channel: 'whatsapp',
      replyContent: 'Yes, send pricing',
      aiAnalyzed: false,
      metadata: { external_message_id: 'wamid.1' },
    });
  });

  it('does nothing when no warming message was sent recently', async () => {
    selectRows = [];
    const id = await recordWarmingReplyFromInbound(txMock() as never, {
      tenantId: TENANT, contactId: CONTACT, channel: 'whatsapp', content: 'hello',
    });
    expect(id).toBeNull();
    expect(capture.values).toBeUndefined();
  });

  it('omits metadata when the inbound message has no provider id', async () => {
    await recordWarmingReplyFromInbound(txMock() as never, {
      tenantId: TENANT, contactId: CONTACT, channel: 'whatsapp', content: 'hello',
    });
    expect(capture.values?.metadata).toEqual({});
  });
});
