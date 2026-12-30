/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Maintainability audit, update-automation gaps 4-6:
 *   - every minor/patch update shared one group, so one bad package turned the
 *     whole PR red and coupled families could land half-bumped;
 *   - nothing set a release-age cooldown;
 *   - auto-merge.yml squash-merged ANY green Dependabot PR with 0 approvals,
 *     majors and production minors included.
 * Now: family groups come first, every ecosystem has a cooldown, and the
 * auto-merge enabler holds dependency PRs unless every update is a patch or a
 * development-dependency minor (an approving review lifts the hold).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

type Group = { patterns?: string[]; 'dependency-type'?: string; 'update-types'?: string[] };
type Update = {
  'package-ecosystem': string;
  cooldown?: { 'default-days'?: number };
  groups?: Record<string, Group>;
  ignore?: { 'dependency-name': string; 'update-types'?: string[] }[];
};
const dependabot = parse(read('.github/dependabot.yml')) as { updates: Update[] };
const npm = dependabot.updates.find((u) => u['package-ecosystem'] === 'npm')!;

describe('dependabot.yml groups coupled families', () => {
  const groups = Object.entries(npm.groups ?? {});
  const names = groups.map(([n]) => n);
  const patternsOf = (name: string) => npm.groups?.[name]?.patterns ?? [];

  it.each([
    ['next-react', ['next', 'eslint-config-next', 'react', 'react-dom', '@next/*']],
    ['sentry', ['@sentry/*']],
    ['aws-sdk', ['@aws-sdk/*']],
    ['drizzle', ['drizzle-*']],
    ['radix-ui', ['@radix-ui/*']],
    ['testing', ['vitest', '@vitest/*', '@testing-library/*', 'playwright', '@playwright/*']],
  ])('group %s covers %j', (name, expected) => {
    expect(patternsOf(name)).toEqual(expect.arrayContaining(expected));
  });

  it('family groups precede the catch-alls (Dependabot uses the first match)', () => {
    const firstCatchAll = Math.min(names.indexOf('production-minor-patch'), names.indexOf('development-minor-patch'));
    expect(firstCatchAll).toBeGreaterThan(0);
    for (const family of ['next-react', 'sentry', 'aws-sdk', 'drizzle', 'radix-ui', 'testing']) {
      expect(names.indexOf(family)).toBeGreaterThanOrEqual(0);
      expect(names.indexOf(family)).toBeLessThan(firstCatchAll);
    }
  });

  it('framework majors stay ignored', () => {
    const ignoredMajors = (npm.ignore ?? [])
      .filter((i) => i['update-types']?.includes('version-update:semver-major'))
      .map((i) => i['dependency-name']);
    expect(ignoredMajors).toEqual(
      expect.arrayContaining(['next', 'react', 'react-dom', 'drizzle-orm', 'typescript', 'tailwindcss']),
    );
  });

  it.each(dependabot.updates.map((u) => [u['package-ecosystem'], u] as const))(
    '%s has a release-age cooldown of at least 3 days',
    (_eco, u) => {
      expect(u.cooldown?.['default-days']).toBeGreaterThanOrEqual(3);
    },
  );
});

describe('auto-merge.yml holds risky dependency updates', () => {
  const workflow = parse(read('.github/workflows/auto-merge.yml')) as {
    jobs: { enable: { steps: { run?: string }[] } };
  };
  const run = workflow.jobs.enable.steps.map((s) => s.run ?? '').join('\n');
  const fn = run.slice(run.indexOf('# >>> classify_updates'), run.indexOf('# <<< classify_updates'));

  const classify = (message: string) => {
    const r = spawnSync('bash', ['-c', `${fn}\nclassify_updates`], { input: message, encoding: 'utf8' });
    expect(r.status).toBe(0);
    return r.stdout.trim();
  };

  const msg = (...entries: [name: string, type: string, update: string][]) =>
    [
      'chore(deps): bump the production-minor-patch group with 2 updates',
      '',
      'Updates `x` from 1.0.0 to 1.0.1',
      '',
      '---',
      'updated-dependencies:',
      ...entries.flatMap(([n, t, u]) => [
        `- dependency-name: ${n}`,
        '  dependency-version: 1.0.1',
        `  dependency-type: ${t}`,
        `  update-type: version-update:semver-${u}`,
        '  dependency-group: production-minor-patch',
      ]),
      '...',
      '',
      'Signed-off-by: dependabot[bot] <support@github.com>',
    ].join('\n');

  it('the whole run script is valid bash', () => {
    const r = spawnSync('bash', ['-n'], { input: run, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('allows patch updates of any dependency type', () => {
    expect(classify(msg(['zod', 'direct:production', 'patch'], ['vitest', 'direct:development', 'patch']))).toBe('allow');
    expect(classify(msg(['minimatch', 'indirect', 'patch']))).toBe('allow');
  });

  it('allows development-dependency minors', () => {
    expect(classify(msg(['prettier', 'direct:development', 'minor']))).toBe('allow');
  });

  it('holds production minors, even when grouped with safe updates', () => {
    expect(classify(msg(['zod', 'direct:production', 'minor']))).toMatch(/^hold: zod \(direct:production/);
    expect(classify(msg(['vitest', 'direct:development', 'patch'], ['pg', 'direct:production', 'minor']))).toMatch(
      /^hold: pg /,
    );
  });

  it('holds majors of any dependency type', () => {
    expect(classify(msg(['eslint', 'direct:development', 'major']))).toMatch(/^hold: eslint /);
    expect(classify(msg(['bullmq', 'direct:production', 'major']))).toMatch(/^hold: bullmq /);
  });

  it('fails closed when the commit carries no metadata', () => {
    expect(classify('chore: hand-edited commit on a dependabot branch\n')).toBe(
      'hold: no updated-dependencies metadata',
    );
    expect(classify('---\nupdated-dependencies:\n- dependency-name: x\n...\n')).toMatch(/^hold: x \(unknown-type, unknown-update\)/);
  });

  it('applies the gate to dependabot/ and renovate/ branches unless the PR is approved', () => {
    expect(run).toContain('headRefName');
    expect(run).toContain('reviewDecision');
    expect(run).toMatch(/dependabot\/\*\|renovate\/\*\)/);
    expect(run).toMatch(/= "APPROVED" \]/);
    expect(run).toMatch(/classify_updates\)" \\\n\s+\|\| VERDICT="hold:/);
  });
});
