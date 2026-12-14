import { describe, it, expect } from 'vitest';
import {
  buildGettingStartedState,
  GETTING_STARTED_DISMISSED,
  gettingStartedDoneKey,
  gettingStartedSkipKey,
} from '@/lib/onboarding/getting-started';

const emptyFacts = {
  profileComplete: false,
  contacts: 0,
  deals: 0,
  mailboxConnected: false,
  teammates: 0,
};

describe('getting-started state (#4711)', () => {
  it('a new workspace sees every step undone and the card not dismissed', () => {
    const state = buildGettingStartedState(emptyFacts, new Set());
    expect(state.steps).toHaveLength(5);
    expect(state.doneCount).toBe(0);
    expect(state.allDone).toBe(false);
    expect(state.dismissed).toBe(false);
    expect(state.steps.every((s) => !s.done && !s.skipped)).toBe(true);
  });

  it('proves steps from real workspace facts', () => {
    const state = buildGettingStartedState(
      { profileComplete: true, contacts: 3, deals: 1, mailboxConnected: true, teammates: 2 },
      new Set(),
    );
    expect(state.steps.every((s) => s.done)).toBe(true);
    expect(state.doneCount).toBe(5);
    expect(state.allDone).toBe(true);
  });

  it('counts explicitly completed and skipped steps', () => {
    const state = buildGettingStartedState(
      emptyFacts,
      new Set([gettingStartedDoneKey('deal'), gettingStartedSkipKey('mailbox')]),
    );
    expect(state.steps.find((s) => s.key === 'deal')?.done).toBe(true);
    expect(state.steps.find((s) => s.key === 'mailbox')?.skipped).toBe(true);
    expect(state.doneCount).toBe(2);
    expect(state.allDone).toBe(false);
  });

  it('reads the dismiss marker', () => {
    expect(buildGettingStartedState(emptyFacts, new Set([GETTING_STARTED_DISMISSED])).dismissed).toBe(true);
  });

  it('every step points at an existing feature page', () => {
    for (const step of buildGettingStartedState(emptyFacts, new Set()).steps) {
      expect(step.href.startsWith('/tenant/')).toBe(true);
      expect(step.cta.length).toBeGreaterThan(0);
    }
  });
});
