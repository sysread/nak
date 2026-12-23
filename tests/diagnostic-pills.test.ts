import { describe, it, expect } from 'vitest';
import {
  DIAGNOSTIC_PILLS,
  visibleDiagnosticPills,
  type DiagnosticPillContext,
} from '../src/lib/ui/diagnostic-pills';
import type { DeskLivenessVerdict } from '../src/lib/ui/feedback';

// A context with every pill present and openable. Individual tests carve
// pieces away from this baseline.
function fullContext(): DiagnosticPillContext {
  const deskVerdict: DeskLivenessVerdict = {
    state: 'watching',
    label: 'Desk on watch · seen just now',
  };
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
    deskVerdict,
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
      'desk',
    ]);
  });

  it('each pill points at a distinct navigation target', () => {
    // A target is either a modal patch or a drawer-tab patch; string
    // form makes the union comparable.
    const targets = DIAGNOSTIC_PILLS.map((p) => JSON.stringify(p.target));
    expect(new Set(targets).size).toBe(targets.length);
  });
});

describe('visibleDiagnosticPills presence', () => {
  it('shows all seven when everything is present', () => {
    expect(idsOf(fullContext())).toEqual([
      'recall',
      'intuition',
      'bias',
      'samskara',
      'rules',
      'intents',
      'desk',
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
      'desk',
    ]);
  });

  it('drops the desk pill when the liveness watch is not running (deskVerdict null)', () => {
    // The watch only runs for a signed-in admin, so a null verdict is
    // exactly "this account has no desk to watch" - the slot drops
    // rather than showing a meaningless permanent gray.
    expect(idsOf({ ...fullContext(), deskVerdict: null })).toEqual([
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
      'desk',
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
      'desk',
    ]);
    expect(
      idsOf({ ...fullContext(), intuitionEnabled: false, intuition: null })
    ).toEqual(['recall', 'bias', 'samskara', 'rules', 'intents', 'desk']);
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
    // Top-to-bottom: recall (highest), ..., intents, desk (lowest at
    // base - the desk pill took over the bottom slot when it joined).
    expect(positioned.map((p) => [p.descriptor.id, p.bottom])).toEqual([
      ['recall', '18.6rem'],
      ['intuition', '16.1rem'],
      ['bias', '13.6rem'],
      ['samskara', '11.1rem'],
      ['rules', '8.6rem'],
      ['intents', '6.1rem'],
      ['desk', '3.6rem'],
    ]);
  });

  it('collapses an absent pill rather than leaving a gap', () => {
    // Samskara absent (new-chat screen): the column drops one step and
    // the lowest pill (desk) sits flush at the base, no empty slot.
    const positioned = visibleDiagnosticPills({
      ...fullContext(),
      moodVisual: null,
    });
    expect(positioned.map((p) => [p.descriptor.id, p.bottom])).toEqual([
      ['recall', '16.1rem'],
      ['intuition', '13.6rem'],
      ['bias', '11.1rem'],
      ['rules', '8.6rem'],
      ['intents', '6.1rem'],
      ['desk', '3.6rem'],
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
      ['recall', '16.1rem'],
      ['bias', '13.6rem'],
      ['samskara', '11.1rem'],
      ['rules', '8.6rem'],
      ['intents', '6.1rem'],
      ['desk', '3.6rem'],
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
    expect(samskara.emoji!(ctx)).toBe('\u{1F60A}');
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
    expect(samskara.emoji!(ctx)).toBe('\u{1F4A4}');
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

describe('desk pill descriptor', () => {
  const byId = (id: string) => DIAGNOSTIC_PILLS.find((p) => p.id === id)!;
  const desk = byId('desk');

  it('opens the Feedback drawer tab, not a modal', () => {
    // The desk-liveness diagnostics live in the Feedback drawer tab -
    // the first registry pill whose target is a drawer rather than a
    // modal overlay.
    expect(desk.target).toEqual({ drawer: 'feedback' });
  });

  it('is always enabled when present (the tab is the data)', () => {
    expect(desk.enabled(fullContext())).toBe(true);
  });

  it('renders the verdict state as its dot (no emoji glyph)', () => {
    // The dot is theme-aware CSS keyed on data-state; the component
    // branch renders it instead of the emoji span.
    expect(desk.emoji).toBeUndefined();
    const quiet: DiagnosticPillContext = {
      ...fullContext(),
      deskVerdict: { state: 'quiet', label: 'Desk quiet · last seen 20 min ago' },
    };
    const gray: DiagnosticPillContext = {
      ...fullContext(),
      deskVerdict: { state: 'unattended', label: 'No desk watching' },
    };
    expect(desk.dot?.(fullContext())).toBe('watching');
    expect(desk.dot?.(quiet)).toBe('quiet');
    expect(desk.dot?.(gray)).toBe('unattended');
  });

  it('labels carry the verdict wording and name the destination', () => {
    const ctx = fullContext();
    expect(desk.title(ctx)).toContain('Desk on watch · seen just now');
    expect(desk.title(ctx)).toContain('Feedback');
    expect(desk.ariaLabel(ctx)).toContain('Desk on watch');
    expect(desk.ariaLabel(ctx)).toContain('Feedback');
  });
});
