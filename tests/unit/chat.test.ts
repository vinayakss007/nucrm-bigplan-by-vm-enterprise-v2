import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInsert = vi.fn();
const mockUpdate = vi.fn();
const mockSelect = vi.fn();
const mockFindFirst = vi.fn();

const mockTxReturning = vi.fn();
const mockTxValues = vi.fn(() => ({ returning: mockTxReturning }));
const mockTxInsert = vi.fn(() => ({ values: mockTxValues }));
const mockTxSet = vi.fn(() => ({ where: vi.fn() }));
const mockTxUpdate = vi.fn(() => ({ set: mockTxSet }));

// #4623: chat conversion now runs in a tenant RLS context and delegates the
// actual capture to the shared lead adapter. Both are boundary mocks here;
// the adapter's own behaviour is covered by its test file.
const H = vi.hoisted(() => ({
  captureLead: vi.fn(),
  tx: {} as Record<string, unknown>,
}));

vi.mock('@/lib/leads/capture', () => ({ captureLead: H.captureLead }));
vi.mock('@/lib/db/rls', () => ({
  withTenantContext: async (_tenant: string, _user: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn(H.tx),
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    insert: (...args: unknown[]) => mockInsert(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
    select: (...args: unknown[]) => mockSelect(...args),
    query: {
      chatSessions: { findFirst: (...args: unknown[]) => mockFindFirst(...args) },
    },
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      return await cb({ insert: mockTxInsert, update: mockTxUpdate });
    }),
  },
}));

vi.mock('@/drizzle/schema/chat', () => ({
  chatSessions: {
    id: 'id', tenantId: 'tenant_id', status: 'status',
    visitorId: 'visitor_id', assignedTo: 'assigned_to',
    convertedLeadId: 'converted_lead_id', createdAt: 'created_at',
  },
  chatMessages: {
    id: 'id', sessionId: 'session_id', tenantId: 'tenant_id',
    createdAt: 'created_at', content: 'content', senderType: 'sender_type',
  },
}));

vi.mock('@/drizzle/schema', () => ({
  contacts: { id: 'id', tenantId: 'tenant_id' },
  tenants: { id: 'id', currentContacts: 'current_contacts' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((...args: unknown[]) => ['eq', ...args]),
  and: vi.fn((...args: unknown[]) => ['and', ...args]),
  desc: vi.fn((col: unknown) => ['desc', col]),
  ne: vi.fn((...args: unknown[]) => ['ne', ...args]),
  sql: vi.fn(),
}));

import {
  createChatSession,
  sendMessage,
  assignAgent,
  closeChatSession,
  convertChatToLead,
  getSessionMessages,
  getVisitorSession,
} from '@/lib/chat';

describe('Chat - createChatSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a new session with waiting status', async () => {
    const mockSession = {
      id: 'session-1', tenantId: 'tenant-1', visitorId: 'visitor-1',
      visitorName: 'Test User', visitorEmail: 'test@example.com',
      status: 'waiting', channel: 'web',
    };

    mockInsert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([mockSession]),
      }),
    });

    const result = await createChatSession({
      visitorId: 'visitor-1', tenantId: 'tenant-1',
      visitorName: 'Test User', visitorEmail: 'test@example.com',
    });

    expect(result).toEqual(mockSession);
    expect(result.status).toBe('waiting');
    expect(mockInsert).toHaveBeenCalled();
  });

  it('creates session with default channel when not specified', async () => {
    const mockSession = {
      id: 'session-2', tenantId: 'tenant-1', visitorId: 'visitor-2',
      status: 'waiting', channel: 'web',
    };

    mockInsert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([mockSession]),
      }),
    });

    const result = await createChatSession({
      visitorId: 'visitor-2', tenantId: 'tenant-1',
    });

    expect(result.channel).toBe('web');
  });

  it('creates session with custom channel', async () => {
    const mockSession = {
      id: 'session-3', tenantId: 'tenant-1', visitorId: 'visitor-3',
      status: 'waiting', channel: 'mobile',
    };

    mockInsert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([mockSession]),
      }),
    });

    const result = await createChatSession({
      visitorId: 'visitor-3', tenantId: 'tenant-1', channel: 'mobile',
    });

    expect(result.channel).toBe('mobile');
  });

  it('defaults visitorName and visitorEmail to null when not provided', async () => {
    const mockSession = {
      id: 'session-4', tenantId: 'tenant-1', visitorId: 'visitor-4',
      visitorName: null, visitorEmail: null, status: 'waiting', channel: 'web',
    };

    mockInsert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([mockSession]),
      }),
    });

    const result = await createChatSession({
      visitorId: 'visitor-4', tenantId: 'tenant-1',
    });

    expect(result.visitorName).toBeNull();
    expect(result.visitorEmail).toBeNull();
  });
});

describe('Chat - sendMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends message successfully in active session', async () => {
    mockFindFirst.mockResolvedValue({ id: 'session-1', status: 'active' });
    mockTxReturning.mockResolvedValue([{ id: 'msg-1', content: 'Hello', senderType: 'visitor' }]);

    const result = await sendMessage({
      sessionId: 'session-1', tenantId: 'tenant-1',
      content: 'Hello', senderType: 'visitor',
    });

    expect(result.success).toBe(true);
    expect(result.message).toBeDefined();
  });

  it('rejects message when session is closed', async () => {
    mockFindFirst.mockResolvedValue({ id: 'session-1', status: 'closed' });

    const result = await sendMessage({
      sessionId: 'session-1', tenantId: 'tenant-1',
      content: 'Hello', senderType: 'visitor',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session is closed');
  });

  it('returns error when session not found', async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await sendMessage({
      sessionId: 'non-existent', tenantId: 'tenant-1',
      content: 'Hello', senderType: 'visitor',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session not found');
  });

  it('sends agent message and moves waiting session to active', async () => {
    mockFindFirst.mockResolvedValue({ id: 'session-1', status: 'waiting' });
    mockTxReturning.mockResolvedValue([{ id: 'msg-1', content: 'Hi there!', senderType: 'agent' }]);
    mockTxSet.mockReturnValue({ where: vi.fn().mockResolvedValue([]) });

    const result = await sendMessage({
      sessionId: 'session-1', tenantId: 'tenant-1',
      content: 'Hi there!', senderType: 'agent',
    });

    expect(result.success).toBe(true);
    expect(mockTxUpdate).toHaveBeenCalled();
  });

  it('sends message with optional senderId', async () => {
    mockFindFirst.mockResolvedValue({ id: 'session-1', status: 'active' });
    mockTxReturning.mockResolvedValue([{ id: 'msg-1', senderId: 'agent-1' }]);

    const result = await sendMessage({
      sessionId: 'session-1', tenantId: 'tenant-1',
      content: 'Hello', senderType: 'agent', senderId: 'agent-1',
    });

    expect(result.success).toBe(true);
  });
});

describe('Chat - assignAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('assigns agent and sets status to active', async () => {
    mockFindFirst.mockResolvedValue({ id: 'session-1', status: 'waiting' });
    mockUpdate.mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([]),
      }),
    });

    const result = await assignAgent('session-1', 'agent-1', 'tenant-1');

    expect(result.success).toBe(true);
    expect(mockUpdate).toHaveBeenCalled();
  });

  it('returns error when session not found', async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await assignAgent('non-existent', 'agent-1', 'tenant-1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session not found');
  });
});

describe('Chat - closeChatSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('closes an active session', async () => {
    mockFindFirst.mockResolvedValue({ id: 'session-1' });
    mockUpdate.mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([]),
      }),
    });

    const result = await closeChatSession('session-1', 'tenant-1');

    expect(result.success).toBe(true);
  });

  it('returns error when session not found', async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await closeChatSession('non-existent', 'tenant-1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session not found');
  });
});

describe('Chat - convertChatToLead', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    H.tx = {
      query: { chatSessions: { findFirst: mockFindFirst } },
      update: mockTxUpdate,
    };
    mockTxSet.mockReturnValue({ where: vi.fn().mockResolvedValue([]) });
  });

  it('captures a real lead and stores the LEAD id on the session (#4623)', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'session-1', visitorName: 'Jane Doe', visitorEmail: 'jane@example.com',
      assignedTo: null, channel: 'web', convertedLeadId: null,
    });
    H.captureLead.mockResolvedValue({
      leadId: 'lead-1', contactId: 'contact-1', created: true, assignedTo: null,
    });

    const result = await convertChatToLead('session-1', 'tenant-1');

    expect(result.success).toBe(true);
    expect(result.leadId).toBe('lead-1');
    expect(H.captureLead).toHaveBeenCalledWith(
      H.tx,
      expect.objectContaining({
        tenantId: 'tenant-1',
        source: 'live_chat',
        email: 'jane@example.com',
        firstName: 'Jane',
        lastName: 'Doe',
        payload: expect.objectContaining({ chat_session_id: 'session-1' }),
      })
    );
    expect(mockTxUpdate).toHaveBeenCalled();
    expect(mockTxSet).toHaveBeenCalledWith(
      expect.objectContaining({ convertedLeadId: 'lead-1' })
    );
  });

  it('rejects conversion if already converted', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'session-1', convertedLeadId: 'existing-lead-1',
    });

    const result = await convertChatToLead('session-1', 'tenant-1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session already converted');
    expect(result.leadId).toBe('existing-lead-1');
    expect(H.captureLead).not.toHaveBeenCalled();
  });

  it('returns error when session not found', async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await convertChatToLead('non-existent', 'tenant-1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session not found');
    expect(H.captureLead).not.toHaveBeenCalled();
  });

  it('uses default name when visitorName is missing', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'session-1', visitorName: null, visitorEmail: null, convertedLeadId: null,
    });
    H.captureLead.mockResolvedValue({
      leadId: 'lead-2', contactId: null, created: true, assignedTo: null,
    });

    const result = await convertChatToLead('session-1', 'tenant-1');

    expect(result.success).toBe(true);
    expect(H.captureLead).toHaveBeenCalledWith(
      H.tx,
      expect.objectContaining({ firstName: 'Chat', lastName: 'Visitor' })
    );
  });
});

describe('Chat - getSessionMessages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns messages for a session', async () => {
    const mockMessages = [
      { id: 'msg-1', content: 'Hello', sessionId: 'session-1' },
      { id: 'msg-2', content: 'Hi!', sessionId: 'session-1' },
    ];
    mockSelect.mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue(mockMessages),
          }),
        }),
      }),
    });

    const result = await getSessionMessages('session-1', 'tenant-1');

    expect(result).toEqual(mockMessages);
    expect(result).toHaveLength(2);
  });

  it('returns empty array when no messages', async () => {
    mockSelect.mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
    });

    const result = await getSessionMessages('session-1', 'tenant-1');

    expect(result).toEqual([]);
  });

  it('respects custom limit', async () => {
    mockSelect.mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
    });

    await getSessionMessages('session-1', 'tenant-1', 10);

    const limitFn = mockSelect.mock.results[0]?.value
      .from.mock.results[0]?.value
      .where.mock.results[0]?.value
      .orderBy.mock.results[0]?.value
      .limit;

    expect(limitFn).toHaveBeenCalledWith(10);
  });
});

describe('Chat - getVisitorSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('matches on the session id AND the visitor id it was created with', async () => {
    mockFindFirst.mockResolvedValue({ id: 'session-1', tenantId: 'tenant-1', status: 'active' });

    const result = await getVisitorSession('session-1', 'visitor-1');

    expect(result).toMatchObject({ id: 'session-1', tenantId: 'tenant-1' });
    const arg = mockFindFirst.mock.calls[0]?.[0] as { where: unknown; columns: unknown };
    expect(arg.where).toEqual(['and', ['eq', 'id', 'session-1'], ['eq', 'visitor_id', 'visitor-1']]);
    expect(arg.columns).toEqual({ id: true, tenantId: true, status: true });
  });

  it('returns nothing for a wrong visitor id', async () => {
    mockFindFirst.mockResolvedValue(undefined);
    await expect(getVisitorSession('session-1', 'someone-else')).resolves.toBeUndefined();
  });
});
