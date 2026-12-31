# Cookbook "Set aside" Implementation Plan

Status: BUILT (2026-12-31) under the Back-burner label - Jeff's
label ruling: "Back burner" supersedes the working label "Set
aside" everywhere user-facing (toggle verb, chip, docs) and in the
internal naming (column `back_burner`, store flag
`backBurnerRevealed`, slice `setRecipeBackBurner`). Implemented on
branch `cookbook-back-burner` @ ad1c4cff (worktree
`cookbook-back-burner`, commit-only - the coordinator lands):
schema column + partial index, slice + facade + store flag, the
list pane's Back-burner chip + swapped revealed header + both
honest empty states, the detail pane's archive-box toggle, the
search-findability drift-guard test, user + dev docs, and the
`cookbook-back-burner` QA use case with a results row (live QA
2026-12-31, gate exit 0 unpiped + functions tests 1083 passed).
No push, no merge.

Plan-only dispatch from feedback
report bd2b13e5 (Jeff's idea, filed via the model at his request).
Scope decisions are recorded at the end ("Decisions"). The interface
ships as a static mock first (`scratch/cookbook-deemph-mock.html`,
gitignored); nothing builds until Jeff approves the mock.

Read [`../cookbook.md`](../cookbook.md) first; this plan assumes its
data model and the list pane's shape. Companion thread: feedback
report bd2b13e5.

## SYNOPSIS

An explicit per-recipe "Set aside" state: a boolean flag the user
toggles from the Cookbook detail pane, which removes the recipe from
the default "All recipes" listing. A "Set aside" control in the list
pane reveals those rows on demand. Nothing is automatic - unrated and
never-cooked recipes can never be demoted by data, only by the user's
own tap. Kept recipes stay searchable, stay in Upcoming / Favorites
buckets, and are one tap from returning.

## PURPOSE

Jeff is migrating his cookbook from AnyList: roughly 2/3 of the
imported recipes were never cooked and some cooked ones were disliked.
Keeping them preserves history but buries the usable recipes; deleting
them destroys the record and makes the star scale ambiguous ("what
does 2 stars mean if only good recipes keep their stars?"). The ask:
"keep bad recipes for historical records, and maybe update nak's
cookbook ui to de-emphasize the ones I didn't like."

The binding constraints (Jeff's addenda on the thread):

1. **Unrated means undecided, not zero.** In sorting, filtering, and
   any de-emphasis design, an unrated recipe must read as "not yet
   judged" and must never be treated as the worst rating.
2. **Set-aside recipes must remain findable with intentional effort
   - extra friction is the point, complete inaccessibility is not.**
   The design needs a deliberate discovery path (the reveal control,
   or search), never a wall.

The design must also keep never-cooked recipes prominent - they are
the queue of things to try, not noise.

## DESCRIPTION

### How the relevant code behaves today

- `public.recipes.rating` is `smallint`, null = unrated, 1-5 by
  check constraint (`supabase/schema.sql:2680-2714`). The column
  comment states null means "unrated" and clearing stars writes null
  so unrated stays distinguishable from a (disallowed) zero.
- The list pane (`src/components/RecipeList.svelte`) has three
  controls: a search input, a sort select with modes `updated |
  rating | alphabetical` (`src/lib/ui/recipe-list.ts:17`), and a
  topic-filter chip row (`TopicsFilter.svelte`, mounted at
  `RecipeList.svelte:245-256`). The sort select renders at
  `RecipeList.svelte:227-242`.
- The main "All recipes" list is a **server-sorted, server-filtered
  paged window** rendered verbatim; the buckets (Upcoming, Favorites)
  are complete client-side sets. A client-side re-sort or re-filter
  of the paged window is forbidden - it would disagree with the
  server's page boundaries and shuffle or drop rows across the
  pagination seam (`src/lib/ui/recipe-list.ts:74-101`, comment block).
  Topic-filter changes reload the paged list from page one for the
  same reason (`docs/dev/cookbook.md:921-926`).
- The rating sort already orders `rating desc, nulls last`, then
  `updated_at desc` in the paged query (`src/lib/supabase/cookbook.ts:
  161-165`; `:116-121` is the same shape on the capped tool-facing
  `listRecipes`): unrated rows sink below rated ones but keep a
  stable, recency-ordered position. The Upcoming / Favorites bucket
  fetches (`cookbook.ts:201-223`) order by `updated_at` only. This
  is the correct "undecided below judged" behavior; it needs no code
  change, only explicit semantics in the docs.
- List rows render title plus Upcoming / Favorite glyphs only
  (`RecipeList.svelte:280-347`). Ratings do not appear in list rows
  today.
- The detail pane's action bar has a bookmark group (Upcoming,
  Favorite icon buttons, `Cookbook.svelte:2199-2264`) and a modify
  group (Edit, Delete, `:2265-2298`). The rating row is a click-to-
  rate control that persists via `updateRecipe` with a generated
  change message (`Cookbook.svelte:846-866`).
- Workflow flags are direct non-versioned updates: `setRecipeUpcoming`
  and `setRecipeFavorite` bypass the version RPCs and do not bump
  `updated_at` so the recency sort stays stable
  (`src/lib/supabase/cookbook.ts:430-466`). The schema documents the
  same discipline for the columns (`supabase/schema.sql:2735-2743`).
- `recipe_records` (the cooking log) carries one dated row per cook
  with an optional `outcome` enum (`success | mixed | failure`, null
  = unclassified) (`supabase/schema.sql:3271-3310`). It can express
  "cooked N times, last cooked when, how each cook went" - but only
  per recipe on demand; there is no cross-recipe aggregate column,
  and no per-cook star rating (the rating lives on the recipes row,
  snapshotted into `recipe_versions`).
- Recipe transfer to/from AnyList is manual copy/paste - the app has
  no importer (the AnyList integration is export-only:
  `recipeToPlainText`, `docs/dev/cookbook.md:406`). Ratings therefore
  arrive by hand or through `recipe_save`; there is no bulk rating
  semantics to migrate in code.
- Precedent for hide-and-recover: `threads.archived boolean not null
  default false` (`supabase/schema.sql:1227`) with a separate
  archived bucket, its own pagination, and unarchive actions in the
  chat drawer (`src/screens/Chat.svelte:1245-1272`, `:3722-3743`).

### The design: an explicit "Set aside" state

**A per-recipe boolean flag, set only by the user, presented as
removal from the default list with a one-tap reveal.** The treatment
is "hidden from the main list, recoverable", not opacity-in-place -
and recoverable along TWO deliberate paths: the reveal chip (browse
mode) and search (which never filters). Removal with findability,
not removal with amnesia.

Why this over the alternatives:

- **Why not automatic visual de-emphasis driven by rating (the
  report's original proposal, rating <= 2 sinks and greys)?** An
  automatic rule makes the wrong decision silently and offers no
  honest undo. The desk thread records that ratings conflate "did I
  like it" with "will I make it again" - a 2-star recipe may be worth
  a retry with a tweak (the cooking log's whole purpose), and the
  only way to un-bury it under an automatic rule would be to falsify
  the rating. A flag the user sets is explicit, reversible, and
  never surprises. It also honors the UNDECIDED constraint by
  construction: no rule reads rating or records, so unrated and
  never-cooked rows can never be demoted by data.
- **Why not opacity/grey-in-place (the softer variant of (a))?** With
  a ~200-row migrated cookbook, grey rows still occupy the list,
  still get scrolled past, and still fragment the alphabetical sort.
  De-emphasis-in-place reduces noise visually but not structurally.
  Removal with one-tap recovery solves the signal-to-noise problem
  outright while keeping every recipe one control away.
- **Why not a derived view with no new state** ("set aside" computed
  from cooked-count + rating or records outcomes)? Same automatic-
  rule objection, plus it needs a cross-recipe aggregate over
  `recipe_records` the schema does not have today - new machinery for
  a decision the user can make in one tap from a detail pane that
  already shows the evidence (the rating row and the Records section
  are both right there).

**Signal design: explicit user action, evidence surfaced but never
acted on automatically.** The detail pane already shows everything
needed to decide: the rating row, the Records section with per-cook
outcomes (`docs/dev/cookbook.md:739-744`). The "Set aside" toggle
sits beside that evidence. An automatic suggestion ("cooked twice,
last outcome failure - set aside?") is deliberately scoped out: it
adds cross-component state (the Records section owns its fetch) for
a nudge the visible evidence already provides.

## IMPLEMENTATION

### Schema

In `supabase/schema.sql`, next to the favorite flag block
(`:2778-2792`):

- `alter table public.recipes add column if not exists set_aside
  boolean not null default false;` - workflow state, not content:
  no version row, no `updated_at` bump, outside every trigger
  (the embedding-clearing and grocery-invalidation triggers watch
  title/cooklang/source only).
- `create index if not exists recipes_user_set_aside_idx on
  public.recipes (user_id) where set_aside;` - partial index, same
  strategy as `recipes_user_favorite_idx` (`:2791-2792`): the
  revealed view filters `set_aside = true` and the steady-state
  index holds only the set-aside rows.

No RLS changes (existing table policies cover the new column). No
cron, no trigger, no backfill (default false is the correct value
for every existing row).

### Data layer

- `src/lib/supabase/types/cookbook.ts`: add `set_aside: boolean` to
  the `Recipe` interface (the upcoming/favorite doc-comment pattern,
  `:33-48`).
- `src/lib/supabase/cookbook.ts`: add `set_aside` to `RECIPE_SELECT`
  (`:63-64`) so every projection carries it. Verified during
  planning: all four query sites use the shared constant (the list
  `:113`, the paged query `:159`, both bucket fetches `:205,218`) -
  `getRecipe` and the offline mirror inherit the column through the
  same paths (the mirror snapshots recipe rows for
  favorited/upcoming recipes, `src/lib/offline-cache.ts:4,22-23`).
- Add `setRecipeAside(client, id, setAside)` mirroring
  `setRecipeFavorite` (`cookbook.ts:456-466`): direct update, no
  version row, no `updated_at` bump. Expose a delegating method on
  the `SupabaseService` facade per the slice convention.
- Extend the paged listing options (`cookbook.ts:152-180`) with a
  `setAsideOnly?: boolean` flag: default queries add
  `.eq('set_aside', false)`; the revealed view adds
  `.eq('set_aside', true)`. Both stay server-side so page boundaries
  stay coherent. The `search_recipes_by_embedding` + ILIKE merge path
  (`cookbook.ts:243` onward) is untouched - search always sees all
  recipes. This is the second binding constraint's load-bearing
  property, not an incidental scope-out: **search is the
  deliberate-effort discovery path** for set-aside recipes, and it
  must never filter them. Verified against today's shapes: the ILIKE
  side queries `recipes` directly with `RECIPE_SELECT` and no state
  filter (`cookbook.ts:268-280`), and the semantic RPC selects from
  `public.recipes` with no filter beyond the user's RLS
  (`supabase/schema.sql:5146-5175`), so a set-aside recipe hits both
  by construction. Note the RPC's return row does not project
  `set_aside` - irrelevant while search hits render without a glyph,
  and a named prerequisite if the glyph follow-up below ever lands.
- **The store carries the revealed state**
  (`src/lib/cookbook-store.svelte.ts`). This is load-bearing, not a
  styling choice: the paged query is issued by the store's
  `loadRecipes` / `loadMoreRecipes` (`:143,232`), which read the
  store's `sort` and `selectedTopics` (`:183-184,239-240`), and
  every reload trigger - the realtime relay's refetch, the
  re-online event, tool completions, sort/topic changes - calls
  `loadRecipes` with store state. If the chip's pressed state were
  component-local, any of those refetches would silently re-query
  the default view and kick the user out of the revealed list
  mid-gesture. So the store grows a `setAsideRevealed: boolean`
  rune beside `sort` / `selectedTopics`, threaded into both load
  functions, and every reload trigger preserves the revealed view
  for free.

### List pane

- Add a "Set aside" reveal chip to the controls row, styled like the
  topic chips (`TopicsFilter.svelte` shape), after the sort select.
  Pressed state writes the store flag and reloads from page one
  (the same discipline as a topic-filter change). Unpressed returns
  to the default view, also from page one. Offline the whole
  controls strip is hidden, not disabled
  (`RecipeList.svelte:210-214`), so the chip needs no separate
  offline state.
- During an active search the chip hides alongside the sort picker
  (`isSearching` suppresses it, `recipe-list.ts:36-42`), and search
  results always include set-aside recipes regardless of the chip
  state - search never filters them.
- In the revealed view, the main-list bucket header reads "Set
  aside" instead of "All recipes", and renders UNCONDITIONALLY:
  today that header only mounts when a bucket exists
  (`RecipeList.svelte:362-370` - without it the main list IS the
  whole listing and carries no header), which is exactly the common
  revealed case. Upcoming / Favorites buckets render as today.
- Empty states get explicit treatment, in both directions:
  - Revealed view empty: its own line ("Nothing set aside."),
    distinct from the no-recipes-yet case.
  - Default view empty because everything is set aside: the
    existing `empty` / `no-recipes-yet` branch
    (`recipe-list.ts:233-237`) would print "No recipes yet" over a
    full cookbook - a lie on exactly the migration journey this
    feature exists for. When the default window is empty but the
    store knows the cookbook is not (row count from the last full
    load, or a set-aside count), render a hint state instead
    ("N recipes set aside.") with the reveal chip as the way back.
    Extend `computeListView`'s reason union
    (`src/lib/ui/recipe-list.ts:179-240`) for this.
- The `RecipeList` row snippet is unchanged; a set-aside glyph on
  rows is a possible follow-up, not v1 (the reveal view's header
  already explains what the list is).

### Detail pane

- Add a third icon button to the bookmark group
  (`Cookbook.svelte:2199-2264`): an archive-style glyph, active when
  `set_aside` is true, `aria-pressed` wired the same way. Title copy
  mirrors the bookmark helpers' shape - a new `setAsideButtonTitle`
  primitive in `src/lib/ui/cookbook-screen.ts`: inactive "Set aside
  (hidden from the All recipes list; kept and searchable)", active
  "Return to the All recipes list", offline "Reconnect to change".
- The click calls the facade's `setRecipeAside` and updates the
  loaded row in place (same optimistic pattern as the bookmark
  toggles). If the set-aside recipe is currently the active recipe,
  it stays open - the pane does not navigate away.

### What is deliberately NOT in scope

- No automatic rule of any kind (rating thresholds, outcome counts).
- No bulk "review low-rated" flow; if the AnyList migration makes
  one-tap-per-recipe tedious, that is a follow-up decision for Jeff.
- No changes to the LLM recipe tools: the model keeps seeing the
  whole cookbook (`recipe_list`, `recipe_search` unchanged). The
  set-aside state is a UI concern; the model's evidence about a
  recipe remains the rating and the records.
- No change to the rating sort's nulls-last order - it already means
  "undecided below judged" (`cookbook.ts:161-165`).
- No set-aside glyph in search results (v1). A hit on a set-aside
  recipe opens the detail pane, whose active toggle explains the
  state. If the glyph ever lands (it aids recognition in the
  deliberate-discovery path), its prerequisite is already recorded:
  `search_recipes_by_embedding`'s return row must add `set_aside`
  (`supabase/schema.sql:5150-5164`), or the hit rows cannot render
  it.

### Edge cases (and their answers)

- **A set-aside recipe that is also upcoming or favorite stays in
  its bucket.** The bucket fetches (`cookbook.ts:208,221`) do not
  filter on `set_aside`. Explicit bookmarks outrank the set-aside;
  if Jeff marks a disliked recipe upcoming, he asked to see it.
- **Offline:** the revealed view is unavailable (server query) and
  the toggle button disables like the bookmark buttons. Cached rows
  and the staleness mechanism are covered in their own bullet below
  ("Offline staleness, precisely").
- **Realtime:** the `subscribeToRecipeChanges` relay fires a
  refetch on any recipes-table write; the set-aside update flows
  through it unchanged, and because the revealed state lives in the
  store (see Data layer) the refetch re-issues whichever view is
  active - no kick-back to the default list. The relay's reload
  resets list scroll position; that is pre-existing bookmark-toggle
  behavior, just more frequent in the revealed view.
- **Findability (the second binding constraint):** two deliberate
  discovery paths exist and neither filters - the reveal chip in
  browse mode, and search in any mode. A recipe that is set aside
  never becomes unreachable; only its default-list membership
  changes. The rating row and Records section stay untouched on the
  detail pane, so opening a set-aside recipe presents the full
  evidence, not a tombstone.
- **Deep links:** routing directly to a set-aside recipe id works
  unchanged - the by-id fallback fetch resolves it and the detail
  pane renders with the toggle active. The list membership never
  gates the detail pane.
- **The no-bump discipline** means setting aside never reshuffles
  the recency sort - the flag is workflow state, matching
  `upcoming`/`favorite` (`schema.sql:2735-2743`).
- **Offline staleness, precisely:** the offline sync's
  `planReconcile` only rewrites cached rows whose `updated_at`
  differs (`src/lib/offline-sync.svelte.ts:104-115`), and set-aside
  toggles deliberately never bump `updated_at` - so a mirrored row
  does NOT pick up the flag on the next sync. It corrects only
  through the per-recipe read-through when the user opens the
  recipe while online (`offline-sync.svelte.ts:290-303`).
  Consequence: a favorited recipe set aside online can keep showing
  the toggle as off in the offline cache until it is next opened
  online. Accepted for v1 - the flag is display-only there (the
  toggle button is disabled offline), and the wrong reading is
  conservative (shows "not set aside", never silently hides
  anything). The alternative (treating a set-aside toggle as a
  cache-refreshing change) is a recorded follow-up option, not v1.

## TESTS

Written before the code changes, per the repo testing rule:

- `tests/recipe-list.test.ts`: the reveal-view assembly - the bucket
  header swap (including the unconditional header in the revealed
  view), the empty-revealed-view reason, the mass-set-aside hint
  state, and that `pickVisibleRecipes` still renders the server
  window verbatim in both views (no client-side filtering sneaks
  in).
- A stubbed-client test for the `setAsideOnly` flag on the paged
  listing options (`src/lib/supabase/cookbook.ts`): asserts
  `.eq('set_aside', false)` on the default query and
  `.eq('set_aside', true)` on the revealed query - the
  pagination-coherence mechanism itself, not just the UI around it.
- `tests/cookbook-screen.test.ts`: `setAsideButtonTitle` copy matrix
  (online/offline x active/inactive).
- A stubbed-client test for `setRecipeAside` mirroring the existing
  bookmark-setter tests (if present; the slice pattern keeps them
  light) - asserts the direct `.update({ set_aside })` shape.
- A stubbed-client test on `searchRecipes` asserting set-aside rows
  surface in hits (ILIKE side; the semantic side is the same table
  read) - pins the findability constraint against future drift, so
  nobody later "helpfully" adds a state filter to the search path.
- The schema-grants guardrail (`tests/schema-grants.test.ts`) is
  unaffected: the table is created above the grant block already.

## COMPLETION-SWEEP SURFACES

- `docs/user/cookbook.md`: the new control - what "Set aside" does,
  the reveal chip, that nothing is automatic and unrated is not
  "zero stars", and that set-aside recipes stay searchable and
  one chip away (extra friction, not inaccessibility).
- `docs/dev/cookbook.md`: Data model (new column + index), the list
  pane's controls, the detail pane's action bar, Interactions
  (Offline cache: the column rides `RECIPE_SELECT` into the mirror,
  and the reconcile-staleness caveat above; Topics: the chip lives
  in the controls row, not the topic row), and Gotchas (the
  offline-staleness mechanism; the no-automatic-rule constraint as a
  design invariant).
- `docs/qa/use-cases/`: new `cookbook-set-aside.md` walkthrough
  (set aside, reveal, return, offline states); executed against the
  running stack with before/after rows in the results log.
- `docs/dev/frontend-organization.md` is untouched (no new pattern).

## ESTIMATE

One session: schema column + index (~15 lines), slice + type +
facade + store flag (~60), list-pane chip + header/empty-state work
(~80 with tests), detail-pane button (~40 with tests), docs + QA use
case (~1.5h). No migration risk: `add column if not exists`, default
false, no backfill.

Refinement note: one fresh-context reviewer round (2026-12-23,
cold read + evidence audit) found 0 blockers, 6 should-fixes, 4
nits; all folded - the store-flag requirement (Data layer), the
offline reconcile mechanism (Edge cases), the mass-set-aside empty
state and unconditional revealed header (List pane), the
`setAsideOnly` test, and the chip-placement contradiction. A second
binding constraint from Jeff (set-aside recipes stay findable with
intentional effort) was folded the same day: search verified as the
discovery path, constraint pinned in the Decisions section and by a
drift-guard test.

## OPEN QUESTIONS FOR JEFF

1. Mock approval (blocking): does the treatment read right - hidden
   from the default list + reveal chip, rather than grey-in-place?
2. Naming: "Set aside" as the user-facing label (mock uses it) - or
   prefer "Not worth another attempt", "Shelved", "Archive"?
3. AnyList migration: the disliked-but-never-cooked imports will need
   a manual tap each (nothing auto-demotes them). Is one-tap-per-
   recipe acceptable, or is a bulk-review pass wanted later?
4. Should the model (chat tools) eventually learn the set-aside
   state (e.g. so meal suggestions skip those recipes)? Scoped out
   of v1; noting so it is a decision, not an oversight.

## DECISIONS

- Explicit user action over any automatic rule (2026-12-23, from the
  desk thread + dispatch): the UNDECIDED constraint is honored by
  construction, and ratings conflating like/retry make threshold
  rules silently wrong.
- Hide-and-reveal over opacity-in-place: structural noise removal,
  pagination-coherent server-side filtering, mirrors the proven
  `threads.archived` pattern.
- Not versioned, no `updated_at` bump: workflow state, identical to
  the bookmark flags.
- Search and the LLM tools see all recipes unchanged: historical
  records must stay findable, and the de-emphasis is presentation,
  not data policy. This carries the second binding constraint
  explicitly (2026-12-23, Jeff on the bd2b13e5 thread): set-aside
  recipes stay findable with intentional effort - the reveal chip
  and search are the discovery paths, and search filtering set-aside
  rows anywhere (ILIKE side, semantic RPC, or a future client-side
  post-filter) would violate it.
