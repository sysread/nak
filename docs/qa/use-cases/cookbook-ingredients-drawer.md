# Cookbook ingredients drawer: the mobile cooking aid

## Covers

The cooking-aid drawer feature
([dev: cookbook](../../dev/cookbook.md), "Ingredients drawer"):
the mention linkify in the shared renderer (dashed-underline spans
in step prose), the 500ms long-press that opens the drawer with the
ingredient's row highlighted, the recipes top-bar button that opens
it unhighlighted, the static map-legend rows (scaled amounts,
deduped by name), the close-wipes-selection lifecycle, and the
mobile-only gating (desktop unchanged).

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user.
- A recipe with declared ingredients that are also named in the
  steps. Create `Drawer QA` from the Recipes tab with body:

  ```text
  >> servings: 4

  @ground beef{1%lb} or turkey
  @crushed tomatoes{28%oz}
  @salt{1%tsp}
  @?black pepper{1%tsp} freshly ground
  @lasagna noodles{12%oz}

  Brown the ground beef in a wide pan, breaking it up as it
  cooks.

  Stir the crushed tomatoes into the beef and simmer 20 minutes.

  Season the sauce with salt and black pepper, then taste.

  Layer the noodles with the sauce and the ricotta in the dish.
  ```

  ("ricotta" is named in a step but never declared - it pins the
  no-row-no-span rule.)
- A browser at **390px width** (mobile emulation; the feature is
  gated at the 720px breakpoint).

## Steps

1. Open the recipe at DESKTOP width (>720px). Look at the top bar
   and the step text.
2. Switch to 390px width (emulation). Reload to force the
   re-derive.
3. Tap the clipboard-list button in the recipes top bar (left of
   the logs button).
4. Read the drawer's rows.
5. Close the drawer with the X, then reopen with the button.
6. Close with the dimmed background, then reopen with the button.
7. Press and hold the word "salt" in step 3 for about half a
   second, without moving the finger.
8. Read the drawer, then close it with the X and reopen with the
   button.
9. Press and hold "black pepper" in step 3.
10. With the drawer open, set the Recipe scale to `2x`.
11. Set the scale back to `1x`, close the drawer, then tap a step's
    text normally (a quick tap, not a hold).
12. Start a scroll gesture with the finger ON the word "salt"
    (touch-drag downward).
13. Long-press "salt" again, then - drawer open - click a recipe in
    the sidebar (recipe switch), then reopen the drawer.
14. On the recipe detail, open the drawer, then click the Edit
    (pencil) action.
15. Open the drawer, then press Escape.
16. Check one ingredient checkbox (drawer closed).
17. Toggle all four style/theme arms (soft + terminal, light +
    dark) with the drawer open on a highlighted row.
18. Run the touched existing use cases as the post-change pass:
    `cookbook-scaling.md` steps 1-4 and `cookbook-cooking-mode.md`
    steps 1-5 (the checkbox bridge and cooking mode are the
    surfaces the drawer sits beside).

## Expected

1. **Desktop unchanged**: no clipboard-list button in the top bar,
   no dashed underlines under ingredient names in the steps, and
   long-pressing a name does nothing.
2. At 390px: the button appears; the ingredient names written in
   the steps that match a row ("ground beef" in step 1, "crushed
   tomatoes" in step 2, "salt" and "black pepper" in step 3) carry
   a dashed accent underline. "noodles" in step 4 has NO underline
   (the row is "lasagna noodles"; whole-word matching is against
   the full row name), and "ricotta" has NO underline (no declared
   row -> no span). The Ingredients block itself has no underlines.
3. The drawer slides in from the right (log drawer's position:
   fixed right, full height, 85% width at 390px) over a dim; rows
   render in the recipe's order: ground beef (1 lb, note "or
   turkey"), crushed tomatoes (28 oz), salt (1 tsp), black pepper
   (1 tsp, "(optional)" tag, note "freshly ground"), lasagna
   noodles (12 oz). NO row is highlighted. Nothing in the drawer
   is tappable (taps do nothing, no checkboxes).
4. Both closes land on the same state: drawer closed.
5. The press shows a tinted highlight while held; on release the
   drawer is open with the **salt** row highlighted - bold text, a
   solid accent border, rounded corners. No haptic is observable
   in emulation (skip; device-only).
6. The highlight MOVED to black pepper (one at a time).
7. The drawer's amounts update to the 2x scale (2 lb, 56 oz, 2
   tsp, 2 tsp, 24 oz).
8. The quick tap does NOT open the drawer - it highlights the
   clicked step (the existing behavior, unchanged).
9. The scroll scrolls the recipe; the drawer does NOT open.
10. Recipe switch closed the drawer (the drawer cannot survive
    into a different recipe's pane). Reopening shows the NEW
    recipe's rows (or an explanatory empty row) and no highlight.
11. The edit pane closed the drawer.
12. Escape closed it.
13. The checkbox still adds the ingredient to the grocery list -
    the drawer never mirrored or intercepted it (the checkboxes
    stay the authoritative surface).
14. All four arms read correctly: the highlight is bold + solid
    accent border with `var(--radius-md)` rounded corners in the
    soft arms; the terminal arm squares the corners (radius
    tokens zeroed) with the same 1px accent outline. Light/dark
    both keep the border legible (the accent pairing flips).
15. The post-change runs of the touched use cases pass - the
    drawer is additive and the bridge/cooking-mode behavior is
    unchanged.

## Cleanup

Delete the `Drawer QA` recipe. Close the drawer if open.

## Cooking-mode checkbox walkthrough (added 2026-12-28)

The drawer's rows grow used-checkboxes while a cooking session is
active (the "map legend" ruling amended: interactive in cooking mode
only). Steps below ride on the same preconditions as the main
walkthrough, with the cooking session started.

1. Normal mode, drawer open (button path): the drawer shows zero
    checkboxes and the footer still says "nothing tappable".
2. Start cooking ("Make this now"), reopen the drawer: every row
    carries an unchecked checkbox labelled "Mark <name> as used"; the
    footer explains the check-to-mark behavior.
3. Check a drawer row whose name appears TWICE in the render (a
    sectioned twin, e.g. butter): BOTH render rows check, both get
    the strikethrough, the drawer row reads checked with the
    strikethrough, and the "N of M used" counter advances by 2.
4. Check a render checkbox for a different name, then reopen the
    drawer: that drawer row reads checked (render -> drawer mirror).
5. Uncheck the twin's drawer row: BOTH render rows uncheck, the
    counter drops by 2.
6. Long-press a mention span to open the drawer highlighted, then
    tap a checkbox in the drawer: the highlight stays on its row, the
    drawer stays open, and the checkbox toggles (touch-target
    separation).
7. End cooking ("Done cooking"), reopen the drawer: zero checkboxes,
    no strikethrough - the legend is back to display-only.
8. DB check (dev-sql): during the whole cooking pass, the recipe's
    grocery_products count stays 0; the session's used[] array holds
    exactly the keys still checked.

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-12-22 | local stack (`mise run dev-start`), Playwright headless, 390x844 viewport | 4b1abdab (implementation; first run) | PASS (steps 1-17; step 18 PASS with adaptation) | Live browser run against the built branch. Highlights: desktop 1280px shows NO button and ZERO mention spans (gating verified by computed `display` + DOM query, not eyeball); rotating 1280->390 mid-detail re-derived the render live (4 spans appeared, button appeared, no reload); the long-press opened the drawer with the right row highlighted (synthetic TouchEvent hold - `pressing` tint observed via MutationObserver during the hold, drawer + selection after ~500ms, `touchend.defaultPrevented === true`, no step-highlight fall-through); quick tap did NOT open the drawer and DID highlight the step; a >10px touchmove cancelled the press (no drawer, no residual `.pressing`); every close path (X, backdrop, Escape, edit pane, browser-back Back-to-list) closed the drawer and a button-reopen showed NO highlight; scale 2x with the drawer open doubled all five amounts (highlight preserved through the re-derive). All four arms measured via computed style on the selected row: soft light/dark radius 6px, terminal light/dark radius 0px (squared), all four 700 weight + 1px accent border + transparent background - the accent color flipped per theme. The button opens the drawer at the log drawer's geometry (331.5px = min(85vw, 480px) at 390, full height, z-40 over z-35). Checkbox bridge coexistence: salt check -> grocery add -> uncheck, drawer state untouched. Post-change passes of the touched use cases: cookbook-scaling steps 1-3 equivalent (1x unhighlighted -> 1.5x highlighted `1 1/2 lb` -> reload persists) and cookbook-cooking-mode steps 1-4/8 equivalent (Make this now -> used mark -> reload persists -> Done cooking) on this recipe (adapted: its amounts are integer-form; the fraction/decimal forms are covered by the scaling use case's own 2026-12-02 rows, unaffected by this change). Zero console errors across the whole session. Device-only, not verifiable in emulation: the 15ms haptic tick and the OS-magnifier interaction with `user-select: none` (CSS verified present on the spans by computed style; the gesture works with synthetic events, which cannot reproduce the magnifier). Recipe deleted; stack stopped and verified down by port check. |
| 2026-12-28 | shared local stack, Playwright, 390x844 viewport, worktree Vite on :5174 | 6b799a77 (drawer cooking-checkboxes) | PASS (the checkbox walkthrough below the main one, first run) | The cooking-mode checkbox walkthrough above, live on the ZZQA-DCHK fixture. Walkthrough step 1: 0 checkboxes, static footer intact. Walkthrough step 2: 3 mirror boxes (deduped) vs the render's 4 rows, labels "Mark <name> as used", new footer copy. Walkthrough step 3: one drawer check on butter marked BOTH render twins (rows 0 + 2), strikethrough on all three surfaces, counter 2 of 4. Walkthrough step 4: render salt check -> drawer salt checked after reopen, 3 of 4. Walkthrough step 5: drawer uncheck on butter unmarked both twins, 1 of 4. Walkthrough step 6: long-press opened highlighted on butter; a checkbox tap (cilantro) left the highlight and the drawer open. Walkthrough step 7: Done cooking -> 0 checkboxes, no used rows. Walkthrough step 8: grocery_products count for the fixture = 0 across the whole run; used[] = ["1:salt","3:cilantro"] exactly matched the checked set at check time. Theme arms: used treatment (line-through + muted) measured in all 4 style arms x light/dark - resolves per arm (terminal arms carry their own muted values). Drawer checkbox state persisted across drawer close/reopen (mirror re-derives from the session). No console errors observed. Cleanup: Done cooking cleared the session entry (dev-sql verified gone); fixture recipe deleted; worktree Vite on :5174 stopped and verified down by port check; shared stack left running (coordinator-owned). |
