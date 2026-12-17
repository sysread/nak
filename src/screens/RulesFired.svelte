<script lang="ts">
  /**
   * Fired-rules modal. Read-only view of the rules the priming stage
   * spliced into THIS turn's context - the (id, statement) pairs the
   * rules_fired stream event published, in render order.
   *
   * Per-turn and ephemeral: there is no rules cache on the thread row
   * (rules injections ride outside the cached prefix by design), so
   * "no event this turn" means nothing fired and the modal shows the
   * empty state. The payload lives in the `rulesFiredState` rune
   * (src/lib/rules-fired.svelte.ts), written by Chat.svelte's
   * onRulesFired handler and cleared on thread switch - the pill and
   * this modal read the same rune, so they can never disagree.
   *
   * Reached from the clipboard pill in the diagnostic-pill column
   * (sibling to the recall bulb, intuition brain). Opens via
   * `navigate({ modal: 'rules' })`. Sibling to Recall.svelte and
   * Intuition.svelte - same chrome, distinct content.
   */
  import { rulesFiredState } from '$lib/rules-fired.svelte';

  interface Props {
    onClose: () => void;
  }
  let { onClose }: Props = $props();

  const rules = $derived(rulesFiredState.rules ?? []);
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') onClose(); }} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="center rulesfired-backdrop"
  onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}
>
  <div class="rulesfired-shell" role="dialog" aria-modal="true" aria-label="Rules fired this turn">
    <button
      type="button"
      class="rulesfired-close"
      onclick={onClose}
      aria-label="Close diagnostics"
      title="Close"
    >&times;</button>

    <header class="rulesfired-header">
      <h1 class="rulesfired-title">Rules fired</h1>
      <p class="subtle rulesfired-blurb">
        The standing rules Nak matched against this turn's message and
        injected before replying. Rules are saved on the Rules drawer
        tab; confirming or disconfirming one there tunes how often it
        fires.
      </p>
    </header>

    <div class="rulesfired-body">
      {#if rules.length === 0}
        <p class="empty">
          No rules fired on this turn yet. Rules fire when a message
          semantically matches a rule's situation - send a message that
          matches one and it shows up here.
        </p>
      {:else}
        <ul class="rulesfired-list">
          {#each rules as rule (rule.id)}
            <li class="rulesfired-row">
              <span class="rulesfired-statement">{rule.statement}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
</div>

<style>
  .rulesfired-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    z-index: 30;
  }
  .rulesfired-shell {
    position: relative;
    width: min(34rem, calc(100vw - 2rem));
    max-height: min(70vh, 40rem);
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    background: var(--bg-2, var(--surface));
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 1.25rem 1.5rem;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.3);
  }
  .rulesfired-close {
    position: absolute;
    top: 0.6rem;
    right: 0.6rem;
  }
  .rulesfired-header {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .rulesfired-title {
    margin: 0;
    font-size: 1.4rem;
    font-weight: 600;
  }
  .rulesfired-blurb {
    margin: 0;
  }
  .rulesfired-body {
    overflow-y: auto;
  }
  .rulesfired-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .rulesfired-row {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.55rem 0.75rem;
    background: var(--surface);
  }
  .rulesfired-statement {
    overflow-wrap: anywhere;
  }
</style>
