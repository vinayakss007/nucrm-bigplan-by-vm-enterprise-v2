/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — policy resolution for AI-proposed CRM writes (change / recommend /
 * never). Pure: the stored JSONB is coerced into an effective mode per kind.
 */
import { describe, it, expect } from 'vitest';
import {
  AI_ACTION_KINDS,
  DEFAULT_AI_ACTION_POLICY,
  describeAiActionPolicy,
  isAiActionKind,
  isAiWriteMode,
  parseAiActionPolicy,
  resolveAiActionMode,
  type AiActionPolicy,
} from '@/lib/ai/action-kinds';

describe('#4738 AI action policy resolution', () => {
  it('defaults to recommend, with a reversible action on change and destructive on never', () => {
    const policy = parseAiActionPolicy(undefined);
    expect(policy.default).toBe('recommend');
    expect(resolveAiActionMode(policy, 'send_email')).toBe('recommend');
    expect(resolveAiActionMode(policy, 'update_field')).toBe('recommend');
    expect(resolveAiActionMode(policy, 'create_task')).toBe('change');
    expect(resolveAiActionMode(policy, 'merge_delete')).toBe('never');
  });

  it('a per-kind override wins over the default', () => {
    const policy = parseAiActionPolicy({
      default: 'never',
      actions: { send_email: 'change', update_field: 'recommend' },
    });
    expect(resolveAiActionMode(policy, 'send_email')).toBe('change');
    expect(resolveAiActionMode(policy, 'update_field')).toBe('recommend');
    // no override → default
    expect(resolveAiActionMode(policy, 'create_deal')).toBe('never');
  });

  it('reads all three modes back exactly', () => {
    const stored: AiActionPolicy = {
      default: 'change',
      actions: { send_email: 'never', update_field: 'recommend', create_deal: 'change' },
    };
    const policy = parseAiActionPolicy(stored);
    expect(policy.default).toBe('change');
    expect(policy.actions.send_email).toBe('never');
    expect(policy.actions.update_field).toBe('recommend');
    expect(policy.actions.create_deal).toBe('change');
  });

  it('a stored policy is taken as written, not merged with the built-in per-kind defaults', () => {
    const policy = parseAiActionPolicy({ default: 'never' });
    expect(resolveAiActionMode(policy, 'create_task')).toBe('never');
    expect(resolveAiActionMode(policy, 'merge_delete')).toBe('never');
    expect(resolveAiActionMode(policy, 'send_email')).toBe('never');
  });

  it('drops unknown kinds and unknown modes instead of trusting stored JSON', () => {
    const policy = parseAiActionPolicy({
      default: 'sometimes',
      actions: { send_email: 'recommend', teleport: 'change', update_field: 'maybe' },
    });
    expect(policy.default).toBe(DEFAULT_AI_ACTION_POLICY.default);
    expect(policy.actions.send_email).toBe('recommend');
    expect(policy.actions).not.toHaveProperty('teleport');
    expect(policy.actions).not.toHaveProperty('update_field');
  });

  it.each([
    [null],
    ['recommend'],
    [[1, 2, 3]],
    [42],
  ])('falls back to the defaults for a malformed blob (%j)', (raw) => {
    expect(parseAiActionPolicy(raw)).toEqual({
      default: DEFAULT_AI_ACTION_POLICY.default,
      actions: DEFAULT_AI_ACTION_POLICY.actions,
    });
  });

  it('validates kinds and modes', () => {
    for (const kind of AI_ACTION_KINDS) expect(isAiActionKind(kind)).toBe(true);
    expect(isAiActionKind('teleport')).toBe(false);
    expect(isAiWriteMode('change')).toBe(true);
    expect(isAiWriteMode('recommend')).toBe(true);
    expect(isAiWriteMode('never')).toBe(true);
    expect(isAiWriteMode('sometimes')).toBe(false);
  });

  it('summarises the effective policy for the settings UI', () => {
    expect(describeAiActionPolicy(parseAiActionPolicy(undefined))).toBe('1 auto · 5 need approval · 1 blocked');
    expect(describeAiActionPolicy({ default: 'never', actions: {} })).toBe('0 auto · 0 need approval · 7 blocked');
  });
});
