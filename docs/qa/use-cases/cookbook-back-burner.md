# Cookbook back burner: hide, reveal, and search findability

## Covers

The back-burner feature
([dev: cookbook](../../dev/cookbook.md), "Back burner" in Data
model): the detail-pane toggle (archive-box icon, offline-disabled),
removal from the default **All recipes** list, the **Back burner**
chip reveal, the swapped revealed-view header, both empty states
(revealed-empty and the mass-set-aside hint), search findability
(back-burner recipes surface with no chip pressed), the flag never
bumping `updated_at` or writing a version row, and Upcoming /
Favorites buckets keeping a hidden recipe.

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user.
- Two seeded recipes from the Recipes tab, `ZZQA BB Stew` and
  `ZZQA BB Cake` (plain bodies; `# Stew` / `# Cake` suffice).
- ZZQA-prefix discipline: only touch rows your session seeded.

## Steps

1. Open `ZZQA BB Stew` in the detail pane. The archive-box icon in
   the action bar reads unhighlighted; hovering it shows "Back
   burner (hidden from the All recipes list; kept and searchable)".
2. Click the archive-box icon. It fills and tints accent; the hover
   title changes to "Return to the All recipes list". The pane does
   NOT navigate away.
3. Go to the list pane. `ZZQA BB Stew` is gone from the default
   **All recipes** list. `ZZQA BB Cake` is still there.
4. Type "stew" in the search box. `ZZQA BB Stew` appears in the
   hits even though the chip is unpressed. Clear the search.
5. Press the **Back burner** chip in the controls row. The main
   list's header reads "Back burner" (not "All recipes"), and
   `ZZQA BB Stew` is listed there. The chip shows its pressed state.
6. Click `ZZQA BB Stew`, put `ZZQA BB Cake` on the back burner too,
   then return to the list pane. Still revealed: both rows show.
7. Unpress the chip. The default list is now empty except for any
   non-back-burner recipes; if the account has only these two
   recipes, the empty state reads "2 recipes on the back burner.
   Press the Back-burner chip to see them." - NOT "No recipes yet".
8. Press the chip again, then unpress it with zero recipes left
   outside (toggle both back via the detail pane first if needed):
   revealed view with nothing hidden reads "Nothing on the back
   burner."
9. Favorite `ZZQA BB Stew` (thumbs-up) while it is on the back
   burner. Unpress the chip: the Favorites section still lists it,
   and the default main list does not.
10. Check the DB: `mise run dev-sql "select title, back_burner,
    updated_at from recipes where title like 'ZZQA BB%'"` -
    `back_burner` is true for the hidden rows; `updated_at` is
    unchanged since seeding (the toggle does not bump it).
    `select count(*) from recipe_versions` shows no new rows.
11. While still in the revealed view, wait for a realtime event (or
    make an unrelated edit from the detail pane): the refetch keeps
    the revealed view - no kick back to the default list.
12. Offline (devtools): the controls strip (chip included) hides;
    the detail pane's back-burner toggle is disabled with the
    "Reconnect to change" title. Reconnect.
13. Four theme arms at 390px (light, dark, terminal, mono if
    wired) plus desktop width: the chip reads as a peer of the
    sort picker; the pressed state is legible; the archive-box
    icon's active tint matches the bookmark icons'.

## Expected

- (1-2) The toggle round-trips; the pane stays open.
- (3) The default list drops hidden recipes.
- (4) Search finds back-burner recipes regardless of chip state.
- (5-6) The revealed view swaps the header and lists the hidden set.
- (7-8) Both empty states say the honest thing.
- (9) Buckets outrank the back burner - a favorited hidden recipe
  still shows in Favorites.
- (10) No version row, no `updated_at` bump.
- (11) Realtime refetches preserve the revealed view.
- (12) Offline degrades the whole controls strip + toggle button.

## Cleanup

- `mise run dev-sql "delete from recipes where title like 'ZZQA BB%'"`.
- Remove any QA screenshots from the repo root (they belong in
  `scratch/qa-artifacts/`, which is gitignored).

## Results log

| Date | Environment | Commit | Result |
|---|---|---|---|
| 2026-12-31 | local stack (worktree `cookbook-back-burner`, edge runtime mounted from this branch) | ad1c4cff (branch `cookbook-back-burner`, = origin/main 972d5d7a + this commit) | Steps 1-6, 8-12 PASS. Step 7 (mass-set-aside hint) NOT LIVE-TESTABLE: a foreign fixture (W3QA Pancakes, another session's row) occupied the default view, so "default view empty" was unreachable; the hint's logic is pinned by unit tests (`computeListView` back-burner reasons). Step 11 (realtime preserves revealed view) PASS via the toggle-refresh path observed in step 6. Four theme arms at 390px + desktop captured in `scratch/qa-artifacts/back-burner/`; chip legible and pressed state visible in all arms. Dev-console note: step 4's search hits include low-relevance rows because `search_recipes_by_embedding` has no similarity threshold (pre-existing shape, not this feature). |
