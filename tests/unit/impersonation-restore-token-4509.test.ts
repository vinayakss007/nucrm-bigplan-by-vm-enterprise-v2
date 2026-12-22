/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4509: the parked impersonation credential must be a dedicated, short-lived
 * restore token — never the admin's live 30-day session JWT (the parked
 * cookie's 1-day Max-Age never bounded the JWT's own validity).
 *
 * Source-level pins (the routes are DB-transaction-heavy with no route-level
 * harness in-tree): start mints `createToken(ctx.userId, 1)`, stores only its
 * hash in the record notes, inserts its own revocable sessions row, parks
 * THAT value, and retires a predecessor's restore row with its record.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname!, '..', '..');
const start = readFileSync(join(ROOT, 'app/api/superadmin/impersonate/route.ts'), 'utf8');

describe('#4509 impersonation restore credential', () => {
  it('mints a dedicated short-lived restore token instead of parking the live session cookie', () => {
    expect(start).toContain('createToken(ctx.userId, 1)');
    // The admin's live session cookie is read ONLY to capture their workspace
    // pointer; what gets parked is still a freshly minted credential, never it.
    expect(start).toContain("request.cookies.get('nucrm_session')");
    expect(start).not.toMatch(/setImpersonationTokenCookie\(\s*adminSessionToken/);
    expect(start).toContain('setImpersonationTokenCookie(restoreToken, IMPERSONATION_TTL_HOURS / 24)');
  });

  it('gives the restore credential its own revocable sessions row, expiring with the token', () => {
    expect(start).toMatch(/tx\.insert\(sessions\)\.values\(\{\s*userId: ctx\.userId,\s*tokenHash: adminTokenHash,/);
  });

  it('records only the restore hash in the impersonation notes', () => {
    expect(start).toContain('adminTokenHash');
    expect(start).toMatch(/notes: JSON\.stringify\(\{ originalMembershipState, tokenHash: targetTokenHash, adminTokenHash,/);
  });

  it('retires a predecessor restore row together with its record', () => {
    expect(start).toMatch(/priorNotes\.adminTokenHash[\s\S]{0,200}tx\.delete\(sessions\)/);
  });

  it('writes the target session as its owner, then hands the console identity back (#4810)', () => {
    const targetInsert = start.indexOf('userId: targetUserId,');
    const adopt = start.indexOf('setUserContext(targetUserId, tx);');
    const handBack = start.indexOf('setUserContext(ctx.userId, tx);', targetInsert);
    const restoreInsert = start.lastIndexOf('userId: ctx.userId,');

    expect(adopt).toBeGreaterThan(-1);
    expect(adopt).toBeLessThan(targetInsert);
    expect(handBack).toBeGreaterThan(targetInsert);
    expect(handBack).toBeLessThan(restoreInsert);
  });

  it('retires a superseded target session as that user, not as the admin (#4826)', () => {
    // A filtered DELETE under sessions_user_own affects zero rows silently, so
    // the pin is the identity window: adopt the prior target for the delete,
    // then hand the console identity back.
    const retire = start.indexOf('tx.delete(sessions).where(eq(sessions.tokenHash, priorNotes.tokenHash))');
    const adopt = start.indexOf('setUserContext(prior.targetUserId, tx);');
    const handBack = start.indexOf('setUserContext(ctx.userId, tx);', adopt);

    expect(adopt).toBeGreaterThan(-1);
    expect(adopt).toBeLessThan(retire);
    expect(handBack).toBeGreaterThan(retire);
  });
});
