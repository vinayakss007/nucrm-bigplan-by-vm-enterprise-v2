import { describe, it, expect } from 'vitest';
import { checkErasureAllowed, GDPR_ERASURE_CONFIRMATION } from '@/lib/compliance/erasure-guard';

const OWNER = 'owner-1';
const base = { authMethod: 'jwt', isSuperAdmin: false, isAdmin: true, userId: OWNER, ownerId: OWNER, confirm: GDPR_ERASURE_CONFIRMATION };

describe('checkErasureAllowed (tenant-wide GDPR erasure)', () => {
  it('allows the owner, in a session, with the typed phrase', () => {
    expect(checkErasureAllowed(base)).toEqual({ ok: true });
  });

  it('refuses an API key, even the owner\'s, even with the phrase', () => {
    expect(checkErasureAllowed({ ...base, authMethod: 'api_key' })).toMatchObject({ ok: false, status: 403, code: 'ERASURE_REQUIRES_SESSION' });
  });

  it('refuses a workspace admin who is not the owner', () => {
    expect(checkErasureAllowed({ ...base, userId: 'admin-2' })).toMatchObject({ ok: false, status: 403, code: 'ERASURE_OWNER_ONLY' });
  });

  it('allows a platform super-admin (with the phrase)', () => {
    expect(checkErasureAllowed({ ...base, userId: 'sa', isSuperAdmin: true, isAdmin: false })).toEqual({ ok: true });
  });

  it('falls back to workspace admins when the workspace has no owner on record, but never to members', () => {
    expect(checkErasureAllowed({ ...base, userId: 'admin-2', ownerId: null })).toEqual({ ok: true });
    expect(checkErasureAllowed({ ...base, userId: 'member', ownerId: null, isAdmin: false })).toMatchObject({ ok: false, code: 'ERASURE_OWNER_ONLY' });
  });

  it('requires the exact phrase: missing, wrong, lower-case and boolean are all refused', () => {
    for (const confirm of [undefined, '', 'yes', true, GDPR_ERASURE_CONFIRMATION.toLowerCase(), 'ERASE ALL']) {
      expect(checkErasureAllowed({ ...base, confirm }), String(confirm)).toMatchObject({ ok: false, status: 400, code: 'ERASURE_CONFIRMATION_REQUIRED' });
    }
  });

  it('tolerates surrounding whitespace in the typed phrase', () => {
    expect(checkErasureAllowed({ ...base, confirm: `  ${GDPR_ERASURE_CONFIRMATION} ` })).toEqual({ ok: true });
  });
});
