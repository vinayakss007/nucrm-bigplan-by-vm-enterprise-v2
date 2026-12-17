/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — pure vocabulary of the AI action policy (change / recommend / never).
 *
 * Split from action-policy.ts so client components (the settings page, the
 * approvals queue) can import the kinds, labels and defaults without pulling
 * the database client into their bundle.
 */

/** Kinds of AI action the policy governs (the issue's action taxonomy). */
export const AI_ACTION_KINDS = [
  'send_email',
  'update_field',
  'create_task',
  'create_deal',
  'assign_owner',
  'send_whatsapp',
  'merge_delete',
] as const;

export type AiActionKind = (typeof AI_ACTION_KINDS)[number];
export type AiWriteMode = 'change' | 'recommend' | 'never';

export interface AiActionPolicy {
  /** Mode for every kind without an explicit override. */
  default: AiWriteMode;
  /** Per-kind overrides. */
  actions: Partial<Record<AiActionKind, AiWriteMode>>;
}

/** Key inside `tenants.settings`. */
export const AI_ACTION_POLICY_SETTINGS_KEY = 'ai_action_policy';

export const AI_WRITE_MODES: readonly AiWriteMode[] = ['change', 'recommend', 'never'];

export const AI_WRITE_MODE_LABELS: Record<AiWriteMode, string> = {
  change: 'Change',
  recommend: 'Recommend',
  never: 'Never',
};

export const AI_WRITE_MODE_DESCRIPTIONS: Record<AiWriteMode, string> = {
  change: 'AI applies the change directly.',
  recommend: 'AI proposes it; a person approves or rejects in the approvals queue.',
  never: 'AI cannot make or propose this change.',
};

export const AI_ACTION_LABELS: Record<AiActionKind, string> = {
  send_email: 'Send email',
  update_field: 'Update a record field',
  create_task: 'Create a task',
  create_deal: 'Create a deal',
  assign_owner: 'Assign an owner',
  send_whatsapp: 'Send WhatsApp',
  merge_delete: 'Merge or delete records',
};

/** Defaults: recommend the consequential, change the reversible, never the destructive. */
export const DEFAULT_AI_ACTION_POLICY: AiActionPolicy = {
  default: 'recommend',
  actions: {
    create_task: 'change',
    merge_delete: 'never',
  },
};

export function isAiActionKind(value: unknown): value is AiActionKind {
  return typeof value === 'string' && (AI_ACTION_KINDS as readonly string[]).includes(value);
}

export function isAiWriteMode(value: unknown): value is AiWriteMode {
  return typeof value === 'string' && (AI_WRITE_MODES as readonly string[]).includes(value);
}

/**
 * Coerce whatever is stored in the settings JSONB into a usable policy.
 *
 * An ABSENT or malformed blob answers the out-of-box defaults. A stored policy
 * is taken as written: kinds it does not override follow its `default`, even
 * when the built-in defaults used to say something else for that kind. That is
 * what makes "set the default to never" actually block everything instead of
 * leaving the two kinds that started with a built-in override still allowed.
 * Unknown kinds and unknown modes are dropped rather than trusted.
 */
export function parseAiActionPolicy(raw: unknown): AiActionPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { default: DEFAULT_AI_ACTION_POLICY.default, actions: { ...DEFAULT_AI_ACTION_POLICY.actions } };
  }

  const record = raw as Record<string, unknown>;
  const policy: AiActionPolicy = {
    default: isAiWriteMode(record['default']) ? record['default'] : DEFAULT_AI_ACTION_POLICY.default,
    actions: {},
  };

  const actions = record['actions'];
  if (actions && typeof actions === 'object' && !Array.isArray(actions)) {
    for (const [kind, mode] of Object.entries(actions as Record<string, unknown>)) {
      if (isAiActionKind(kind) && isAiWriteMode(mode)) policy.actions[kind] = mode;
    }
  }
  return policy;
}

/** The effective mode for one action kind: its override, else the default. */
export function resolveAiActionMode(policy: AiActionPolicy, kind: AiActionKind): AiWriteMode {
  return policy.actions[kind] ?? policy.default;
}

/** Compact operator-facing summary used by the settings UI. */
export function describeAiActionPolicy(policy: AiActionPolicy): string {
  const recommend = AI_ACTION_KINDS.filter((k) => resolveAiActionMode(policy, k) === 'recommend').length;
  const never = AI_ACTION_KINDS.filter((k) => resolveAiActionMode(policy, k) === 'never').length;
  const change = AI_ACTION_KINDS.length - recommend - never;
  return `${change} auto · ${recommend} need approval · ${never} blocked`;
}
