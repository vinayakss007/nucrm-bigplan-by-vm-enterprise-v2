import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4122: billing does not invent caps when the plan cannot be resolved', () => {
  const overview = read('app', 'tenant', 'settings', 'billing', 'page.tsx');
  const subscription = read('app', 'tenant', 'settings', 'billing', 'subscription', 'page.tsx');

  it('the overview treats a plan id missing from the catalogue as unresolved', () => {
    expect(overview).toMatch(/const planUnresolved = plansFailed \|\| \(Boolean\(workspace\.plan_id\) && !currentPlan\)/);
    expect(overview).toMatch(/max=\{planUnresolved \? null :/);
    expect(overview).not.toMatch(/max=\{plansFailed \? null :/);
  });

  it('the subscription page treats failed reads and a missing catalogue entry as unresolved', () => {
    expect(subscription).toMatch(/const planUnresolved = plansFailed \|\| subscriptionFailed \|\|/);
    expect(subscription).toMatch(/const featureCount = planUnresolved \? '—'/);
    expect(subscription).toMatch(/const planLimits = planUnresolved \? '—'/);
    expect(subscription).toMatch(/max=\{planUnresolved \? null :/);
    expect(subscription).not.toMatch(/max=\{plansFailed \? null :/);
  });
});
