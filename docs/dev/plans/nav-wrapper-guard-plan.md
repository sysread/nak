# Nav wrapper guard: every drawer-tab panel ships padded

Status: PLAN (round-1 revision; one fresh-context refinement
round folded - REVISE verdict, no blockers).

## SYNOPSIS

Every time a new section joins the side nav, its content panel
ships without the house padding and needs a follow-up fix. The
Rules changelog just did it again; Feedback needed the same
post-hoc pass in December. The root cause is structural: the
padding lives in each screen's hand-rolled CSS, so nothing
stops a new screen from forgetting it.

This plan makes the padding constructive: a shared `ScreenShell`
component owns it, every nav panel renders through the shell, and
a guard test fails CI when a panel (new or existing) bypasses it.
A new section physically cannot ship unpadded.

## BACKGROUND - verified premises

- **The nav is a drawer-tab enum, not routes.**
  `DrawerTab` is a 11-value union: chats, groceries, recipes,
  memories, wiki, skills, library, artifacts, samskara, rules,
  feedback (`src/lib/routing.svelte.ts:64-75`). Absent `drawer`
  means 'chats' (`routing.svelte.ts:6`). There is no router
  component; `Chat.svelte` branches on `route.drawer` and mounts
  each panel inline.
- **Panels mount bare in `<main>`.** The panel-side mount points
  are `{:else if drawerTab === '...'}` branches inside
  `<main class="chat">` (`src/screens/Chat.svelte:8184`,
  branches at `Chat.svelte:10015-10137`), each rendering the
  screen component with no wrapper around it. The top-bar
  branches parallel them at `Chat.svelte:8458-8689`.
- **`<main>` provides no padding.** `.chat` is a flex column with
  only min-height/min-width hygiene
  (`src/styles.css:2204-2215`). The chats transcript's padding
  lives on `.messages`, `padding: 1rem 1.2rem`
  (`src/styles.css:2229-2240`).
- **Each screen hand-rolls its own padded scroll body.** The
  common shape is root panel (flex column) + inner body (flex: 1,
  overflow-y: auto, padding) - but two sections deviate, so
  "house shape" means the majority pattern, not a uniform one:
  - wiki: `.wiki-body`, `1rem 1.25rem 2rem`
    (`src/screens/Wiki.svelte:2087-2091`)
  - skills: `.skills-body`, `1rem 1.25rem 2rem`
    (`src/screens/Skills.svelte:666-670`)
  - memories: `.memories-body`, `1rem 1.25rem`
    (`src/screens/Memories.svelte:1395-1400`)
  - feedback: `.feedback-body`, `1rem 1.25rem 2rem`
    (`src/screens/Feedback.svelte:775-782`)
  - cookbook: `.cookbook-body`, `1.5rem 2rem`
    (`src/screens/Cookbook.svelte:2866-2870`)
  - samskara: `.samskara-panel-body`, `0.75rem 1rem`
    (`src/screens/Samskaras.svelte:271-276`)
  - groceries: `.groceries-panel-inner`,
    `0.75rem 0.5rem 2rem`, max-width 40rem
    (`src/screens/Groceries.svelte:1197-1203`)
  - library: `.library-panel`, `1rem 1.25rem 3rem`,
    max-width 52rem (`src/screens/Library.svelte:328-332`) - a
    single padded div, NO flex and NO overflow of its own; its
    only scrolling element is the extracted-text `<pre>` capped
    at `max-height: 28rem` (`src/screens/Library.svelte:359-364`)
  - rules: `.rules-body` has NO padding
    (`src/screens/Rules.svelte:1093-1098`) - the live instance
  - chats/artifacts share the transcript (`.messages`) and the
    composer; they are not a simple padded scroll body (the
    transcript gate at `Chat.svelte:8781`)
- **The failure history is a pattern, not a one-off.**
  - Feedback shipped with `.feedback-body` = flex + gap +
    min-height, no padding, no scroll container (commit
    `420ebbef`). The fix landed post-hoc in the mobile QA pass
    (commit `c33a8d39`): "Panel scroll + padding. The panel body
    adopts the wiki padding `1rem 1.25rem 2rem`" - driven by
    three human-filed Android bug reports.
  - Rules shipped the same bare `.rules-body` shape (commit
    `82ef7696`); the wrapper-padding fix is landing in parallel
    right now (a separate delegate owns it - this plan does not
    touch `Rules.svelte`).
- **Scroll containers are owned per-panel, in three different
  shapes.** Five bodies own `overflow-y: auto` (wiki, skills,
  memories, feedback, samskara); cookbook's body owns
  `overflow: auto` (both axes); groceries' overflow sits on the
  OUTER `.groceries-panel` root with the padding on a
  non-scrolling inner (the inverse of the house shape);
  library and rules own no scroll container at all. Only
  `Groceries.svelte` uses `position: sticky` (the pinned add
  bar, `Groceries.svelte:1232-1243`), and it pins inside the
  panel's own scroll context. Any mechanism that moves scroll
  ownership moves these anchors - see D3 and Milestone 2.
- **Theme arms are dark/light x default/terminal.**
  `:root[data-theme='dark']` / `[data-theme='light']`
  (`styles.css:75, 113`) and `data-style='terminal'` pairings
  (`styles.css:198+`). No terminal override touches panel-body
  padding - spacing is theme-independent - so one padding site is
  cheap to eyeball across the arms. ("390px" from the dispatch is
  Jeff's QA viewport, not a media query; the mobile arms key off
  720px - `Feedback.svelte:1031`, `Memories.svelte:1609` - and
  the mobile sidebar rules in `styles.css:1608+`.)
- **The changelog and sub-surfaces render INSIDE the screen's
  body wrapper**, so they inherit whatever the screen's wrapper
  provides (`Rules.svelte:800` renders `RulesChangelogPanel` inside
  `.rules-body`; the wiki librarian/changelog render inside
  `.wiki-body`). Fixing the screen's wrapper fixes its
  sub-surfaces; they need no separate guard.
- **The sidebar side is a different surface.** The `{:else if}`
  branches at `Chat.svelte:8041-8115` mount the browse lists
  (WikiList, RulesList, ...) into the drawer's `<aside>`; those
  lists carry their own row/control padding. The aside never
  shipped unpadded - the complaint is the panel side - so the
  sidebar stays out of scope for the guard.
- **A runtime tab list already exists.** `DRAWER_VALUES: readonly
  DrawerTab[]` sits at `src/lib/routing.svelte.ts:173-185`,
  currently private and typed *by* the union. D2 flips the
  direction: export it and retype the union from it.
- **Guard-test precedents exist.** `tests/styles.test.ts` walks
  `src/` and parses every stylesheet (postcss);
  `tests/schema-grants.test.ts` statically scans `schema.sql`
  with floor + canary assertions so a refactor that blinds the
  scanner fails loudly instead of passing vacuously
  (`tests/schema-grants.test.ts:117-131`). New test files default
  to the node environment (`vite.config.ts:336-344`), which is
  right for a static file-walk test.
- **Panel components lazy-load by inline dynamic import** from
  Chat.svelte (`Chat.svelte:449`, `Chat.svelte:516`), so the
  tab-to-file mapping is greppable in one file.

## The audit - nav sections vs the wrapper

The table doubles as the migration checklist. "Padded" = the
content wrapper carries the house padding + scroll shape today.

| Tab | Panel component | Content wrapper | Padded today? |
| --- | --- | --- | --- |
| chats | (inline transcript) | `.messages` + composer | yes (bespoke shape) |
| artifacts | (shares chats transcript) | `.messages` + composer | yes (bespoke shape) |
| groceries | `Groceries.svelte` | `.groceries-panel-inner` | yes, own values |
| recipes | `Cookbook.svelte` | `.cookbook-body` | yes, own values |
| memories | `Memories.svelte` | `.memories-body` | yes, house values |
| wiki | `Wiki.svelte` | `.wiki-body` | yes, house values |
| skills | `Skills.svelte` | `.skills-body` | yes, house values |
| library | `Library.svelte` | `.library-panel` | yes, own values |
| samskara | `Samskaras.svelte` | `.samskara-panel-body` | yes, tighter values |
| rules | `Rules.svelte` | `.rules-body` | **NO - fix in flight** |
| feedback | `Feedback.svelte` | `.feedback-body` | yes, house values (post-hoc fix `c33a8d39`) |

Ten of eleven padded, every one by hand, with four different
padding value-sets and three different scroll-ownership shapes.
The two failures (Feedback, Rules) are exactly the newest
sections at their time of shipping.

## DECISIONS

- **D1 - Mechanism: a shared `ScreenShell` component + a guard
  test (option a).** Chosen over:
  - (b) wrapping the mount in Chat.svelte: strongest on paper,
    but the scroll-container migration is the trap. The eleven
    panels own their scrolling in three different shapes (five
    bodies `overflow-y: auto`, cookbook both axes, groceries
    inverted root-scrolls, library none); moving scroll ownership
    to a shell around the mount means re-plumbing every panel's
    internal scroll assumptions (Groceries' pinned add bar pins
    against its panel's scroll context, `Groceries.svelte:1232`;
    Memories scrolls the selected card into view) and
    re-verifying on four theme arms + mobile. It also puts the
    variation problem (four padding value-sets, two max-widths)
    into a per-tab table in a 10k-line file, and the guard would
    have to assert on JSX-ish structure inside Chat.svelte - a
    brittle parse.
  - (c) lint/DSL: stylelint cannot know which class is "the
    wrapper"; a custom rule is a parser to maintain for a
    one-invariant job.
  - (a) keeps the shell a normal component (no new framework
    concepts), makes the padding load-bearing in one file, and
    the guard test is the enforcement the repo already
    practices (styles, schema grants).
- **D2 - The existing `DRAWER_VALUES` array becomes the single
  source of truth.** Export it from `routing.svelte.ts` and
  retype the union from it (`type DrawerTab =
  (typeof DRAWER_VALUES)[number]` - the reverse of today's
  direction, where the array is typed by the union). The guard
  test imports the array instead of regex-parsing the union, so
  the type, the runtime list, and the guard cannot drift apart.
  Single-file change, no behavior change.
- **D3 - The shell owns the house shape; named variants, not raw
  CSS values.** `ScreenShell` renders the root panel (flex
  column, flex: 1, min-height: 0) + the scroll body (flex: 1,
  overflow-y: auto, `padding: 1rem 1.25rem 2rem`). Variant props
  for the stragglers' deliberate differences:
  - `width`: `'full'` (default) | `'narrow'` (40rem, groceries)
    | `'reading'` (52rem, library). The `width` variants own the
    centering too (`margin: 0 auto; width: 100%`), which today
    lives on the panel roots (`Library.svelte:329-330`,
    `Groceries.svelte:1198-1200`).
  - `padded` padding variants as named props (`dense` =
    samskara's `0.75rem 1rem`; `roomy` = cookbook's
    `1.5rem 2rem`) - NOT a free-form CSS string. A new value is a
    diff to ScreenShell, which is the reviewable event.
  - `tall` (root `height: 100%`): samskara and groceries set
    `height: 100%` on their roots today
    (`Samskaras.svelte:265-270`, `Groceries.svelte:1191-1196`);
    the shell's root owns that behavior behind the flag.
  Cookbook's body scrolls BOTH axes today
  (`Cookbook.svelte:2866-2870`, `overflow: auto`); the shell's
  body owns `overflow-y` only, so cookbook's migration keeps its
  horizontal-overflow handling on its own content rules.
  Migrating panels keep any remaining root-owned styles on their
  panel root class inside the shell - only the rules ScreenShell
  now owns move.
  Cookbook's and groceries' padding values migrate as-is under
  their named variant; nothing forces a visual change in this
  plan. Standardizing the four value-sets down to fewer is a
  follow-up for Jeff to eyeball across theme arms, not a
  side effect of this plan.
- **D4 - chats/artifacts are a LOUD opt-out, not a silent
  allowlist.** The transcript + composer shape (top bar + scroll
  region + pinned composer) is genuinely not ScreenShell's shape.
  The guard test carries an explicit
  `OPT_OUT: Record<tab, reason>` map at the top of the file,
  every entry requiring a reason string, and the test fails if an
  opt-out references a tab that no longer exists or a mapped
  panel starts (or stops) rendering the shell. The opt-out list
  is reviewed in every diff that touches it.
- **D5 - The guard test's shape (see GUARD TEST below) asserts
  the mapping AND the shell**, with schema-grants-style floor +
  canary assertions so a refactor that blinds the scanner fails
  loudly.
- **D6 - Rules is coordinated, not touched.** The in-flight fix
  delegate lands `.rules-body` padding on main. This plan's
  migration step then folds Rules into ScreenShell like any other
  panel. If the fix has not landed when the migration runs, Rules
  migrates first and the fix delegate's diff becomes a no-op (or
  vice versa - the migration waits for the fix to land). Either
  order is a one-line conflict, not a semantic one.

## RULINGS (Jeff, 2026-12-21 - green-light)

1. **Standardize: YES.** All four padding value-sets fold onto
   the house `1rem 1.25rem 2rem`. D3's `dense`/`roomy` variants
   are dropped; samskara, cookbook, and groceries visually
   converge during migration (a deliberate, reviewed diff).
2. **Sidebar browse-lists: DEFERRED.** Same out-of-scope
   conclusion as before, now an explicit revisit-after-ship
   item rather than an open question.
3. **Modals: OUT, confirmed.** The Settings / Help /
   Samskara-mood modals keep their own chrome.

Coordination note: D6's in-flight Rules fix landed on main as
`ad2d32d6` ("Rules screen: the standard tab-panel shell"), so
Milestone 3's fold-in runs inside the Milestone 2 batch - Rules
migrates with the other panels, no separate PR.

## PLAN

Milestone 1 - the shell + the guard (one PR):

- Add `src/components/ScreenShell.svelte`: slot + the D3 variants;
  component doc comment explains the WHY (this plan's failure
  history, two paragraphs).
- Export `DRAWER_VALUES` from `routing.svelte.ts`; retype
  `DrawerTab` from it.
- Add `tests/panel-shell.test.ts` (assertions below).
- Register nothing in vite.config.ts (node default is correct).
- docs: `docs/dev/frontend-organization.md` gains the "Panel
  shells" convention (every drawer-tab panel renders through
  ScreenShell; adding a nav section = add the tab, the panel
  component, render through the shell - the guard enforces the
  rest); `docs/dev/components.md` gains the ScreenShell section.

Milestone 2 - migrate the eight padded hand-rolled panels (one
batch PR; each swap is: root elements become
`<ScreenShell variant={...}>`, the panel's own root/body CSS
loses the rules ScreenShell now owns, the inner content CSS
stays). The `.messages` transcript stays as
is (D4 opt-out). Scroll-ownership honesty, per the audit's three
shapes:

- Six of the eight keep their containing-block semantics
  unchanged (five house-shape bodies + cookbook, whose both-axis
  scroll needs its own horizontal rules per D3).
- Groceries INVERTS: scroll moves from the outer root to the
  shell body, so the pinned add bar re-anchors to the body's
  scrollport. Expected to keep working (same relative position),
  but it is a real re-anchor - the manual pass checks it
  explicitly. The non-scrolling `.groceries-panel-inner` is
  deleted outright so the shell body's padding cannot double with
  the inner's.
- Library GAINS a scroll container it never had: `.library-panel`
  is a plain padded div today and long content likely has no
  scrollport (`.shell` is `overflow: hidden`). Treating that as
  the intended fix - flagged here so the visual diff is expected,
  not a surprise.
Each migrated panel gets a manual eyeball on
dark/default, dark/terminal, light/terminal, and the 720px
mobile arm - the risk is CSS specificity, not behavior, except
where called out above.

Milestone 3 - Rules: fold the in-flight fix (D6). If the fix PR
has not merged, this is its own tiny PR after it does.

Not in scope: the sidebar browse lists (premise above), the
chats transcript, standardizing the padding value-sets (D3), the
settings/help/samskara modals (not nav sections; they own their
chrome in `.center ...-backdrop` overlay modals).

## GUARD TEST - exact assertion shape

`tests/panel-shell.test.ts`, node environment, static file reads
only:

```ts
// The tab -> panel mapping. Floor + canary like
// tests/schema-grants.test.ts so a refactor that blinds this
// test fails loudly instead of passing vacuously.
const PANEL_SOURCES = {
  groceries: 'src/screens/Groceries.svelte',
  recipes:   'src/screens/Cookbook.svelte',
  memories:  'src/screens/Memories.svelte',
  wiki:      'src/screens/Wiki.svelte',
  skills:    'src/screens/Skills.svelte',
  library:   'src/screens/Library.svelte',
  samskara:  'src/screens/Samskaras.svelte',
  rules:     'src/screens/Rules.svelte',
  feedback:  'src/screens/Feedback.svelte',
} as const;

// LOUD opt-outs: every entry needs a reason; the test fails on
// a stale entry. chats/artifacts render the transcript + pinned
// composer, which is not ScreenShell's scroll-body shape.
const OPT_OUT: Record<string, string> = {
  chats:     'transcript + pinned composer, not a scroll body',
  artifacts: 'shares the chats transcript (Chat.svelte:8781)',
};
```

Assertions (each an `it`, failing with the fix in the message):

1. `DRAWER_VALUES` covers every key of `PANEL_SOURCES` union
   `OPT_OUT`, and vice versa - a new tab with no mapping fails
   with "add <tab> to PANEL_SOURCES or OPT_OUT (with a reason)".
2. Floor: `DRAWER_VALUES.length >= 11`. Canaries: it includes
   `'rules'` and `'feedback'` (the two most recent additions -
   the tabs this failure mode shipped with).
3. Each `PANEL_SOURCES` file exists and contains `<ScreenShell`
   (a whole-file substring search - no template/style-section
   parsing; comment text cannot fake the component tag, and
   screens carry exactly one `<style>` block at file end today,
   so the simple search is also robust).
4. Each mapped file's name appears in `Chat.svelte` (as the
   dynamic-import string `'./<Name>.svelte'`), so renaming a
   panel component without updating this test fails instead of
   rotting the mapping.
5. `src/components/ScreenShell.svelte` exists and its style block
   still carries the house padding value (`padding:
   1rem 1.25rem 2rem`) + `overflow-y: auto`, so gutting the
   shell's padding (even to `padding: 0`) fails the same pass.
6. Every `OPT_OUT` reason is a non-empty string (the loud part:
   an empty reason fails).

## RISKS

- **Scroll-container surprises in migration.** Mitigated by not
  moving overflow ownership: ScreenShell replicates the
  root+body two-element shape the panels already have, so the
  sticky grocery bar and the scroll-into-view callers keep their
  containing block semantics.
- **Svelte scoping**: ScreenShell's classes are scoped to its own
  file; panels styling their descendants via the panel root class
  keep working because the shell's slot content inherits the
  parent's scope. The one habit to break: a panel styling its own
  ROOT by class (`.wiki-panel { ... }`) - the root moves inside
  ScreenShell, so root-owned styles migrate to the shell's
  variant props or stay on the body class.
- **The guard's template-section parse is regex, not a Svelte
  parser.** Acceptable: the repo's guard tests are deliberately
  "conservative scanners" (schema-grants' own words), and floor +
  canary assertions catch scanner blindness.

## VERIFICATION

- `mise run check` green (the guard rides the normal test pass).
- The guard's negative test proven once by hand: remove
  `<ScreenShell` from one panel, watch the test name the file,
  restore.
- Manual: every tab visited on dark/default, dark/terminal,
  light/terminal, and a 720px-wide window; groceries' pinned add
  bar still pins while scrolling the list (it re-anchors to the
  shell body - see Milestone 2); library's long content scrolls
  (the new scroll container); Memories' scroll-to-selected still
  lands; cookbook's wide content still scrolls horizontally;
  Rules' changelog (after D6) shows the house padding.

## ESTIMATE

- Milestone 1 (shell + guard + docs): half a day.
- Milestone 2 (nine panels, batch PR): half a day including the
  four-arm eyeball.
- Milestone 3 (Rules fold-in): one hour, gated on the in-flight
  fix landing.

## OPEN QUESTIONS FOR JEFF - ANSWERED (rulings above)

1. Padding value-sets: standardize cookbook (`1.5rem 2rem`),
   samskara (`0.75rem 1rem`), groceries (`0.75rem 0.5rem 2rem`)
   onto the house `1rem 1.25rem 2rem` later, or keep the named
   variants indefinitely?
   **ANSWERED: standardize, this plan (ruling 1).**
2. Does the sidebar browse-list side deserve the same guard
   someday? Today the aside's lists pad themselves and the
   complaint has always been panel-side; flagged as out of scope.
   **ANSWERED: deferred - revisit after this ships (ruling 2).**
3. The Settings / Help / Samskara-mood modals own their chrome
   separately (`.center ...-backdrop`). Confirm they stay out.
   **ANSWERED: confirmed out (ruling 3).**

## AMENDMENT (round-1 fresh-context review folded - REVISE, no blockers)

The reviewer verified all 30 citations against the code (one
pointer correction: the chats/artifacts transcript gate is
`Chat.svelte:8781`, not 8370 - folded) and the three
git-archaeology commits. Findings applied:

- **Scroll-shape honesty (should-fix 1).** The round-0 draft
  claimed "the scroll-container ownership does not move" in
  Milestone 2 while the BACKGROUND said any move must be
  deliberate. Reality: groceries INVERTS the house shape (scroll
  on the outer root, padding on a non-scrolling inner) and
  library gains a scroll container it never had (likely the
  fix for long-content unreachability). Milestone 2 now states
  both moves explicitly; the sticky re-anchor and library's new
  scrollport are named manual checks in VERIFICATION.
- **Count fixes (should-fix 2).** "Nine of eleven padded" ->
  ten (the table's own rows); "migrate the nine padded panels"
  -> eight in Milestone 2, with Rules in Milestone 3 per D6;
  D1's "nine panels own overflow-y: auto" -> the true
  three-shape inventory (five `overflow-y: auto`, cookbook
  both-axis, groceries inverted, library/rules none).
- **Variant inventory (should-fix 3).** D3 now covers root-owned
  `height: 100%` (samskara, groceries -> a `tall` variant) and
  root centering (owned by the `width` variants), plus cookbook's
  both-axis scroll.
- **Sidebar wording.** The aside itself has no padding; the
  browse-list ROWS pad themselves. Same out-of-scope conclusion,
  corrected mechanism.
- **Guard-test hardening.** Assertion 3 is a whole-file substring
  search (the template-section cut was fragile - Chat.svelte
  mentions `<style>` inside a comment with no real style block);
  assertion 5 canaries the exact house value instead of bare
  `padding:`.
- **D2 corrected.** A private `DRAWER_VALUES` array already
  exists (`routing.svelte.ts:173-185`); the edit is export +
  retype-from, not a new list.
- **Modal class name.** `.center-wrapped` does not exist; the
  modals use `.center ...-backdrop`.
- **Theme-arm pairs unified** (Milestone 2 and VERIFICATION now
  name the same three pairs + the 720px arm).
