<script lang="ts">
  /*
   * Rules panel - the main-panel surface for the Rules drawer tab.
   * Mounted when `drawerTab === 'rules'`. The sidebar `RulesList` is
   * the browse surface, this panel renders one rule at a time keyed by
   * `route.rule`, and with no selection it renders one of two global
   * surfaces (the samskara tab's sub-view shape):
   *
   *   - diagnostics : the DEFAULT landing (RulesHealthPanel) - the
   *                   rules corpus and its maintenance machinery.
   *   - history     : the RulesChangelogPanel, reached from the top
   *                   bar (also where a failed open-rule fetch lands,
   *                   notice in tow).
   *
   * A small state machine over `route.rule`, `subView`, and local
   * mode; the full precedence list lives in the `rulesPanelSurface`
   * docstring in `$lib/ui/rules`. Which surface renders is decided by
   * that function (pure, tested); this file is the reactive wire-up:
   *
   *   - diagnostics : the default page
   *   - history     : the RulesChangelogPanel
   *   - create      : empty form (with the D5 near-duplicate advisory)
   *   - detail      : the open rule, read view
   *   - edit        : form over the open rule
   *   - loading     : open-rule fetch in flight
   *
   * Realtime + bus handling (the plan's precedence matrix): the
   * rule-events bus is coarse - "something changed", no payload - so
   * on each event the panel refreshes the listing and refetches the
   * open rule, then classifies it. A DELETE (getRuleById null) wins
   * over everything: detail / edit / confirm-delete collapse to the
   * current sub-view with a "removed elsewhere" notice. An UPDATE
   * never clobbers an open edit form - the local Save wins on submit
   * (no version column, last write wins), and cancel refetches.
   * Search filters the sidebar only; the open detail stays up with
   * the clear-the-search hint.
   *
   * Panel writes are the D11 direct-RLS path: the browser inserts
   * its own changelog rows, stamps last_author='user' on content
   * writes (signals and the enable toggle leave it alone), and the
   * create form's near-duplicate check embeds through the facade's
   * embed proxy. The saved row always ships a null embedding - the
   * backfill owns every null->vector transition.
   */
  import { app } from '$lib/state.svelte';
  import { route, navigate } from '$lib/routing.svelte';
  import {
    MAX_RULE_CHANGELOG_MESSAGE_CHARS,
    MAX_RULE_RATIONALE_CHARS,
    MAX_RULE_SITUATION_CHARS,
    MAX_RULE_STATEMENT_CHARS,
  } from '$lib/rules';
  import { VENICE_EMBEDDING_MODEL, padEmbeddingForStorage } from '$lib/models';
  import {
    rulesStore,
    runRulesSearch,
    patchRuleRow,
    removeRuleRow,
    upsertRuleRow,
  } from '$lib/rules-store.svelte';
  import { emitRuleChange, onRuleChange } from '$lib/rule-events';
  // Panel-side UI-behavior primitives - every display decision this
  // screen makes (surface selection, action-status vocabulary, form
  // validation, the near-duplicate advisory, notice copy, formatters)
  // lives in the companion module; this file is Svelte wire-up.
  import {
    ACTION_DONE_LINGER_MS,
    RULE_NOT_FOUND_NOTICE,
    RULE_REMOVED_ELSEWHERE_NOTICE,
    RULE_SEARCH_FILTERED_HINT,
    type NearDuplicateHit,
    type RuleActionKind,
    type RuleActionStatus,
    type RulesOpenState,
    type RulesPanelMode,
    type RulesPanelSurface,
    actionLabel,
    candidateReviewMessage,
    confidenceChipLabel,
    confidenceTooltip,
    createChangelogMessage,
    enableToggleCopy,
    enableToggleMessage,
    isActionDoneFor,
    lastAuthorLabel,
    lastFiredLine,
    nearDuplicateAdvisory,
    nearDuplicatePromptText,
    ruleActionNotice,
    ruleFormError,
    ruleMessageError,
    rulesPanelSurface,
    searchExcludesOpenRule,
    statusChipLabel,
  } from '$lib/ui/rules';
  import type { Rule } from '$lib/supabase';
  import RulesChangelogPanel from '../components/RulesChangelogPanel.svelte';
  import RulesHealthPanel from '../components/RulesHealthPanel.svelte';

  interface Props {
    /**
     * Top-bar action triggers (Chat.svelte flips these; the
     * samskara/wiki/feedback $bindable pattern). Each resets itself,
     * like the samskara Overview trigger.
     */
    triggerDiagnosticsView?: boolean;
    triggerHistoryView?: boolean;
    triggerCreateView?: boolean;
  }
  let {
    triggerDiagnosticsView = $bindable(false),
    triggerHistoryView = $bindable(false),
    triggerCreateView = $bindable(false),
  }: Props = $props();

  // Which global surface shows with no rule routed: the diagnostics
  // page is the DEFAULT landing; the changelog is the top-bar's
  // Changelog action. The per-rule surfaces (detail/edit) sit on top
  // of either - selecting a row or a changelog entry routes
  // route.rule without touching this.
  type SubView = 'diagnostics' | 'history';
  let subView = $state<SubView>('diagnostics');

  // Top-bar Diagnostics button -> the landing page. Clear any routed
  // rule so a later click of the same row reads as a fresh selection.
  $effect(() => {
    if (triggerDiagnosticsView) {
      subView = 'diagnostics';
      if (route.rule) navigate({ rule: null });
      triggerDiagnosticsView = false;
    }
  });

  // Top-bar Changelog button -> the changelog surface, same shape.
  $effect(() => {
    if (triggerHistoryView) {
      subView = 'history';
      if (route.rule) navigate({ rule: null });
      triggerHistoryView = false;
    }
  });

  // Top-bar New rule button -> the create form (the changelog's own
  // New button calls startCreate directly).
  $effect(() => {
    if (triggerCreateView) {
      startCreate();
      triggerCreateView = false;
    }
  });

  // --- Open-rule fetch ---------------------------------------------

  // The full row for the routed rule. The rules projection carries
  // every column but the embedding, so the detail resolves through
  // getRuleById rather than the listing - which also makes deep links
  // (?drawer=rules&rule=<id> past the first browse page) work.
  let openRule = $state<Rule | null>(null);
  let openState = $state<RulesOpenState>('idle');

  $effect(() => {
    const id = route.rule;
    const supabase = app.supabase;
    if (!id || !supabase) {
      openRule = null;
      openState = 'idle';
      return;
    }
    let cancelled = false;
    openState = 'loading';
    void supabase
      .getRuleById(id)
      .then((row) => {
        if (cancelled) return;
        if (row) {
          openRule = row;
          openState = 'ok';
        } else {
          // getRuleById null for the open id (stale URL, deleted
          // elsewhere, account switch - RLS makes the three
          // indistinguishable) lands on history with a notice.
          // `notice` is deliberately NOT reset here: it must survive
          // the route clears that follow the realtime-DELETE collapse
          // and the confirmed delete.
          openRule = null;
          openState = 'missing';
          notice = RULE_NOT_FOUND_NOTICE;
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        openRule = null;
        openState = 'error';
        notice = `Couldn't load that rule - ${
          err instanceof Error ? err.message : String(err)
        }`;
      });
    return () => {
      cancelled = true;
    };
  });

  // --- Panel mode, form, delete strip, signal prompt ---------------

  let mode = $state<RulesPanelMode>('list');
  // Which surface opened the confirm-delete strip, so Cancel returns
  // there (back to whichever of detail / edit opened it).
  let confirmDelete = $state<'detail' | 'edit' | null>(null);
  // Why the panel is showing history instead of a detail: not-found,
  // removed-elsewhere, or a load failure. Set only at the moments
  // those happen; cleared by the route-teardown effect below and by
  // startCreate.
  let notice = $state<string | null>(null);
  let actionStatus = $state<RuleActionStatus>({ kind: 'idle' });
  let actionDoneTimer: ReturnType<typeof setTimeout> | null = null;

  function clearActionDoneTimer(): void {
    if (actionDoneTimer !== null) {
      clearTimeout(actionDoneTimer);
      actionDoneTimer = null;
    }
  }

  function scheduleActionDoneClear(action: RuleActionKind): void {
    clearActionDoneTimer();
    actionDoneTimer = setTimeout(() => {
      actionDoneTimer = null;
      // Only collapse the badge if it's still describing the same
      // success - a follow-up click that started a new action will
      // have replaced `actionStatus` with a `busy` entry, and
      // clobbering that would visually swallow the in-flight call.
      if (isActionDoneFor(actionStatus, action)) {
        actionStatus = { kind: 'idle' };
      }
    }, ACTION_DONE_LINGER_MS);
  }

  let formStatement = $state('');
  let formSituation = $state('');
  let formRationale = $state('');
  // Required one-line "what changed and why" note for an edit - the
  // user's manual equivalent of the `message` param the chat tool
  // requires of the assistant. The create form synthesizes its own
  // message (createChangelogMessage), so this is edit-only.
  let formMessage = $state('');

  function clearForm(): void {
    formStatement = '';
    formSituation = '';
    formRationale = '';
    formMessage = '';
    advisory = null;
    dupCheckedFor = null;
  }

  // The create form's near-duplicate advisory (D5). `dupCheckedFor`
  // is the trimmed situation text the check last ran for - editing
  // the situation re-arms the check, and saving past a shown
  // advisory IS the save.
  let advisory = $state<NearDuplicateHit | null>(null);
  let dupCheckedFor = $state<string | null>(null);

  // Route teardown: a navigation TO a rule row (sidebar click or
  // changelog click) discards unsaved panel state - same semantics
  // as Cancel then click. Only real navigations count: clearing the
  // route (startCreate, confirmed delete, the realtime DELETE
  // collapse) is always paired with the caller's own state writes,
  // and re-running here would clobber them.
  let lastRoutedRule: string | null = null;
  $effect(() => {
    const id = route.rule;
    const prev = lastRoutedRule;
    lastRoutedRule = id;
    if (id === null || id === prev) return;
    mode = 'list';
    confirmDelete = null;
    notice = null;
    signalPrompt = null;
    actionStatus = { kind: 'idle' };
    clearActionDoneTimer();
    clearForm();
  });

  // Initial load. The sidebar runs its own debounced search on every
  // query change; this effect only fires the very first list-fetch
  // when the panel mounts so the user lands on a non-empty sidebar.
  // The store's `loaded`-gate stops an empty account from re-firing
  // forever.
  $effect(() => {
    if (!app.supabase) return;
    if (rulesStore.loaded || rulesStore.loading) return;
    void runRulesSearch(app.supabase);
  });

  function startCreate(): void {
    // Clear a stale routed id (a not-found notice leaves one behind)
    // so the form is the whole surface and Cancel returns to clean
    // history.
    if (route.rule) navigate({ rule: null });
    mode = 'create';
    confirmDelete = null;
    notice = null;
    signalPrompt = null;
    actionStatus = { kind: 'idle' };
    clearForm();
  }

  function startEdit(): void {
    if (!openRule) return;
    formStatement = openRule.statement;
    formSituation = openRule.situation;
    formRationale = openRule.rationale ?? '';
    formMessage = '';
    mode = 'edit';
    confirmDelete = null;
    signalPrompt = null;
    actionStatus = { kind: 'idle' };
  }

  function cancelForm(): void {
    // No walking away mid-write - the Supabase call is in flight and
    // the UI must stay paired with its outcome (the memories panel's
    // cancelEdit rationale, copied).
    if (actionStatus.kind === 'busy' && actionStatus.action === 'save') return;
    // Create lands on history; edit lands back on the detail of the
    // still-open rule - mode 'list' covers both because the surface
    // derives from route.rule.
    mode = 'list';
    clearForm();
    actionStatus = { kind: 'idle' };
    // A remote update that landed while the edit form was open was
    // skipped by the classification listener (an open edit form is
    // never clobbered), so the in-memory row still holds the
    // pre-form snapshot. Refetch so the detail the user returns to
    // reflects current truth; best-effort, a failure leaves the
    // snapshot standing (the next bus event retries).
    const id = route.rule;
    const supabase = app.supabase;
    if (id && supabase) {
      void supabase
        .getRuleById(id)
        .then((row) => {
          if (route.rule !== id) return;
          if (row) {
            openRule = row;
            openState = 'ok';
          }
        })
        .catch(() => {
          // Intentional silence: cancel is not a reporting surface,
          // and the pre-form snapshot is a valid fallback view.
        });
    }
  }

  // The create form's near-duplicate check (D5): embed the proposed
  // situation through the facade's embed proxy - the same browser
  // embed path the semantic search uses - and ask the RPC for the
  // closest existing rule. A hit at or above RULES_NEAR_DUP_COSINE
  // shows the advisory; below it (or a null hit, or any failure -
  // cold start and embed failure both read as "no check ran") the
  // save proceeds without a prompt. The embed is for the CHECK ONLY:
  // the saved row ships a null embedding for the backfill.
  async function runDupCheck(situation: string): Promise<void> {
    if (!app.supabase) return;
    try {
      const response = await app.supabase.embed({
        model: VENICE_EMBEDDING_MODEL,
        input: situation,
      });
      const raw = response.data[0]?.embedding;
      if (!raw || raw.length === 0) return;
      const nearest = await app.supabase.nearestRuleByStatement(
        padEmbeddingForStorage(raw)
      );
      if (!nearest) return;
      // The advisory names the existing rule, so resolve its row;
      // if it vanished between the check and this read (rare), the
      // save proceeds without the prompt.
      const existing = await app.supabase.getRuleById(nearest.id);
      if (!existing) return;
      advisory = nearDuplicateAdvisory({
        id: nearest.id,
        statement: existing.statement,
        cosine: nearest.cosine,
      });
    } catch (err) {
      // Embed-failure policy (D5): the save proceeds WITHOUT the
      // check - a rare accepted twin beats a failed save.
      console.warn('rules create: dedup check failed; saving without it', err);
    }
  }

  async function saveCreate(): Promise<void> {
    if (!app.supabase) return;
    const statement = formStatement.trim();
    const situation = formSituation.trim();
    const rationale = formRationale.trim();
    const validationError = ruleFormError(statement, situation, rationale);
    if (validationError) {
      actionStatus = { kind: 'error', action: 'save', message: validationError };
      return;
    }
    // The check runs once per situation text; a shown advisory holds
    // until the user edits the situation or saves past it.
    if (dupCheckedFor !== situation) {
      actionStatus = { kind: 'busy', action: 'save' };
      await runDupCheck(situation);
      dupCheckedFor = situation;
      actionStatus = { kind: 'idle' };
      if (advisory) return; // advisory shown; the next Save IS the save
    }
    actionStatus = { kind: 'busy', action: 'save' };
    try {
      const saved = await app.supabase.createRule({
        statement,
        situation,
        rationale: rationale.length > 0 ? rationale : null,
      });
      // Best-effort: the mutation already landed; a missed changelog
      // row is the smaller harm than surfacing a post-save error.
      try {
        await app.supabase.createRuleChangelogEntry({
          rule_id: saved.id,
          kind: 'create',
          statement_at_change: saved.statement,
          message: createChangelogMessage(situation),
          // A create has nothing before it - known-empty, not unknown
          // (the memory/wiki size-delta contract).
          chars_before: 0,
          chars_after: saved.statement.length,
        });
      } catch {
        // best-effort; the create succeeded regardless.
      }
      upsertRuleRow(saved);
      // Navigate to the new id; the route-watch fetch loads its
      // detail. Re-checked against the route: the user may have
      // navigated while the save was in flight, and a late
      // navigation for the old target would mislabel whatever is
      // open now.
      if (route.rule === null) navigate({ rule: saved.id });
      mode = 'list';
      clearForm();
      actionStatus = { kind: 'idle' };
      // Emit last: by now route/mode hold the post-save truth, so
      // the classification listener reads a consistent view.
      emitRuleChange();
    } catch (err) {
      actionStatus = {
        kind: 'error',
        action: 'save',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function saveEdit(): Promise<void> {
    if (mode !== 'edit' || !openRule || !app.supabase) return;
    const editingId = openRule.id;
    const statement = formStatement.trim();
    const situation = formSituation.trim();
    const rationale = formRationale.trim();
    const message = formMessage.trim();
    const validationError =
      ruleFormError(statement, situation, rationale) ??
      ruleMessageError(message, 'saving');
    if (validationError) {
      actionStatus = { kind: 'error', action: 'save', message: validationError };
      return;
    }
    actionStatus = { kind: 'busy', action: 'save' };
    try {
      const updated = await app.supabase.updateRule(editingId, {
        statement,
        situation,
        rationale: rationale.length > 0 ? rationale : null,
      });
      // Append the changelog row. Best-effort - the mutation already
      // landed; a missed changelog entry is the smaller harm.
      try {
        await app.supabase.createRuleChangelogEntry({
          rule_id: updated.id,
          kind: 'update',
          statement_at_change: updated.statement,
          message,
          // openRule still holds the pre-edit row here (it is patched
          // below), so its statement length is the honest before-side.
          // Only the statement is measured - it is the rule content
          // replayed into the priming fire block.
          chars_before: openRule.statement.length,
          chars_after: updated.statement.length,
        });
      } catch {
        // best-effort; the edit succeeded regardless.
      }
      patchRuleRow(editingId, updated);
      // Cross-flight guard: if the user navigated to a different rule
      // and opened its edit form before this save settled, editingId
      // no longer names the open row - only the route still showing
      // the edited id may adopt the write.
      if (route.rule === editingId) {
        openRule = updated;
        openState = 'ok';
        mode = 'list';
        clearForm();
      }
      actionStatus = { kind: 'done', action: 'save' };
      scheduleActionDoneClear('save');
      emitRuleChange();
    } catch (err) {
      actionStatus = {
        kind: 'error',
        action: 'save',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // --- Enable toggle ------------------------------------------------

  async function toggleEnabled(rule: Rule): Promise<void> {
    if (!app.supabase) return;
    const next = !rule.enabled;
    actionStatus = { kind: 'busy', action: 'save' };
    try {
      const updated = await app.supabase.setRuleEnabled(rule.id, next);
      // kind 'update' with the bare "enabled"/"disabled" message
      // (D7's vocabulary via the enable-toggle mapping). The toggle
      // changes no content, so last_author stays untouched.
      try {
        await app.supabase.createRuleChangelogEntry({
          rule_id: updated.id,
          kind: 'update',
          statement_at_change: updated.statement,
          message: enableToggleMessage(next),
        });
      } catch {
        // best-effort; the toggle succeeded regardless.
      }
      patchRuleRow(rule.id, updated);
      if (route.rule === rule.id) {
        openRule = updated;
        openState = 'ok';
      }
      actionStatus = { kind: 'done', action: 'save' };
      scheduleActionDoneClear('save');
      emitRuleChange();
    } catch (err) {
      actionStatus = {
        kind: 'error',
        action: 'save',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // --- Candidate review (Approve / Decline) --------------------------

  // The capture worker's pending candidates land here for the user's
  // verdict, and DECLINE doubles as the veto on active rows (D6):
  // declining an auto-promoted (or hand-captured) rule is a permanent
  // human verdict - the row stops firing, stays embedded so the dedup
  // keeps suppressing future mined twins, and the machine's judging
  // worker never touches active rows by construction. The write is
  // status-only - no content field, so last_author stays untouched
  // (the signal-ops contract). The changelog row is the D11 browser
  // write.
  async function reviewCandidate(rule: Rule, decision: 'active' | 'declined'): Promise<void> {
    if (!app.supabase) return;
    actionStatus = { kind: 'busy', action: 'save' };
    try {
      const updated = await app.supabase.setRuleStatus(rule.id, decision);
      try {
        await app.supabase.createRuleChangelogEntry({
          rule_id: updated.id,
          kind: 'update',
          statement_at_change: updated.statement,
          message: candidateReviewMessage(decision, rule.status),
          // Approve IS a promotion: the statement enters active
          // service unchanged, so the candidate's length stamps both
          // sides (known size, zero delta). A decline settles the row
          // out of service - sizes are not meaningful, omit them.
          ...(decision === 'active' && {
            chars_before: updated.statement.length,
            chars_after: updated.statement.length,
          }),
        });
      } catch {
        // best-effort; the review write succeeded regardless.
      }
      patchRuleRow(rule.id, updated);
      if (route.rule === rule.id) {
        openRule = updated;
        openState = 'ok';
      }
      actionStatus = { kind: 'done', action: 'save' };
      scheduleActionDoneClear('save');
      emitRuleChange();
    } catch (err) {
      actionStatus = {
        kind: 'error',
        action: 'save',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // --- Signal ops (Confirm / Disconfirm) ----------------------------

  // The one-line message prompt for a signal - the ops contract
  // requires a stated reason (a signal without one is not auditable
  // evidence, the same rule the chat tool enforces).
  let signalPrompt = $state<{ action: 'confirm' | 'disconfirm'; message: string } | null>(null);

  function openSignalPrompt(action: 'confirm' | 'disconfirm'): void {
    signalPrompt = { action, message: '' };
    actionStatus = { kind: 'idle' };
  }

  function cancelSignalPrompt(): void {
    signalPrompt = null;
    if (actionStatus.kind === 'error') actionStatus = { kind: 'idle' };
  }

  async function submitSignal(): Promise<void> {
    if (!signalPrompt || !openRule || !app.supabase) return;
    const action = signalPrompt.action;
    const message = signalPrompt.message.trim();
    const messageError = ruleMessageError(
      message,
      action === 'confirm' ? 'confirming' : 'disconfirming'
    );
    if (messageError) {
      actionStatus = { kind: 'error', action, message: messageError };
      return;
    }
    const id = openRule.id;
    actionStatus = { kind: 'busy', action };
    try {
      const next = await app.supabase.adjustRuleConfidence(id, action);
      try {
        await app.supabase.createRuleChangelogEntry({
          rule_id: id,
          kind: action,
          statement_at_change: openRule.statement,
          message,
        });
      } catch {
        // best-effort; the signal landed regardless.
      }
      patchRuleRow(id, {
        confidence: next.confidence,
        confirm_count: next.confirm_count,
        disconfirm_count: next.disconfirm_count,
      });
      signalPrompt = null;
      if (route.rule === id) {
        openRule = {
          ...openRule,
          confidence: next.confidence,
          confirm_count: next.confirm_count,
          disconfirm_count: next.disconfirm_count,
        };
      }
      actionStatus = { kind: 'done', action };
      scheduleActionDoneClear(action);
      emitRuleChange();
    } catch (err) {
      actionStatus = {
        kind: 'error',
        action,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // --- Delete -------------------------------------------------------

  // The delete strip's required changelog note. Separate from the
  // edit form's message field (the memories panel's split): the two
  // prompts are open at mutually exclusive times but describe
  // different actions, and a delete's "why" should not pre-fill from
  // an abandoned edit draft.
  let deleteMessage = $state('');

  function requestDelete(): void {
    if (!openRule) return;
    confirmDelete = mode === 'edit' ? 'edit' : 'detail';
    deleteMessage = '';
    actionStatus = { kind: 'idle' };
  }

  function cancelDelete(): void {
    confirmDelete = null;
    if (actionStatus.kind === 'error' && actionStatus.action === 'delete') {
      actionStatus = { kind: 'idle' };
    }
  }

  async function confirmDeleteRule(): Promise<void> {
    if (!openRule || !app.supabase) return;
    const id = openRule.id;
    const doomedStatement = openRule.statement;
    const message = deleteMessage.trim();
    const messageError = ruleMessageError(message, 'deleting');
    if (messageError) {
      actionStatus = { kind: 'error', action: 'delete', message: messageError };
      return;
    }
    actionStatus = { kind: 'busy', action: 'delete' };
    try {
      await app.supabase.deleteRule(id);
      // rule_id is null - the rule is gone - so the statement
      // snapshot is what keeps the entry readable. Best-effort; the
      // delete already landed.
      try {
        await app.supabase.createRuleChangelogEntry({
          rule_id: null,
          kind: 'delete',
          statement_at_change: doomedStatement,
          message,
          // A delete has nothing after it - known-empty, not unknown.
          chars_before: doomedStatement.length,
          chars_after: 0,
        });
      } catch {
        // best-effort; the delete succeeded regardless.
      }
      removeRuleRow(id);
      // Unconditional reset of the mode-level state: a stuck
      // 'deleting' would wedge every later form (the skills panel's
      // reset rationale).
      confirmDelete = null;
      if (route.rule === id) {
        navigate({ rule: null });
        openRule = null;
        openState = 'idle';
        mode = 'list';
        notice = null;
        clearForm();
        signalPrompt = null;
      }
      actionStatus = { kind: 'idle' };
      emitRuleChange();
    } catch (err) {
      // Leave the strip open with the error - the user can retry or
      // cancel (the wiki delete-confirm shape).
      actionStatus = {
        kind: 'error',
        action: 'delete',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // --- Rule-event classification (realtime + panel writes) ----------

  // The panel is the bus's listing consumer (the store itself never
  // subscribes, matching the memories/skills panels' shape). On each
  // event: refresh the listing, then reclassify the open rule per the
  // plan's precedence matrix.
  $effect(() => {
    return onRuleChange(() => {
      const supabase = app.supabase;
      // Listing refresh. Every emitter - the panel's own writes and
      // Chat.svelte's realtime relay of the server-side rules tool -
      // means "the listing may be stale". Search regime re-runs;
      // browse regime re-pages from the top (the memories twin's
      // accepted behavior - no depth-preserving refresh in this
      // store).
      if (supabase) void runRulesSearch(supabase);
      const id = route.rule;
      // No open rule, nothing to classify. (Panel-originated events
      // usually take this path too: save navigated already or edit
      // mode guards the UPDATE branch below.)
      if (!id || !supabase) return;
      void supabase
        .getRuleById(id)
        .then((row) => {
          // The user may have navigated while the classifying fetch
          // was in flight; a late write for the old id would
          // mislabel whatever is open now.
          if (route.rule !== id) return;
          if (row) {
            // UPDATE. An open edit form is never clobbered - skip
            // the refresh entirely; the local Save wins on submit
            // (last write wins). Cancel refetches (see cancelForm).
            if (mode === 'edit') return;
            openRule = row;
            openState = 'ok';
          } else {
            // DELETE - wins over every other panel state. Collapse
            // detail / edit / confirm-delete to history with the
            // removed-elsewhere notice. Clearing confirmDelete
            // before anything else is the "never double-delete"
            // guarantee: the confirm button's render condition is
            // gone, and the handler's openRule guard backs it up.
            confirmDelete = null;
            mode = 'list';
            openRule = null;
            openState = 'missing';
            notice = RULE_REMOVED_ELSEWHERE_NOTICE;
            signalPrompt = null;
            clearForm();
            deleteMessage = '';
            actionStatus = { kind: 'idle' };
            if (route.rule === id) navigate({ rule: null });
          }
        })
        .catch(() => {
          // Classification is best-effort: a failed refetch leaves
          // the current view standing; the next event retries.
        });
    });
  });

  const surface = $derived<RulesPanelSurface>(
    rulesPanelSurface({
      mode,
      routedRule: route.rule,
      openState,
      subView,
    })
  );

  // A search filters the listing surfaces only - the open detail
  // stays rendered even when its row fell out of the results, with
  // the clear-the-search hint explaining the row's absence.
  const selectionFiltered = $derived(
    (surface === 'detail' || surface === 'edit') &&
      searchExcludesOpenRule(rulesStore.query, route.rule, rulesStore.results)
  );

  const actionNotice = $derived(ruleActionNotice(actionStatus));
</script>

<section class="rules-panel" aria-label="Rules">
  <div class="rules-body">
    {#if notice}
      <p class="subtle rules-notice">{notice}</p>
    {/if}
    {#if rulesStore.error}
      <p class="error">{rulesStore.error}</p>
    {/if}

    {#if surface === 'diagnostics'}
      <!-- The tab's DEFAULT landing: the Rules diagnostics page (the
           samskara tab's Overview twin). Global read - the corpus and
           its maintenance machinery. The panel owns its own load +
           Refresh. -->
      <RulesHealthPanel />
    {:else if surface === 'history'}
      <!-- No selection (or a routed id that didn't resolve): the
           changelog, reached from the top bar - a
           "what changed / what earned it" log, each row clickable to
           open the underlying rule. The New rule button rides above
           it - this is one of the two create entries (the top-bar
           New rule action is the other). -->
      <div class="rules-history-actions">
        <button type="button" class="secondary" onclick={startCreate}>
          New rule
        </button>
      </div>
      <RulesChangelogPanel />
    {:else if surface === 'loading'}
      <p class="subtle">Loading that rule...</p>
    {:else if surface === 'create' || surface === 'edit'}
      <!-- One form serves both modes; the heading is the only
           difference. maxlength + the live counters mirror the
           canonical caps from $lib/rules, so the form rejects early
           instead of bouncing off a Supabase error. -->
      <div class="rules-edit">
        <h2>{surface === 'create' ? 'New rule' : 'Edit rule'}</h2>
        <div class="form-row">
          <label for="rule-statement">Statement</label>
          <textarea
            id="rule-statement"
            class="rules-form-textarea"
            maxlength={MAX_RULE_STATEMENT_CHARS}
            placeholder='How Nak should treat you, e.g. "when I ask for code, lead with the diff"'
            bind:value={formStatement}
          ></textarea>
          <span class="subtle char-count">
            {formStatement.length}/{MAX_RULE_STATEMENT_CHARS}
          </span>
        </div>
        <div class="form-row">
          <label for="rule-situation">Situation</label>
          <textarea
            id="rule-situation"
            class="rules-form-textarea"
            maxlength={MAX_RULE_SITUATION_CHARS}
            placeholder="When should this rule apply? This is the text Nak matches against."
            bind:value={formSituation}
          ></textarea>
          <span class="subtle char-count">
            {formSituation.length}/{MAX_RULE_SITUATION_CHARS}
          </span>
        </div>
        <div class="form-row">
          <label for="rule-rationale">Rationale (optional)</label>
          <textarea
            id="rule-rationale"
            class="rules-form-textarea"
            maxlength={MAX_RULE_RATIONALE_CHARS}
            placeholder="What happened to earn this rule"
            bind:value={formRationale}
          ></textarea>
          <span class="subtle char-count">
            {formRationale.length}/{MAX_RULE_RATIONALE_CHARS}
          </span>
        </div>
        {#if surface === 'edit'}
          <!-- Required changelog note for this edit. Mirrors the chat
               tool's `message` param so a human edit and an assistant
               edit leave the same kind of trail. -->
          <div class="form-row">
            <label for="rule-message">Change message</label>
            <input
              id="rule-message"
              type="text"
              maxlength={MAX_RULE_CHANGELOG_MESSAGE_CHARS}
              placeholder="What changed and why"
              bind:value={formMessage}
            />
            <span class="subtle char-count">
              {formMessage.length}/{MAX_RULE_CHANGELOG_MESSAGE_CHARS}
            </span>
          </div>
        {/if}
        {#if advisory}
          <!-- The D5 near-duplicate advisory. Advisory only: saving
                past it IS the save (the button below keeps working). -->
          <p class="rules-dup-advisory subtle">
            {nearDuplicatePromptText(advisory)}
          </p>
        {/if}
        <div class="rules-edit-footer">
          <div class="rules-save-state" aria-live="polite">
            {#if actionNotice}
              <span class={actionNotice.className}>{actionNotice.text}</span>
            {/if}
          </div>
          <div class="rules-edit-actions">
            <button
              type="button"
              class="secondary"
              onclick={cancelForm}
              disabled={actionStatus.kind === 'busy' && actionStatus.action === 'save'}
            >Cancel</button>
            <button
              type="button"
              onclick={surface === 'create' ? saveCreate : saveEdit}
              disabled={actionStatus.kind === 'busy' && actionStatus.action === 'save'}
            >{surface === 'create' ? 'Create' : 'Save'}</button>
          </div>
        </div>
      </div>
    {:else if openRule}
      <!-- The 'detail' surface. Truthiness re-check is TypeScript
           narrowing only - 'detail' already implies the open rule
           resolved. -->
      {@const r = openRule}
      {@const firedLine = lastFiredLine(r)}
      <article class="rules-card" data-rule-id={r.id} class:rule-paused={!r.enabled}>
        <p class="rules-card-statement">{r.statement}</p>
        <div class="rules-card-meta">
          <span
            class="subtle rules-confidence-chip"
            title={confidenceTooltip(r)}
          >{confidenceChipLabel(r.confidence)}</span>
          <span class="subtle" class:rule-disabled-chip={!r.enabled && r.status === 'active'}>
            {statusChipLabel(r)}
          </span>
          <span class="subtle">last edited by {lastAuthorLabel(r.last_author)}</span>
          {#if firedLine}
            <span class="subtle">{firedLine}</span>
          {:else}
            <span class="subtle">Never fired</span>
          {/if}
        </div>
        {#if selectionFiltered}
          <p class="subtle rules-filtered-hint">{RULE_SEARCH_FILTERED_HINT}</p>
        {/if}
        <div class="rules-card-section">
          <h3 class="rules-card-heading">Situation</h3>
          <p class="rules-card-text">{r.situation}</p>
        </div>
        {#if r.rationale}
          <div class="rules-card-section">
            <h3 class="rules-card-heading">Rationale</h3>
            <p class="rules-card-text">{r.rationale}</p>
          </div>
        {/if}
        {#if r.status === 'pending'}
          <!-- The candidate review surface: approve or decline the
               mined candidate. The firing controls (enable toggle,
               confirm/disconfirm) are hidden while pending - a
               candidate cannot fire and has no evidence history yet;
               its review IS the evidence. -->
          <div class="rules-review-banner" aria-live="polite">
            <p class="subtle">
              Mined from a past conversation. Approve to let it fire; decline to
              discard it permanently.
            </p>
            <div class="row">
              <button
                type="button"
                onclick={() => reviewCandidate(r, 'active')}
                disabled={actionStatus.kind === 'busy'}
              >Approve</button>
              <button
                type="button"
                class="secondary"
                onclick={() => reviewCandidate(r, 'declined')}
                disabled={actionStatus.kind === 'busy'}
              >Decline</button>
            </div>
          </div>
        {/if}
        <div class="rules-card-actions">
          <button type="button" class="secondary" onclick={startEdit}>Edit</button>
          {#if r.status === 'active'}
            <!-- The decline veto (D6): active rows decline too -
                 the human's permanent verdict over an auto-promoted
                 (or hand-captured) rule. Approve stays pending-only:
                 it is a no-op on active. -->
            <button
              type="button"
              class="secondary"
              onclick={() => reviewCandidate(r, 'declined')}
              disabled={actionStatus.kind === 'busy'}
              title="Permanent veto: this rule stops firing and future mined twins stay suppressed"
            >Decline</button>
          {/if}
          {#if r.status !== 'pending'}
            <button
              type="button"
              class="secondary"
              onclick={() => openSignalPrompt('confirm')}
              disabled={actionStatus.kind === 'busy'}
              title="Raise confidence - this rule proved right"
            >{actionLabel('confirm', actionStatus.kind === 'busy' && actionStatus.action === 'confirm')}</button>
            <button
              type="button"
              class="secondary"
              onclick={() => openSignalPrompt('disconfirm')}
              disabled={actionStatus.kind === 'busy'}
              title="Lower confidence - this rule misfired"
            >{actionLabel('disconfirm', actionStatus.kind === 'busy' && actionStatus.action === 'disconfirm')}</button>
            <label class="form-row toggle-row rules-enable-toggle">
              <input
                type="checkbox"
                checked={r.enabled}
                disabled={actionStatus.kind === 'busy' && actionStatus.action === 'save'}
                onchange={() => toggleEnabled(r)}
              />
              <span>{enableToggleCopy(r.enabled)}</span>
            </label>
          {/if}
          {#if !confirmDelete}
            <button type="button" class="secondary" onclick={requestDelete}>Delete</button>
          {/if}
        </div>
        {#if signalPrompt}
          <!-- The signal message prompt: a one-line reason is
               required - a signal without one is not auditable
               evidence (the chat tool's contract, mirrored). -->
          <div class="rules-signal-prompt" aria-live="polite">
            <p class="subtle">
              {signalPrompt.action === 'confirm' ? 'Confirming' : 'Disconfirming'}:
              add a one-line reason
            </p>
            <input
              type="text"
              maxlength={MAX_RULE_CHANGELOG_MESSAGE_CHARS}
              placeholder={
                signalPrompt.action === 'confirm'
                  ? 'Why is this rule right?'
                  : 'Why did it misfire?'
              }
              bind:value={signalPrompt.message}
            />
            <div class="row">
              <button
                type="button"
                class="secondary"
                onclick={cancelSignalPrompt}
                disabled={actionStatus.kind === 'busy'}
              >Cancel</button>
              <button
                type="button"
                onclick={submitSignal}
                disabled={actionStatus.kind === 'busy'}
              >{actionLabel(
                signalPrompt.action,
                actionStatus.kind === 'busy' && actionStatus.action === signalPrompt.action
              )}</button>
            </div>
            {#if actionNotice}
              <p class={actionNotice.className}>{actionNotice.text}</p>
            {/if}
          </div>
        {/if}
      </article>
    {:else}
      <p class="subtle">Loading that rule...</p>
    {/if}

    {#if confirmDelete && openRule && (surface === 'detail' || surface === 'edit')}
      <!-- Inline confirm strip (the delete flow's own message field,
           so the form's message field doesn't do double duty);
           rendered over whichever of detail / edit opened it; Cancel
           below returns there because opening the strip never
           touches `mode`. -->
      <div class="rules-confirm-strip" aria-live="polite">
        <p>Really delete "{openRule.statement}"? This cannot be undone.</p>
        <div class="form-row">
          <input
            type="text"
            maxlength={MAX_RULE_CHANGELOG_MESSAGE_CHARS}
            placeholder="Why delete this rule?"
            bind:value={deleteMessage}
          />
          <span class="subtle char-count">
            {deleteMessage.length}/{MAX_RULE_CHANGELOG_MESSAGE_CHARS}
          </span>
        </div>
        <div class="row">
          <button
            type="button"
            class="danger"
            onclick={confirmDeleteRule}
            disabled={actionStatus.kind === 'busy' && actionStatus.action === 'delete'}
          >{actionLabel('delete', actionStatus.kind === 'busy' && actionStatus.action === 'delete')}</button>
          <button
            type="button"
            onclick={cancelDelete}
            disabled={actionStatus.kind === 'busy' && actionStatus.action === 'delete'}
          >Cancel</button>
        </div>
        {#if actionNotice && actionStatus.kind === 'error' && actionStatus.action === 'delete'}
          <p class={actionNotice.className}>{actionNotice.text}</p>
        {/if}
      </div>
    {/if}
  </div>
</section>

<style>
  /* The house tab-panel shell (the Feedback twin's shape): the panel
     fills the tab column and .rules-body is the padded scroll wrapper,
     so every surface - the changelog, the detail card, the edit form -
     sits inside the standard inset instead of running edge-to-edge. */
  .rules-panel {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-height: 0;
  }
  .rules-body {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 1rem 1.25rem 2rem;
  }
  .rules-notice {
    margin: 0;
  }
  .rules-history-actions {
    display: flex;
    justify-content: flex-end;
  }
  /* Detail card. The statement is the headline; everything else
     reads as metadata under it. */
  .rules-card {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.9rem 1rem;
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .rules-card.rule-paused {
    opacity: 0.7;
  }
  .rules-card-statement {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .rules-card-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
  }
  .rule-disabled-chip {
    font-style: italic;
  }
  .rules-confidence-chip {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }
  .rules-filtered-hint {
    margin: 0;
  }
  .rules-card-section {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .rules-card-heading {
    margin: 0;
    font-size: 0.8rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .rules-card-text {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .rules-card-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
  /* The enable toggle rides the actions row; its span is the
     post-toggle notice copy, so the label text doubles as the
     "what just happened" line. */
  .rules-enable-toggle {
    margin: 0;
  }
  /* Signal prompt + confirm-delete strip + create/edit form shared
     spacing. */
  .rules-signal-prompt,
  .rules-confirm-strip {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.75rem 0.9rem;
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .rules-signal-prompt p,
  .rules-confirm-strip p {
    margin: 0;
  }
  /* The pending-candidate review banner rides the same strip shape as
     the signal prompt (one border, one padding, one column). */
  .rules-review-banner {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.75rem 0.9rem;
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-bottom: 0.75rem;
  }
  .rules-review-banner p {
    margin: 0;
  }
  .rules-edit {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .rules-edit h2 {
    margin: 0;
    font-size: 1.5rem;
    font-weight: 600;
  }
  .rules-form-textarea {
    min-height: 4.5rem;
    resize: vertical;
  }
  .rules-dup-advisory {
    margin: 0;
    border: 1px solid color-mix(in srgb, #b45309 40%, transparent);
    border-radius: var(--radius);
    padding: 0.5rem 0.75rem;
  }
  .rules-edit-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .rules-save-state {
    min-height: 1.2rem;
  }
  .rules-edit-actions {
    display: flex;
    gap: 0.5rem;
  }
</style>
