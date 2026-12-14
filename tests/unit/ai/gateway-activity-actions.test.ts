/**
 * #4688 (and #4670 before it) — every `action` a gateway call site writes must
 * be admitted by `chk_ai_activity_action`.
 *
 * The constraint (migration 0102) is the database's vocabulary:
 *
 *   draft, lead_scoring, predict_deal, enrich_contact, suggest_followup,
 *   summarize, insights, email_draft, auto_followup, score_lead,
 *   sentiment_analysis
 *
 * A literal outside it does not fail loudly: `logActivity` catches the
 * check_violation and returns null, so the AI call succeeds while its usage
 * row, and the billing that keys off it, silently disappear. That happened
 * twice ('lead_warming_message_gen', 'lead_warming_reply_analysis'), which is
 * why this scans the call sites rather than trusting review.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname!, '../../..');

const ALLOWED_ACTIONS = new Set([
  'draft', 'lead_scoring', 'predict_deal', 'enrich_contact', 'suggest_followup',
  'summarize', 'insights', 'email_draft', 'auto_followup', 'score_lead',
  'sentiment_analysis', 'search_parse',
]);

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) yield full;
  }
}

const GATEWAY_IMPORT = /from '(?:@\/lib\/ai\/gateway|\.\/gateway|\.\.\/ai\/gateway)'/;

/**
 * Route files also write `action:` for rate limits and audit rows
 * (`checkRateLimit(req, { action: 'ai_draft' })`). Only literals inside a
 * gateway call are the activity vocabulary's business, so each match is
 * attributed to the nearest preceding call opener.
 */
const CALL_OPENER = /\b(chat|complete|checkRateLimit|rateLimitMutating|logAudit)\(/g;

function gatewayActionLiterals(src: string): string[] {
  const out: string[] = [];
  for (const match of src.matchAll(/action:\s*'([a-z_]+)'/g)) {
    const before = src.slice(0, match.index);
    const opener = [...before.matchAll(CALL_OPENER)].pop();
    if (opener && (opener[1] === 'chat' || opener[1] === 'complete')) out.push(match[1]!);
  }
  return out;
}

describe('gateway activity actions (#4688)', () => {
  it('attributes an action to its call, not to a neighbouring rate limiter', () => {
    const src = "checkRateLimit(req, { action: 'ai_draft' });\nawait chat({ action: 'made_up_action' });";
    expect(gatewayActionLiterals(src)).toEqual(['made_up_action']);
  });

  it('every action literal at a gateway call site is in the DB vocabulary', () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of [...walk(join(ROOT, 'app')), ...walk(join(ROOT, 'lib'))]) {
      const src = readFileSync(file, 'utf8');
      if (!GATEWAY_IMPORT.test(src)) continue;
      scanned++;
      for (const action of gatewayActionLiterals(src)) {
        if (!ALLOWED_ACTIONS.has(action)) offenders.push(`${file}: ${action}`);
      }
    }
    // A scan that found nothing would pass exactly as quietly as the bug did.
    expect(scanned).toBeGreaterThanOrEqual(10);
    expect(offenders).toEqual([]);
  });
});
