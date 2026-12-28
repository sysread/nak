# Drawer cooking checkboxes plan (the legend goes interactive while cooking)

Status: pre-approved feature dispatch (Jeff: "Can we add that as a feature
change?"), plan-first per AGENTS.md. Worktree `drawer-cooking-checks`;
commit-only, no push - the coordinator lands.

## SYNOPSIS

The recipe-ingredients drawer (08a697af) is a static "map legend". This
feature amends that ruling for ONE context: while a cooking session is
active for the open recipe, each drawer row grows a checkbox that marks
the ingredient USED - the same used-state the recipe render's checkbox
drives. Two controls, one truth; checking in either place updates both
live. In normal mode the drawer stays exactly as shipped: display-only,
no checkboxes, nothing tappable.

## VERIFIED SEMANTICS (research, path:line)

### Cooking-mode checkbox in the render

- Mode detection: `cookingActive` is a `$derived` over
  `isSessionKeyActive(cookingSessionKey(activeId), cookingStartedAt, tick)`
  (src/screens/Cookbook.svelte:1690-1696). The session lives in
  `profiles.settings.activeSessions` under key `cooking:<id>` so it
  survives a reload mid-cook; expiry is same-local-midnight or 6h
  (src/lib/ui/active-sessions.ts:30,52-68).
- Tap routing: `onRenderChange` (Cookbook.svelte:1556-1563) checks
  `cookingActive` FIRST and routes to `onCookingIngredientToggle`
  (Cookbook.svelte:1817-1824), returning before any grocery code runs.
  The grocery bridge is fully bypassed while cooking: no product
  create/revive/remove, no `emitGroceryChange`, no classifier
  (comment block Cookbook.svelte:1657-1669 and 1778-1786: "No grocery
  writes, no grocery events").
- The used-state source of truth: `usedRows`, a `$state
  ReadonlySet<string>` in Cookbook.svelte (1674) whose members are
  `usedIngredientKey(row, normalizedName)` = `"<row>:<name>"` where
  `row` is the checkbox's `data-row` ordinal in the render
  (src/lib/ui/active-sessions.ts:138-140; ordinal contract at
  supabase/functions/_shared/cooklang-render.ts:724-735). Keyed by row
  (not name) so the same ingredient in two sections marks used
  independently (Cookbook.svelte:1427-1431).
- Write path: `usedMarkSync.tap(key, id)` (created at
  Cookbook.svelte:1787-1815 from src/lib/ui/cookbook-screen.ts:622-644)
  = optimistic local flip + queued read-modify-write through
  `updateActiveSessions` + `apply` on settle, latest-tap-wins via an
  issued counter. `withUsedIngredient` toggles the key inside the
  recipe's session entry (active-sessions.ts:151-165).
- Render mirror (render -> user): because the render is `{@html}`, a
  sync effect walks `input.cook-buy` after every render/data change
  (Cookbook.svelte:1434-1471); in cooking mode it sets
  `input.checked = used.has(key)` and toggles `li.cook-used`.
- Used treatment: `li.cook-used .cook-name` gets line-through + muted
  (Cookbook.svelte:3595-3602). Checkbox chrome untouched.
- Normal mode: the same checkbox is the grocery-filing bridge
  (create/revive product, uncheck = un-plan; pendingNames mid-save
  guard, Cookbook.svelte:1564-1655). This must NOT fire from the
  drawer's checkbox in cooking mode - and in normal mode the drawer
  has no checkbox at all, so the bridge question never arises there.

### The drawer as shipped

- Rune singleton: `cookingDrawer` (src/lib/cooking-drawer.svelte.ts) -
  `open(name?)`, `close()` wipes the selection, `toggle()`.
- Rows: `ingredientDrawerRows(recipe, selectedName)`
  (src/lib/ui/cooking-drawer.ts:48-64) projects
  `dedupeIngredientRowsByName(recipe)` - one row per lowercased name,
  first render row wins (cooklang-render.ts:737-757) - into
  display descriptors with the scaled amounts.
- Component: src/components/IngredientsDrawer.svelte - static rows,
  no handlers on rows, highlight via `class:selected`
  (bold + 1px accent border, styles at :218-228). Mobile-only
  (mounted by Cookbook.svelte:2886; button in Chat.svelte).
- Close-wipes-selection: every close path routes through
  `cookingDrawer.close()` (backdrop, button, Escape at
  IngredientsDrawer.svelte:42-49,61-62,78; Cookbook's lifecycle effect
  Cookbook.svelte:1286-1290).

## DECISIONS (resolved scope)

1. **One source of truth.** `usedRows` in Cookbook.svelte remains the
   ONLY browser-side used-state. The drawer holds no parallel state:
   its checkbox is a controlled mirror (checked from the same set; its
   change handler routes through the same `usedMarkSync.tap` path the
   render's checkbox uses). The two-sources bug class from the
   recipe-checkbox-consistency work (pendingNames guard vs a parallel
   controller set) is the cautionary tale - no second writable copy of
   anything.
2. **Aggregate semantics for deduped rows.** The render keys used-marks
   per ROW (`row:name`); the drawer dedupes per NAME. A drawer row's
   checkbox reads: checked iff EVERY render row sharing its normalized
   name is used. Checking the drawer row marks ALL matching render
   rows used; unchecking unmarks all. Rationale: the drawer row IS the
   ingredient as a whole ("butter, used up"); a half-used twin is a
   mixed state the single checkbox cannot express, and "all used" is
   the conservative reading. Documented in docs/dev/cookbook.md.
3. **Fan-out reuses `tap` per key needing change.** For each matching
   render-row key whose current state differs from the target, call
   `usedMarkSync.tap(key, id)`. Tap is a toggle, so keys already in the
   target state are skipped (tapping them would flip them back). The
   queued writes serialize through the settings queue (each
   read-modify-write sees the prior one), and the last tap's
   latest-tap-wins apply lands the full map. Duplicate-name fan-out is
   rare (sectioned recipes), so N queued writes is acceptable; no new
   write API. Optimistic flips still land at tap time, so both
   surfaces move instantly.
4. **Gating by prop, not CSS.** `IngredientsDrawer` gains a `cooking`
   boolean prop (Cookbook passes `cookingActive`). Normal mode renders
   byte-identical DOM to today - no checkbox element at all, not a
   hidden one. The row type's `used` field is `boolean | null`; null
   means "not cooking mode" and suppresses the checkbox.
5. **Used treatment mirrors the render idiom:** line-through + muted on
   the row name when used (same visual contract as
   `.cookbook-render.cooking li.cook-used .cook-name`), checkbox chrome
   untouched.
6. **Touch-target separation.** Drawer rows have no click handlers
   today and gain none; the checkbox sits in its own `<label>` target.
   The highlight arrives only via the pre-open long-press (unreachable
   while the drawer is open - the backdrop covers the render). The
   test asserts a checkbox change leaves `cookingDrawer.state
   .selectedName` untouched, and the close-wipes behavior is unchanged.
7. **Counter stays render-scoped.** The "N of M used" progress counts
   render rows (Cookbook.svelte:1678-1680); a drawer check on a name
   with two render rows advances it by 2. Correct by the same truth.
8. **Normal mode is frozen.** No new props behavior when `cooking` is
   false; the existing 41 drawer tests' shape (rows without `used`
   handled below) is the regression fence. `ingredientDrawerRows`
   gains an OPTIONAL third param, so existing call sites and tests
   compile unchanged; `used` defaults to null.

## STATE DESIGN (the mirror mechanics)

```text
render checkbox tap ──> onRenderChange ──> onCookingIngredientToggle
                                              │ (existing, unchanged)
                                              v
                                     usedMarkSync.tap(key, id)
                                              │
        +-------------------------------------+
        v
     usedRows ($state, THE truth) ──> render sync effect ──> input.checked / li.cook-used
        │
        └──> drawerRows $derived ──> ingredientDrawerRows(..., usedRows)
                                        │ row.used = every matching key used
                                        v
                              drawer checkbox (controlled mirror)

drawer checkbox tap ──> onDrawerUsedToggle(name, checked)  [new, Cookbook]
                        │ for each render row with the name, state != target:
                        v
                     usedMarkSync.tap(key, id)   (same production path)
```

Both directions converge on `usedRows`; neither surface writes anywhere
else. Persistence shape unchanged: `activeSessions["cooking:<id>"].used`
array of `row:name` keys.

## MILESTONES

- M1 Plan commit (this file).
- M2 Pure layer + tests first: `src/lib/ui/cooking-drawer.ts` grows
  `used: boolean | null` on the row, the optional `usedRows` param on
  `ingredientDrawerRows`, and `setDrawerRowUsed(recipe, usedRows, name,
  checked)` returning the next key set (plus the matching-keys helper).
  tests/cooking-drawer.test.ts extensions.
- M3 Component + screen wiring: IngredientsDrawer checkbox column +
  strikethrough style gated on `cooking`; Cookbook passes `cooking`,
  threads `usedRows` into the derived rows, adds
  `onDrawerUsedToggle`. Tests for the component (jsdom, registered in
  vite.config.ts environmentMatchGlobs) covering gating + tap
  separation.
- M4 Docs + QA use-case rows; gate; QA live on the shared local stack
  (own Vite on :5174, ZZQA-DCHK fixture); rebase onto origin/main;
  final commit. NO PUSH.

## TESTS STRATEGY

- Pure (node, existing file): `used` null default; used=true/false for
  single-name recipes; sectioned twin rows (one used -> false, both ->
  true); case-insensitive matching; `setDrawerRowUsed` add-all /
  remove-all / partial (only keys needing change flip; keys already in
  target preserved; unrelated keys preserved; unknown name -> unchanged).
- Component (jsdom, new file registered in environmentMatchGlobs):
  normal mode renders zero checkboxes (DOM identical shape); cooking
  mode renders one per row with checked mirroring `used`; a change
  event fires the toggle callback with (name, checked) and does NOT
  mutate `cookingDrawer.state.selectedName` (tap separation); used row
  carries the used class.
- No grocery-filing test at the unit layer: the guarantee is
  structural (drawer change handlers never call bridge code; the
  handler calls only the used-tap path). The live QA step verifies it
  end-to-end against the DB (no grocery_products rows created while
  cooking).

## QA PLAN (live)

Own Vite from the worktree on :5174 against the shared local Supabase
stack (stack already up; 5173 serves a Dec-24 ghost of the main
checkout - left alone). Fixture recipe titled ZZQA-DCHK (prefix
pending registration with the intake coordinator - noted in the
report). Steps: cooking ON -> check from the drawer -> render checkbox
follows (and DB used[] gains the key); check from the render -> drawer
follows; uncheck both directions; "N of M used" moves; drawer check
creates NO grocery_products row (dev-sql check); cooking OFF -> drawer
shows zero checkboxes; four theme arms at 390px. Results rows appended
to docs/qa/use-cases/cookbook-ingredients-drawer.md (and
cookbook-cooking-mode.md if touched).

## COMPLETION SWEEP SURFACES

1. docs/user/cookbook.md - drawer grows checkboxes while cooking.
2. docs/dev/cookbook.md - the drawer's cooking-mode state + the
   aggregate rule; components.md - the new props; Interactions
   ledgers (cookbook <-> grocery-list unchanged but re-checked).
3. docs/qa/use-cases/cookbook-ingredients-drawer.md - executed rows.
4. Test coverage listed above (written with/before the code).
5. Teardown: kill my Vite on :5174; the shared stack stays up
   (coordinator-owned).

## KNOWN EDGE CASES

- Session expiry between drawer-open and tap: `tap`'s enqueue is a
  no-op toggle when the session entry vanished (active-sessions
  withUsedIngredient returns map unchanged); the settle apply
  re-derives state and the checkbox rolls back - same behavior as the
  render path today.
- Recipe switch mid-drawer: Cookbook's lifecycle effect closes the
  drawer and wipes selection (1286-1290); usedRows re-derives from the
  new recipe's session. No new code needed.
- Scaling: scaleRecipe re-parses; render-row ordinals come from
  ingredientRowsForRecipe on the SAME scaled recipe the drawer rows
  project from, so keys and rows stay aligned.
