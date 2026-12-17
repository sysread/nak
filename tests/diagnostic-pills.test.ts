import { describe, it, expect } from 'vitest';
import {
  DIAGNOSTIC_PILLS,
  visibleDiagnosticPills,
  type DiagnosticPillContext,
} from '../src/lib/ui/diagnostic-pills';

// A context with every pill present and openable. Individual tests carve
// pieces away from this baseline.
function fullContext(): DiagnosticPillContext {
  return {
    recall: { v: 3, note: 'remembered something', citations: [] } as never,
    intuition: { v: 1, synthesis: 'a hunch' } as never,
    moodVisual: {
      id: 1,
      emoji: '\u{1F60A}',
      label: 'cheerful',
      isDefault: false,
    },
    intentsEnabled: true,
    intuitionEnabled: true,
    rulesEnabled: true,
    rulesFired: { threadId: 't1', rules: [{ id: 'r1', statement: 'lead with the diff' }] },
  };
}

const idsOf = (ctx: DiagnosticPillContext) =>
  visibleDiagnosticPills(ctx).map((p) => p.descriptor.id);

describe('DIAGNOSTIC_PILLS order', () => {
  it('is the canonical top-to-bottom sequence', () => {
    expect(DIAGNOSTIC_PILLS.map((p) => p.id)).toEqual([
      'recall',
      'intuition',
      'bias',
      'samskara',
      'rules',
      'intents',
    ]);
  });

  it('each pill points at a distinct diagnostics modal', () => {
    const modals = DIAGNOSTIC_PILLS.map((p) => p.modal);
    expect(new Set(modals).size).toBe(modals.length);
  });
});

describe('visibleDiagnosticPills presence', () => {
  it('shows all six when everything is present', () => {
    expect(idsOf(fullContext())).toEqual([
      'recall',
      'intuition',
      'bias',
      'samskara',
      'rules',
      'intents',
    ]);
  });

  it('keeps intents present when intents is off - the modal hosts follow-ups too', () => {
    // The seedling pill stopped being intents-gated when follow-ups
    // moved into the same modal: every account has follow-ups, so the
    // pill holds its slot and only the copy changes (see below).
    expect(idsOf({ ...fullContext(), intentsEnabled: false })).toEqual([
      'recall',
      'intuition',
      'bias',
      'samskara',
      'rules',
      'intents',
    ]);
  });

  it('drops samskara when no thread is active (moodVisual null)', () => {
    expect(idsOf({ ...fullContext(), moodVisual: null })).toEqual([
      'recall',
      'intuition',
      'bias',
      'rules',
      'intents',
    ]);
  });

  it('drops the intuition pill when the settings toggle is off', () => {
    // Mirror of the samskara drop above: a hidden pill collapses its
    // slot entirely (a permanently faded pill would promise data that
    // never arrives), regardless of whether a dormant cache exists.
    // The rules pill stays present - it is a different toggle.
    expect(idsOf({ ...fullContext(), intuitionEnabled: false })).toEqual([
      'recall',
      'bias',
      'samskara',
      'rules',
      'intents',
    ]);
    expect(
      idsOf({ ...fullContext(), intuitionEnabled: false, intuition: null })
    ).toEqual(['recall', 'bias', 'samskara', 'rules', 'intents']);
  });

  it('keeps recall and intuition present even with no payload', () => {
    // They render disabled, not absent - the slot is held.
    expect(idsOf({ ...fullContext(), recall: null, intuition: null })).toContain(
      'recall'
    );
    expect(idsOf({ ...fullContext(), recall: null, intuition: null })).toContain(
      'intuition'
    );
  });

  it('drops the rules pill on the brand-new-chat screen', () => {
    // threadId null = no active thread = no turn to describe. The
    // rules pill is ABSENT there, not merely disabled - it is a
    // per-turn diagnostic and the new-chat screen has no turn.
    expect(
      idsOf({
        ...fullContext(),
        rulesFired: { threadId: null, rules: null },
      })
    ).not.toContain('rules');
  });

  it('holds the rules pill slot present-but-disabled before a payload lands', () => {
    // On an active thread the slot is held from the start (the
    // recall-pill pattern); only the payload gates interactivity.
    const ctx = {
      ...fullContext(),
      rulesFired: { threadId: 't1', rules: null },
    };
    expect(idsOf(ctx)).toContain('rules');
  });
});

describe('visibleDiagnosticPills positioning', () => {
  it('stacks bottom-up at a 2.5rem step, lowest at 3.6rem', () => {
    const positioned = visibleDiagnosticPills(fullContext());
    // Top-to-bottom: recall (highest), ..., intents (lowest at base).
    expect(positioned.map((p) => [p.descriptor.id, p.bottom])).toEqual([
      ['recall', '16.1rem'],
      ['intuition', '13.6rem'],
      ['bias', '11.1rem'],
      ['samskara', '8.6rem'],
      ['rules', '6.1rem'],
      ['intents', '3.6rem'],
    ]);
  });

  it('collapses an absent pill rather than leaving a gap', () => {
    // Samskara absent (new-chat screen): the column drops one step and
    // the lowest pill (intents) sits flush at the base, no empty slot.
    const positioned = visibleDiagnosticPills({
      ...fullContext(),
      moodVisual: null,
    });
    expect(positioned.map((p) => [p.descriptor.id, p.bottom])).toEqual([
      ['recall', '13.6rem'],
      ['intuition', '11.1rem'],
      ['bias', '8.6rem'],
      ['rules', '6.1rem'],
      ['intents', '3.6rem'],
    ]);
  });

  it('re-flushes the column when the intuition pill drops (toggle off)', () => {
    // Same collapse mechanics as the samskara case: intuition absent
    // (toggle off) drops the column one step; the samskara drop test
    // above is the template. The rules pill holds its slot - its
    // toggle is a different setting.
    const positioned = visibleDiagnosticPills({
      ...fullContext(),
      intuitionEnabled: false,
    });
    expect(positioned.map((p) => [p.descriptor.id, p.bottom])).toEqual([
      ['recall', '13.6rem'],
      ['bias', '11.1rem'],
      ['samskara', '8.6rem'],
      ['rules', '6.1rem'],
      ['intents', '3.6rem'],
    ]);
  });
});

describe('descriptor label/enabled logic', () => {
  const byId = (id: string) => DIAGNOSTIC_PILLS.find((p) => p.id === id)!;

  it('recall is disabled with an empty note, enabled with content', () => {
    const recall = byId('recall');
    expect(recall.enabled({ ...fullContext(), recall: null })).toBe(false);
    expect(
      recall.enabled({
        ...fullContext(),
        recall: { v: 3, note: '   ', citations: [] } as never,
      })
    ).toBe(false);
    expect(recall.enabled(fullContext())).toBe(true);
  });

  it('intuition is disabled with no payload', () => {
    const intuition = byId('intuition');
    expect(intuition.enabled({ ...fullContext(), intuition: null })).toBe(false);
    expect(intuition.enabled(fullContext())).toBe(true);
  });

  it('bias is always enabled', () => {
    expect(byId('bias').enabled({ ...fullContext(), recall: null })).toBe(true);
  });

  it('intents pill copy adapts to the intents toggle', () => {
    const intents = byId('intents');
    const on = fullContext();
    const off = { ...fullContext(), intentsEnabled: false };
    expect(intents.title(on)).toContain('working intentions and follow-ups');
    expect(intents.title(off)).toContain('follow-ups');
    expect(intents.title(off)).not.toContain('working intentions');
    expect(intents.ariaLabel(off)).toBe('Open follow-ups inspector');
  });

  it('samskara derives glyph and label from the live mood', () => {
    const samskara = byId('samskara');
    const ctx = fullContext();
    expect(samskara.emoji(ctx)).toBe('\u{1F60A}');
    expect(samskara.title(ctx)).toContain('cheerful');
  });

  it('samskara shows the placeholder glyph before real data lands', () => {
    const samskara = byId('samskara');
    const ctx: DiagnosticPillContext = {
      ...fullContext(),
      moodVisual: {
        id: 1,
        emoji: '\u{1F4A4}',
        label: 'idle',
        isDefault: true,
      },
    };
    expect(samskara.emoji(ctx)).toBe('\u{1F4A4}');
    expect(samskara.title(ctx)).toContain('no mood data');
  });

  it('rules is disabled with no payload, enabled once the turn fires', () => {
    const rules = byId('rules');
    expect(
      rules.enabled({ ...fullContext(), rulesFired: { threadId: 't1', rules: null } })
    ).toBe(false);
    expect(rules.enabled(fullContext())).toBe(true);
  });

  it('rules copy counts the fired set', () => {
    const rules = byId('rules');
    const one = fullContext();
    const two: DiagnosticPillContext = {
      ...fullContext(),
      rulesFired: {
        threadId: 't1',
        rules: [
          { id: 'r1', statement: 'lead with the diff' },
          { id: 'r2', statement: 'no markdown in chat' },
        ],
      },
    };
    const none: DiagnosticPillContext = {
      ...fullContext(),
      rulesFired: { threadId: 't1', rules: null },
    };
    expect(rules.title(one)).toContain('1 rule matched');
    expect(rules.title(two)).toContain('2 rules matched');
    expect(rules.title(none)).toContain('nothing fired');
  });

  it('rules disabled state reads as "off in Settings", not "nothing matched"', () => {
    // The feature has a toggle (default ON); a user who turned it off
    // should not be told their corpus came up empty.
    const rules = byId('rules');
    const off: DiagnosticPillContext = {
      ...fullContext(),
      rulesEnabled: false,
      rulesFired: { threadId: 't1', rules: null },
    };
    expect(rules.title(off)).toContain('turned off in Settings');
    expect(rules.title({ ...fullContext(), rulesFired: { threadId: 't1', rules: null } })).not.toContain(
      'turned off'
    );
  });
});
