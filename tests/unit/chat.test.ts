import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInsert = vi.fn();
const mockUpdate = vi.fn();
const mockSelect = vi.fn();
const mockFindFirst = vi.fn();
const mockLeadFindFirst = vi.fn();
const mockContactFindFirst = vi.fn();

const mockTxReturning = vi.fn();
const mockTxValues = vi.fn(() => ({ returning: mockTxReturning }));
const mockTxInsert = vi.fn(() => ({ values: mockTxValues }));
const mockTxSet = vi.fn(() => ({ where: vi.fn() }));
const mockTxUpdate = vi.fn(() => ({ set: mockTxSet }));

vi.mock('@/drizzle/db', () => ({
  db: {
    insert: (...args: unknown[]) => mockInsert(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
    select: (...args: unknown[]) => mockSelect(...args),
    query: {
      chatSessions: { findFirst: (...args: unknown[]) => mockFindFirst(...args) },
    },
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      return await cb({
        execute: async () => ({ rows: [] }),
        insert: mockTxInsert,
        update: mockTxUpdate,
        select: () => ({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: () => ({ for: async () => [] }),
              }),
            }),
          }),
        }),
        query: {
          contacts: { findFirst: (...args: unknown[]) => mockContactFindFirst(...args) },
          companies: { findFirst: async () => null },
          leads: { findFirst: (...args: unknown[]) => mockLeadFindFirst(...args) },
        },
      });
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
  contacts: { id: 'id', tenantId: 'tenant_id', email: 'email', deletedAt: 'deleted_at', score: 'score', phone: 'phone', jobTitle: 'job_title', companyId: 'company_id', linkedinUrl: 'linkedin_url' },
  tenants: { id: 'id', currentContacts: 'current_contacts' },
  leads: { id: 'id', tenantId: 'tenant_id', email: 'email', deletedAt: 'deleted_at', contactId: 'contact_id', tags: 'tags', formSubmissionsCount: 'form_submissions_count', assignedTo: 'assigned_to' },
  companies: { id: 'id', tenantId: 'tenant_id', name: 'name', deletedAt: 'deleted_at' },
  leadActivities: { id: 'id' },
  activities: { id: 'id' },
  assignmentRules: { id: 'id' },
  assignmentLogs: { id: 'id' },
  teamMembers: { id: 'id' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((...args: unknown[]) => ['eq', ...args]),
  and: vi.fn((...args: unknown[]) => ['and', ...args]),
  desc: vi.fn((col: unknown) => ['desc', col]),
  ne: vi.fn((...args: unknown[]) => ['ne', ...args]),
  isNull: vi.fn((col: unknown) => ['isNull', col]),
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
    mockLeadFindFirst.mockResolvedValue(null);
    mockContactFindFirst.mockResolvedValue(null);
  });

  it('converts session to a real lead and links its contact', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'session-1', visitorName: 'Jane Doe', visitorEmail: 'jane@example.com', convertedLeadId: null,
    });
    mockTxReturning
      .mockResolvedValueOnce([{ id: 'contact-1' }])
      .mockResolvedValueOnce([{ id: 'lead-1' }]);
    mockTxSet.mockReturnValue({ where: vi.fn().mockResolvedValue([]) });

    const result = await convertChatToLead('session-1', 'tenant-1');

    expect(result.success).toBe(true);
    // #4623: the id is a lead id now, not a contact id wearing the name.
    expect(result.leadId).toBe('lead-1');
    expect(result.contactId).toBe('contact-1');
    // #3409 — the contact created here must pay for itself in tenants.current_contacts
    expect(mockTxUpdate).toHaveBeenCalledWith(expect.objectContaining({ currentContacts: 'current_contacts' }));
  });

  it('reuses the lead that already exists for the visitor e-mail', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'session-2', visitorName: 'Jane Doe', visitorEmail: 'jane@example.com', convertedLeadId: null,
    });
    mockContactFindFirst.mockResolvedValue({ id: 'contact-9', score: 0, phone: null, jobTitle: null, companyId: null, linkedinUrl: null });
    mockLeadFindFirst.mockResolvedValue({ id: 'lead-9', contactId: 'contact-9', assignedTo: null, tags: [], formSubmissionsCount: 0 });
    mockTxSet.mockReturnValue({ where: vi.fn().mockResolvedValue([]) });

    const result = await convertChatToLead('session-2', 'tenant-1');

    expect(result).toMatchObject({ success: true, leadId: 'lead-9', contactId: 'contact-9' });
    // No second lead/contact/history row for the same person.
    expect(mockTxInsert).not.toHaveBeenCalled();
  });

  it('rejects conversion if already converted', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'session-1', convertedLeadId: 'existing-contact-1',
    });

    const result = await convertChatToLead('session-1', 'tenant-1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session already converted');
    expect(result.leadId).toBe('existing-contact-1');
  });

  it('returns error when session not found', async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await convertChatToLead('non-existent', 'tenant-1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Session not found');
  });

  it('uses default name when visitorName is missing', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'session-1', visitorName: null, visitorEmail: null, convertedLeadId: null,
    });
    mockTxReturning.mockResolvedValue([{ id: 'contact-2' }]);
    mockTxSet.mockReturnValue({ where: vi.fn().mockResolvedValue([]) });

    const result = await convertChatToLead('session-1', 'tenant-1');

    expect(result.success).toBe(true);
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
