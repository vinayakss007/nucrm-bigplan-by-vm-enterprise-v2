import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');

/**
 * #4686: the export JSON stream outlives its request. `pull()` runs after the
 * handler returned and the pinned client was released, yet the stream was
 * created inside the pinned scope and inherited its AsyncLocalStorage store.
 * A Drizzle query object is bound to the client it was built from, so the chunk
 * read must exit the pin and rebuild the query on a fresh tenant transaction.
 */
describe('tenant export stream does not query through a released pin', () => {
  const src = read('app/api/tenant/export/route.ts');
  const pull = src.slice(src.indexOf('async pull(controller)'));

  it('rebuilds the chunk query per pull on a fresh tenant scope', () => {
    expect(pull).toContain('withoutPinnedConnection(');
    expect(pull).toContain('withTenantDb(ctx.tenantId, ctx.userId');
    expect(pull).toContain('buildQuery(');
  });

  it('does not execute the handler-built query from the stream callback', () => {
    expect(pull).not.toMatch(/await query!/);
    expect(pull).not.toMatch(/query!\s*\.orderBy/);
  });

  it('keeps the in-handler CSV read on the pinned client', () => {
    // The CSV branch materializes rows before returning, so the pin is still
    // valid there; only the JSON stream outlives the handler.
    expect(src).toContain('const query = buildQuery(db);');
  });
});
