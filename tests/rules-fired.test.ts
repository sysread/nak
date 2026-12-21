/**
 * Unit coverage for the fired-rules rune (the pill + modal's single
 * data owner). The zero-fire contract is the load-bearing part: a
 * turn that fires zero rules publishes no rules_fired event, so the
 * chat loop's exchange-start clearTurn() - not event presence - is
 * what stops the pill from describing the PRIOR turn.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { rulesFiredState } from '../src/lib/rules-fired.svelte';

const RULE = { id: 'r-1', statement: 'lead with the diff' };
const RULE_TWO = { id: 'r-2', statement: 'one idea per sentence' };

describe('rulesFiredState', () => {
  beforeEach(() => {
    rulesFiredState.reset(null);
  });

  it('set publishes this turn\'s rendered set on the firing thread', () => {
    rulesFiredState.set('t1', [RULE]);
    expect(rulesFiredState.threadId).toBe('t1');
    expect(rulesFiredState.rules).toEqual([RULE]);
  });

  it('set replaces, never accumulates', () => {
    rulesFiredState.set('t1', [RULE]);
    rulesFiredState.set('t1', [RULE_TWO]);
    expect(rulesFiredState.rules).toEqual([RULE_TWO]);
  });

  it('clearTurn drops the payload but keeps the pill present', () => {
    rulesFiredState.set('t1', [RULE]);
    rulesFiredState.clearTurn();
    expect(rulesFiredState.threadId).toBe('t1');
    expect(rulesFiredState.rules).toBeNull();
  });

  it('a zero-fire turn ends with the slot empty, not the prior turn\'s rules', () => {
    // Turn N fires; turn N+1 starts (clearTurn) and its rules_fired
    // event never arrives. The pill must show nothing fired, not
    // turn N's set.
    rulesFiredState.set('t1', [RULE]);
    rulesFiredState.clearTurn();
    expect(rulesFiredState.rules).toBeNull();
  });

  it('a firing turn after a clear repopulates the slot', () => {
    rulesFiredState.set('t1', [RULE]);
    rulesFiredState.clearTurn();
    rulesFiredState.set('t1', [RULE, RULE_TWO]);
    expect(rulesFiredState.rules).toEqual([RULE, RULE_TWO]);
  });

  it('reset drops both threadId and rules on a thread switch', () => {
    rulesFiredState.set('t1', [RULE]);
    rulesFiredState.reset('t2');
    expect(rulesFiredState.threadId).toBe('t2');
    expect(rulesFiredState.rules).toBeNull();
    rulesFiredState.reset(null);
    expect(rulesFiredState.threadId).toBeNull();
  });
});
