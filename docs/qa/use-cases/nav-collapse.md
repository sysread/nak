# Drawer nav collapse (the [ \/ ] toggle)

## Covers

The sidebar drawer nav's partial collapse
([dev: chat](../../dev/chat.md),
plan: [the nav-collapse plan](../../dev/plans/nav-collapse-plan.md)):
the full-width thin toggle under the tab strip, the collapsed head
(first three display-order tabs plus the active tab when it sits
outside that head), the per-device persistence
(`localStorage` key `nak:nav-collapse:v1`, expanded default), the
caret flip, the hover stand-out across all four theme arms, and the
mobile search-focus hand-off.

## Preconditions

- Local stack up (`mise run dev-start`); dev login
  (`dev@nak.local` / `devpass123`) signed in.
- Browser viewport 1280x800 for the desktop steps; 390x844 for the
  mobile steps.
- First visit state: clear the key before the run -
  `localStorage.removeItem('nak:nav-collapse:v1')` in the console,
  then reload. (The dev profile's prior sessions may have collapsed
  state stored.)

## Steps

1. With the key cleared, reload the app. Look at the drawer's
   section list.
2. Hover the thin button under the section tabs (the one carrying a
   small wide chevron). Move the pointer off it.
3. Click the button.
4. Click a hidden section's tab after expanding (click the toggle,
   then click Wiki), then click the toggle to collapse again.
5. Deep-link to a hidden tab: open
   `http://localhost:5173/?drawer=wiki` in a fresh tab while the
   nav is collapsed.
6. Reload the page (still collapsed from step 5's session state).
7. Click the toggle to expand, verify the full list, then collapse
   again and reload.
8. Resize to 390px width (or use the browser's device toolbar),
   open the drawer (hamburger), and repeat steps 3 and 6 there.
9. Still at 390px with the drawer open, click into the conversation
   search box.
10. Switch the theme to each of the four arms (Settings > appearance:
    soft/terminal x light/dark) and look at the toggle in each.

## Expected

1. Nav fully expanded (all eleven sections), toggle at the bottom of
   the list with the chevron pointing DOWN.
2. At rest the toggle reads as quiet furniture: one shade off the
   sidebar fill with a faint hairline. On hover it fills to the card
   surface and the text/chevron brighten - clearly standing out.
   (Soft and terminal arms differ by design: terminal is a flat fill
   with a muted outline and square corners.)
3. The list collapses to Chats / Groceries / Recipes plus the
   toggle; the chevron flips UP. The search box and conversation
   list below do not move or change.
4. Expanding shows all sections; after picking Wiki and collapsing,
   the collapsed head shows FOUR tabs - Chats, Groceries, Recipes,
   Wiki (highlighted as active) - and the toggle.
5. The collapsed head shows Chats / Groceries / Recipes / Wiki
   (active) - the deep-linked tab is visible, not buried.
6. Still collapsed: the state survived the reload (per device).
7. Expanding and reloading keeps the state consistent with the last
   click in each direction.
8. Mobile: identical collapse/expand behavior in the slide-over
   drawer; the toggle is full-width under the tabs.
9. Focusing the search input hides the section tabs AND the toggle
   together (no orphan toggle under the keyboard); blurring restores
   both.
10. The toggle is legible and its hover stand-out works in all four
    arms: soft dark, soft light, terminal dark, terminal light.

## Cleanup

None - the persisted key is the feature's own state. To reset for
another run: `localStorage.removeItem('nak:nav-collapse:v1')` and
reload.

## Results log

| Date | Environment | Commit | Result | Notes |
| --- | --- | --- | --- | --- |
| 2026-12-28 | local (worktree Vite :5173 + local Supabase) | f5241d78 | 10/10 PASS | Verified live via Playwright: expanded default w/ down-caret; hover fills to --surface + full ink (computed style read at rest + settled); collapse -> Chats/Groceries/Recipes, 8 rows hidden, caret up, strip below unmoved; dynamic head shows Wiki (active) as 4th tab after pick-then-collapse; deep link ?drawer=wiki renders Wiki in the collapsed head; state persists across two reloads (stored=1); expand returns 11; mobile 390px drawer identical (toggle 296px full-width) and persists; search-focus hides nav AND toggle together, blur restores both; four theme arms verified by computed style (soft light/dark: mixed fill + 65% hairline + 4px radius; terminal light/dark: --bg fill + --muted outline + 0 radius) and screenshots in scratch/qa artifacts. Theme flips done through the settings UI - the profile's synced theme overwrites the localStorage cache at boot, so cache-stripping does not switch arms. |
