# Cooking-aid drawer plan (recipe ingredients + mention long-press)

Status: REVISED per Jeff's fold review (2026-12-22): mobile-only
feature, static map-legend drawer, log-drawer position, bold +
accent-border highlight. Awaiting his re-review before any build.
Interface mock: `scratch/cooking-drawer-mock.html`. No code
written yet.

Read [`../cookbook.md`](../cookbook.md) (ingredient render, grocery
checkbox bridge, cooking mode) and
[`../frontend-organization.md`](../frontend-organization.md) first;
this plan assumes their vocabulary.

## SYNOPSIS

Two additions to the Cookbook recipe detail surface, aimed at
cooking on a phone: (1) an ingredients-drawer button in the top
bar, visible only while a recipe detail is open, that slides out a
drawer listing the recipe's ingredients with amounts, and (2) a
long-press on an ingredient mention inside the step text that opens
that same drawer with the tapped ingredient highlighted. Single
selection; closing the drawer wipes it.

## PURPOSE

Jeff, cooking from his phone, jumps between the ingredient list and
the step he is on, loses his place, and misses steps. The question
the drawer answers is "how much salt was in step 15?" without the
scroll-up-and-lose-your-place loop: long-press the ingredient's
name in the step and the drawer slides out as a map legend -
ingredients and amounts, one column, no interaction beyond reading.
A single persistent highlight answers "where was I". The whole
feature is mobile-only; desktop is unchanged.

## FEASIBILITY VERDICT: FEASIBLE

The crux - are ingredient mentions in step text DOM nodes? - is
settled: they are NOT, and a linkify pass is required. Verified
premises:

1. **Mentions are plain text.** The parser replaces
   `@name{qty%unit}` tokens in step text with the bare display
   name (`supabase/functions/_shared/cooklang-parse.ts:402-469`,
   `tokenizeLine`; the display fallback "no-brace `@salt` renders
   as 'salt'" is documented at :390-394). The HTML renderer emits
   step text as `renderInlineEmphasis(esc(block.text))` with no
   mention markup
   (`supabase/functions/_shared/cooklang-render.ts:676-690`,
   `stepListItem`). So long-press targets must be created by a new
   linkify pass (milestone M1).
2. **The parser still knows what was mentioned.** Each step
   carries its `ingredients` array (`cooklang-parse.ts:383-388`),
   and the renderer dedupes the ingredient rows with the same
   `name|qty|unit|optional` key the drawer will reuse
   (`cooklang-render.ts:357-371`, `dedupeFromSteps`).
   `ingredientRowsForRecipe` flattens those rows in render order
   (`cooklang-render.ts:606-608`) and Cookbook already uses its
   length for the cooking counter
   (`src/screens/Cookbook.svelte:1638-1639`).
3. **Drawer idiom exists twice over.** The logs drawer: an
   always-mounted `<aside>` + backdrop button, visibility driven
   by a parent class; on mobile a fixed right panel,
   `width: min(85vw, 480px)`, z-index 40, `translateX(100%) ->
   0` slide, 220ms cubic-bezier, backdrop at z-35
   (`src/components/LogsDrawer.svelte:240-257`,
   `src/styles.css:1653-1697`); on desktop a grid column
   (`styles.css:1547-1549`). The extracted-text drawer is the
   pure-overlay variant (overlay at all viewports, right slide,
   backdrop click + Escape dismiss, singleton rune state)
   (`src/components/ExtractedTextDrawer.svelte:1-70`). The new
   drawer follows the extracted-text variant because the Cookbook
   pane already lives inside the drawer-tab shell; claiming a grid
   column like the logs drawer would fight the chats-shaped shell
   grid (`styles.css:1543-1606`).
4. **A house long-press pattern exists.** Two precedents: the
   thread-row context menu uses 500ms, movement/early-release
   cancels, and a `suppressNextClick` flag so the lift's
   synthesized click does not fire through
   (`src/screens/Chat.svelte:3931-3959`). The grocery drag-lift
   uses 1000ms plus a 10px touch slop, a second-finger cancel, and
   `navigator.vibrate?.(15)`
   (`src/screens/Groceries.svelte:182-259`). The mention
   long-press composes the two: 500ms timing (menu-class gesture)
   with slop + multi-touch cancel and the haptic tick (scroll-safety
   and feedback from the drag idiom).
5. **Checkbox bridge coexists cleanly.** The live detail render
   turns on checkboxes via
   `recipeToHtml(scaledDetail, { ingredientCheckboxes: true })`
   (`Cookbook.svelte:1241-1245`); the bridge reconciles the mounted
   `input.cook-buy` nodes in a post-render effect keyed on
   `detailHtml` (`Cookbook.svelte:1394-1431`) and dispatches
   through delegated `change` events
   (`Cookbook.svelte:1516-1519`). The drawer renders display-only
   rows (no checkboxes) and overlays the page behind a backdrop, so
   it neither duplicates the bridge's writers nor collides with its
   taps. Amounts come from the same scaled AST the checkboxes read
   (`scaledDetail`, `Cookbook.svelte:1231-1234`), so the Recipe
   scale combobox moves the drawer's amounts in lockstep; scaling
   touches ingredient objects only, never step prose
   (`src/lib/cooklang-scale.ts:7-10`), so mention names are stable
   under scaling.
6. **Mobile width.** The drawer takes the log drawer's exact
   mobile geometry - fixed right, full height,
   `width: min(85vw, 480px)` (331px at 390px), z-40, backdrop
   z-35 (`styles.css:1653-1697`) - per Jeff's ruling that it live
   in the same screen position as the log drawer. The mock
   renders exactly this.
7. **Mobile-only has house plumbing.** The house breakpoint is
   `@media (max-width: 720px)` (`styles.css:1589`, repeated
   throughout). A reactive media-query effect exists at
   `Chat.svelte:1771-1782` (`matchMedia('(max-width: 720px)')` +
   change listener) - Cookbook copies that shape for the linkify
   flag. The top bar's mobile-hide pattern hides a desktop-only
   button inside the 720px block (`styles.css:3926-3938`,
   `button.transcript-export-toggle`); the ingredients button is
   the inverse (hidden on desktop, shown inside the block).

## DECISIONS (resolved scope)

- **Single selection.** The highlight is the "where was I" aid;
  one ingredient at a time. A long-press on a second mention moves
  the highlight.
- **Selection wiped on close.** Every close path (backdrop,
  Escape, close button) clears the selection. Reopening shows no
  highlight.
- **Drawer rows are a static map legend.** Display-only, per
  Jeff's ruling: one COLUMN (no wrapping columns), no cooking-mode
  strikethrough, no checkbox mirroring, no tappable rows. The
  drawer reads the same ingredient source
  (`ingredientRowsForRecipe(scaledDetail)`) but writes and reflects
  nothing.
- **Mobile-only, whole feature.** Button, long-press, and drawer
  exist only under the house breakpoint `max-width: 720px`
  (`styles.css:1589`). Desktop is unchanged: no button, no
  mention spans, no drawer. The linkify opt-in flag is driven by
  a reactive MQL in Cookbook (the `Chat.svelte:1771-1782` shape),
  so a rotation that crosses the breakpoint re-derives
  `detailHtml` and the spans appear/disappear live.
- **Right-edge slide, log-drawer position.** Confirmed by Jeff:
  the drawer occupies the log drawer's exact mobile screen
  position - fixed right, full height, `min(85vw, 480px)`, z-40,
  backdrop z-35, 220ms slide (`styles.css:1653-1697`).
- **Drawer rows dedupe by name.** The render buckets dedupe per
  section (`cooklang-render.ts:581-593`), so a sectioned recipe
  can yield the same name twice from `ingredientRowsForRecipe`;
  the drawer flattens and dedupes by lowercased name, first row
  wins. Selection maps to the deduped row.
- **Mention source = the drawer's rows.** The linkify matches
  names from the same deduped row list the drawer shows. A
  step-text cross-reference with no matching row (an
  instruction-only bucket when declarations exist elsewhere,
  `cooklang-render.ts:581-586`) gets no span and cannot be
  long-pressed - coherent, since the drawer cannot highlight it
  either.
- **Empty recipes get an empty state, not a hidden button.** The
  button gates on `drawerTab === 'recipes' && route.recipe` only
  (Chat cannot see the parsed recipe cheaply); a recipe with no
  ingredients opens the drawer on an explanatory empty row.
- **Close covers every lifecycle exit.** Cookbook watches
  `activeId` and `pane` with a `$effect` and closes the drawer on
  any change - recipe switch, Back-to-list (`route.recipe` ->
  null), and the edit pane (so a stale saved-amounts drawer never
  overlays a draft being edited).
- **Mentions linkify only inside `ol.cook-steps`.** The
  Ingredients block needs no tap targets; the step text is where
  the cook is standing.

## INTERFACE (what Jeff sees)

- **Button.** In the recipes-tab top bar, rendered at the END of
  the existing `{:else if drawerTab === 'recipes' && route.recipe}`
  branch, AFTER the CopyButton (`Chat.svelte:8744-8756`) -
  the per-tab else-if chain renders one branch, so the button
  cannot be a sibling else-if, and DOM order copy -> ingredients
  -> logs toggle (`Chat.svelte:8774-8789`) is what puts it
  immediately left of the logs button. Mobile-only: a
  `recipes-ingredients-toggle` class hides it by default and
  displays it inside the 720px block - the inverse of the
  `button.transcript-export-toggle` mobile-hide pattern
  (`styles.css:3926-3938`). Clipboard-list glyph,
  `secondary icon-btn`, same as its neighbors.
- **Drawer.** The log drawer's exact mobile screen position:
  fixed right, full height, `min(85vw, 480px)` (331px at 390px),
  z-40 over a z-35 dim (`styles.css:1653-1697`).
  Header "Ingredients" and a close X; one static COLUMN of rows -
  qty (muted, right-set), then name (bold), then the optional tag
  and note line, mirroring the recipe render's row anatomy
  (`cooklang-render.ts:459-491`); a footer hint naming the
  long-press gesture. Nothing in the drawer is tappable.
- **Highlight treatment (the selected drawer row).** Bold text
  plus a solid theme-accent border, per Jeff's spec. Token set,
  identical in all four arms:
  `font-weight: 700; border: 1px solid var(--accent);
  padding: 0.45rem 0.6rem; margin: 0.25rem 0.4rem; background: none`.
  - soft arm (light and dark): `border-radius: var(--radius-md)`
    (6px; the root shape tokens, `styles.css:37-52`).
  - terminal arm: nothing extra - the terminal token block zeroes
    every radius token (`styles.css:233-239`), so corners square
    automatically and the 1px accent outline sits in the same
    vocabulary as the terminal floating-layer outlines
    (`--shadow-*: 0 0 0 1px`, `styles.css:249-251`).
  - light vs dark: no per-theme deltas; the accent pairing flips
    automatically (`styles.css:159-183`).
  The border replaces the earlier accent-weak wash + left bar.
- **Long-press.** 500ms hold on a mention in a step: press tint
  immediately on touchstart, cancel on >10px travel or a second
  finger; on fire, a 15ms haptic tick and the drawer opens with
  that ingredient selected. The gesture attaches through a Svelte
  action with non-passive touch listeners
  (`Groceries.svelte:264-288` precedent: Svelte 5 event
  attributes delegate to the document, where touch listeners are
  passive and `preventDefault` is silently dropped), and the
  fired gesture's touchend calls `preventDefault()` so the
  synthesized click never fires - the Groceries suppression
  approach, which needs no cross-path suppress flag to consume.
  The mention spans carry `user-select: none;
  -webkit-touch-callout: none` - a hold on plain text otherwise
  wakes the OS text-selection magnifier and the core gesture
  never fires. Not unit-testable; pinned in the QA use case.
  A plain TAP on a mention is not an opener: desktop parity was
  dropped with the mobile-only ruling, so taps fall through to
  the existing step click-highlight
  (`Cookbook.svelte:1852-1896`) - unchanged behavior.
- **Selection lives in the drawer only.** The render-side
  selected-mention tint is dropped (Jeff's spec places the
  highlight on the drawer row, and the drawer covers the render
  while open, so a behind-the-dim tint would be invisible). No
  post-render effect, no `.selected` class on spans; the
  press-feedback `.pressing` class is the only span state.
- **Escape.** Both the drawer's document-level listener and
  Cookbook's window ladder receive the same Escape; while the
  drawer is open the backdrop blocks the lightbox and the pane is
  detail, so the ladder no-ops. Benign double-fire; documented so
  it is not "fixed" later.
- **State lifecycle.** Drawer state lives in a new singleton rune
  (`src/lib/cooking-drawer.svelte.ts`): `state.open`,
  `state.selectedName`, `open(name?)`, `close()` (wipes
  selection), `toggle()`. Pattern precedent:
  `src/lib/extractedTextDrawer.svelte.ts` and the `logsDrawer`
  rune in `src/lib/logger.svelte.ts`. Chat.svelte's button calls
  `toggle()`; Cookbook.svelte mounts the drawer component, which
  renders from rune state at mount (`{#if state.open}`) so a tap
  during the lazy-chunk beat (CookbookComp loads async,
  `Chat.svelte:429-433`) self-heals when the component lands. A
  `$effect` in Cookbook closes the drawer on any `activeId` or
  `pane` change (recipe switch, Back-to-list, edit pane).

## MILESTONES

- **M1 - Mention linkify (shared renderer).** New opt-in
  `RecipeHtmlOptions.ingredientMentions?: boolean`
  (`cooklang-render.ts:658-666` pattern). New pure helper wraps
  whole-word, longest-name-first, case-insensitive matches of the
  drawer's deduped row names (see DECISIONS) inside
  instruction-step prose as
  `<span class="cook-ing-mention" data-ing="...">`. Pipeline per
  prose block: `esc()` -> `renderInlineEmphasis()` -> linkify -
  linkify runs LAST so the emphasis regexes never see injected
  span markup, and matching runs on each `stepBlocks` prose block
  (continuation lines already rejoined with spaces,
  `cooklang-render.ts:391-408`), never on raw `step.text`.
  Plural tolerance: an optional trailing `s`/`es` on the final
  word ("tomatoes" matches "tomato"); word-boundary guards on
  both sides so "salt" never matches inside "salting". Tests
  first.
- **M2 - Drawer state + component.** The singleton rune and
  `src/components/IngredientsDrawer.svelte` (log-drawer mobile
  anatomy: fixed right, full height, `min(85vw, 480px)`, z-40,
  backdrop z-35; static single-column rows, empty state, the
  bold+accent-border highlight treatment, Escape/backdrop/close
  all wiping selection), mounted by Cookbook.svelte. Row
  descriptors built by a pure helper in `src/lib/ui/cooking-drawer.ts`
  (frontend-organization rule); the helper owns the by-name
  dedupe. Top-bar button in Chat.svelte inside the recipes branch,
  mobile-only via the `recipes-ingredients-toggle` class.
- **M3 - Long-press wiring.** A Svelte action on the
  mention spans (non-passive touch listeners,
  `Groceries.svelte:264-288`): 500ms timer, slop + multi-touch
  cancel, haptic, touchend `preventDefault()` after fire, the
  user-select CSS, and a `.pressing` class for the hold feedback.
  No click-delegate changes - taps fall through to the existing
  step click-highlight.
- **M4 - QA + docs + baseline.** Execute the existing
  cookbook-detail use cases as the pre-change baseline (mobile
  renders gain spans and the drawer), write and
  execute the new use case, update `docs/dev/cookbook.md` (new
  section + Interactions rows for grocery-list if touched) and
  `docs/user/`.

## TESTS STRATEGY

- `tests/cooklang-mentions.test.ts` (new, vitest): whole-word and
  plural matches, case folding, the "salt"/"salting" collision,
  multi-word names, longest-name-first when names overlap,
  optional/note-bearing names, escaped characters in names,
  possessives ("sauce's" matches "sauce", the `'s` stays outside
  the span - pinned as intended), the emphasis-straddle
  non-match (pinned limitation), emphasis interplay (`**salt**`
  fully wrapped), per-prose-block matching (a name split across a
  hard wrap matches after the join), opt-in default off,
  ingredients block untouched, zero-mention ingredient produces
  no spans.
- `tests/cooking-drawer.test.ts` (new): rune open/close wipes
  selection; row-descriptor builder (qty/approx/optional/note,
  scaled amounts, render-order rows, by-name dedupe on
  sectioned recipes, empty-state shape).
- Component wiring (button gating, long-press gesture, drawer
  mount) follows the recipe-checkbox-consistency precedent:
  covered by the QA use case rather than extracted-primitive
  tests (`recipe-checkbox-consistency-plan.md` status note).
  Any DOM-mounting test registers in `environmentMatchGlobs`
  (`vite.config.ts`) in the same change.

## COMPLETION SWEEP SURFACES

- `docs/user/` - Cookbook manual page gains the drawer +
  long-press (observable behavior).
- `docs/dev/cookbook.md` - new section (mention linkify, drawer),
  Interactions ledger rows (frontend-organization for the new
  ui module; grocery-list.md if the bridge's doc claims change),
  Gotchas for the mobile-only gating and the non-passive touch
  action.
- `docs/qa/use-cases/cookbook-ingredients-drawer.md` - new use
  case, executed with a results row; baseline rows for the
  existing use cases the change touches
  (`cookbook-cooking-mode.md`, `cookbook-scaling.md`).
- Tests before code (per repo rule); teardown N/A (no servers run).

## ESTIMATE

Roughly one focused session: M1 ~1-2h, M2 ~2-3h, M3 ~1-2h, M4
~1-2h. The linkify matcher is the only genuinely fiddly code.

## KNOWN EDGE CASES (found in refinement R1)

- **Ingredient mentioned 0 times in steps** - no spans, drawer row
  still lists; nothing highlights. Harmless.
- **Same ingredient in multiple steps** - the drawer highlight is
  single and lives on the drawer row; the render carries no
  selected tint (dropped with the mobile-only ruling). The aid
  answers "what is this", not "how many times".
- **Sectioned recipes yield duplicate row names** - the render
  dedupes per section, so `ingredientRowsForRecipe` can return
  "black pepper" twice; the drawer dedupes by lowercased name
  (first row wins) so the flat list never shows twins and the
  single highlight maps to one row.
- **Mentions with no row never linkify** - when declarations
  exist, only declaration buckets contribute rows
  (`cooklang-render.ts:581-586`); a step-text cross-reference
  whose name has no row gets no span. The drawer could not
  highlight it, so a dead tap is avoided by construction.
- **Scale combobox** - drawer rows read `scaledDetail` so amounts
  move with the scale; mention names are scale-invariant
  (`cooklang-scale.ts:7-10`).
- **Drawer + checkbox tap collisions** - impossible: the drawer
  overlays with a full-inset backdrop; nothing beneath is
  tappable while open.
- **Desktop is untouched** - no button, no spans, no drawer; a
  rotation across the 720px breakpoint re-derives `detailHtml`
  through the reactive MQL, so spans appear/disappear live and a
  drawer left open while resizing simply stays until closed (its
  opener is gone on desktop, the close paths still work).
- **Emphasis-straddle names never match** - `*smoked* paprika`
  for ingredient "smoked paprika" produces no span under the
  pinned pipeline (emphasis tags break contiguity). Pinned as a
  known limitation by test, not fixed in v1.
- **Zero-ingredient recipes** - the button shows (route-gated
  only); the drawer opens on an explanatory empty row.

## OPEN QUESTIONS

None. All three were answered in Jeff's fold review (2026-12-22):
static display-only rows, mobile-only feature, right-edge slide at
the log drawer's position. The build go comes after his re-review
of this revision.
