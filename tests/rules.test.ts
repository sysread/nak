/**
 * Unit coverage for the Rules detail panel's and the rules-changelog
 * panel's UI primitives. Pure functions - no runes, no DOM, no
 * reactive state - tested via plain vitest.
 *
 * The companion `src/screens/Rules.svelte` and
 * `src/components/RulesChangelogPanel.svelte` are the only callers
 * that wire these into Svelte reactivity; a port to another
 * framework would re-use this module untouched.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MAX_RULE_CHANGELOG_MESSAGE_CHARS,
  MAX_RULE_RATIONALE_CHARS,
  MAX_RULE_SITUATION_CHARS,
  MAX_RULE_STATEMENT_CHARS,
  RULES_NEAR_DUP_COSINE,
} from '../src/lib/rules';
import {
  ACTION_DONE_LINGER_MS,
  RULE_NOT_FOUND_NOTICE,
  RULE_REMOVED_ELSEWHERE_NOTICE,
  RULE_SEARCH_FILTERED_HINT,
  type NearDuplicateHit,
  type RuleActionStatus,
  type RulesOpenState,
  type RulesPanelMode,
  actionLabel,
  candidateReviewMessage,
  confidenceChipLabel,
  confidenceTooltip,
  createChangelogMessage,
  enableToggleCopy,
  enableToggleMessage,
  lastFiredLine,
  nearDuplicateAdvisory,
  nearDuplicatePromptText,
  ruleActionNotice,
  ruleFormError,
  ruleMessageError,
  rulesPanelSurface,
  searchExcludesOpenRule,
  lastAuthorLabel,
} from '../src/lib/ui/rules';
import {
  canOpenRule,
  isExhausted,
  kindLabel,
  rulesSizeDelta,
} from '../src/lib/ui/rules-changelog-panel';

// ---------------------------------------------------------------
// Caps (pinned so a constants drift surfaces here, not in a form)
// ---------------------------------------------------------------

describe('caps', () => {
  it('pins the statement / situation / rationale caps', () => {
    expect(MAX_RULE_STATEMENT_CHARS).toBe(400);
    expect(MAX_RULE_SITUATION_CHARS).toBe(400);
    expect(MAX_RULE_RATIONALE_CHARS).toBe(1000);
  });

  it('pins the changelog message cap to the DB CHECK', () => {
    expect(MAX_RULE_CHANGELOG_MESSAGE_CHARS).toBe(200);
  });

  it('pins the near-duplicate cosine bar', () => {
    expect(RULES_NEAR_DUP_COSINE).toBe(0.5);
  });
});

// ---------------------------------------------------------------
// Panel surface selection
// ---------------------------------------------------------------

describe('rulesPanelSurface', () => {
  const view = (
    mode: RulesPanelMode,
    routedRule: string | null,
    openState: RulesOpenState,
    subView: 'diagnostics' | 'history' = 'diagnostics',
  ) => ({ mode, routedRule, openState, subView });

  it('renders the diagnostics page by default (the tab landing)', () => {
    expect(rulesPanelSurface(view('list', null, 'idle'))).toBe('diagnostics');
  });

  it('renders the changelog only when the user opened it (subView history)', () => {
    expect(rulesPanelSurface(view('list', null, 'idle', 'history'))).toBe('history');
    // A missing/failed open folds to the CURRENT sub-view, so a
    // not-found deep link still lands where the user can see the
    // notice against the surface they were on.
    expect(rulesPanelSurface(view('list', 'r1', 'missing'))).toBe('diagnostics');
    expect(rulesPanelSurface(view('list', 'r1', 'missing', 'history'))).toBe('history');
  });

  it('renders create over everything while the form is open', () => {
    // The New button clears the route when it opens the form, but the
    // precedence is pinned so a future route/form race can't put a
    // detail card behind the create form.
    expect(rulesPanelSurface(view('create', 'r1', 'ok'))).toBe('create');
    expect(rulesPanelSurface(view('create', null, 'idle'))).toBe('create');
  });

  it('renders loading only while a routed fetch is in flight', () => {
    expect(rulesPanelSurface(view('list', 'r1', 'loading'))).toBe('loading');
    expect(rulesPanelSurface(view('edit', 'r1', 'loading'))).toBe('loading');
  });

  it('renders detail for a resolved routed rule, edit over it', () => {
    expect(rulesPanelSurface(view('list', 'r1', 'ok'))).toBe('detail');
    expect(rulesPanelSurface(view('edit', 'r1', 'ok'))).toBe('edit');
  });
});

describe('searchExcludesOpenRule', () => {
  const results = [{ id: 'a' }, { id: 'b' }];

  it('is false with no open id or no active query', () => {
    expect(searchExcludesOpenRule('query', null, results)).toBe(false);
    expect(searchExcludesOpenRule('', 'a', results)).toBe(false);
    expect(searchExcludesOpenRule('   ', 'a', results)).toBe(false);
  });

  it('is true only when the open id is outside the active hits', () => {
    expect(searchExcludesOpenRule('query', 'a', results)).toBe(false);
    expect(searchExcludesOpenRule('query', 'c', results)).toBe(true);
  });
});

// ---------------------------------------------------------------
// Notices
// ---------------------------------------------------------------

describe('notices', () => {
  it('carry the not-found and removed-elsewhere copy', () => {
    expect(RULE_NOT_FOUND_NOTICE).toContain("doesn't exist");
    expect(RULE_REMOVED_ELSEWHERE_NOTICE).toContain('removed elsewhere');
  });

  it('the search-filtered hint points at the search, not the row', () => {
    expect(RULE_SEARCH_FILTERED_HINT).toContain('Clear the search');
  });
});

// ---------------------------------------------------------------
// Action-status vocabulary
// ---------------------------------------------------------------

describe('actionLabel', () => {
  it('returns the resting captions when not busy', () => {
    expect(actionLabel('confirm', false)).toBe('Confirm');
    expect(actionLabel('disconfirm', false)).toBe('Disconfirm');
    expect(actionLabel('delete', false)).toBe('Delete');
    expect(actionLabel('save', false)).toBe('Save');
  });

  it('swaps to the progressive form while the write is in flight', () => {
    expect(actionLabel('confirm', true)).toBe('Confirming...');
    expect(actionLabel('disconfirm', true)).toBe('Disconfirming...');
    expect(actionLabel('delete', true)).toBe('Deleting...');
    expect(actionLabel('save', true)).toBe('Saving...');
  });
});

describe('ruleActionNotice', () => {
  it('renders the done pulse with the past-tense label', () => {
    const done: RuleActionStatus = { kind: 'done', action: 'confirm' };
    expect(ruleActionNotice(done)).toEqual({
      text: 'Confirmed ✓',
      className: 'action-ok',
    });
  });

  it('renders the error banner naming the failed action', () => {
    const err: RuleActionStatus = {
      kind: 'error',
      action: 'delete',
      message: 'boom',
    };
    expect(ruleActionNotice(err)).toEqual({
      text: "Couldn't delete - boom",
      className: 'error',
    });
  });

  it('renders nothing while idle or busy', () => {
    expect(ruleActionNotice({ kind: 'idle' })).toBeNull();
    expect(
      ruleActionNotice({ kind: 'busy', action: 'save' })
    ).toBeNull();
  });

  it('keeps the done-linger window in sync with the memories panel', () => {
    expect(ACTION_DONE_LINGER_MS).toBe(1200);
  });
});

// ---------------------------------------------------------------
// Form validation
// ---------------------------------------------------------------

describe('ruleFormError', () => {
  it('requires statement and situation, allows an empty rationale', () => {
    expect(ruleFormError('', 'sit', '')).toBe('Statement is required.');
    expect(ruleFormError('stmt', '', '')).toBe('Situation is required.');
    expect(ruleFormError('stmt', 'sit', '')).toBeNull();
  });

  it('enforces the caps in visual field order', () => {
    const long = 'x'.repeat(500);
    const longRationale = 'x'.repeat(MAX_RULE_RATIONALE_CHARS + 1);
    expect(ruleFormError(long, long, longRationale)).toBe(
      `Statement must be ${MAX_RULE_STATEMENT_CHARS} chars or fewer.`
    );
    expect(ruleFormError('stmt', long, longRationale)).toBe(
      `Situation must be ${MAX_RULE_SITUATION_CHARS} chars or fewer.`
    );
    expect(ruleFormError('stmt', 'sit', longRationale)).toBe(
      `Rationale must be ${MAX_RULE_RATIONALE_CHARS} chars or fewer.`
    );
  });
});

describe('ruleMessageError', () => {
  it('names the action the user is mid-way through', () => {
    expect(ruleMessageError('', 'saving')).toContain('before saving');
    expect(ruleMessageError('', 'confirming')).toContain('before confirming');
    expect(ruleMessageError('', 'disconfirming')).toContain(
      'before disconfirming'
    );
    expect(ruleMessageError('', 'deleting')).toContain('before deleting');
  });

  it('enforces the changelog message cap', () => {
    const long = 'x'.repeat(201);
    expect(ruleMessageError(long, 'saving')).toContain('chars or fewer');
    expect(ruleMessageError('a', 'saving')).toBeNull();
  });
});

describe('createChangelogMessage', () => {
  it('names the panel path the way the chat tool names chat', () => {
    expect(createChangelogMessage('when I ask for code')).toBe(
      'Captured via panel: when I ask for code'
    );
  });

  it('clamps to the changelog message cap', () => {
    const long = 'y'.repeat(500);
    expect(createChangelogMessage(long)).toHaveLength(
      MAX_RULE_CHANGELOG_MESSAGE_CHARS
    );
  });
});

// ---------------------------------------------------------------
// Near-duplicate advisory
// ---------------------------------------------------------------

describe('nearDuplicateAdvisory', () => {
  const hit = (cosine: number): NearDuplicateHit => ({
    id: 'r1',
    statement: 'existing rule',
    cosine,
  });

  it('shows the advisory at or above the bar and hides below it', () => {
    expect(nearDuplicateAdvisory(hit(0.5))).not.toBeNull();
    expect(nearDuplicateAdvisory(hit(0.83))).not.toBeNull();
    expect(nearDuplicateAdvisory(hit(0.49))).toBeNull();
  });

  it('passes a null hit through as no advisory', () => {
    // Null covers both "no neighbour" and "the check was skipped"
    // (cold start, embed failure) - neither may prompt.
    expect(nearDuplicateAdvisory(null)).toBeNull();
  });
});

describe('nearDuplicatePromptText', () => {
  it('names the existing rule and the way out', () => {
    expect(
      nearDuplicatePromptText({ id: 'r1', statement: 'lead with the diff', cosine: 0.62 })
    ).toBe(
      'A lot like this existing rule: "lead with the diff" (62% match). Save to keep both.'
    );
  });
});

// ---------------------------------------------------------------
// Enable toggle
// ---------------------------------------------------------------

describe('enable toggle copy', () => {
  it('writes the bare enabled / disabled changelog message', () => {
    expect(enableToggleMessage(true)).toBe('enabled');
    expect(enableToggleMessage(false)).toBe('disabled');
  });

  it('describes the effect of pausing, not deletion', () => {
    expect(enableToggleCopy(false)).toContain('will not fire');
    expect(enableToggleCopy(true)).toContain('fire again');
  });

  it('keeps the save label shared by the forms and the toggle', () => {
    // The 'save' action kind covers the create/edit forms AND the
    // enable toggle's in-flight window - one busy caption, one
    // saved-pulse vocabulary.
    expect(actionLabel('save', false)).toBe('Save');
    expect(actionLabel('save', true)).toBe('Saving...');
  });
});

describe('lastAuthorLabel', () => {
  it('names Nak for assistant-authored content edits', () => {
    expect(lastAuthorLabel('assistant')).toBe('Nak');
    expect(lastAuthorLabel('user')).toBe('you');
  });
});

// ---------------------------------------------------------------
// Display formatters
// ---------------------------------------------------------------

describe('confidenceChipLabel', () => {
  it('renders the 0..1 posterior as a rounded percent', () => {
    expect(confidenceChipLabel(0.5)).toBe('50%');
    expect(confidenceChipLabel(0.666)).toBe('67%');
    expect(confidenceChipLabel(1)).toBe('100%');
  });
});

describe('confidenceTooltip', () => {
  it('keeps the two-decimal value and names the evidence counts', () => {
    expect(
      confidenceTooltip({ confidence: 0.666, confirm_count: 3, disconfirm_count: 1 })
    ).toBe('confidence 0.67 - 3 confirm, 1 disconfirm');
  });
});

describe('lastFiredLine', () => {
  const NOW = Date.parse('2026-12-16T12:00:00Z');

  it('returns null for a rule that has never fired', () => {
    expect(lastFiredLine({ last_fired_at: null, fire_count: 0 }, NOW)).toBeNull();
  });

  it('renders the relative time and the fire count', () => {
    const line = lastFiredLine(
      { last_fired_at: '2026-12-16T11:59:30Z', fire_count: 12 },
      NOW,
    );
    expect(line).toBe('Last fired just now (12 fires total)');
  });

  it('singularizes a single fire', () => {
    const line = lastFiredLine(
      { last_fired_at: '2026-12-16T11:59:30Z', fire_count: 1 },
      NOW,
    );
    expect(line).toContain('(1 fire total)');
  });
});

// ---------------------------------------------------------------
// Changelog-panel primitives
// ---------------------------------------------------------------

describe('rules changelog kindLabel', () => {
  it('maps all five database verbs to past tenses', () => {
    expect(kindLabel('create')).toBe('Added');
    expect(kindLabel('update')).toBe('Edited');
    expect(kindLabel('delete')).toBe('Deleted');
    expect(kindLabel('confirm')).toBe('Confirmed');
    expect(kindLabel('disconfirm')).toBe('Disconfirmed');
  });
});

describe('rules changelog canOpenRule', () => {
  const entry = (over: {
    rule_id: string | null;
    kind: 'create' | 'update' | 'delete' | 'confirm' | 'disconfirm';
  }) => ({
    id: 'e1',
    statement_at_change: 'stmt',
    message: 'why',
    created_at: '2026-12-16T00:00:00Z',
    chars_before: null,
    chars_after: null,
    ...over,
  });

  it('opens entries whose rule still exists', () => {
    expect(canOpenRule(entry({ rule_id: 'r1', kind: 'create' }))).toBe(true);
    expect(canOpenRule(entry({ rule_id: 'r1', kind: 'confirm' }))).toBe(true);
  });

  it('never opens deletes or FK-cleared rows', () => {
    expect(canOpenRule(entry({ rule_id: 'r1', kind: 'delete' }))).toBe(false);
    expect(canOpenRule(entry({ rule_id: null, kind: 'update' }))).toBe(false);
  });
});

describe('rules changelog isExhausted', () => {
  it('is true when the page came back short', () => {
    expect(isExhausted(30)).toBe(true);
    expect(isExhausted(50)).toBe(false);
    expect(isExhausted(10, 10)).toBe(false);
  });
});

describe('rulesSizeDelta', () => {
  function entry(before: number | null, after: number | null) {
    return { chars_before: before, chars_after: after };
  }

  it('renders a signed, thousands-separated label', () => {
    expect(rulesSizeDelta(entry(1000, 2400))?.label).toBe('+1,400');
    expect(rulesSizeDelta(entry(4000, 1500))?.label).toBe('-2,500');
  });

  it('carries the signed magnitude for the caller to style direction', () => {
    expect(rulesSizeDelta(entry(1000, 2400))?.chars).toBe(1400);
    expect(rulesSizeDelta(entry(4000, 1500))?.chars).toBe(-2500);
  });

  // A pre-columns row has unrecoverable historical sizes. Rendering
  // anything here would imply a zero-length statement that never
  // existed. Also covers the no-stamp writes (signals, the toggle,
  // a decline) that omit both.
  it('shows nothing when either size is unknown', () => {
    expect(rulesSizeDelta(entry(null, 2400))).toBeNull();
    expect(rulesSizeDelta(entry(1000, null))).toBeNull();
    expect(rulesSizeDelta(entry(null, null))).toBeNull();
  });

  // 0 is a real recorded value, unlike null: a create has nothing
  // before it and a delete nothing after, and both are worth showing.
  it('treats a recorded zero as a real size, not a missing one', () => {
    expect(rulesSizeDelta(entry(0, 300))?.label).toBe('+300');
    expect(rulesSizeDelta(entry(300, 0))?.label).toBe('-300');
  });

  // A promotion stamps the candidate's length on both sides - the
  // honest reading is "known size, unchanged", which shows no chip.
  it('stays quiet on a promotion and on sub-noise churn', () => {
    expect(rulesSizeDelta(entry(2000, 2000))).toBeNull();
    expect(rulesSizeDelta(entry(2000, 2050))).toBeNull();
    expect(rulesSizeDelta(entry(2000, 1950))).toBeNull();
  });

  it('emphasizes only the large moves', () => {
    expect(rulesSizeDelta(entry(2000, 2200))?.significant).toBe(false);
    expect(rulesSizeDelta(entry(2000, 4000))?.significant).toBe(true);
    expect(rulesSizeDelta(entry(6000, 2000))?.significant).toBe(true);
  });
});

// ---------------------------------------------------------------
// The decline veto on active rows (D6)
// ---------------------------------------------------------------

describe('candidateReviewMessage', () => {
  it('approve keeps the promotion copy', () => {
    expect(candidateReviewMessage('active')).toBe('Approved pending candidate');
  });

  it('a decline names the row\'s prior state: pending candidate vs active rule', () => {
    expect(candidateReviewMessage('declined', 'pending')).toBe('Declined pending candidate');
    expect(candidateReviewMessage('declined', 'active')).toBe('Declined active rule - permanent veto');
  });

  it('defaults to the pending shape (every pre-existing caller reviewed a candidate)', () => {
    expect(candidateReviewMessage('declined')).toBe('Declined pending candidate');
  });
});

describe('decline-on-active affordance (the drawer veto)', () => {
  // Structural pin (the samskara-dormancy pattern): the Svelte card
  // wires reviewCandidate directly, so the affordance lives in the
  // template's gating. Pending keeps its banner (approve + decline);
  // active rows gain a Decline action of their own.
  const svelte = readFileSync(join(process.cwd(), 'src', 'screens', 'Rules.svelte'), 'utf8');

  it('active rows carry a Decline action wired to reviewCandidate', () => {
    const m = svelte.match(/\{#if r\.status === 'active'\}[\s\S]*?reviewCandidate\(r, 'declined'\)/);
    expect(m, 'no decline affordance gated on active rows').not.toBeNull();
  });

  it('approve stays pending-only (it is a no-op on active)', () => {
    const approveCount = (svelte.match(/reviewCandidate\(r, 'active'\)/g) ?? []).length;
    expect(approveCount).toBe(1); // the pending banner only
  });

  it('the veto copy names permanence (the twin-suppression contract)', () => {
    const m = svelte.match(/\{#if r\.status === 'active'\}[\s\S]*?reviewCandidate\(r, 'declined'\)/);
    expect(m![0]).toMatch(/permanent/i);
  });
});
