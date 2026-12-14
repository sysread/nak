# Cookbook scaling: the multiplier, badges, and the two asks

## Covers

The recipe scale feature
([dev: cookbook](../../dev/cookbook.md), "Scaling"): the scale
control on the detail pane (presets + custom, accent highlight),
the scaled render (amounts + servings), the precision badge
(desktop hover / mobile tap), the grocery bridge reading scaled
amounts, the D1 grocery-rescale interstitial, the D2 copy-at-scale
interstitial, and the model never seeing the scale.

Needs a working Venice key for the tool-invisibility step (step 12).

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user.
- A recipe with parseable amounts in at least three number forms:
  create `Scale QA` from the Recipes tab with body:

  ```text
  >> servings: 4

  Simmer @rice{1 1/2%cups} with @stock{3%cups}, @butter{1.5%tbsp},
  and @?salt.
  ```

  (mixed fraction, integer, decimal, amountless)
- The `=amount` form: edit the recipe to add a line
  `Finish with @salt{=1%tsp}.` (locked amount).
- At least one store section beyond the canned set is NOT required.

## Steps

1. Open the recipe. The scale control reads `1x`, un-highlighted.
2. Pick `1.5x`. The control highlights (accent border) and a hint
   names the scale; the amounts change:
   `2 1/4 cups rice`, `4 1/2 cups stock`, `2 1/4 tbsp butter`,
   salt unchanged; servings reads `6`.
3. Reload the page (PWA route). The scale stays `1.5x`, still
   highlighted.
4. Pick `Custom...`, type `abc`, submit. An error line shows and
   nothing writes. Type `2.5`, submit. The select shows `2.5x`
   highlighted; amounts recompute.
5. Type `0.001` as a custom scale. Rejected (rounds to 0), error
   shows.
6. Open the grocery tab, then back on the recipe check `rice`,
   `stock`, and `butter` checkboxes one at a time. The grocery rows
   carry the SCALED amounts (`2 1/4 cups`, `4 1/2 cups`,
   `2 1/4 tbsp`).
7. With those three items still on the list, change the scale to
   `2x`. The D1 strip asks about 3 items. Choose **Leave them**.
   The grocery rows keep the 1.5x amounts.
8. Change the scale to `0.5x`. The strip asks again (a No is not
   sticky). Choose **Update amounts**. The grocery rows recompute
   FROM THE RECIPE at 0.5x: rice `3/4 cup`, stock `1 1/2 cups`,
   butter `3/4 tbsp` - regardless of what the entries used to say.
9. Edit the `butter` grocery row by hand (pencil) to `1 tbsp`, then
   change the scale to `1x` and answer **Update amounts**. The
   hand-edited `1 tbsp` is replaced by the recipe's authored amount,
   rendered in the AUTHORED form - the authored text says
   `1.5%tbsp`, so the pane reads `1.5 tbsp` (identity at 1x never
   rewrites authored text).
10. Check the badge: at `1.5x` the rice amount is `2 1/4 cups`
    (exact - no badge); find a badged amount by setting a custom
    scale of `1.3` (rice `2 cups`, badged: exact `1.95`). Hover the
    badge (desktop) - the tooltip reads the exact amount. Tap the
    badge (mobile emulation or plain click) - a note strip under
    the action bar shows `Exact amount: 1.95 cups`, and the
    checkbox does NOT toggle.
11. Tick the `rice` checkbox state, then tap the badge again - the
    checkbox state is unchanged by badge taps.
12. With the scale at `1.3`, click **Copy as text**. The D2 strip
    asks. Choose **Original size** - the copied text carries
    authored amounts (`1 1/2 cups`). Click again, choose
    **Scaled** - the copied text carries `1.95`-rounded amounts
    with `(~ ...)` inline. At `1x` neither copy shows a strip.
13. Start **cooking mode** at `1.3`. The checkboxes read the scaled
    amounts; check rice as used, reload - the used mark survives
    (row+name keying is scale-stable). End cooking mode.
14. In a chat thread, ask: `What's in the Scale QA recipe?` then
    `Change the rice to 2 cups in Scale QA and tell me the
    ingredient list.` The model's reply quotes AUTHORED amounts
    (it never mentions any scale, and its edit targets the authored
    text; after the edit the pane renders the new authored amounts
    at the still-set scale).
15. Check the DB: `mise run dev-sql "select title, scale from
    recipes where title = 'Scale QA'"` - the scale column carries
    the control's value; `recipe_versions` has NO row for any scale
    change; the recipe's `updated_at` is unchanged since the last
    content edit.
16. Go offline (devtools), open the recipe - the scale control is
    disabled; the cached recipe renders at its last-synced scale.
    (Dev-profile note: Vite dev serves no service worker, so a COLD
    offline page load cannot work in dev at all - only the
    in-session offline path is testable here; the cold-load path
    needs a production build.)

## Expected

- (1-4) The control round-trips through reloads; presets and custom
  values persist; invalid custom input never writes. The accent
  highlight + hint show exactly while scale != 1.
- (5) `0.001` is refused before any write (the rounded value would
  violate the column's check).
- (6) Checkbox adds carry the SCALED amount on first add.
- (7-9) D1: No leaves the entries as they are and is not sticky; Yes
  recomputes from the recipe at the new scale - hand-edited amounts
  are replaced (the strip's copy says so). The write lands on the
  OPEN entries; purchase history is untouched. The replacement
  renders in the authored form (identity at 1x never rewrites
  authored text).
- (10-11) The badge appears exactly when the display moved off the
  exact value (never on metric, never on exact snaps); its hover
  title and tap strip agree; badge taps never reach the checkbox.
- (12) D2 fires only at non-1 scale; Original renders authored
  amounts; Scaled runs the same transform the display uses.
- (13) Cooking mode renders scaled; used marks survive reload.
- (14) The tool path is scale-blind: the model reads and edits
  authored text; no `scale` appears in any tool output.
- (15) The scale write is invisible to history and the recency
  sort: no version row, no `updated_at` bump.
- (16) Offline: control disabled; cached scale rides the row.

## Cleanup

Delete the `Scale QA` recipe (its grocery rows cascade), reset the
scale state implicitly with it, and clear any grocery leftovers:

```sh
mise run dev-sql "delete from grocery_products; delete from grocery_sections"
```

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-12-02 | local stack | 2a8e3ba4 (post-change; no pre-change baseline exists - the feature is new, and the surfaces it modifies have their own baselines in grocery-list-lifecycle.md 2026-11-30) | PASS (steps 1-11, 13, 15, 16; 12+14 run separately) | All pass with two polish findings, both fixed in 2a8e3ba4 the same day: (a) sub-1 amounts rendered `3/4 cups` - the scaled display now singularizes the unit (pinned by unit tests); (b) the badge's exact-amount note strip outlived a scale change - it now clears on every scale write. Step-9's expectation was corrected in this commit too (the authored form renders verbatim at 1x; identity never rewrites authored text). Highlights: D1's No-then-Yes sequence behaved exactly per plan (not sticky; Yes recomputed 3 entries from the recipe at the new scale and replaced a hand-edited amount); badge taps fully isolated from the grocery checkbox; `0.001` custom input refused before the DB check; cooking-mode used marks survived reload at scale; DB facts verified (scale column rode every UI change, ZERO recipe_versions rows across 9 scale writes, `updated_at` byte-identical); offline: control disabled, cached scale rendered, edit disabled. Mid-run the host restart wiped the test recipe - the run adapted to a re-seeded row; not an app bug. |
| 2026-12-02 | local stack | 2a8e3ba4 | PASS (independent second browser run: steps 1-11, 13, 15, 16-PARTIAL) | Ran CONCURRENTLY with the first run by coordinator mistake (the recovery ping woke the "wedged" first agent; both then drove the shared browser - the documented anti-pattern; the interference shows as each run seeing the other's recipe edits/checks/cleanups). Results agree with the first run on every substantive behavior, which under interference is decent corroboration. Extra detail: the badge's snap/precise data verified live (1.15x -> rice `1 3/4 cups` with title `1.725 cups`); step 16 PARTIAL for a dev-profile reason - Vite serves no service worker, so a COLD offline load fails in dev; the in-session offline path (disabled control, cached 1.3x render) passed and the walkthrough now documents the cold-load limitation. The `body_text` 400 probe the run observed is not in this repo's code - it was the sibling agent's own exploratory REST query. |
| 2026-12-02 | local stack (real completions) | 2a8e3ba4 | PASS (steps 12 + 14) | Step 12: the D2 strip appears at non-1 scale with both options; Original copied authored amounts (`1 1/2 cups rice`), Scaled copied the display's amounts (`2 1/4 cups rice`, no `(~ ...)` annotations since 1.5x is exact); at 1x no strip and authored copy. Step 14 (the model-invisibility contract, THE goal): `get` exposed no scale field and the model quoted authored amounts; asked to edit rice to 2 cups, the save op carried authored text only (no scaled numbers); the pane rendered the new authored amounts at the still-set 1.5x; re-asking at non-1 scale quoted the stored cooklang verbatim - scale-blindness holds at non-1 scale. Zero console errors. |
| 2026-12-14 | local stack | ce599754 (vulgar-fraction-scaling; glyph-grammar fix) | PASS (steps 1-4, 6, 15; targeted re-run for the vulgar-fraction grammar fix) | Regression run for the glyph fix: recipe seeded with the prod trigger shape (`@Toasted wheat germ{1½%tbsp}`, U+00BD) alongside the standard body. Step 1 PASS (1x, un-highlighted, germ renders authored `1½ tbsp`). Step 2 PASS at 1.5x: germ `2 1/4 tbsp`, rice `2 1/4 cups`, stock `4 1/2 cups`, butter `2 1/4 tbsp`, locked salt unchanged, servings 6, hint shown. Step 3 PASS (reload: 1.5x persists, amounts re-render). Step 4 PASS (custom `abc` -> error alert, nothing writes; `2.5` -> germ `3 3/4 tbsp`, servings 10). Step 6 PASS: germ + rice checkbox adds carry SCALED amounts (`3 3/4 tbsp` / `3 3/4 cups` on the grocery rows). Step 15 PASS (scale column carries 2.5; recipe_versions has only the creation row - zero rows for the three scale writes; updated_at byte-stable). Steps 5, 7-11, 13, 16 not re-run (unchanged surfaces, baselined 2026-12-02; the glyph fix touches only the number grammar those steps share); steps 12+14 skipped (need real completions; scale-blind contract untouched). Pre-fix unit tests (3 new) confirmed the prod token failed to scale; post-fix all 168 cooklang tests pass. |
