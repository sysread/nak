/**
 * The single source of truth for the diagnostic-pill column - the
 * recall / intuition / bias / samskara-mood / rules / intents glance
 * cues plus the admin's desk-liveness dot, sitting bottom-right of
 * the messages pane on desktop and inside the composer's drop-up
 * "wharf" on mobile.
 *
 * Both surfaces are rendered by `src/components/DiagnosticPills.svelte`,
 * which loops the ordered `DIAGNOSTIC_PILLS` array below. Because both
 * the desktop column and the mobile wharf derive their pills, order, and
 * labels from this one list, the two surfaces cannot drift apart - the
 * failure mode the old design had, where five standalone components plus
 * a duplicated wharf plus a styles.css hide-list all had to be kept in
 * sync by hand. Add a pill here (and give it a render branch in the
 * component) and it appears on both surfaces in the right slot.
 *
 * This module is rune-free and DOM-free on purpose (the
 * "decision-logic lives in src/lib/ui" rule, see
 * docs/dev/frontend-organization.md): it is the list-assembly +
 * label-derivation layer, unit-tested in tests/diagnostic-pills.test.ts.
 * The `.svelte` file owns the framework-coupled rendering.
 */
import type { ContextRecallPayload } from '../context-recall';
import type { IntuitionPayload } from '../intuition';
import type { FiredRulePayload } from '../venice';
import type { DrawerTab, Modal } from '../routing.svelte';
import type { DeskLivenessVerdict } from './feedback';
import { DEFAULT_EMOJI, type MoodVisual } from './samskara-toasts';

/**
 * This turn's fired-rules state, as the rules pill reads it.
 * Structurally the `rulesFiredState` rune (src/lib/rules-fired.svelte.ts)
 * minus the methods: `threadId` null means no active thread (the
 * brand-new-chat screen - the pill is ABSENT there, it has no turn to
 * describe); `rules` null means the turn's rules_fired event hasn't
 * arrived (the pill holds its slot, present-but-disabled - the
 * recall-pill pattern).
 */
export interface RulesPillState {
  threadId: string | null;
  rules: FiredRulePayload[] | null;
}

/**
 * Everything the pills need to decide presence, enabled state, glyph,
 * and labels. Assembled by the component from its payload props and the
 * shared `moodState`; passed to every descriptor function so the
 * descriptors stay pure.
 */
export interface DiagnosticPillContext {
  recall: ContextRecallPayload | null;
  intuition: IntuitionPayload | null;
  moodVisual: MoodVisual | null;
  intentsEnabled: boolean;
  /** The intuition settings toggle - off hides the brain pill. */
  intuitionEnabled: boolean;
  /**
   * The rules toggle (default ON - the D9 polarity). When off, the
   * server never fires rules, so the pill's disabled state reads
   * "turned off in Settings" rather than "nothing matched".
   */
  rulesEnabled: boolean;
  rulesFired: RulesPillState;
  /**
   * The desk-liveness verdict from the shared watch store, or null
   * when the watch is not running (not signed in as an admin). The
   * desk pill is present only for a running watch - a non-admin gets
   * no slot at all, not a permanent gray one.
   */
  deskVerdict: DeskLivenessVerdict | null;
}

/**
 * What a pill's click navigates to: a modal overlay patch or a
 * drawer-tab patch (the desk pill is the first drawer target - its
 * diagnostics live in the Feedback drawer tab).
 */
export type DiagnosticPillTarget =
  | { modal: Modal }
  | { drawer: DrawerTab };

export type DiagnosticPillId =
  | 'recall'
  | 'intuition'
  | 'bias'
  | 'samskara'
  | 'rules'
  | 'intents'
  | 'desk';

export interface DiagnosticPillDescriptor {
  id: DiagnosticPillId;
  /** Route patch this pill opens via `navigate(target)`. */
  target: DiagnosticPillTarget;
  /** Whether the pill occupies a slot at all. recall/bias/intents
   *  are always present (recall merely renders disabled when its
   *  payload is missing; the intents pill hosts follow-ups too,
   *  which every account has); intuition is present only when the
   *  settings toggle is on; samskara and rules are present only on
   *  an active thread; desk only while the liveness watch runs. */
  present: (ctx: DiagnosticPillContext) => boolean;
  /** Whether the pill is interactive. A present-but-disabled pill still
   *  holds its slot but ignores clicks (no data to open yet). */
  enabled: (ctx: DiagnosticPillContext) => boolean;
  /** The glyph to show. Static for most; derived from the live mood for
   *  samskara. Optional: a dot pill renders `dot` instead (see below)
   *  and carries no emoji. */
  emoji?: (ctx: DiagnosticPillContext) => string;
  /**
   * The dot's data-state value, for pills whose glyph is a theme-
   * aware colored dot rather than an emoji. When present, the
   * component renders `<span class="diag-dot" data-state=...>`
   * instead of the emoji span. The desk pill is the only user: its
   * three dot colors are the same theme vars the Feedback panel's
   * pill uses, so the surfaces cannot disagree about what green
   * means.
   */
  dot?: (ctx: DiagnosticPillContext) => string;
  /** tooltip / `title` text. */
  title: (ctx: DiagnosticPillContext) => string;
  /** `aria-label` - distinct from title so the no-data state reads
   *  differently to a screen reader. */
  ariaLabel: (ctx: DiagnosticPillContext) => string;
}

/** A recall payload only counts as openable once it carries a note. */
function recallHasData(ctx: DiagnosticPillContext): boolean {
  return ctx.recall !== null && ctx.recall.note.trim().length > 0;
}

/**
 * The pills, in column order top-to-bottom: recall at the top, the
 * admin's desk-liveness dot at the bottom (the operational status
 * cue sits closest to the scroll-to-bottom arrow; the per-turn
 * conversation diagnostics cluster above it). The rules pill sits
 * with the other per-turn payload pills. The mobile wharf reads the
 * same order top-to-bottom. Changing this order is the one edit
 * that reorders BOTH surfaces.
 */
export const DIAGNOSTIC_PILLS: readonly DiagnosticPillDescriptor[] = [
  {
    id: 'recall',
    target: { modal: 'recall' },
    present: () => true,
    enabled: recallHasData,
    emoji: () => '\u{1F4A1}', // electric light bulb
    title: (ctx) =>
      recallHasData(ctx)
        ? 'View recall - what Nak remembered before the next reply'
        : 'Recall - no data for this conversation yet',
    ariaLabel: (ctx) =>
      recallHasData(ctx)
        ? 'Open recall diagnostics'
        : 'Recall diagnostics (no data yet)',
  },
  {
    id: 'intuition',
    target: { modal: 'intuition' },
    // Present only when the user's intuition setting is on - a
    // permanently faded pill would promise data that never arrives.
    // The samskara precedent below drops the slot the same way; the
    // column re-flushes via visibleDiagnosticPills.
    present: (ctx) => ctx.intuitionEnabled,
    enabled: (ctx) => ctx.intuition !== null,
    emoji: () => '\u{1F9E0}', // brain
    title: (ctx) =>
      ctx.intuition !== null
        ? 'View intuition - perception, drives, synthesis'
        : 'Intuition - no data for this conversation yet',
    ariaLabel: (ctx) =>
      ctx.intuition !== null
        ? 'Open intuition diagnostics'
        : 'Intuition diagnostics (no data yet)',
  },
  {
    id: 'bias',
    target: { modal: 'bias-profile' },
    // Always present and enabled: the modal carries useful chrome (the
    // full bias catalog with priors) even before the worker has observed
    // anything, so there's never a "no data" disabled state.
    present: () => true,
    enabled: () => true,
    emoji: () => '\u{1F4C8}', // chart increasing
    title: () => 'View bias profile - observed patterns across conversations',
    ariaLabel: () => 'Open bias profile diagnostics',
  },
  {
    id: 'samskara',
    target: { modal: 'samskara-mood' },
    // Present only on an active thread. moodVisual is null exactly when
    // there's no cid to scope a mood to (brand-new-chat screen), so the
    // glance would be lying - suppress it. On both surfaces.
    present: (ctx) => ctx.moodVisual !== null,
    enabled: () => true,
    emoji: (ctx) =>
      ctx.moodVisual === null || ctx.moodVisual.isDefault
        ? DEFAULT_EMOJI
        : ctx.moodVisual.emoji,
    title: (ctx) =>
      ctx.moodVisual === null || ctx.moodVisual.isDefault
        ? 'Samskara - no mood data yet for this conversation'
        : `feelin' ${ctx.moodVisual.label} - open Samskara diagnostics`,
    ariaLabel: (ctx) =>
      ctx.moodVisual === null || ctx.moodVisual.isDefault
        ? 'Open Samskara diagnostics. No mood data yet for this conversation.'
        : `Samskara mood: ${ctx.moodVisual.label}. Open diagnostics.`,
  },
  {
    id: 'rules',
    target: { modal: 'rules' },
    // Present on an active thread (per-turn diagnostics need a turn to
    // describe), absent on the brand-new-chat screen. Disabled until
    // this turn's rules_fired event publishes the rendered set - the
    // recall-pill pattern: rendered, inert. The copy distinguishes
    // "off in Settings" (nothing can fire) from "nothing matched"
    // (firing is on, this turn had no matches) so a user who disabled
    // rules isn't told their corpus came up empty.
    present: (ctx) => ctx.rulesFired.threadId !== null,
    enabled: (ctx) => ctx.rulesFired.rules !== null,
    emoji: () => '\u{1F4CB}', // clipboard
    title: (ctx) =>
      ctx.rulesFired.rules !== null
        ? `View rules fired this turn - ${ctx.rulesFired.rules.length} ${
            ctx.rulesFired.rules.length === 1 ? 'rule' : 'rules'
          } matched and injected`
        : ctx.rulesEnabled
          ? 'Rules - nothing fired on this turn yet'
          : 'Rules - turned off in Settings',
    ariaLabel: (ctx) =>
      ctx.rulesFired.rules !== null
        ? `Open fired-rules diagnostics (${ctx.rulesFired.rules.length} this turn)`
        : 'Fired-rules diagnostics (nothing fired this turn yet)',
  },
  {
    id: 'intents',
    target: { modal: 'intents' },
    // Always present: the modal hosts follow-ups (pending questions Nak
    // saved to ask later) for every account, alongside the opt-in
    // working intentions. The copy adapts so a user who never enabled
    // intents isn't promised a feature they don't have.
    present: () => true,
    enabled: () => true,
    emoji: () => '\u{1F331}', // seedling
    title: (ctx) =>
      ctx.intentsEnabled
        ? 'View working intentions and follow-ups - what Nak is working toward and waiting to hear about'
        : 'View follow-ups - questions Nak saved to ask you later',
    ariaLabel: (ctx) =>
      ctx.intentsEnabled
        ? 'Open working intentions and follow-ups inspector'
        : 'Open follow-ups inspector',
  },
  {
    id: 'desk',
    // The one drawer target: the desk-liveness diagnostics live in
    // the Feedback drawer tab, so the pill routes there directly.
    target: { drawer: 'feedback' },
    // Present only while the liveness watch runs - a signed-in admin.
    // The Feedback tab is admin-gated, so the liveness is admin-only
    // info: a non-admin gets no slot at all, not a permanent gray
    // one. ALWAYS-show otherwise: the dot renders in all three states
    // (green/yellow/gray) because the green IS the reassurance -
    // gating it to "interesting" states would hide the signal.
    present: (ctx) => ctx.deskVerdict !== null,
    enabled: () => true,
    // A dot, not an emoji: the component renders a theme-aware
    // data-state dot using the same --ok/--warn/--muted vars as the
    // Feedback panel's pill, so all surfaces agree on the colors.
    dot: (ctx) => ctx.deskVerdict?.state ?? 'unattended',
    title: (ctx) =>
      ctx.deskVerdict !== null
        ? `${ctx.deskVerdict.label} - view the Feedback queue`
        : 'Desk watch status unknown',
    ariaLabel: (ctx) =>
      ctx.deskVerdict !== null
        ? `Desk watch status: ${ctx.deskVerdict.label}. Open the Feedback tab.`
        : 'Open the Feedback tab',
  },
];

/**
 * A present pill annotated with the CSS `bottom` value the desktop
 * column positions it at. The column is bottom-anchored above the
 * scroll-to-bottom arrow: the lowest visible pill sits at 3.6rem and
 * each pill above it steps up one 2.1rem-pill + 0.4rem-gap = 2.5rem
 * increment. Computing the offset from the visible set (rather than a
 * fixed per-pill value) means an absent pill simply collapses its slot
 * - no gap opens, and there's no `--diag-base` toggle to keep in sync.
 */
export interface PositionedDiagnosticPill {
  descriptor: DiagnosticPillDescriptor;
  /** CSS length for the desktop pill's `bottom`, e.g. "3.6rem". */
  bottom: string;
}

/** Lowest pill's offset above the messages-pane bottom (clears the
 *  scroll-to-bottom arrow, which is 1rem + a 2.2rem footprint). */
const COLUMN_BASE_REM = 3.6;
/** 2.1rem pill height + 0.4rem inter-pill gap. */
const COLUMN_STEP_REM = 2.5;

/**
 * The pills that should render right now, top-to-bottom, each with its
 * desktop `bottom`. Filters out absent pills (intents when off, samskara
 * with no active thread) and assigns offsets from the bottom up so the
 * column stays flush with the scroll arrow in every combination.
 */
export function visibleDiagnosticPills(
  ctx: DiagnosticPillContext
): PositionedDiagnosticPill[] {
  const present = DIAGNOSTIC_PILLS.filter((p) => p.present(ctx));
  const lastIndex = present.length - 1;
  return present.map((descriptor, i) => ({
    descriptor,
    // i counts from the top; invert so the bottom-most present pill is
    // step 0 at COLUMN_BASE_REM.
    bottom: `${COLUMN_BASE_REM + (lastIndex - i) * COLUMN_STEP_REM}rem`,
  }));
}
