import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #4755 split executeActionNode into workflow-action-node.ts; the honesty
// contract covers the action code wherever it lives.
const executor =
  readFileSync(join(process.cwd(), 'lib/automation/workflow-executor.ts'), 'utf8') +
  readFileSync(join(process.cwd(), 'lib/automation/workflow-action-node.ts'), 'utf8');
// The rules engine's sends run after its commit, from rule-sends.ts.
const engine = readFileSync(join(process.cwd(), 'lib/automation/engine.ts'), 'utf8') +
  readFileSync(join(process.cwd(), 'lib/automation/rule-sends.ts'), 'utf8');

describe('workflow actions only log success when they succeeded (#3922)', () => {
  it('fails the action when the notification was not persisted', () => {
    expect(executor).toContain("if (!stored) throw new Error('notification was not persisted');");
    expect(engine).toContain("await createNotification(send.notification) ? [] : ['send_notification: notification was not persisted']");
  });

  it('fails the action when a webhook answers non-2xx', () => {
    expect(executor).toContain('const res = await safeFetch(');
    expect(executor).toContain('if (!res.ok) throw new Error(`webhook returned HTTP ${res.status}`);');
  });

  it('no longer treats an unknown action type as success', () => {
    expect(executor).toContain("throw new Error(`Unknown workflow action type: ${actionType}`)");
    expect(executor).not.toContain('console.warn(`[workflow] Unknown action type');
  });
});
