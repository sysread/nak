# Nav collapse plan (partially collapseable drawer nav)

Status: DESIGN + PLAN. No code written. Awaiting Jeff's review of
the interface mock (`scratch/nav-collapse-mock.html`) before any
build. One fresh-context reviewer round ran (2026-12-28); verdict
AUDIT FAIL on the first draft, all findings incorporated: the
`hidden`-vs-`display:flex` blocker, the DRAWER_VALUES
reconciliation, the mobile search-focus orphan-toggle, and the
notes below. The mock also caught the hidden-attribute bug
independently, live.

## SYNOPSIS

The sidebar drawer nav has grown to 11 tabs and eats most of the
sidebar's vertical space. Add a collapse toggle between the tab
list and the listing area: collapsed, the nav shows the first 3
tabs (Chats, Groceries, Recipes) plus a full-width thin toggle
button carrying a wide, shallow down-caret. Expanded, it shows all
tabs with the caret flipped up. The state persists per device via
localStorage. Everything below the nav (search, topics filter,
lists) is untouched.

## PURPOSE

The nav strip renders 11 tab rows for an admin account (10 without
the Feedback gate) before any content appears. On a
260px sidebar that is most of a screenful of chrome before the
thread list starts. Jeff's sketch: keep Chats / Groceries / Recipes
visible and fold the rest behind a toggle that "doesn't usually
stand out but has subtle shading or soft borders hinting it's a
separate widget", standing out clearly on hover. He named the
toggle "[ \/ ]" - half asc'ed, combining ass and ascii.

## VERIFIED PREMISES

1. **Nav anatomy.** The tablist is `div.sidebar-nav`
   (`role="tablist"`, `src/screens/Chat.svelte:7674`) inside
   `header.sidebar-header` (`Chat.svelte:7654`). Each tab is
   `div.row.thread-row > button.thread.grow` with `role="tab"`,
   `aria-selected`, and `class:active`. Tab CSS lives at
   `src/styles.css:2045-2053` (`.sidebar-nav` margin-bottom 0.5rem,
   tabs padded `0.4rem 0.6rem`, font-size 0.88rem). The header holds
   ONLY the nav (comment at `styles.css:2023-2029`); the per-tab
   search input and listing area live below in `.thread-list`
   (`Chat.svelte:7805`) and are untouched by this change.
2. **Tab order has TWO existing sources of truth, not one.** The
   DOM order (chats, groceries, recipes, wiki, library, skills,
   artifacts, memories, samskara, rules, then the admin-gated
   Feedback tab behind `{#if app.isAdmin}` at `Chat.svelte:7785`)
   is the DISPLAY order. Separately, `DRAWER_VALUES`
   (`src/lib/routing.svelte.ts:64-76`) lists the same 11 ids in URL
   enum order - which already differs from DOM order (memories 4th
   there vs 8th in the DOM; skills/library/artifacts shuffled) -
   and `tests/panel-shell.test.ts:27,67-93` guards the two against
   drift. (A 2026-12-22 memory claiming "no config array exists"
   was wrong; corrected.) The collapse head ("first 3") is a
   display-order concept, so it keys off the DOM-mirroring list and
   the panel-shell guard test gains a case pinning it.
3. **Sidebar width.** Desktop grid column
   `--col-sidebar: min(260px, 30vw)` (declared `styles.css:1518`,
   consumed at :1521); mobile
   (max-width 720px, `styles.css:1589`) turns the same `<aside
   class="sidebar">` into a fixed slide-over drawer of
   `min(85vw, 320px)` (`styles.css:1608-1620`). One element, two
   surfaces - the same nav renders on mobile. Mobile-only, the
   `search-focused` rule (`styles.css:1646-1648`, driven by
   `src/lib/ui/sidebar-search-focus.ts`) hides the whole
   `.sidebar-nav` while the search input holds focus, to reclaim
   vertical space above the on-screen keyboard.
4. **drawerTab is URL-backed.** `drawerTab` derives from
   `route.drawer` with a `'chats'` default
   (`Chat.svelte:636-638`), so a deep link like
   `?drawer=wiki&wiki_article_id=...` lands the user on a hidden
   tab while the nav is collapsed. This is the one state the
   fixed-first-3 sketch did not account for.
5. **Persistence precedent.** `src/lib/theme.ts:158-194`: a plain
   `localStorage` string cache (`nak:theme:v1`) written inside
   try/catch, read back tolerant of shape drift. Per-device UI
   prefs do not go to Supabase.
6. **Caret idiom.** The house chevron is an inline SVG polyline
   (`points="6 9 12 15 18 9"`, 10x10 viewBox 24, stroke-width 2.5,
   round caps, `class:flipped` rotation, transition 120ms) in
   TopicsFilter's trigger
   (`src/components/TopicsFilter.svelte:153-168`). The archive
   toggle (`styles.css:1981-1999`) is the full-width quiet-button
   idiom: transparent background, hover fills to `--surface` and
   brightens text. Jeff asked for a WIDE, SHALLOW caret, so the
   mock uses a flattened chevron (24x12, polyline `3 8 12 3 21 8`)
   in the same stroke idiom.
7. **Terminal style deltas.** Terminal zeroes every radius and sets
   `--border: transparent` (separation by stepped fills, not
   hairlines); control-shaped buttons get `background: var(--bg);
   border-color: var(--muted)` treatment
   (`styles.css:5165-5175`). Any new bordered control needs the
   matching terminal delta or it disappears in terminal mode.

## DESIGN DECISIONS

**Head composition: fixed-first-3 PLUS the active tab when it is
hidden (dynamic head).** Collapsed shows chats/groceries/recipes;
if the active `drawerTab` is one of the hidden eight, it also stays
visible. Justification: premise 4. A deep link (or a
collapse-while-on-Wiki) would otherwise show a nav with no active
tab while the main panel displays Wiki content - the panel/tab
relationship reads as broken exactly in the state the feature
creates. The cost is one pure function and one condition, not real
complexity, and the head self-heals: navigate back into the first
three and the head shrinks to three again.

**State lives in Chat.svelte, persisted per device.**
`navCollapsed` is a `$state` initialized from a localStorage helper
(`nak:nav-collapse:v1`, value `"1"` = collapsed, absent =
expanded). No Supabase sync - this is a per-device UI pref, same
class as the theme cache (premise 5). First visit: expanded.

**Toggle button sits AFTER the tablist, not inside it.** The
`.sidebar-nav` div stays a clean tabs-only tablist; the toggle is a
sibling `<button>` directly below it inside `.sidebar-header`,
which puts it visually right under the last visible tab in both
states. Keeps `role="tablist"` semantics honest.

**Mobile search-focus: the toggle hides with the nav.** The
mobile-only `.sidebar.search-focused .sidebar-nav { display: none }`
rule (premise 3) hides the tabs while the search input holds focus.
The toggle, sitting outside the nav container, would otherwise be
an orphan control under the keyboard - in the collapsed state, a
toggle with zero tabs under it. The change extends that rule to
also hide the toggle:
`.sidebar.search-focused .sidebar-nav, .sidebar.search-focused
.nav-toggle { display: none; }` - the whole nav stack (tabs +
toggle) yields to the keyboard together.

**Hidden tabs use the `hidden` attribute** on their `.row
.thread-row` wrapper - removed from layout AND the a11y tree, no
animation to fight. DOM order never changes, so the tablist order
stays stable for keyboard/screen-reader users. GOTCHA (caught by
the mock and confirmed by the reviewer): `hidden` alone does
nothing here - `.row` sets `display: flex` (`styles.css:1502`),
and any author display rule outranks the UA's
`[hidden] { display: none }`. The change adds an explicit
`.sidebar-nav .thread-row[hidden] { display: none; }` rule next to
the other sidebar-nav rules.

**Toggle styling (soft).** Full width, single-line height
(`padding: 0.28rem 0.6rem` - slightly tighter than the tab rhythm
so it reads as furniture, not as a 12th tab). Resting:
`background: color-mix(in srgb, var(--surface) 45%, var(--bg-2))`
(one shade off the sidebar fill) with `border: 1px solid
color-mix(in srgb, var(--border) 65%, transparent)` (soft hairline)
and `color: var(--muted)`. Hover: fills to `var(--surface)`, full
`--border`, `color: var(--text)` - the archive-toggle shift
(premise 6), clearly standing out. `:focus-visible` takes the
accent outline. Caret: the wide shallow chevron, centered, rotates
180deg when expanded (120ms, archive-chevron timing).

**Toggle styling (terminal).** Square corners (radii already zero),
`background: var(--bg)`, resting border `1px solid var(--muted)`
(the terminal control treatment, premise 7), hover: fill to
`var(--surface)` + `color: var(--text)`. In terminal the resting
border is the "subtle hint"; the fill shift is the hover stand-out.

**Mobile: the collapse applies there too.** Same `<aside>` element
renders as the slide-over drawer (premise 3); 11 tabs consume most
of the 320px-wide drawer before content, which is the worst case
for vertical chrome. One code path, one behavior; mobile real
estate is exactly where collapsing helps.

**Accessibility.** The toggle is a real `<button type="button">`
with `aria-expanded={expanded}` and `aria-controls` pointing at an
`id` on the `.sidebar-nav` div. The `hidden` attribute removes
collapsed tabs from the tab order and the accessibility tree. The
button needs an `aria-label` ("Toggle drawer sections") since it
carries only a glyph. Keyboard: Tab reaches it in DOM order (after
the visible tabs), Enter/Space toggles - no extra key handling.

## COMPONENT SHAPE

New module `src/lib/ui/nav-collapse.ts` (pure, per the UI-primitives
split in `docs/dev/frontend-organization.md`):

```ts
export const NAV_COLLAPSE_HEAD = 3;            // first-N tabs stay visible
const STORAGE_KEY = 'nak:nav-collapse:v1';

// Which tab ids render in the collapsed head: the first NAV_COLLAPSE_HEAD
// strip-order ids, plus the active id when it is not among them.
export function collapsedHead(ids: string[], activeId: string): string[];

// Full visible-set resolver: expanded -> all ids; collapsed -> collapsedHead.
export function visibleTabIds(ids: string[], collapsed: boolean, activeId: string): string[];

// Per-device persistence, theme-cache idiom (try/catch, tolerant read).
export function readNavCollapsed(): boolean;
export function writeNavCollapsed(collapsed: boolean): void;
```

Chat.svelte wiring (markup only, ~25 lines):

+ `let navCollapsed = $state(readNavCollapsed());`
+ `const navTabIds = ['chats','groceries','recipes','wiki','library','skills','artifacts','memories','samskara','rules','feedback']` - the DISPLAY order, deliberately a separate list from `DRAWER_VALUES` (premise 2: that array is the URL-enum order and already differs from the DOM). A comment on the constant names the distinction and `tests/panel-shell.test.ts` gains a case pinning `navTabIds` to the DOM's tab order, so the three-way relationship (DOM / DRAWER_VALUES / navTabIds) stays guarded.
+ Each tab's wrapper gains `hidden={!visibleTabs.includes(id)}` where `visibleTabs = $derived(visibleTabIds(navTabIds, navCollapsed, drawerTab))`. Feedback's admin gate composes: its id joins the list only when `app.isAdmin` (fold the existing `{#if}` around the derived set). Pre-existing oddity, noted so no implementer "fixes" it here: a non-admin deep-linking `?drawer=feedback` (a valid `DRAWER_VALUES` enum) already renders a panel with no active nav tab today; the dynamic head would append `feedback` to a collapsed head for a tab that does not exist. Fold the admin check into the head derivation (`collapsedHead` receives the already-admin-filtered id list) rather than special-casing the markup.
+ The toggle button markup with the flipped caret SVG.
+ `onclick` flips the state and calls `writeNavCollapsed`.
+ CSS: `.nav-toggle` block in `styles.css` next to the other
  sidebar rules (~line 2053), plus the terminal delta in the
  terminal component-deltas section. ~40 lines.

No changes below the header; no router changes; no Supabase surface.

## TESTS

+ `tests/nav-collapse.test.ts` (vitest, node env - pure functions,
  no DOM registration in `vite.config.ts` needed): head = first 3
  when active is inside it; active-hidden appended once (dedup);
  expanded returns all ids; empty id list; non-admin filtered list
  (no feedback id) never grows a phantom head entry; persistence
  round-trip with a mocked `localStorage` (missing storage /
  thrown quota -> defaults, per the theme-cache posture).
+ `tests/panel-shell.test.ts` gains the `navTabIds`-vs-DOM-order
  guard case described in COMPONENT SHAPE.
+ Component wiring is covered by the QA use case below (the hidden
  attributes and aria wiring are markup, not unit-testable logic).

## COMPLETION-SWEEP SURFACES

1. `docs/user/README.md` - the drawer-tab nav is described there;
   add the collapse toggle sentence in the same PR.
2. `docs/dev/chat.md` - the sidebar nav's dev doc; add the collapse
   state + Interactions note (touches nothing else, but the ledger
   gets the line).
3. `src/styles.css:2023` - the "Holds only the tab nav now" header
   comment goes stale the day the toggle lands inside
   `.sidebar-header`; update it in the same change.
4. `docs/qa/use-cases/nav-collapse.md` - NEW use case, backfilled
   before the code change and executed against the unchanged tree
   for the baseline row, then re-executed post-change:
   + first visit: nav fully expanded
   + toggle collapses to Chats/Groceries/Recipes + toggle; caret
     flips; hover stands out
   + reload: still collapsed (per-device persistence)
   + deep link to a hidden tab (?drawer=wiki&...): tab visible in
     the collapsed head
   + expand: all 11 tabs return, caret flips up
   + toggle does not scroll-jump the listing below (the header is
     outside every scroll container; each list keeps its scrollTop)
   + mobile 390px drawer: same behavior; focusing the search input
     while collapsed hides tabs AND toggle together
   + terminal x light/dark and soft x light/dark: toggle legible
     in all four
5. Test coverage: the vitest file above, written BEFORE the wiring
   change.
6. Teardown: the QA runs need the local stack (`mise run dev-start`);
   verify it is down afterward by process/port check, not by tool
   return string.

## ESTIMATE

Half a day: helper + tests ~1.5h, Chat.svelte wiring + CSS ~1.5h,
QA use case execution + docs ~1.5h. Single PR, no schema, no edge
functions.

## OPEN QUESTIONS FOR JEFF

1. Head composition: the dynamic head (first 3 + active tab when
   hidden) vs the sketched fixed-first-3. Plan recommends dynamic;
   the mock's panel 3 shows why. Fixed-3 is a one-line simplification
   if he prefers it.
2. Toggle width/position is full-width directly under the tabs per
   the sketch - confirm the caret should be centered (mock shows
   centered; right-set is the archive-toggle alignment if he wants
   it to read more like a list footer).
