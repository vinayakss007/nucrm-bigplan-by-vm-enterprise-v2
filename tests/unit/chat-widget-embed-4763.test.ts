/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4763 — the live-chat widget API existed but no browser asset did, and the
 * widget path was not reachable anonymously at the edge.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4763 embeddable chat widget', () => {
  it('ships a browser asset that drives the existing widget API', () => {
    const source = read('app/api/embed/chat.js/route.ts');
    for (const needle of [
      "'/api/tenant/chat/widget'",
      '/messages?visitorId=',
      'localStorage',
      'setInterval(loadMessages, 5000)',
      'textContent',
      'data-tenant',
    ]) {
      expect(source, needle).toContain(needle);
    }
  });

  it('the visitor message route authenticates on session + visitor id, not a user session', () => {
    const source = read('app/api/tenant/chat/widget/[sessionId]/messages/route.ts');
    expect(source).toContain('getVisitorSession');
    expect(source).toContain('checkPublicRateLimit');
    expect(source).not.toContain('requireAuth');
    expect(source).toContain("senderType: 'visitor'");
  });

  it('the widget paths are reachable anonymously at the edge', () => {
    expect(read('proxy.ts')).toContain("'/api/tenant/chat/widget'");
  });

  it('the session lookup requires both credentials', () => {
    const source = read('lib/chat.ts');
    expect(source).toMatch(
      /getVisitorSession[\s\S]*eq\(chatSessions\.id, sessionId\)[\s\S]*eq\(chatSessions\.visitorId, visitorId\)/,
    );
  });
});
