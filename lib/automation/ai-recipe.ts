/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * AI automation plans.
 *
 * "AI creates and manages automation" here means the model *proposes* a
 * configuration and a human presses Create: the plan is validated against the
 * real trigger and action vocabulary, config values are coerced to the flat
 * strings the form stores, and anything unreadable is a no-op. The existing
 * engine remains the only thing that executes.
 */
import {
  AUTOMATION_TRIGGER_LABELS,
  isAutomationActionType,
  isAutomationTriggerEvent,
} from './vocabulary';

export interface AiAutomationAction {
  type: string;
  config: Record<string, string>;
}

export interface AiAutomationPlan {
  /** false means "nothing applied"; the form is left untouched. */
  ai: boolean;
  name: string;
  description: string;
  trigger_type: string;
  actions: AiAutomationAction[];
}

const MAX_ACTIONS = 3;
const MAX_CONFIG_KEYS = 20;
const MAX_KEY = 60;
const MAX_VALUE = 500;
const MAX_NAME = 200;
const MAX_DESC = 1000;

export function emptyAutomationPlan(): AiAutomationPlan {
  return { ai: false, name: '', description: '', trigger_type: 'contact.created', actions: [] };
}

/** Only flat scalar config survives: the form and the engine read strings. */
function configOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_CONFIG_KEYS) break;
    if (typeof raw === 'string') out[key.slice(0, MAX_KEY)] = raw.slice(0, MAX_VALUE);
    else if (typeof raw === 'number' || typeof raw === 'boolean') out[key.slice(0, MAX_KEY)] = String(raw);
  }
  return out;
}

export function parseAiAutomationPlan(raw: string): AiAutomationPlan {
  const fallback = emptyAutomationPlan();

  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;

  const record = parsed as Record<string, unknown>;

  const trigger = typeof record['trigger_type'] === 'string' && isAutomationTriggerEvent(record['trigger_type'])
    ? record['trigger_type']
    : 'contact.created';

  const rawActions = Array.isArray(record['actions']) ? record['actions'] : [];
  const actions: AiAutomationAction[] = [];
  for (const item of rawActions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row['type'] !== 'string' || !isAutomationActionType(row['type'])) continue;
    actions.push({ type: row['type'], config: configOf(row['config']) });
    if (actions.length === MAX_ACTIONS) break;
  }
  if (actions.length === 0) return fallback;

  const name = typeof record['name'] === 'string' && record['name'].trim()
    ? record['name'].trim().slice(0, MAX_NAME)
    : `${AUTOMATION_TRIGGER_LABELS[trigger] ?? trigger} automation`;
  const description = typeof record['description'] === 'string'
    ? record['description'].trim().slice(0, MAX_DESC)
    : '';

  return { ai: true, name, description, trigger_type: trigger, actions };
}
