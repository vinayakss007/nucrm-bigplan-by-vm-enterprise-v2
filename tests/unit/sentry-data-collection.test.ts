/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { DataCollection } from '@sentry/core';
import { DATA_COLLECTION } from '@/sentry-data-collection';

/**
 * The assertions are made against the SDK's own resolver rather than against
 * `DATA_COLLECTION` directly, because the claim under test is about Sentry's
 * defaults: v11 retired `sendDefaultPii` for a `dataCollection` option that is
 * ON unless told otherwise, so an omitted option is the maximum-PII setting.
 * Reading the resolver is the only way to notice a future Sentry that adds a
 * collector — our object would then be incomplete, and these tests fail.
 */
// The resolver is internal (package `exports` exposes only `.`, `./server`,
// `./browser`), so it is imported by absolute path from the installed package.
// Sentry 11.15 dropped the CJS build of its internal utils; 11.28 then stopped
// shipping per-file ESM at all (everything is bundled into build/esm/chunks),
// so the file is located best-effort and the runtime checks below are skipped
// when it is gone. The version-proof half is the compile-time exhaustiveness
// check on the public `DataCollection` type.
const require_ = createRequire(import.meta.url);
const SENTRY_CORE_ROOT = dirname(require_.resolve('@sentry/core/package.json'));
const RESOLVER_CANDIDATES = [
  'build/esm/utils/data-collection/resolveDataCollectionOptions.js',
  'build/esm-flat/utils/data-collection/resolveDataCollectionOptions.js',
];
const resolverPath =
  RESOLVER_CANDIDATES.map((p) => join(SENTRY_CORE_ROOT, p)).find(existsSync) ?? null;

type Resolve = (options: { dataCollection?: DataCollection }) => Record<string, unknown>;

const resolveDataCollection: Resolve | null = resolverPath
  ? ((await import(/* @vite-ignore */ resolverPath)) as {
      resolveDataCollectionOptions: Resolve;
    }).resolveDataCollectionOptions
  : null;

// Compile-time exhaustiveness: if the SDK adds a top-level collector,
// `Uncovered` stops being `never` and this line fails `tsc --noEmit` in CI,
// even on an SDK version whose internal resolver cannot be imported.
type Uncovered = Exclude<keyof DataCollection, keyof typeof DATA_COLLECTION>;
const exhaustive: Uncovered extends never ? true : Uncovered = true;
void exhaustive;

/** Every path in a resolved options object that would cause data to be sent. */
function collectingPaths(value: unknown, prefix = ''): string[] {
  if (typeof value === 'boolean') return value ? [prefix] : [];
  if (typeof value === 'number') return value > 0 ? [prefix] : [];
  if (Array.isArray(value)) return value.length > 0 ? [prefix] : [];
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => collectingPaths(v, prefix ? `${prefix}.${k}` : k));
  }
  return [];
}

describe('Sentry dataCollection opt-out', () => {
  it.skipIf(!resolveDataCollection)('documents that the SDK default is to collect everything', () => {
    if (!resolveDataCollection) return;
    // The hazard itself. If this ever comes back empty, Sentry changed defaults
    // upstream and the object below is no longer load-bearing — delete it then.
    expect(collectingPaths(resolveDataCollection({}))).toEqual(
      expect.arrayContaining([
        'userInfo',
        'cookies',
        'httpHeaders.request',
        'httpHeaders.response',
        'httpBodies',
        'urlQueryParams',
        'graphQL.document',
        'graphQL.variables',
        'genAI.inputs',
        'genAI.outputs',
        'mcp.inputs',
        'mcp.outputs',
        'databaseQueryData',
        'queues',
        'stackFrameVariables',
        'frameContextLines',
      ]),
    );
  });

  it('turns every collector off', () => {
    // With the resolver, this proves the SDK's resolved defaults are all off;
    // without it (bundled SDK), it still proves our object itself collects
    // nothing.
    const resolved = resolveDataCollection
      ? resolveDataCollection({ dataCollection: DATA_COLLECTION })
      : DATA_COLLECTION;
    expect(collectingPaths(resolved)).toEqual([]);
  });

  it.skipIf(!resolveDataCollection)('covers every field the installed resolver knows about', () => {
    if (!resolveDataCollection) return;
    // A Sentry upgrade that adds a collector must be added to DATA_COLLECTION;
    // without this, the new field silently defaults to on. On SDKs that bundle
    // the resolver away, the compile-time `exhaustive` check above is the gate.
    const sdkFields = Object.keys(resolveDataCollection({})).sort();
    expect(Object.keys(DATA_COLLECTION).sort()).toEqual(sdkFields);
  });

  it('is passed at every Sentry.init() call site in the repo', () => {
    // The reason PP-035 happened at all: `dataCollection` was added to one entry
    // point and the live browser entry kept the old comment. Guard the files,
    // not just the constant.
    const initSites = [
      'sentry.server.config.ts',
      'sentry.edge.config.ts',
      'sentry.client.config.ts',
      'instrumentation-client.ts',
    ];
    for (const file of initSites) {
      const source = readFileSync(join(process.cwd(), file), 'utf8');
      expect(source, `${file} must pass dataCollection`).toContain('dataCollection: DATA_COLLECTION');
      expect(source, `${file} must not revive the "opt-in is off by default" claim`).not.toContain(
        'explicit `dataCollection` opt-in as off',
      );
    }
  });

  it('scrubs in the browser entry that the deployed bundle actually loads', () => {
    // `sentry.client.config.ts` is not injected by a Turbopack build, so the
    // browser's only defence is what instrumentation-client.ts wires up.
    const source = readFileSync(join(process.cwd(), 'instrumentation-client.ts'), 'utf8');
    expect(source).toContain('scrubPii');
    expect(source).toContain('beforeSend');
  });
});
