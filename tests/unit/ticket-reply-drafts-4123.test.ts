import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4123 — a reply draft must belong to one ticket, never to the whole list. */
describe('superadmin ticket reply drafts', () => {
  const source = readFileSync('app/superadmin/tickets/page.tsx', 'utf8');

  it('stores drafts keyed by ticket id instead of one global reply string', () => {
    expect(source).toContain('useState<Record<string,string>>({})');
    expect(source).not.toContain('const [reply, setReply]');
    expect(source).toContain('drafts[t.id]');
    expect(source).toContain('[t.id]: e.target.value');
  });

  it('sends the draft for that ticket and clears it on success', () => {
    expect(source).toContain('replyMutation.mutate({ id, text })');
    expect(source).toContain('delete next[variables.id]');
    expect(source).toContain('admin_reply:text');
  });
});
