<script lang="ts">
  /*
   * The shared drawer-panel chrome: a flex-column root that fills
   * the tab column, plus a padded scroll body. Every drawer-tab
   * panel renders its content through this shell so the house
   * padding and scroll shape exist in exactly one place.
   *
   * Why this component exists: the padding used to live in each
   * screen's hand-rolled CSS, and new nav sections kept shipping
   * without it. Feedback landed with no padding and no scroll
   * container and needed a post-hoc mobile-QA fix (c33a8d39) after
   * three Android bug reports; Rules repeated the same miss
   * (fixed by ad2d32d6). Rendering through the shell makes the
   * padding constructive, and tests/panel-shell.test.ts fails CI
   * when a panel bypasses it. Full history and rulings:
   * docs/dev/plans/nav-wrapper-guard-plan.md.
   *
   * Variants are named props, never free-form CSS values: a new
   * padding value or width cap is a diff to THIS file, which is the
   * reviewable event. Panels keep their own content CSS; only the
   * root and scroll-body rules moved here. The chats/artifacts
   * transcript is a deliberate opt-out (top bar + scroll region +
   * pinned composer is not this shape).
   */
  import type { Snippet } from 'svelte';

  interface Props {
    children: Snippet;
    /**
     * Accessible name for the panel root. Panels that rendered a
     * labelled <section> pass their label through; plain-<div>
     * roots omit it.
     */
    label?: string;
    /**
     * Content column cap. 'full' (default) fills the panel width.
     * 'narrow' caps at 40rem (groceries' single-column list).
     * 'reading' caps at 52rem (library's reading column). The cap
     * rides the scroll body, so the scrollbar sits at the column's
     * edge - where those panels' centered columns sat pre-shell.
     */
    width?: 'full' | 'narrow' | 'reading';
    /**
     * Root also claims height: 100%. Groceries, memories, and
     * samskara sized their roots that way; alongside flex: 1 in
     * the column it computes to the same box.
     */
    tall?: boolean;
    /**
     * Paint the shell with the surface token instead of the page
     * background. Cookbook's recipe-paper treatment.
     */
    surface?: boolean;
  }

  let {
    children,
    label,
    width = 'full',
    tall = false,
    surface = false,
  }: Props = $props();
</script>

<section
  class="screen-shell"
  class:surface
  class:tall
  class:width-narrow={width === 'narrow'}
  class:width-reading={width === 'reading'}
  aria-label={label}
>
  <div class="screen-shell-body">
    {@render children()}
  </div>
</section>

<style>
  /* Root: fills the tab column (a flex child of .chat, after the
     top bar), stacks one scroll body. min-width: 0 keeps wide
     descendants (a long-line <pre>) from inflating the column -
     the same hygiene .chat applies to its grid track. */
  .screen-shell {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    min-width: 0;
  }
  .screen-shell.tall {
    height: 100%;
  }
  .screen-shell.surface {
    background: var(--surface);
  }
  /* Scroll body: the house shape, and the reason this shell
     exists. The inset is the app's one padding value-set (the
     nav-wrapper-guard plan standardized the panels' four
     value-sets onto it); the guard test canaries this exact
     declaration. */
  .screen-shell-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 1rem 1.25rem 2rem;
  }
  /* Width caps ride the body: the padded content column is what is
     capped and centered, matching the pre-shell panels' columns. */
  .width-narrow .screen-shell-body {
    width: 100%;
    max-width: 40rem;
    margin: 0 auto;
  }
  .width-reading .screen-shell-body {
    width: 100%;
    max-width: 52rem;
    margin: 0 auto;
  }
</style>
