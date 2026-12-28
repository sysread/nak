<!--
  The cooking-aid drawer: the recipe's ingredients as a "map legend"
  that slides in from the right edge while a recipe detail is open
  on a phone. Opened by the recipes top-bar button (no highlight)
  or by a long-press on an ingredient mention inside the step text
  (that ingredient's row pre-highlighted, the "where was I" aid).

  Normal mode is display-only - static rows, nothing tappable, the
  grocery checkbox bridge owns that state elsewhere. While a cooking
  session is active (the `cooking` prop) each row grows a checkbox
  that marks the ingredient USED: a controlled mirror of the same
  used-state the recipe render's checkboxes drive. Toggling here
  routes through the host's onToggleUsed callback, which feeds the
  same used-mark tap path the render uses - the drawer never holds
  its own copy of the state, so checking in either surface updates
  both live.

  Mount point is Cookbook.svelte; the open/selection lifecycle lives
  in the `cookingDrawer` rune singleton, and Cookbook passes the
  display rows (built from the same scaled recipe the detail pane
  shows, so amounts follow the scale combobox). Every close path -
  backdrop, close button, Escape, and Cookbook's lifecycle effect on
  recipe switch / Back / edit pane - routes through `close()`, which
  wipes the selection: the highlight only means something while the
  drawer is open.

  Geometry is the log drawer's exact mobile position (fixed right,
  full height, min(85vw, 480px), z-40 over a z-35 backdrop), per
  Jeff's ruling that it occupy the same screen position.
-->
<script lang="ts">
  import { fly, fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { cookingDrawer } from '$lib/cooking-drawer.svelte';
  import { usedIngredientAriaLabel } from '$lib/ui/active-sessions';
  import type { IngredientDrawerRow } from '$lib/ui/cooking-drawer';

  interface Props {
    rows: IngredientDrawerRow[];
    /** True while a cooking session is active for the open recipe:
     *  rows grow used-checkboxes. Absent/false keeps the legend
     *  display-only, exactly as shipped. */
    cooking?: boolean;
    /** Cooking-mode only: a drawer checkbox toggled. `checked` is the
     *  TARGET state; the host fans the toggle out to every render row
     *  sharing the name through the shared used-mark path. */
    onToggleUsed?: (name: string, checked: boolean) => void;
  }
  let { rows, cooking = false, onToggleUsed }: Props = $props();

  const drawer = cookingDrawer;

  // Escape anywhere closes and wipes, matching every other drawer in
  // the app. Scoped to document because focus may sit anywhere when
  // the cook reaches for it. (Cookbook's own window-level Escape
  // ladder also receives the same keydown; while this drawer is open
  // the ladder's conditions are unreachable - the backdrop blocks
  // the lightbox and the pane is detail - so the double-fire is
  // benign. Documented in the plan so it doesn't get "fixed" later.)
  $effect(() => {
    if (!drawer.state.open) return;
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') drawer.close();
    };
    document.addEventListener('keydown', handler);
    return (): void => document.removeEventListener('keydown', handler);
  });
</script>

{#if drawer.state.open}
  <!--
    Click-outside dismissal. A button role + keyboard handler keeps
    it accessible - Enter/Space on the dim closes too.
  -->
  <button
    type="button"
    class="ingredients-backdrop"
    aria-label="Close ingredients"
    onclick={() => drawer.close()}
    onkeydown={(e) => e.key === 'Escape' && drawer.close()}
    transition:fade={{ duration: 150, easing: cubicOut }}
  ></button>
  <!-- <aside> for the same reason ExtractedTextDrawer gives: a
       supplemental side panel, not an interactive dialog. -->
  <aside
    class="ingredients-drawer"
    aria-label="Recipe ingredients"
    transition:fly={{ x: 360, duration: 220, easing: cubicOut }}
  >
    <header class="ingredients-header">
      <h2>Ingredients</h2>
      <button
        type="button"
        class="secondary icon-btn"
        aria-label="Close"
        onclick={() => drawer.close()}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path
            d="M6 6l12 12M18 6L6 18"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            fill="none"
          />
        </svg>
      </button>
    </header>
    {#if rows.length === 0}
      <p class="ingredients-empty">This recipe lists no ingredients.</p>
    {:else}
      <div class="ingredients-body">
        {#each rows as row (row.name)}
          <!-- Normal mode: static legend row, text only - no button, no
               checkbox, no strikethrough; the grocery bridge and cooking
               mode own that state; this drawer only reads. Cooking mode:
               the checkbox mirrors the session's used-state (the same
               truth the render's checkboxes drive) and toggling routes
               to the host's shared tap path. The label is the box's own
               touch target; rows carry no click handlers, so a checkbox
               tap cannot drag the row-highlight interaction along. -->
          <div class="ing-row" class:selected={row.selected} class:used={cooking && row.used === true}>
            <div class="ing-main">
              {#if cooking}
                <label class="ing-check">
                  <input
                    type="checkbox"
                    checked={row.used === true}
                    aria-label={usedIngredientAriaLabel(row.name)}
                    onchange={(e) => onToggleUsed?.(row.name, e.currentTarget.checked)}
                  />
                </label>
              {/if}
              {#if row.qty}
                <span class="ing-qty">
                  {#if row.approx}
                    <span class="ing-qty-approx" title={row.approx}>&#8776;</span>
                  {/if}
                  {row.qty}
                </span>
              {/if}
              <span class="ing-name">{row.name}</span>
              {#if row.optional}
                <span class="ing-optional">(optional)</span>
              {/if}
            </div>
            {#if row.note}
              <span class="ing-note">{row.note}</span>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
    <footer class="ingredients-foot">
      {#if cooking}
        Check an ingredient to mark it used; the recipe's checkboxes
        follow, and unchecking here unmarks it too. Hold an
        ingredient's name in the steps to jump here. Amounts follow
        the Recipe scale control.
      {:else}
        Hold an ingredient's name in the steps to jump here. Static text,
        nothing tappable; closing clears the highlight. Amounts follow
        the Recipe scale control.
      {/if}
    </footer>
  </aside>
{/if}

<style>
  /* Dim layer: the log drawer's backdrop geometry (z-35 under the
     drawer's z-40), so the mood pill (z-25) dims and the drawer
     reads clearly above it. */
  .ingredients-backdrop {
    position: fixed;
    inset: 0;
    z-index: 35;
    background: rgba(0, 0, 0, 0.45);
    border: 0;
    padding: 0;
    cursor: pointer;
  }

  /* The log drawer's exact mobile screen position: fixed right,
     full height, min(85vw, 480px), same shadow language. */
  .ingredients-drawer {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    width: min(85vw, 480px);
    display: flex;
    flex-direction: column;
    background: var(--bg-2);
    border-left: 1px solid var(--border);
    box-shadow: 0 0 28px rgba(0, 0, 0, 0.45);
  }

  .ingredients-header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.7rem 0.9rem;
    border-bottom: 1px solid var(--border);
  }

  .ingredients-header h2 {
    flex: 1;
    margin: 0;
    font-size: 0.95rem;
  }

  .ingredients-body {
    flex: 1;
    overflow: auto;
    padding: 0.35rem 0;
  }

  .ing-row {
    padding: 0.5rem 0.9rem;
  }
  .ing-row + .ing-row {
    border-top: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
  }

  .ing-main {
    display: flex;
    gap: 0.55rem;
    align-items: baseline;
  }
  /* Cooking-mode checkbox: its own touch target ahead of the amount.
     Centered on the name's line height so the row's baseline rhythm
     holds. */
  .ing-check {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    align-self: center;
    cursor: pointer;
  }
  .ing-qty {
    color: var(--muted);
    min-width: 4.6rem;
    text-align: right;
    flex: 0 0 auto;
  }
  .ing-qty-approx {
    cursor: help;
  }
  .ing-name {
    font-weight: 700;
  }
  .ing-optional {
    color: var(--muted);
  }
  .ing-note {
    display: block;
    margin: 0.1rem 0 0 calc(4.6rem + 0.55rem);
    color: var(--muted);
    font-size: 0.78rem;
  }

  /* THE highlight treatment for the selected row: bold text plus a
     solid theme-accent border. --radius-md is 6px in the soft arms;
     the terminal token block zeroes every radius token, so this one
     rule squares the corners there. No background wash (the plan's
     ruling replaces the earlier accent-weak idea). */
  .ing-row.selected {
    font-weight: 700;
    border: 1px solid var(--accent);
    border-radius: var(--radius-md);
    padding: 0.45rem 0.6rem;
    margin: 0.25rem 0.4rem;
    background: none;
  }
  .ing-row.selected + .ing-row {
    border-top: none;
  }

  /* Cooking-mode used treatment, mirroring the render's own idiom
     (.cook-used .cook-name: line-through + muted - the checkbox chrome
     itself stays untouched so the muscle memory carries over). */
  .ing-row.used .ing-name {
    text-decoration: line-through;
    color: var(--muted);
  }

  .ingredients-empty {
    margin: 0;
    padding: 0.9rem;
    color: var(--muted);
    font-style: italic;
  }

  .ingredients-foot {
    padding: 0.55rem 0.9rem;
    border-top: 1px solid var(--border);
    color: var(--muted);
    font-size: 0.72rem;
    line-height: 1.4;
  }
</style>
