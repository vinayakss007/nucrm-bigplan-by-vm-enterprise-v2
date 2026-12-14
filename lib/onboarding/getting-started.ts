/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * First-run "Getting started" checklist (#4711).
 *
 * Pure state builder: the API gathers the facts and the recorded progress
 * rows, this module decides what the card shows. Keeping it free of `db`
 * means the dashboard can render it without another RLS surface, and the
 * rules are unit-testable without a database.
 *
 * A step is done when the workspace already proves it (a contact exists, a
 * deal exists, …) or the user recorded it explicitly; skipping a step also
 * retires it from the checklist. Dismissing hides the whole card.
 */

export type GettingStartedStepKey = 'profile' | 'contacts' | 'deal' | 'mailbox' | 'team';

export interface GettingStartedFacts {
  /** The signed-in user has a display name. */
  profileComplete: boolean;
  contacts: number;
  deals: number;
  mailboxConnected: boolean;
  /** Active members of the workspace, including the current user. */
  teammates: number;
}

export interface GettingStartedStep {
  key: GettingStartedStepKey;
  title: string;
  description: string;
  href: string;
  cta: string;
  done: boolean;
  skipped: boolean;
}

export interface GettingStartedState {
  dismissed: boolean;
  steps: GettingStartedStep[];
  doneCount: number;
  total: number;
  allDone: boolean;
}

export const GETTING_STARTED_STEP_KEYS: GettingStartedStepKey[] = ['profile', 'contacts', 'deal', 'mailbox', 'team'];

export const GETTING_STARTED_DISMISSED = 'getting_started_dismissed';

export const gettingStartedSkipKey = (key: GettingStartedStepKey) => `getting_started_skipped:${key}`;
export const gettingStartedDoneKey = (key: GettingStartedStepKey) => `getting_started_done:${key}`;

const STEP_DEFS: ReadonlyArray<Omit<GettingStartedStep, 'done' | 'skipped'>> = [
  {
    key: 'profile',
    title: 'Complete your profile',
    description: 'Add your name so teammates and emails know who you are.',
    href: '/tenant/settings/profile',
    cta: 'Complete profile',
  },
  {
    key: 'contacts',
    title: 'Import your contacts',
    description: 'CSV, another CRM or a connected mailbox.',
    href: '/tenant/contacts',
    cta: 'Add contacts',
  },
  {
    key: 'deal',
    title: 'Create your first deal',
    description: 'Track a real opportunity through your pipeline.',
    href: '/tenant/deals',
    cta: 'Create a deal',
  },
  {
    key: 'mailbox',
    title: 'Connect your mailbox',
    description: 'Send and receive from the CRM with your own address.',
    href: '/tenant/settings/integrations',
    cta: 'Connect mailbox',
  },
  {
    key: 'team',
    title: 'Invite a teammate',
    description: 'Bring someone else into the workspace.',
    href: '/tenant/settings/team',
    cta: 'Invite teammate',
  },
];

function isProven(key: GettingStartedStepKey, facts: GettingStartedFacts): boolean {
  switch (key) {
    case 'profile': return facts.profileComplete;
    case 'contacts': return facts.contacts > 0;
    case 'deal': return facts.deals > 0;
    case 'mailbox': return facts.mailboxConnected;
    case 'team': return facts.teammates > 1;
  }
}

export function buildGettingStartedState(
  facts: GettingStartedFacts,
  recorded: ReadonlySet<string>,
): GettingStartedState {
  const steps: GettingStartedStep[] = STEP_DEFS.map((def) => ({
    ...def,
    done: isProven(def.key, facts) || recorded.has(gettingStartedDoneKey(def.key)),
    skipped: recorded.has(gettingStartedSkipKey(def.key)),
  }));
  const doneCount = steps.filter((s) => s.done || s.skipped).length;
  return {
    dismissed: recorded.has(GETTING_STARTED_DISMISSED),
    steps,
    doneCount,
    total: steps.length,
    allDone: doneCount === steps.length,
  };
}
