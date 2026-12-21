/**
 * UI-behavior primitives for the Rules detail panel. Pure functions
 * only - no runes, no Svelte imports, no DOM. The companion
 * `src/screens/Rules.svelte` composes these with its own
 * framework-native reactivity (the route-watch fetch, the form
 * states, the near-duplicate embed check, and the markup).
 *
 * Sibling modules split the rules surfaces: `rules-list.ts` owns the
 * sidebar listing, `rules-health.ts` the diagnostics default surface,
 * `rules-changelog-panel.ts` the changelog. This module owns the
 * decisions specific to the panel: which body surface renders (the
 * skills-panel shape - mutually exclusive surfaces chained as one
 * if/:else-if ladder - over the plan's state matrix), the
 * action-status vocabulary, form validation
 * against the canonical caps, the near-duplicate advisory, the
 * enable-toggle copy, and the display formatters.
 */

import {
  MAX_RULE_CHANGELOG_MESSAGE_CHARS,
  MAX_RULE_RATIONALE_CHARS,
  MAX_RULE_SITUATION_CHARS,
  MAX_RULE_STATEMENT_CHARS,
  RULES_NEAR_DUP_COSINE,
} from '$lib/rules';
import type { Rule } from '$lib/supabase';
// Reused from the memories panel rather than copied: identical
// longhand "N min ago" vocabulary, and the rules card renders it
// beside the same confidence idiom - the sharing line falls exactly
// here (the skills panel's precedent).
import { relativeTime } from './memories';

// ---------------------------------------------------------------
// Panel surface selection
// ---------------------------------------------------------------

/**
 * The panel's local mode. `list` is the resting mode: with a routed
 * rule it renders that rule's detail, without one it renders the
 * sub-view (the diagnostics page by default, the changelog when the
 * user opened it from the top bar). `create` and `edit` mount the
 * form (over nothing and over the open rule respectively).
 */
export type RulesPanelMode = 'list' | 'create' | 'edit';

/**
 * State of the open-rule fetch keyed by `route.rule`. `idle` means
 * no rule is routed; `missing` means getRuleById returned null
 * (stale URL, deleted elsewhere, account switch - RLS makes the
 * three indistinguishable); `error` means the fetch itself failed.
 * The surface function folds missing/error into the history surface;
 * the notice channel carries which happened.
 */
export type RulesOpenState = 'idle' | 'loading' | 'ok' | 'missing' | 'error';

export type RulesPanelSurface =
  | 'diagnostics'
  | 'history'
  | 'create'
  | 'loading'
  | 'detail'
  | 'edit';

/**
 * The tab's two no-selection surfaces. `diagnostics` is the DEFAULT
 * landing (the Rules diagnostics page - the samskara tab's Overview
 * twin); `history` is the changelog, reached from the top bar. The
 * distinction is local panel state (Rules.svelte's `subView`), not
 * routed - same shape as the samskara tab's overview|corpus. The
 * panel-body ladder is the skills-panel shape: mutually exclusive
 * surfaces chained as one if/:else-if ladder.
 */
export type RulesPanelSubView = 'diagnostics' | 'history';

/**
 * Which surface the panel body renders. The skills-panel shape, with
 * two deltas: the no-selection resting surface follows `subView` -
 * the DIAGNOSTICS page by default (the plan's state matrix gave
 * history the default before the diagnostics page existed; Jeff's
 * ask makes diagnostics the landing surface, changelog secondary) -
 * and a routed id whose fetch came back null / failed folds to the
 * CURRENT sub-view rather than forcing history (the notice channel
 * carries what happened; see RULE_NOT_FOUND_NOTICE /
 * RULE_REMOVED_ELSEWHERE_NOTICE). Precedence, top to bottom:
 *
 *   - `create`: the local create mode wins while the form is open;
 *     the New button clears `route.rule` when it opens the form, so
 *     no detail competes with it.
 *   - `loading`: a rule is routed and its fetch is in flight with
 *     nothing rendered yet.
 *   - `edit`: the routed rule resolved AND the user opened the edit
 *     form over it.
 *   - `detail`: the routed rule resolved; the read view.
 *   - `history` / `diagnostics`: everything else - no selection, or a
 *     routed id whose fetch came back null / failed.
 */
export function rulesPanelSurface(view: {
  mode: RulesPanelMode;
  routedRule: string | null;
  openState: RulesOpenState;
  subView: RulesPanelSubView;
}): RulesPanelSurface {
  if (view.mode === 'create') return 'create';
  if (view.routedRule && view.openState === 'loading') return 'loading';
  if (view.routedRule && view.openState === 'ok') {
    return view.mode === 'edit' ? 'edit' : 'detail';
  }
  return view.subView === 'history' ? 'history' : 'diagnostics';
}

/**
 * A search filters the listing surfaces only, never the open
 * detail: the detail stays rendered even when its row fell outside
 * the hits, and the panel shows the "clear the search" hint so the
 * row's absence reads as filtering, not as the rule vanishing. True
 * iff a search query is active AND the open id is missing from the
 * active result set. The query gate matters in the browse regime: an
 * open row that simply sits past the loaded browse window is paging,
 * not filtering, and must not get a search-flavored hint.
 */
export function searchExcludesOpenRule(
  query: string,
  id: string | null,
  results: Pick<Rule, 'id'>[],
): boolean {
  if (id === null) return false;
  if (query.trim().length === 0) return false;
  return !results.some((r) => r.id === id);
}

// ---------------------------------------------------------------
// Notices (why the panel is showing history instead of a detail)
// ---------------------------------------------------------------

/** Open-rule fetch came back null: stale link, deleted elsewhere,
 *  or an account switch (RLS makes the three indistinguishable). */
export const RULE_NOT_FOUND_NOTICE =
  "That rule doesn't exist anymore. It may have been deleted, or the link is stale.";

/** Realtime classified the event as a DELETE of the open rule -
 *  which wins over every other panel state. */
export const RULE_REMOVED_ELSEWHERE_NOTICE = 'That rule was removed elsewhere.';

/** The open rule resolved but its row is filtered out of the
 *  listing surfaces' active search. Rendered alongside the detail,
 *  not instead of it. */
export const RULE_SEARCH_FILTERED_HINT =
  "This rule isn't in the current search results. Clear the search to see it in the list.";

// ---------------------------------------------------------------
// Action-status vocabulary (Confirm / Disconfirm / Delete / save)
// ---------------------------------------------------------------

/**
 * Inline busy/feedback vocabulary for the detail card's action
 * buttons (Confirm / Disconfirm / confirmed Delete) and the form +
 * enable-toggle saves. One card is open at a time and only one
 * action is ever in flight, so the status carries no row key (the
 * memories panel's per-row keying exists for a multi-card view rules
 * doesn't have). On completion a brief success label flashes and
 * auto-clears; errors surface inline in the same slot.
 */
export type RuleActionKind = 'confirm' | 'disconfirm' | 'delete' | 'save';
export type RuleActionStatus =
  | { kind: 'idle' }
  | { kind: 'busy'; action: RuleActionKind }
  | { kind: 'done'; action: RuleActionKind }
  | { kind: 'error'; action: RuleActionKind; message: string };

/** Window the "done" pulse stays up before auto-clearing back to
 *  idle. Same value the memories panel uses - the two flash cues
 *  should read identically. */
export const ACTION_DONE_LINGER_MS = 1200;

/** Button caption for an action, swapping to the in-flight
 *  progressive form while the write is running. */
export function actionLabel(action: RuleActionKind, busy: boolean): string {
  if (busy) {
    if (action === 'confirm') return 'Confirming...';
    if (action === 'disconfirm') return 'Disconfirming...';
    if (action === 'delete') return 'Deleting...';
    return 'Saving...';
  }
  if (action === 'confirm') return 'Confirm';
  if (action === 'disconfirm') return 'Disconfirm';
  if (action === 'delete') return 'Delete';
  return 'Save';
}

/** Success-pulse caption, past tense of the action the user fired. */
function actionDoneLabel(action: RuleActionKind): string {
  if (action === 'confirm') return 'Confirmed';
  if (action === 'disconfirm') return 'Disconfirmed';
  if (action === 'delete') return 'Deleted';
  return 'Saved';
}

/** Error-slot prefix naming which action failed - the RPC message
 *  gets appended after it. */
function actionErrorPrefix(action: RuleActionKind): string {
  if (action === 'confirm') return "Couldn't confirm";
  if (action === 'disconfirm') return "Couldn't disconfirm";
  if (action === 'delete') return "Couldn't delete";
  return "Couldn't save";
}

/**
 * True iff the status is the "done" pulse for exactly this action.
 * The auto-clear timer uses this so it only collapses the badge if
 * it's still describing the same success - a follow-up click that
 * started a new action will have replaced the status with a `busy`
 * entry, and clobbering that would visually swallow the in-flight
 * call.
 */
export function isActionDoneFor(
  status: RuleActionStatus,
  action: RuleActionKind
): boolean {
  return status.kind === 'done' && status.action === action;
}

/**
 * The done/error pulse rendered in the card's actions row, or null
 * when the status is idle or busy. `className` matches the classes
 * the panel's stylesheet expects: `action-ok` for the success
 * flash, `error` for the failure banner.
 */
export function ruleActionNotice(
  status: RuleActionStatus,
): { text: string; className: 'action-ok' | 'error' } | null {
  if (status.kind === 'done') {
    return { text: `${actionDoneLabel(status.action)} ✓`, className: 'action-ok' };
  }
  if (status.kind === 'error') {
    return {
      text: `${actionErrorPrefix(status.action)} - ${status.message}`,
      className: 'error',
    };
  }
  return null;
}

// ---------------------------------------------------------------
// Form validation
// ---------------------------------------------------------------

/**
 * First validation error for the create / edit form's three content
 * fields, or null when the draft is saveable. Check order matches
 * the form's visual order (statement, situation, rationale) so the
 * reported error is always the topmost offending field. Expects
 * pre-trimmed statement and situation (the caller trims because it
 * also sends the trimmed text to the facade); the rationale is
 * optional and taken pre-trimmed too, empty allowed.
 *
 * Caps are strict with no headroom term (the memories body-budget
 * exception doesn't apply): the edge tool and this panel enforce the
 * same constants from day one, so no row can predate the cap.
 */
export function ruleFormError(
  statement: string,
  situation: string,
  rationale: string
): string | null {
  if (!statement) return 'Statement is required.';
  if (statement.length > MAX_RULE_STATEMENT_CHARS) {
    return `Statement must be ${MAX_RULE_STATEMENT_CHARS} chars or fewer.`;
  }
  if (!situation) return 'Situation is required.';
  if (situation.length > MAX_RULE_SITUATION_CHARS) {
    return `Situation must be ${MAX_RULE_SITUATION_CHARS} chars or fewer.`;
  }
  if (rationale.length > MAX_RULE_RATIONALE_CHARS) {
    return `Rationale must be ${MAX_RULE_RATIONALE_CHARS} chars or fewer.`;
  }
  return null;
}

/**
 * Validate the required one-line message that the edit, delete, and
 * signal flows demand - the user's manual equivalent of the
 * `message` param the chat tool requires of the assistant. `context`
 * picks the verb in the "add a message first" nudge so the copy
 * names the action the user is mid-way through. Expects a
 * pre-trimmed message (the caller trims because it also sends the
 * trimmed text to the facade). Returns the error to display, or
 * null when the message passes.
 */
export function ruleMessageError(
  message: string,
  context: 'saving' | 'confirming' | 'disconfirming' | 'deleting',
): string | null {
  if (!message) {
    const verb =
      context === 'saving'
        ? 'saving'
        : context === 'confirming'
          ? 'confirming'
          : context === 'disconfirming'
            ? 'disconfirming'
            : 'deleting';
    return `Add a one-line message before ${verb}.`;
  }
  if (message.length > MAX_RULE_CHANGELOG_MESSAGE_CHARS) {
    return `Message must be ${MAX_RULE_CHANGELOG_MESSAGE_CHARS} chars or fewer.`;
  }
  return null;
}

/**
 * The changelog message a panel CREATE synthesizes (the create form
 * has no message field - capturing a new rule is its own reason).
 * Names the path the same way the chat tool's create row does
 * ("Captured via chat: <situation>") so the two writer trails read
 * the same. Clamped to the changelog's message cap.
 */
export function createChangelogMessage(situation: string): string {
  return `Captured via panel: ${situation}`.slice(
    0,
    MAX_RULE_CHANGELOG_MESSAGE_CHARS
  );
}

// ---------------------------------------------------------------
// Near-duplicate advisory (the D5 create-form prompt)
// ---------------------------------------------------------------

/** The create-form's near-duplicate check result, or null when the
 *  check found nothing (or was skipped - cold start / embed failure
 *  both read as "no check ran"). */
export interface NearDuplicateHit {
  id: string;
  statement: string;
  /** Centered cosine between the proposed situation and the
   *  existing rule's situation embedding, from
   *  rules_nearest_by_statement. */
  cosine: number;
}

/**
 * The advisory to show for a nearest-rule hit, or null when the hit
 * is below the bar (or there was no hit). The prompt is ADVISORY
 * (D5): it never blocks - saving past it IS the save - so this is a
 * display decision, not a validation gate.
 */
export function nearDuplicateAdvisory(
  hit: NearDuplicateHit | null
): NearDuplicateHit | null {
  return hit !== null && hit.cosine >= RULES_NEAR_DUP_COSINE ? hit : null;
}

/**
 * The advisory's copy: names the existing rule, shows the match
 * strength as a rounded percent, and states the way out (saving
 * keeps both). Match percent is display rounding only - the stored
 * cosine keeps its precision.
 */
export function nearDuplicatePromptText(hit: NearDuplicateHit): string {
  const pct = Math.round(hit.cosine * 100);
  return `A lot like this existing rule: "${hit.statement}" (${pct}% match). Save to keep both.`;
}

// ---------------------------------------------------------------
// Enable toggle
// ---------------------------------------------------------------

/**
 * The changelog message the enable toggle writes (kind `update`,
 * per D7's vocabulary). The two words are the whole delta - the
 * toggle changes no content, so last_author stays untouched.
 */
export function enableToggleMessage(enabled: boolean): string {
  return enabled ? 'enabled' : 'disabled';
}

/**
 * The user-facing notice after a toggle lands. "Paused" is the
 * user-facing verb for disabled - it says what happens (the rule
 * stops firing) without implying the rule was deleted.
 */
export function enableToggleCopy(enabled: boolean): string {
  return enabled
    ? 'Rule enabled - it can fire again.'
    : 'Rule paused - it will not fire until re-enabled.';
}

// ---------------------------------------------------------------
// Candidate review (the capture worker's pending flow)
// ---------------------------------------------------------------

/**
 * Sidebar chip label for a pending candidate. Null for active rows
 * (no chip - the default state reads as absence); declined rows never
 * render (the browse paths hide them - a reject verdict is settled).
 */
export function candidateChipLabel(status: 'active' | 'pending' | 'declined'): string | null {
  return status === 'pending' ? 'pending candidate' : null;
}

/**
 * The detail-card status chip. Active rules keep the
 * enabled/paused chip; a pending candidate names its review state -
 * the chip is what tells the user why the firing controls are
 * missing.
 */
export function statusChipLabel(rule: {
  status: 'active' | 'pending' | 'declined';
  enabled: boolean;
}): string {
  if (rule.status === 'pending') return 'pending candidate - not firing';
  return rule.enabled ? 'enabled' : 'paused - not firing';
}

/**
 * The changelog messages the approve/decline writes land (kind
 * `update`). The review changes status only - no content field, so
 * last_author stays untouched (the signal-ops contract). The decline
 * copy names the row's PRIOR state: a pending candidate declines one
 * way; an active rule declines as the user's permanent veto (D6 - the
 * autonomous-promotion trust model's human-override half).
 */
export function candidateReviewMessage(
  decision: 'active' | 'declined',
  priorStatus: 'active' | 'pending' | 'declined' = 'pending',
): string {
  if (decision === 'active') return 'Approved pending candidate';
  return priorStatus === 'pending'
    ? 'Declined pending candidate'
    : 'Declined active rule - permanent veto';
}

// ---------------------------------------------------------------
// Display formatters
// ---------------------------------------------------------------

/**
 * Who last wrote the open rule's contents. The whole v1 edit trail
 * is this one column; signal ops and the enable toggle change no
 * content and deliberately leave it alone. Same copy as the skills
 * panel's twin.
 */
export function lastAuthorLabel(lastAuthor: 'user' | 'assistant'): string {
  return lastAuthor === 'assistant' ? 'Nak' : 'you';
}

/**
 * Confidence chip label: the 0..1 posterior as a rounded percent.
 * Rules confidence is bounded 0..1 by construction (the k=5
 * pseudo-count posterior), so the percent form is exact, not a
 * projection - unlike the memories chip's tilde-prefixed gauge.
 */
export function confidenceChipLabel(confidence: number): string {
  return `${Math.round(confidence * 100)}%`;
}

/**
 * Hover-title for the confidence chip: the two-decimal value plus
 * the evidence counts that moved it. Confidence moves ONLY through
 * explicit confirm/disconfirm signals (D4), so the counts are the
 * honest "why this number" line.
 */
export function confidenceTooltip(rule: {
  confidence: number;
  confirm_count: number;
  disconfirm_count: number;
}): string {
  return (
    `confidence ${rule.confidence.toFixed(2)} - ` +
    `${rule.confirm_count} confirm, ${rule.disconfirm_count} disconfirm`
  );
}

/**
 * The "last fired" line for the detail card, or null when the rule
 * has never fired (the caller renders the never-fired fallback -
 * "Never fired." - so the two cases read differently). `now` is
 * injectable so tests can pin the clock; the component omits it.
 */
export function lastFiredLine(
  rule: Pick<Rule, 'last_fired_at' | 'fire_count'>,
  now: number = Date.now()
): string | null {
  if (!rule.last_fired_at) return null;
  const rel = relativeTime(rule.last_fired_at, now);
  const fires =
    rule.fire_count === 1 ? '1 fire' : `${rule.fire_count} fires`;
  return `Last fired ${rel} (${fires} total)`;
}
