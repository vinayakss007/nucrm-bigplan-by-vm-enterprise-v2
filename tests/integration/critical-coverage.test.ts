/**
 * CRITICAL COVERAGE TESTS
 * Targets: crypto.ts (line 53), errors.ts (logError, withErrorLogging),
 *          db/client.ts (query retry, cache, countRows), env.ts (initEnv)
 * Uses real Docker PostgreSQL for integration tests
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('crypto - 100% coverage', () => {
  describe('decrypt format validation', () => {
    it('throws on invalid format - missing parts', async () => {
      const { decrypt } = await import('@/lib/crypto');
      
      await expect(() => decrypt('invalid-format', 'test-key')).toThrow('Invalid encrypted format');
    });

    it('throws on empty parts', async () => {
      const { decrypt } = await import('@/lib/crypto');
      
      await expect(() => decrypt('::', 'test-key-32-chars-long!!')).toThrow('Invalid encrypted format');
    });
  });

  describe('encrypt edge cases', () => {
    it('handles very long plaintext', async () => {
      const { encrypt, decrypt } = await import('@/lib/crypto');
      const key = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
      const longText = 'a'.repeat(1000);
      
      const encrypted = encrypt(longText, key);
      const decrypted = decrypt(encrypted, key);
      
      expect(decrypted).toBe(longText);
    });

    it('handles special characters', async () => {
      const { encrypt, decrypt } = await import('@/lib/crypto');
      const key = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
      const special = 'Hello 🌍! @#$%^&*()_+-=[]{}|;:\'",.<>?/\\`~';
      
      const encrypted = encrypt(special, key);
      const decrypted = decrypt(encrypted, key);
      
      expect(decrypted).toBe(special);
    });
  });

  describe('hashPassword edge cases', () => {
    it('handles unicode characters', async () => {
      const { hashPassword, verifyPassword } = await import('@/lib/crypto');
      
      const hash = await hashPassword('パスワード123!');
      const valid = await verifyPassword('パスワード123!', hash);
      
      expect(valid).toBe(true);
    });
  });
});

describe('errors - 100% coverage', () => {
  describe('logError', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('logs Error object with full details', async () => {
      const { logError } = await import('@/lib/errors');
      
      const error = new Error('Test error message');
      
      expect(() => logError({
        error,
        context: 'test-context',
        tenantId: 'tenant-123',
        userId: 'user-456',
        level: 'warning',
        metadata: { key: 'value' },
      })).not.toThrow();
    });

    it('logs non-Error objects', async () => {
      const { logError } = await import('@/lib/errors');
      
      expect(() => logError({
        error: 'string error',
        context: 'string-context',
      })).not.toThrow();
    });

    it('logs null/undefined errors', async () => {
      const { logError } = await import('@/lib/errors');
      
      expect(() => logError({
        error: null,
        context: 'null-context',
      })).not.toThrow();
      
      expect(() => logError({
        error: undefined,
        context: 'undefined-context',
      })).not.toThrow();
    });

    it('handles very long error messages', async () => {
      const { logError } = await import('@/lib/errors');
      
      const longError = new Error('a'.repeat(2000));
      
      expect(() => logError({
        error: longError,
        context: 'long-error',
      })).not.toThrow();
    });

    it('handles errors with long stack traces', async () => {
      const { logError } = await import('@/lib/errors');
      
      function nestedFunction() {
        throw new Error('Nested error');
      }
      
      try {
        nestedFunction();
      } catch (err) {
        expect(() => logError({
          error: err,
          context: 'nested-context',
        })).not.toThrow();
      }
    });
  });

  describe('withErrorLogging', () => {
    it('returns result when function succeeds', async () => {
      const { withErrorLogging } = await import('@/lib/errors');
      
      const fn = vi.fn().mockResolvedValue('success');
      const result = await withErrorLogging(fn, 'test-context');
      
      expect(result).toBe('success');
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('returns null and logs when function throws', async () => {
      const { withErrorLogging } = await import('@/lib/errors');
      
      const fn = vi.fn().mockRejectedValue(new Error('Function error'));
      const result = await withErrorLogging(fn, 'fail-context', {
        tenantId: 't-1',
        userId: 'u-1',
      });
      
      expect(result).toBeNull();
    });

    it('handles async function errors', async () => {
      const { withErrorLogging } = await import('@/lib/errors');
      
      const fn = async () => {
        await new Promise(r => setTimeout(r, 10));
        throw new Error('Async error');
      };
      
      const result = await withErrorLogging(fn, 'async-context');
      expect(result).toBeNull();
    });
  });

  describe('DatabaseError', () => {
    it('creates with custom message and details', async () => {
      const { DatabaseError, ErrorCode } = await import('@/lib/errors');
      
      const error = new DatabaseError('Connection lost', 'timeout after 30s');
      
      expect(error.message).toBe('Connection lost');
      expect(error.details).toBe('timeout after 30s');
      expect(error.code).toBe(ErrorCode.DB_QUERY_FAILED);
    });
  });

  describe('EmailError', () => {
    it('creates with custom message and details', async () => {
      const { EmailError, ErrorCode } = await import('@/lib/errors');
      
      const error = new EmailError('SMTP unavailable', 'host=mail.example.com');
      
      expect(error.message).toBe('SMTP unavailable');
      expect(error.details).toBe('host=mail.example.com');
      expect(error.code).toBe(ErrorCode.EMAIL_SEND_FAILED);
    });
  });

  describe('handleError - all branches', () => {
    it('handles database errors by message detection', async () => {
      const { handleError } = await import('@/lib/errors');
      
      const error = new Error('database connection failed');
      const response = handleError(error);
      
      expect(response).toBeDefined();
    });

    it('handles validation errors by message detection', async () => {
      const { handleError } = await import('@/lib/errors');
      
      const error = new Error('validation failed for input');
      const response = handleError(error);
      
      expect(response).toBeDefined();
    });
  });
});

describe('db/client - integration with Docker PostgreSQL', () => {
  const dbUrl = process.env.DATABASE_URL;

  if (!dbUrl) {
    it.skip('skips - no DATABASE_URL', () => {});
    return;
  }

  // Actually test if PostgreSQL is reachable
  let dbAvailable = false;
  beforeAll(async () => {
    try {
      const { Pool } = await import('pg');
      const pool = new Pool({ connectionString: dbUrl, connectionTimeoutMillis: 3000 });
      const client = await pool.connect();
      client.release();
      await pool.end();
      dbAvailable = true;
    } catch {
      dbAvailable = false;
    }
  });

  // Helper to conditionally skip tests when DB is unavailable
  function itIfDb(name: string, fn?: () => void | Promise<void>, timeout?: number) {
    if (dbAvailable) {
      it(name, fn, timeout);
    } else {
      it.skip(`[skipped - PostgreSQL unavailable] ${name}`, () => {});
    }
  }

  describe('getPool with real DB', () => {
    beforeEach(() => {
      vi.resetModules();
      delete (global as { __pgPool?: unknown }).__pgPool;
    });

    itIfDb('creates pool and connects successfully', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { getPool } = await import('@/lib/db/client');
      const pool = getPool();
      
      expect(pool).toBeDefined();
      
      // Test actual connection
      const result = await pool.query('SELECT 1 as test');
      expect(result.rows[0].test).toBe(1);
    });
  });

  describe('query with retry logic', () => {
    beforeEach(() => {
      vi.resetModules();
      delete (global as { __pgPool?: unknown }).__pgPool;
    });

    itIfDb('executes query successfully', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      process.env.NODE_ENV = 'test';
      
      const { query } = await import('@/lib/db/client');
      const result = await query('SELECT $1::text as name', ['test-user']);
      
      expect(result.rows[0].name).toBe('test-user');
    });

    itIfDb('queryOne returns single row or null', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { queryOne } = await import('@/lib/db/client');
      
      // With data
      const row = await queryOne('SELECT $1::text as value', ['hello']);
      expect(row).toEqual({ value: 'hello' });
      
      // Without data
      const nullRow = await queryOne('SELECT $1::text as value WHERE false', ['test']);
      expect(nullRow).toBeNull();
    });

    itIfDb('queryMany returns all rows', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { queryMany } = await import('@/lib/db/client');
      const rows = await queryMany('SELECT generate_series(1, 3) as num');
      
      expect(rows).toHaveLength(3);
      expect(rows[0].num).toBe(1);
    });
  });

  describe('withTransaction', () => {
    beforeEach(() => {
      vi.resetModules();
      delete (global as { __pgPool?: unknown }).__pgPool;
    });

    itIfDb('commits on success', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { withTransaction, query: _query } = await import('@/lib/db/client');
      
      const result = await withTransaction(async (client) => {
        await client.query('SELECT 1');
        return 'committed';
      });
      
      expect(result).toBe('committed');
    });

    itIfDb('rolls back on error', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { withTransaction } = await import('@/lib/db/client');
      
      await expect(withTransaction(async () => {
        throw new Error('Transaction failed');
      })).rejects.toThrow('Transaction failed');
    });
  });

  describe('buildInsert with real tables', () => {
    beforeEach(() => {
      vi.resetModules();
      delete (global as { __pgPool?: unknown }).__pgPool;
    });

    it('builds valid INSERT for notes table', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { buildInsert, query: _query } = await import('@/lib/db/client');
      
      const stmt = buildInsert('notes', {
        tenant_id: '00000000-0000-0000-0000-000000000001',
        content: 'Test note',
        created_by: '00000000-0000-0000-0000-000000000001',
      });
      
      expect(stmt.sql).toContain('INSERT INTO public.notes');
      expect(stmt.values).toContain('Test note');
    });

    it('builds valid UPDATE for notes table', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { buildUpdate } = await import('@/lib/db/client');
      
      const stmt = buildUpdate(
        'notes',
        { content: 'Updated note' },
        { id: '00000000-0000-0000-0000-000000000001' }
      );
      
      expect(stmt.sql).toContain('UPDATE public.notes');
      expect(stmt.sql).toContain('updated_at=now()');
    });
  });

  describe('countRows', () => {
    beforeEach(() => {
      vi.resetModules();
      delete (global as { __pgPool?: unknown }).__pgPool;
    });

    itIfDb('counts rows with valid where clause', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { countRows } = await import('@/lib/db/client');
      
      // Use a table that definitely exists and has rows
      const count = await countRows('users', { is_super_admin: false });
      
      expect(count).toBeGreaterThanOrEqual(0);
    });
  });

  describe('dbCache integration', () => {
    beforeEach(() => {
      vi.resetModules();
      delete (global as { __pgPool?: unknown }).__pgPool;
    });

    it('caches and returns data', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { dbCache } = await import('@/lib/db/cache');
      
      let fetchCount = 0;
      const fetcher = async () => {
        fetchCount++;
        return { data: 'fresh', timestamp: Date.now() };
      };
      
      // First call - fetches
      const result1 = await dbCache('test-key', 5000, fetcher);
      expect(result1.data).toBe('fresh');
      expect(fetchCount).toBe(1);
      
      // Second call - uses cache
      const result2 = await dbCache('test-key', 5000, fetcher);
      expect(result2.data).toBe('fresh');
      expect(fetchCount).toBe(1); // Still 1!
      
      // Different key - fetches again
      const _result3 = await dbCache('other-key', 5000, fetcher);
      expect(fetchCount).toBe(2);
    });
  });

  describe('invalidateCache', () => {
    beforeEach(() => {
      vi.resetModules();
      delete (global as { __pgPool?: unknown }).__pgPool;
    });

    it('invalidates matching keys', async () => {
      process.env.DATABASE_URL = dbUrl;
      process.env.DATABASE_SSL = 'false';
      process.env.DATABASE_POOL_SIZE = '5';
      
      const { dbCache, invalidateCache } = await import('@/lib/db/cache');
      
      await dbCache('user:1:profile', 5000, async () => ({ name: 'user1' }));
      await dbCache('user:2:profile', 5000, async () => ({ name: 'user2' }));
      await dbCache('settings:general', 5000, async () => ({ theme: 'dark' }));
      
      invalidateCache('user:');
      
      // user keys should be invalidated
      let fetchCount = 0;
      await dbCache('user:1:profile', 5000, async () => {
        fetchCount++;
        return { name: 'user1-new' };
      });
      
      expect(fetchCount).toBe(1);
    });
  });
});

describe('env - 100% coverage', () => {
  describe('initEnv', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
      vi.resetModules();
      process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/test';
      // High-entropy fixtures (>2 unique chars) so they pass validateNotWeak();
      // lengths preserved: JWT/SESSION 48, ENCRYPTION_KEY 64, CRON_SECRET 32.
      process.env.JWT_SECRET = '9a1c3e5b7d2f4068'.repeat(3);
      process.env.SESSION_SECRET = 'b2e8d4f6a0c91537'.repeat(3);
      process.env.ENCRYPTION_KEY =
        '4d6b8f0a2c9e1b3d5f7a9c0e2b4d6f8a1c3e5b7d9f0a2c4e6b8d1f3a5c7e9b0d';
      process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
      process.env.SETUP_KEY = 'a'.repeat(24);
      process.env.ALLOWED_ORIGINS = '*';
      process.env.CRON_SECRET = '9a1c3e5b7d9f2a4c6e8b0d1f3a5c7e9b';
      process.env.DATABASE_POOL_SIZE = '5';
      process.env.NODE_ENV = 'development';
      delete process.env.REDIS_URL;
      delete process.env.RESEND_API_KEY;
      delete process.env.SENTRY_DSN;
      vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
      process.env = { ...originalEnv };
    });

    it('initializes env with all valid values', async () => {
      const { initEnv } = await import('@/lib/env');
      
      const config = initEnv();
      
      expect(config.databaseUrl).toBe('postgresql://user:pass@localhost:5432/test');
      expect(config.jwtSecret).toHaveLength(48);
      expect(config.appUrl).toBe('http://localhost:3000');
      expect(config.nodeEnv).toBe('development');
      expect(config.databasePoolSize).toBe(5);
      expect(config.databaseSsl).toBe(false);
    });

    it('initializes with optional values', async () => {
      process.env.RESEND_API_KEY = 're_test_abc123';
      process.env.SENTRY_DSN = 'https://key@sentry.io/123';
      process.env.REDIS_URL = 'redis://localhost:6379';
      
      const { initEnv } = await import('@/lib/env');
      
      const config = initEnv();
      
      expect(config.resendApiKey).toBe('re_test_abc123');
      expect(config.sentryDsn).toBe('https://key@sentry.io/123');
    });

    it('parses DATABASE_SSL true', async () => {
      process.env.DATABASE_SSL = 'true';
      
      const { initEnv } = await import('@/lib/env');
      const config = initEnv();
      
      expect(config.databaseSsl).toBe(true);
    });

    it('shows test mode email message', async () => {
      // Hermetic: a developer's .env.local may point SMTP at a local sink.
      const saved = { host: process.env.SMTP_HOST, port: process.env.SMTP_PORT, resend: process.env.RESEND_API_KEY };
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_PORT;
      delete process.env.RESEND_API_KEY;
      try {
        const { initEnv } = await import('@/lib/env');
        initEnv();

        expect(console.log).toHaveBeenCalledWith(
          expect.stringContaining('Email: Not configured')
        );
      } finally {
        if (saved.host !== undefined) process.env.SMTP_HOST = saved.host;
        if (saved.port !== undefined) process.env.SMTP_PORT = saved.port;
        if (saved.resend !== undefined) process.env.RESEND_API_KEY = saved.resend;
      }
    });
  });
});
