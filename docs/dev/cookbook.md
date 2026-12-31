# Cookbook

Personal recipe store. Recipes are authored in Cooklang (a small
recipe markup language: `@ingredient{amount}`, `{} timers`, `==
Section ==`; see the spec note under Gotchas), persisted to
Supabase, exposed to the LLM via tool calls, and rendered in an
inline panel plus a drawer tab. Storage and tools copy the memory
feature's table and tool shapes; the UI
follows the Settings screen's shell conventions (the shared panel
layout, escape-to-close, click-outside behavior - listed under
Files below).

## Role in the app

The cookbook is a staging area for recipes the user wants to capture,
tidy, and cook from. Intentionally narrow on recipe mechanics - no
meal planning - but it feeds the in-app grocery list: every recipe's
detail pane carries per-ingredient checkboxes that push items onto
the Groceries drawer tab (see
[`./grocery-list.md`](./grocery-list.md)). The model can read,
write, and edit recipes via tools; the user can do the same via the
Cookbook panel. Recipes can also be cooked at a scale (the
multiplier on the detail pane; see "Scaling" below) - a founding
version of the cookbook excluded servings scaling on the theory
that the apps recipes get copied into (the "transfer targets":
shopping-list apps like AnyList) did their own arithmetic; the in-app
grocery bridge and cooking mode made that exclusion wrong.

Storage layout follows `memories` deliberately - recipes are
user-owned notes that the LLM can also author, same row-level
security posture, same "freeform text column as source of truth"
philosophy. Embeddings pipeline added later (see "Embeddings"
below) for the drawer-side recipe search; the LLM tool path
(the recipes tool's list op) still uses ILIKE-on-title and is
unaffected.

## Files

- `supabase/functions/_shared/cooklang-parse.ts` - the inline Cooklang
  parser (`parseCooklang` + the `Recipe` / `Step` / `Ingredient` types).
  Deliberately no upstream dep. Lives in the shared folder because the
  the recipes tool's save op runs it to validate submissions (see
  `cooklang-validate.ts` below); the browser reaches it only through
  `src/lib/cooklang.ts`.
- `supabase/functions/_shared/cooklang-validate.ts` - `validateCooklangSource`, the authoring-mistake checks the save op
  runs before writing (both the create and edit forms). A non-empty result refuses the
  write and hands the model the list. See the "Save-time validation"
  gotcha.
- `supabase/functions/_shared/cooklang-render.ts` - the renderer
  module: the three projections (HTML, plain text, markdown) plus
  the TOC helper and their shared helpers, imported by BOTH runtimes.
  The browser reaches it through `src/lib/cooklang.ts`'s re-exports;
  the edge reaches it directly - the recipes tool renders the
  `rendered_markdown` preview the save response (and the get op's
  `preview: true` read) returns. Pure string builders, Deno-clean by
  contract. Also owns the mention linkify pass and the by-name row
  dedupe the cooking drawer shares (see "Ingredients drawer" below).
- `supabase/functions/_shared/cooklang-number.ts` - the cooklang
  number grammar (`parseCooklangNumber`, `splitCooklangRange`, the
  vulgar-fraction glyph table): what counts as an amount or range in
  quantity/duration text. One definition for both runtimes - the
  scaler and the renderer's timer-total machinery must agree.
  `src/lib/cooklang-scale.ts` imports it and re-exports it, so the
  browser's import surface is unchanged.
- `src/lib/cooklang.ts` - the browser's single Cooklang import surface:
  re-exports the parser and validator from `$shared/*` and the
  renderers from `$shared/cooklang-render.ts`. Exports `parseCooklang`,
  `recipeToHtml`, `cooklangToHtml`, `recipeToc`, `recipeToPlainText`,
  `recipeToMarkdown`, and the size constants the tools and the panel
  share. `recipeToc` is the third projection of the parsed AST
  (alongside
  the HTML and the export renderers): it returns the detail pane's table
  of contents (Ingredients + Instructions, each with a sub-entry per
  rendered section). Its link ids and the `<h3>` / `<h4>` ids
  `recipeToHtml` stamps both come from one private `tocHeadingId` helper,
  so a jump link can never point at a heading the renderer didn't emit.
- `src/lib/cookbook-store.svelte.ts` - module-level `$state` for the
  recipe list. Holds the paginated "All recipes" window (`recipes`,
  `offset`, `hasMore`, `loadingMore`, `sort`), the complete `upcoming`
  / `favorites` bucket arrays, the topic selection, and the vocabulary.
  `loadRecipes` reloads page one (current sort + topic filter) and
  refetches the buckets; `loadMoreRecipes` appends the next offset
  page. The bridge between the tool layer and the UI is a window
  `CustomEvent` (`nak:recipes:changed`) so tools stay UI-unaware - its
  handler calls `loadRecipes`, i.e. a tool mutation resets the list to
  the top rather than trying to patch a row in the middle of a page.
- `src/lib/tools/recipe*.schema.ts` - the recipe tools' wire
  schemas (name, description, JSON Schema parameters). Schema only;
  the browser never executes a recipe tool.
- `supabase/functions/venice/tools/recipes.ts` (the recipe combination
  tool - one op-switch def over list / get / save / delete),
  `recipe_photos.ts` (the photo combination tool - one op-switch
  def over attach/remove/reorder/label), and
  `recipe_records.ts` (the cooking-log combination tool - one
  op-switch def over list / get / search / create / update /
  delete) + `_recipe_record_helpers.ts` (the shared normalizers) -
  the implementations, dispatched function-side against the admin
  client (the service-role Supabase client).
  `_recipe_helpers.ts` holds `readRecipePhotoMeta`, the "newest
  version's link set" read that the get op and the save tool's edit
  form both answer photo questions with. Mutating tools reach the UI
  through the realtime relay, not a direct `emitCookbookChange` - see the
  relay gotcha below.
- `src/lib/supabase.ts` - `Recipe`, `RecipeVersion`, `RecipePhoto`,
  `RecipePhotoMeta`, `RecipePhotoInput`, and `RecipeRecord` types +
  `createRecipe /
  updateRecipe / deleteRecipe / getRecipe / listRecipes /
  listRecipesPage / listUpcomingRecipes / listFavoriteRecipes /
  listRecipeVersions / getRecipeVersion / revertRecipe /
  upsertRecipeImage / uploadRecipeImageObject / listRecipePhotos /
  listRecipeVersionPhotoInputs`
  methods, plus the recipe-record slice (`listRecipeRecords /
  createRecipeRecord / updateRecipeRecord / deleteRecipeRecord /
  countRecipeRecords / fetchRecipeTitles / searchRecipeRecords`).
  Lives between the memory methods and the background-worker
  pipeline block.
  `createRecipe` / `updateRecipe` go through the
  `recipe_create_with_version` / `recipe_update_with_version` RPCs
  so the parent row, the history snapshot, and any photo links land
  in one transaction. Both versioned RPCs accept a parallel-indexed
  `p_image_labels text[]` alongside `p_image_ids` so a save lands
  the photo set, ordering, AND captions atomically - the browser's
  photo edits ride the `photos: RecipePhotoInput[]` param on those
  RPCs, not dedicated photo verbs. The dedicated
  `recipe_attach_photos` / `recipe_set_photo_labels` RPCs exist for
  the edge function's `recipe_photos` combination tool (attach /
  remove / reorder /
  label), which writes against the service role; the caption-edit
  verb is its label op.
- `src/screens/Cookbook.svelte` - three-pane inline panel (list, detail,
  edit; it renders in the chat shell's main area, not a modal).
  Mirrors `Settings.svelte`'s shell / escape / click-outside-
  to-close conventions; styles scoped locally rather than added to
  `styles.css` because the panel is an island. The detail pane parses
  the recipe once and feeds both `recipeToHtml` and `recipeToc` off the
  result; the TOC renders as a `<nav class="cookbook-toc">` above the
  rendered body, and a click resolves the target heading by id within
  the bound render container (`detailRenderEl`) and `scrollIntoView`s it.
  The TOC is gated on `recipeTocVisible(...)` so a one-block
  recipe doesn't show a lone link.
- `src/lib/ui/recipe-detail.ts` - pure UI-behavior primitives for the
  detail pane (`recipeSourceLine`, the lightbox carousel helpers, the
  photo-strip aria labels, and `recipeTocVisible` - the "is the TOC
  worth showing" threshold, kept out of the renderer because it's a
  presentation threshold, not part of the document structure).
  Unit-tested at `tests/recipe-detail.test.ts`.
- `src/lib/ui/active-sessions.ts` - pure primitives for the two
  live activities that persist in `UserSettings.activeSessions`:
  cooking sessions (this screen) and the grocery shopping trip (see
  [`./grocery-list.md`](./grocery-list.md)). Owns the expiry policy
  (`isSessionKeyActive`: same local calendar day, cooking sessions
  additionally capped at `COOKING_SESSION_MAX_AGE_HOURS` = 6), the
  expired-entry prune, the map mutators (`withShoppingTrip`,
  `withCookingSession`, `withUsedIngredient`), and the
  cooking-mode copy. The wire shape + coercer live in the settings
  boundary (`supabase/types/settings.ts` `ActiveSession` /
  `coerceActiveSessions`); the read-modify-write IO is
  `updateActiveSessions` in `supabase/settings.ts`. Unit-tested at
  `tests/active-sessions.test.ts`.
- `src/lib/ui/cookbook-screen.ts` - the screen-scoped UI primitives
  for Cookbook.svelte (named `-screen` because the cookbook domain
  already owns the nearby names - `cookbook-store.svelte.ts`,
  `cooklang.ts`, `recipe-limits.ts`): routed-recipe resolution against
  the loaded store sets and the by-id fallback fetch, the edit-form
  draft seeds and the ordered first-failure-wins validation checks +
error copy, the photo-draft
  lifecycle (pick gates against the photo cap / images-only / size
  rules, reorder, the `{id, label}` save payload), the auto-generated
  rating and revert change messages, the History panel's summary label
  and row states, and the action-bar / bookmark button copy.
  Unit-tested at `tests/cookbook-screen.test.ts`.
- `src/lib/cooking-drawer.svelte.ts` - the cooking drawer's singleton
  rune (`open` / `selectedName` / `open(name?)` / `close()` /
  `toggle()`). Same pattern as `extractedTextDrawer.svelte.ts`; the
  selection is the drawer's single "where was I" highlight and EVERY
  close path wipes it. Unit-tested at `tests/cooking-drawer.test.ts`.
- `src/lib/ui/cooking-drawer.ts` - pure row descriptors for the
  drawer (`ingredientDrawerRows`): the by-name deduped ingredient
  rows from the SCALED recipe, carrying qty / approx / optional /
  note / selected. Unit-tested at `tests/cooking-drawer.test.ts`.
- `src/components/IngredientsDrawer.svelte` - the drawer component
  (static legend rows, empty state, footer hint, Escape/backdrop/
  close-X), mounted by Cookbook.svelte; reads the rune, renders from
  the rows prop.
- `tests/cooklang-mentions.test.ts` - the mention linkify's matching
  rules (whole-word, longest-first, plural tolerance, the pinned
  non-matches).
- `src/lib/supabase/recipe-records.ts` - the recipe-records domain
  slice of the data layer: record CRUD, the filtered listing (date
  range, tags AND, outcome), the two legs of the cross-recipe search
  merge (vector RPC + ILIKE-on-content, deduped by id, capped), the
  delete-confirm head count (`countRecipeRecords`), and the batched
  title lookup (`fetchRecipeTitles`). Row type + coercer live in
  `./types/cookbook.ts`; the facade delegates one-for-one.
- `src/lib/ui/recipe-records.ts` - pure UI-behavior primitives for
  the Records section (see "Records" below): the per-recipe retention
  map reducer behind the offline degradation, browse-filter mapping,
  outcome chip labels/classes + selector options, date formatting,
  content previews, tag parse/serialize, cross-recipe search-hit
  labels ("(deleted recipe)" / "couldn't load"), expanded-row
  affordances, and export filename slugs. Unit-tested in
  `tests/recipe-records.test.ts` (DOM-free).
- `src/lib/recipe-records-search.ts` - the embed-the-query wrapper
  (`searchRecipeRecordsSemantic`): embeds via the Venice embedding
  API with a silent
  ILIKE-only fallback, then delegates to the facade's
  `searchRecipeRecords`. Service + abort signal are injected (no
  `app` import), so the component stays embed-free and
  supersede-able (a newer search aborts the in-flight one).
- `src/lib/recipe-records-export.ts` - the recipe-typed export module
  (sibling of `wiki-export.ts`): a single record as Markdown with
  date/tags/outcome front matter, and the recipe + records ZIP
  (`recipe.md` + one `records/` entry per record, numeric-suffix
  collision dedup). Download/zip touch the DOM + fflate; the builders
  are pure.
- `src/components/RecipeRecords.svelte` - the Records section mounted
  by Cookbook.svelte below the History panel. Composition + DOM glue;
  every decision lives in the primitives module next door. See
  "Records" below.
- `src/screens/Chat.svelte` - drawer tab switcher (`drawerTab`),
  Recipes list rendering, footer book icon, Cookbook panel mount,
  `COOKBOOK_CHANGE_EVENT` listener in `onMount`, and the
  recipes-table realtime relay (`subscribeToRecipeChanges` ->
  `emitCookbookChange`) that publishes the event when a server-side
  recipe write lands. Also hosts the `recipe_records` relay
  (`subscribeToRecipeRecordChanges` -> `emitRecipeRecordChange`) for
  the Records section's realtime refresh - see "Records" below.
- `src/components/RecipeList.svelte` - the sidebar listing
  rendered by the Recipes drawer tab. Owns the search input, the
  sort selector (bound to `cookbook.sort`), the topic-filter
  dropdown mount, the debounced embed-then-search round trip with
  abort-controller cancellation of in-flight searches, an `$effect`
  that reloads page one
  whenever the sort or topic filter changes, and the buckets-plus-
  main-list markup with an infinite-scroll sentinel at the tail of
  the "All recipes" list (browse mode only). Composition-only:
  every UI-behavior decision lives in the primitives module next
  door.
- `src/lib/ui/recipe-list.ts` - pure UI-behavior primitives for
  the recipe sidebar. `isSearching(query)`,
  `pickVisibleRecipes(args)` (client-side topic filter over the
  capped search results on search; the server-sorted, server-topic-
  filtered page window rendered verbatim on browse - no client
  re-sort, which would disagree with the server's page boundaries
  mid-scroll), `pickUpcomingRecipes` and `pickFavoriteRecipes`
  (topic filter + recency sort over the complete bucket arrays,
  empty during a search), `matchesTopicFilter(recipe, selected)`
  (the client-side topic predicate, used for the search results
  and the buckets - the paginated "All recipes" list filters
  server-side instead, since a partial page has to be narrowed
  before it is sliced), and `computeListView(args)` returning a
  tagged union for the listing area's 5-state render decision
  searching (scanner), search-error, loading (scanner), empty,
  list). The
  `SEARCH_DEBOUNCE_MS` and `RECIPE_SEARCH_LIMIT` tunables also
  live here. Unit-tested at `tests/recipe-list.test.ts` with
  plain vitest. The sort itself (updated / rating / alphabetical)
  is pushed into the Supabase query, NOT computed here.
- `src/lib/actions/infinite-scroll.ts` - shared Svelte `use:`
  action wrapping an IntersectionObserver; fires `onHit` when the
  sentinel nears the viewport. Used by the RecipeList, MemoryList,
  and WikiList sidebars to page their browse lists.
- `src/styles.css` - `.sidebar-nav`, `.recipe-drawer-list`,
  `.recipe-drawer-footer`. The nav section reuses `.thread` and
  `.thread-row` for the button chrome and lives with the rest of
  the sidebar styles.

## Entry points

- **Footer book icon** in the sidebar -> opens the Cookbook panel on
  the list pane.
- **Recipes tab** in the drawer -> lazy-loads the list (first click
  fetches from Supabase; subsequent switches are free). Clicking a
  row opens the Cookbook panel on the detail pane for that recipe
  via the routed-recipe resolution (`route.recipe` from
  `src/lib/routing.svelte.ts`).
- **LLM tool calls** - the `recipes` combination tool (save =
  create-or-edit, list, get, delete),
  grouped into the `cooking` toolbox. Every tool is declared on
  every request (no gating); the model calls them directly.

## Data model

- `public.recipes` table (see `supabase/schema.sql`):
  - `id uuid`, `user_id uuid`, `title text not null`,
    `source text`, `source_url text`, `cooklang text not null`,
    `rating smallint` (null = unrated; check constraint enforces
    1-5), `upcoming boolean not null default false`,
    `favorite boolean not null default false` (both are workflow
    bookmarks - see "Bookmark flags" below),
    `back_burner boolean not null default false` (workflow state -
    see "Back burner" below), `created_at`, `updated_at`.
  - Indexes: `recipes_user_updated_idx (user_id, updated_at desc)`;
    partial `recipes_user_upcoming_idx (user_id) where upcoming`,
    `recipes_user_favorite_idx (user_id) where favorite`, and
    `recipes_user_back_burner_idx (user_id) where back_burner` to
    keep the "list upcoming" / "list favorites" / "reveal back
    burner" paths cheap while most rows aren't flagged. `recipes_user_title_unique` - a unique index
    on `(user_id, lower(btrim(title)))`: duplicate titles read as
    bugs (two cards that drift apart as one gets edited), and the
    uniqueness key is what the save op's natural-key
    dedup probes against - an exact-title create routes to that
    recipe's update, a near-match is refused with candidates named.
    Enforced as an index because Postgres only accepts expressions in
    index form. (The check constraint
  `recipes_scale_check` bounds the column to (0, 20].)
  - RLS: four self-scoped policies ("self-*" = each policy checks
    `user_id = auth.uid()`; one per verb: select / insert / update /
    delete),
    same shape as `memories`.
  - **Bookmark flags** (`upcoming`, `favorite`): not in
    `recipe_versions`. Toggled via
    `SupabaseService.setRecipeUpcoming(id, upcoming)` and
    `setRecipeFavorite(id, favorite)`, which do direct table updates
    bypassing `recipe_update_with_version` - both are workflow
    state, not content, so they do not write version rows and do not
    touch `updated_at` (so the recency sort stays stable across
    toggles). The two flags are independent. The drawer's
    `RecipeList.svelte` renders an "Upcoming" section at the top
    from the complete `cookbook.upcoming` array (fetched whole by
    `listUpcomingRecipes`), then a "Favorites" section below it
    from `cookbook.favorites` (`listFavoriteRecipes`). These are
    fetched separately from the paginated "All recipes" list
    precisely because they must be complete - a flagged recipe that
    lives past the loaded page window would otherwise vanish from
    its bucket. The partial `recipes_user_upcoming_idx` /
    `recipes_user_favorite_idx` indexes keep those whole-bucket
    fetches cheap. Rows in either section ALSO appear in their
    natural position in the main "All recipes" listing below (the
    duplication is intentional - the user wants both "what's
    bookmarked" and "where it lives normally"). The LLM tools do
    NOT expose a way to toggle either flag - both are strictly
    user-driven UI affordances, surfaced via the cart and
    thumbs-up icons in `Cookbook.svelte`'s detail action bar.
  - **Back burner** (`back_burner`): same workflow-state discipline
    (no version row, no `updated_at` bump) via
    `SupabaseService.setRecipeBackBurner(id, backBurner)`, set ONLY
    by the user's manual detail-pane toggle (the archive-box icon).
    Nothing automatic reads rating or cook history to set it - the
    UNDECIDED constraint: an unrated or never-cooked recipe can
    never be demoted by data. The flag removes the recipe from the
    DEFAULT paged list (`listRecipesPage` adds
    `.eq('back_burner', false)` server-side when
    `backBurnerOnly` is false, `.eq('back_burner', true)` for the
    revealed view - the filter must stay server-side so page
    boundaries stay coherent) and never from anything else: search
    (`searchRecipes`, both ILIKE and semantic sides) never filters
    on the flag, the Upcoming / Favorites bucket fetches don't
    filter on it (an explicit bookmark outranks the back burner),
    and the LLM recipe tools see the whole cookbook unchanged. The
    revealed state lives in the cookbook store
    (`backBurnerRevealed`) so every refetch trigger (realtime
    relay, re-online, tool completion) re-issues whichever view is
    active instead of kicking the user back to the default list.
    The store also lazily fetches a back-burner head count
    (`countBackBurnerRecipes`) when the default page-1 load comes
    back empty, so the list pane's empty state can say "N recipes
    on the back burner" instead of lying "No recipes yet".
- `public.recipe_versions` table (see `supabase/schema.sql`):
  - `id uuid`, `recipe_id uuid` (FK to `recipes`, on-delete cascade),
    `user_id uuid`, `title`, `source`, `source_url`, `cooklang`,
    `rating smallint`, `change_message text not null`, `created_at`.
  - Indexes: `recipe_versions_recipe_created_idx (recipe_id,
    created_at desc)` for the History panel; `recipe_versions_user_idx
    (user_id)` for fast RLS evaluation.
  - RLS: select + insert self-* policies only. Versions are
    immutable - no update or delete policy. A cascade delete from
    `recipes` is the only way a version row leaves the table.
- `public.recipe_images` table (see `supabase/schema.sql`):
  - `id uuid`, `user_id uuid`, `sha256 text` (64-char hex),
    `mime_type text`, `size_bytes int`, `storage_path text`,
    `created_at`. Unique on `(user_id, sha256)` for per-user dedup.
  - Bytes live in the private `recipe-images` Storage bucket at the
    content-addressed key `<user_id>/<sha256>` (`storage_path`).
    `listRecipePhotos` resolves a display `url` (a signed bucket URL).
    The migration off the old base64 `data` column is complete - see
    [`./file-storage.md`](./file-storage.md).
  - RLS: self-* select / insert / delete; no update (rows are
    immutable - byte changes mean a different sha256, which means a
    different row).
- `public.recipe_version_images` table (see `supabase/schema.sql`):
  - `recipe_version_id uuid` (FK cascade to `recipe_versions`),
    `image_id uuid` (FK to `recipe_images`), `user_id uuid`,
    `position int`, `label text` (nullable), `created_at`. Composite
    PK on `(recipe_version_id, image_id)`.
  - Indexes: `recipe_version_images_image_idx (image_id)` for the
    orphan-GC trigger's reverse lookup;
    `recipe_version_images_user_idx (user_id)` for RLS.
  - RLS: select + insert self-* policies only; deletes flow through
    the cascade from `recipe_versions`.
  - `label` is the optional photo caption, scoped to this version's
    link. Per-version (link-level) so a label change creates a new
    version like any other photo edit, and revert restores the
    captions a snapshot held. Empty / whitespace-only labels
    normalise to NULL on the wire so "no caption" reads
    consistently across the read path. Labels are not unique - two
    photos on a recipe can share a caption, or have none.
  - Orphan reclamation is an idempotent server-side sweep (the
    `recipe-image-gc` edge function + cron), not a trigger. It
    deletes any `recipe_images` row with no link AND its bucket
    object - catching both delete-side orphans (last link removed,
    e.g. via a recipe-delete cascade) and insert-side orphans (a row
    upserted but never linked). The `list_orphan_recipe_images` /
    `delete_orphan_recipe_images` RPCs back it; the delete re-checks
    "still no link" to skip a row re-linked mid-sweep. Replaced the
    old `gc_orphan_recipe_image` AFTER DELETE trigger, which could
    only delete the row (never the Storage object) and never caught
    insert-side orphans. See
    [`./file-storage.md`](./file-storage.md).
- Parsed shape (`_shared/cooklang-parse.ts::Recipe`): `{ metadata, steps,
  ingredients, cookware, timers, sections }`. The DB stores raw
  source; the parsed shape is re-derived at read time.

## Contracts

- `parseCooklang(src: string): Recipe` - never throws. Malformed
  input produces a partial result; callers detecting emptiness check
  `steps.length === 0`.
- `cooklangToHtml(src: string): string` - parses + renders a scoped
  HTML fragment (no root wrapper). Classes prefixed `cook-` so host
  CSS can style without nesting selectors. The Ingredients /
  Instructions `<h3>`s and their section `<h4>`s carry `id`s
  (`cook-ingredients`, `cook-instructions`, `cook-<block>-sN`) so the
  TOC can scroll to them; Cookware is not a TOC target and stays
  id-less.
- `recipeToc(recipe: Recipe): RecipeTocEntry[]` - the detail pane's
  table of contents: `[{ id, label, sections }]` for Ingredients and
  Instructions (whichever have content), each `sections` entry one
  rendered section heading. Ids match the renderer's heading anchors
  by construction (shared `tocHeadingId`). Cookware is omitted on
  purpose - it's a flat aside, not a navigation destination.
- `recipeToPlainText(title: string, recipe: Recipe): string` - AnyList-friendly export. Title + ingredients list + numbered
  instructions. Cookware omitted by design (shopping-list apps don't
  accept pots as items).
- `recipeToMarkdown(title, recipe, { source?, sourceUrl?,
  ingredientMentionMarks? }): string`
  - human-readable markdown export aimed at notes apps and issue
  trackers. Same structural pieces as the plain-text export plus a
  source link, `>> key: value` metadata as bolded bullets, and the
  cookware list (which the markdown target wants and the plain-text
  target deliberately strips). Content (title, step text, ingredient
  names, metadata values) is emitted verbatim - any inline markdown
  the LLM left in the recipe round-trips, by design.
- **The tool preview contract.** Every successful `save` response
  (create, update, and the natural-key-matched update) carries
  `rendered_markdown`: `recipeToMarkdown` over the READ-BACK row -
  never the raw patch, so the preview describes state the tool
  actually saw. The `recipes` get op returns the same field nested
  under `recipe` when called with `preview: true` (default off -
  the preview roughly doubles the response). Because the edge renders
  through the SAME shared module the detail pane uses, the model's
  preview and the cook's pane agree by construction - there is no
  read-path normalization to replicate. A render can never throw
  (the parser never throws; the renderer is pure string building),
  so the preview adds no failure mode to the write path.
- **Model-side mention markers.** The preview turns on
  `ingredientMentionMarks`, which appends a trailing `[ing]` marker
  (space-separated from the word) to every ingredient-name mention
  in the instruction prose (the
  `markIngredientMentions` matcher - the raw-text twin of the HTML
  linkify pass: whole word, longest name first, plural consumed,
  possessive `'s` left outside, names from the same
  `dedupeIngredientRowsByName` list). The marker shows the model
  which words are tappable mentions on a phone. Model-side only:
  the user-facing exports (Copy-as-Markdown, the Records ZIP) leave
  the flag off and render byte-identical to before, and the app's
  HTML path (the `.cook-ing-mention` spans + long-press) is
  untouched. The tool schema's description carries the legend, so
  the model knows the marker's meaning without guessing.
- `MAX_RECIPE_COOKLANG_CHARS = 20_000`, `MAX_RECIPE_TITLE_CHARS = 160`
  - shared between the tools and the panel so schema validation
  agrees everywhere.
- Tool contract follows the standard `ToolDef` (see `./tools.md`).
  The tools run function-side, so a mutation reaches the UI through
  the `recipes` realtime relay rather than an in-process notify call.
- A mutating tool's response must describe state it actually read
  back, not the shape the caller asked for. See the echoed-row gotcha
  below for the two fields this went wrong on.
- **The rating is user-only.** The save op accepts no `rating`
  argument and always passes `p_set_rating: false`; a call that
  carries one is rejected with an explanatory error. The rating is a
  user evaluation of a cooked dish, so it moves only through the UI
  paths - the star control on the recipe card and the edit form - which reach `updateRecipe` directly. The save op is the same: no
  `rating` argument, `p_rating: null` on every create, and the same
  explanatory rejection if one shows up.

## Versioning

Every create and every update writes one immutable snapshot into
`recipe_versions` along with a `change_message` describing the edit.
Two writes per mutation, one transaction: both
`recipe_create_with_version` and `recipe_update_with_version` are
plpgsql RPCs, so either both rows land or neither does.

`change_message` is required at the `SupabaseService.createRecipe` /
`updateRecipe` layer (and on the save tool's edit form, where a meaningful delta
description exists). The save op is the one exception: a
save is always a recipe's first version, so an omitted message has no
delta to describe and the tool defaults it to `"Initial version"`
(matching the backfill seed's naming) rather than bouncing the model
with an error - the model routinely forgets the field on a brand-new
recipe. The default lives in the tool, not the service method, so
non-LLM callers (revert, the panel edit form) stay strict.

The shape is **denormalized cache + immutable log**: the `recipes`
row stays the canonical-current state, and `recipe_versions` is the
audit trail. Hot reads (list pane, detail render, drawer tab) keep
their one-table projection; the History panel is a cold path that
fetches `recipe_versions` lazily on first detail-pane open.

**Why both** (instead of a `current_version_id` pointer on
`recipes`): every existing read path projects directly off `recipes`
and `cookbook.recipes[]` is denormalized in the store too. A
pointer would force a join on every read for no user-visible win,
since History only matters when the user opens the panel. The
duplicate bytes per snapshot are trivial at single-user cookbook
scale (a typical recipe is 1-3 KiB; even a hundred edits is well
under a megabyte).

**Atomicity**: `recipe_update_with_version` takes a `for update`
lock on the parent row before snapshotting, so concurrent writers
(the user editing in the panel while the model also calls
the save tool's edit form) serialize. The first writer commits its snapshot;
the second sees the post-first-commit state and snapshots that. No
gaps in the history chain, no surprise overwrites.

**No revert RPC**: revert is a normal update whose patch happens to
come from a past version row. `revertRecipe` reads the snapshot
plus the version's photo link list, then calls `updateRecipe` with
that content (including `image_ids`). The revert itself becomes a
new version row carrying the restored photo set, so a misclick is
recoverable.

**No history LLM tools** (deliberately): the model has no
`recipe_versions_list` or `recipe_revert` tool, only the existing
the `recipes` combo / etc. History viewing and revert
are user-directed UX flows; letting the model revert without an
explicit user prompt is a footgun without a clear win. The model
can already author whatever content it wants via the save tool's edit form,
and the user has revert in the panel. Revisit if a need surfaces.

**Backfill**: existing recipes that predate the rollout get one
"Initial version (backfilled)" row inserted at sync time. The seed
is idempotent (`not exists` predicate), so re-running `mise run
sync` is a no-op.

**Retention**: unbounded by design. The cookbook is small and the
user opted in to keeping every revision so the History panel reads
as a complete diary.

## Scaling

The multiplier on the detail pane's action bar: 0.5x / 1x / 1.5x /
2x, or a validated custom decimal (0-20 bound, decimal point only).
One transform scales a parsed recipe at read time
(`scaleRecipe`, `src/lib/cooklang-scale.ts` - amount strings are
parsed, multiplied, and re-formed; the scaled view feeds the detail
render, TOC, grocery checkbox bridge, and cooking mode). Timers,
cookware, and step prose are never touched (doubling a recipe does
not double the bake time; amounts do not appear in prose anyway - the tokenizer replaces ingredient tokens with bare names).
Number form follows the unit: metric renders the exact decimal
(never rounded, never badged); everything else renders fractions
snapped to the nearest denominator in {2,3,4,8} - "within 1/24"
means the rounding tolerance - with a `preciseQty` badge on the
scaled ingredient when the display moved off exact. The badge's
click is tap-isolated (a note strip on mobile, a hover title on
desktop): the badge sits
inside the grocery checkbox's `<label>`, so the detail pane's
delegated click handler intercepts the badge click before the
`<label>` would forward it to the checkbox).
The number grammar (`parseCooklangNumber`) also reads Unicode
vulgar-fraction glyphs, alone or after a whole number (`1½` /
`1 ½` shapes) - model-authored recipes emit them (prod: Firm
Tack's `@Toasted wheat germ{1½%tbsp}`), and before the glyph
support those amounts silently passed through every scale
unchanged.

- **Storage**: the `recipes.scale` column, bookmark-flag
  discipline (no version row, no `updated_at` bump, outside every
  trigger, `setRecipeScale` beside the bookmark setters; named
  `recipes_scale_check` bounds it to (0, 20]).
- **Model invisibility is a contract**: the recipes tools select
  columns by name and never carry `scale`; the get op's select and
  the versioned-write RPC echoes are pinned by tests
  (`supabase/functions/tests/recipe_tools.test.ts` Deno-side,
  `tests/cookbook-tools.test.ts` schema string-scan). The model
  reasons about recipes at authored size; a scaled amount read back
  into its context would be treated as the real one.
- **The interstitials** (both inline strips, NOT `window.confirm` - WebKit suppresses it in the async context the scale write
  settles in):

  - D1 (the grocery-update dialog) asks whether to update the
  recipe's on-list
  grocery items when the scale changes. Yes rewrites each open
  entry's amount from the recipe's SCALED ingredients by
  normalized-name match (`groceryRescalePlan`) - never from the
  entry's stored text, whose provenance is mixed - after draining
  in-flight checkbox writes. Products it cannot match are
  reported to the user.
  - D2 (the copy dialog) asks original-vs-scaled on Copy as text
  / Markdown at non-1
  scale; the records ZIP export stays authored-size.

- **Edit pane and History stay unscaled**: you edit and view the
  authored source, not a projection.
- Offline follows the bookmark pattern: the control disables, and
  a scale-only change never refreshes the cached copy (the
  reconcile compares `updated_at`); the cached recipe carries its
  old scale until the next online detail open heals it.

## Cooking mode

"Make this now" on the detail pane starts a per-recipe **cooking
session**; while it is active, the ingredient checkboxes change
meaning - checked = "used in this session", NOT "on the grocery
list" - and the grocery bridge is fully bypassed (no product
revive/create/delete, no grocery events). An "N of M used" counter
renders beside the toggle and the **Add all to grocery list** button
hides (the mode exists so checkbox taps stop touching the list;
a batch-add button would contradict that). "Done cooking" ends the
session and clears the marks; starting always begins fresh.

- **Persistence**: the session lives in
  `profiles.settings.activeSessions` under the key
  `cooking:<recipe id>` (`{ startedAt, used[] }`), so progress
  survives a reload or a PWA eviction mid-cook; the sessionStorage
  alternative was rejected because the browser evicts session
  storage on memory pressure, losing the cook mid-recipe. Several recipes
  cook at once, one map entry each (main + side).
- **Marks are OPTIMISTIC and serialized** (the same fix the
  at-store check-off rebuild used for the same lost-tap problem): a
tap
  flips the row the instant it is tapped, and the write persists
  through the session-map queue below. When writes settle they
  apply latest-tap-wins, so an older write landing late never
  flips a row back over a newer tap. A no-op write (the
  session entry is gone: ended, expired, or a stop queued ahead) or
  a failed write rolls the row back to fetched truth; a double
  failure (write AND refetch) strands the flip until the next
  successful write. Reads and writes ride the shared 15s request
  bound (`src/lib/request-timeout.ts`) - a hung request must not
  stall the queue or leave a row stuck.
- **Expiry is read-side only**: midnight, or after 6 hours,
  whichever first - an abandoned entry just reads as inactive and
  the next session-map write prunes it (`pruneExpiredSessions`
  folded into every mutator). No cron, no cleanup write.
- **The shared map**: the shopping trip shares the settings key, so
  every write goes through `updateActiveSessions` - which now
  SERIALIZES a client's mutations through a per-client promise
  chain (WeakMap on the client instance): the merge RPC is atomic
  per top-level settings key, but `activeSessions` is one such key,
  so overlapping read-modify-write cycles used to converge
  last-write-wins within the map - the rapid-mark stomp (now
  fixed). The chain
  makes each mutate closure see every earlier write; a failed
  mutation rejects only its own caller. Every caller goes through
  the helper; nobody composes the map from a stale read. Two
  devices marking concurrently still last-write-wins; accepted
  (single user, rare, recoverable by re-tapping) - and no realtime
  relay covers `profiles.settings`, so a mark lost to another tab's
  write shows optimistically checked in that tab until its next
  settings read.
- **Apply-time currency guards**: every session-map apply checks the
  recipe id against the open pane, and the session-load fetch skips
  its apply when a session-map write settled while it was in flight
  (its read was pre-write). Switching recipes mid-write stamps
  nothing across recipes.
- **Renderer stays unaware**: cooking mode reuses the exact
  `ingredientCheckboxes` markup; the sync effect branches on
  `cookingActive` (checked state from the used set, `.cook-used`
  strikethrough class on the row, `usedIngredientAriaLabel` swap)
  and the delegated change handler routes to
  `onCookingIngredientToggle`. The renderer stamps the grocery aria
  label via the shared `groceryCheckboxAriaLabel` (also used to
  RESTORE labels when cooking ends); the render container gains a
  `.cooking` class for the strikethrough CSS.
- **Used marks are keyed by row, not name.** Grocery mode keys every
  checkbox by normalized ingredient name because same-name rows
  mirror one product. Cooking mode cannot share that rule: "black
  pepper" in a spice-mix section and again in the soup are two
  things to mark used, and a name key ticks both at once. The
  renderer stamps `data-row` (ordinal across ALL checkbox rows in
  the render, numbering straight through section sub-lists) and
  the used list stores `usedIngredientKey(row, name)` =
  `<row>:<normalized name`>. The name rides along so a mid-session
  edit that shifts rows drops stale marks instead of moving them
  onto a different ingredient.
- The checkbox count in the progress line is
  `ingredientRowsForRecipe(parsedDetail).length` - built from the
  same bucket list `recipeToHtml` renders - so counter and rows
  agree by construction. `parsedDetail.ingredients.length` is wrong
  for a sectioned recipe: the flat parse dedupes across sections
  while the render dedupes within each.

## Ingredients drawer (mobile cooking aid)

A reading aid for cooking from a phone: the recipe's ingredients as
a static "map legend" that slides in from the right edge, so "how
much salt was in step 15?" doesn't cost the scroll-up-and-lose-your-
place loop. The whole feature is MOBILE-ONLY - button, mention
spans, and drawer exist only under the house breakpoint
`max-width: 720px`; desktop renders are byte-identical to before.

Three pieces:

- **The mention linkify** (shared renderer,
  `linkifyIngredientMentions`, opt-in via
  `RecipeHtmlOptions.ingredientMentions`): step prose carries no
  mention markup - the parser already replaced `@`-tokens with bare
  display names - so a linkify pass runs LAST in the step-prose
  pipeline (`esc()` -> `renderInlineEmphasis()` -> linkify) and
  wraps deduped ingredient names as
  `<span class="cook-ing-mention" data-ing="...">`. Matching rules:
  whole-word both sides ("salt" never matches "salting"; a
  possessive matches with the `'s` outside the span), longest name
  first at overlapping positions, plural tolerance on the final word
  ("tomatoes" matches "tomato", consumed INTO the span),
  case-insensitive with `data-ing` carrying the canonical row name.
  Only text BETWEEN tags matches, so the emphasis pass's
  `<strong>`/`<em>` tags are never consumed - which also pins the
  known limitation: a name straddling an emphasis tag
  (`*smoked* paprika`) gets no span. The Ingredients block, the
  Timers context line, and the past-version / edit-preview renders
  never linkify.
- **The drawer** (`IngredientsDrawer.svelte` + the
  `cookingDrawer` rune + `ingredientDrawerRows` in
  `src/lib/ui/cooking-drawer.ts`): the log drawer's exact mobile
  geometry (fixed right, full height, `min(85vw, 480px)`, z-40 over
  a z-35 dim). One COLUMN of rows - qty (muted), name (bold),
  optional tag, note line, the approx badge when the scale moved the
  amount off exact. In NORMAL mode the legend is display-only: no
  checkboxes, no strikethrough, nothing tappable. While a cooking
  session is active for the open recipe, each row grows a used-
  checkbox (see "Drawer checkboxes in cooking mode" below). Rows come
  from the same `scaledDetail` the pane renders, so the scale
  combobox moves the drawer's amounts in lockstep; they dedupe by
  lowercased name (sectioned recipes can yield twins from the
  per-section dedupe; first row wins).
- **The long-press** (a Svelte action on the live detail render
  container): a 500ms hold on a mention span opens the drawer with
  that ingredient highlighted. Slop + second-finger cancels (a
  scroll attempt), a 15ms haptic tick on fire, and the fired
  gesture's touchend preventDefaults so the synthesized click never
  falls through to the step click-highlight. A plain tap is NOT an
  opener - it falls through to the existing step highlight.

Selection lifecycle: `open(name?)` sets the single highlight,
`open()` without a name (the button path) opens unhighlighted, and
`close()` - reached from backdrop, close X, Escape, recipe switch,
Back-to-list, and the edit pane via Cookbook's lifecycle effect -
always wipes it. Reopening shows no highlight.

### Drawer checkboxes in cooking mode

While `cookingActive` (the same derived the render's checkboxes read)
the drawer's rows carry a used-checkbox: a second control over the
ONE used-state, never a second truth. `usedRows` in Cookbook.svelte
stays the only browser-side state; the drawer's checkbox is a
controlled mirror whose `checked` comes from the same set via
`ingredientDrawerRows(recipe, selectedName, cookingActive ? usedRows
: null)` and whose change handler fans out through the same
`usedMarkSync.tap` path the render's checkbox uses. Both directions
mirror live: a render check moves the drawer (the rows re-derive from
`usedRows`), a drawer check moves the render (the tap flips
`usedRows`, the render's sync effect reconciles the `{@html}` inputs),
and persistence is identical - `activeSessions["cooking:<id>"].used`,
optimistic flip + latest-tap-wins settle gate.

The join between the two surfaces is `usedKeysForName` /
`setDrawerRowUsed` (`src/lib/ui/cooking-drawer.ts`): the render keys
used-marks per ROW ordinal (`row:name`, so sectioned twins mark
independently) while the drawer dedupes per NAME. A drawer row reads
checked iff EVERY render row sharing its normalized name is used, and
toggling it flips every matching key whose state differs from the
target (tap is a toggle, so keys already in the target state are
skipped - re-tapping them would unmark them). The grocery bridge
never fires from the drawer: in cooking mode the tap path bypasses it
entirely (no product writes, no grocery events), and in normal mode
the drawer has no checkboxes at all.

Touch separation: drawer rows carry no click handlers; the checkbox
sits in its own `<label>` target, and a checkbox tap neither moves
nor wipes the long-press highlight (which only arrives via the
pre-open long-press - unreachable while the drawer is open). The used
treatment mirrors the render's idiom: line-through + muted on the row
name, checkbox chrome untouched.

## Records

The cooking log: dated entries capturing the journey - "baked it
2026-10-04, crumb came out gummy, ferment longer next time" or
"idea: brown butter variant". The recipe's cooklang is the distilled
current state and the History panel logs THAT THE SOURCE changed; a
record is one dated event about what happened when the user cooked.
Ported from the wiki records feature (see
[`./wiki.md`](./wiki.md), "wiki_records (the dated journey layer)"):
same table shape, same tool combo (`recipe_records` = one tool, one
op enum over list / get / search / create / update / delete,
landed with this section), same UI section anatomy. Full design
decisions live in
[`./plans/recipe-records-plan.md`](./plans/recipe-records-plan.md).

- **Data**: the `recipe_records` table (see `supabase/schema.sql`)
  hangs off `recipes` with `on delete cascade`; one record carries
  `date` (the day the cook happened), `content` (Markdown),
  `tags` (freeform JSONB array, GIN-indexed), an optional `outcome`
  enum (`success | mixed | failure`, null = unclassified - the one
  deliberate divergence from the wiki twin), and
  `source_conversation_id` (chat-capture provenance, set null on
  thread delete). Record writes never create version rows, never
  touch `recipes.updated_at` (the recency sort stays stable, like
  bookmark toggles), and are untouched by reverts. The recipe
  records' four embedding pieces (column, clear trigger, claim
  RPC, save RPC) + search RPC mirror the wiki records' three
  (the wiki twin has no outcome enum); the search RPC
  takes optional `p_recipe_id` / `p_outcome` so filtering happens
  before the limit.
- **The section** (`src/components/RecipeRecords.svelte`, mounted by
  Cookbook.svelte at the bottom of the detail pane, below History - reading order: recipe, then its history, then its log): add form
  (date / Markdown content / comma-separated tags / outcome selector
  with an explicit "Unclassified" option), rows (date "Mon D, YYYY" +
  outcome chip + tag chips + truncated preview) expanding to the full
  content with Edit / Export / Delete.
- **Mount contract**: the section mounts on "detail pane open AND a
  recipe id selected" - NOT inside the `{#if activeRecipe}` content
  gate, and NOT keyed by recipe id. A cross-recipe search must
  survive its first click: `activeRecipe` is undefined while the
  by-id fallback fetch resolves a recipe outside the loaded drawer
  window, and a keyed remount there would silently kill query,
  results, and highlight. Only the per-recipe log refetches. The
  pane passes its resolution state down
  (`'resolving' | 'found' | 'missing'` - `resolveActiveRecipe`
  returns null for both still-fetching and gone) and the pane's
  placeholder is the three-state `missingRecordMessage` primitive.
- **Filters**: date range + tag apply to the open recipe's log
  (server-side, via `listRecipeRecords`) and HIDE while a search is
  live (search results bypass them by design); the outcome dropdown
  renders and stays live in BOTH modes - a set outcome is passed
  into the search call, so "failures about X" works in the UI. The
  full reset/filter state matrix (what resets on recipe-id change vs
  search start vs search cleared) is pinned in the plan and encoded
  in `resetsOnRecipeChange` + the section's effects.
- **Search is cross-recipe**: the box searches every recipe's records
  (`searchRecipeRecordsSemantic` - embed via Venice with a silent
  ILIKE-only fallback, then the facade's merge). A hit on another
  recipe is annotated with that recipe's title, resolved with ONE
  batched `fetchRecipeTitles` query per result set (sticky labels: a
  miss is "(deleted recipe)" with a no-op click; a batch failure
  degrades every foreign row to "couldn't load" rather than reading
  as deletion). Clicks ALWAYS navigate (`navigate({ recipe: id })`)
  and keep the query + results alive - "failed rye bakes across
  everything" is a multi-hit journey; only date/tag reset on the
  navigation. The scroll happens after two waits: the pane's
  resolution settles and the log refetch lands; then the
  scroll-highlight marks the
  clicked hit inside the still-visible results list. Rows on other
  recipes render Export only - Edit/Delete belong to the open
  recipe's records.
- **Export**: a single record downloads as `yyyy-mm-dd-<slug>.md`
  with date/tags/outcome front matter; Export all downloads a ZIP
  holding `recipe.md` plus one `records/` entry per record (the
  cookbook's first file downloads - recipes were copy-to-clipboard
  only). Export all IGNORES the active filters/search and exports
  the full diary - a deliberate divergence from the wiki twin
  (whose Export all respects date/tag): online it issues a fresh
  UNFILTERED `listRecipeRecords` at export time, bypassing the
  retention map (whose entries hold whatever the fetch-time filters
  scoped); offline it exports the retained rows as-is.
- **Offline degradation**: records stay online-only but reads
  degrade soft. The log view renders FROM a per-recipe retention map
  kept for the session (online included), so revisiting a recipe
  whose log was fetched earlier still shows it; online map hits
  revalidate in the background; a failed revalidation keeps the
  rendered rows - only a COLD fetch failure lands the keyed
  load-error banner (the map holds `rows | 'error'` per id, so a
  failed A fetch never shows its banner under B). Offline, an
  unfetched log shows the offline-no-data line (never the "no
  records yet" empty state, which would lie); writes and the
  filter/search SUBMISSIONS disable with copy while the search box
  stays editable and clearable (clearing is a retention-map read).
  Records join no IndexedDB mirror - the relay does not call
  `syncOfflineCache`.
- **Realtime**: the section's OWN writes emit
  `nak:recipe-records:changed` directly after success (see
  `cookbook-events.ts`); server-side writes (the chat tools) arrive
  through the `subscribeToRecipeRecordChanges` relay wired in
  Chat.svelte, which publishes the same event. RecipeRecords listens
  and refetches; a live search re-runs through the same abort
  controller so a record-writing chat turn cannot thrash it.
- **Delete confirm names the log cost**: the cookbook's delete
  uses a `window.confirm` - fine here (unlike the scale dialogs
  above, this confirm is not inside the async scale-write context
  WebKit suppresses), and it gains "This deletes the recipe and
  its N
  records", with N from `countRecipeRecords` at confirm time (the
  section's loaded count can be filtered or stale; a failed count
  confirms without the clause; the Delete button disables while the
  count is in flight). With no changelog (the plan's decision 2),
  the cascade delete of the log is silent everywhere else.

## Embeddings

The drawer's recipe search runs through the same embed-then-merge
pipeline as the wiki and journal sidebars (see `./embeddings.md`).
Added after the original `recipes` design, which omitted embeddings
on the rationale that ILIKE-on-title is enough for a small
single-user cookbook. That holds for the LLM tool path - the model
knows exactly what title it wrote - but the human drawer is a
different problem: a fuzzy query like "fluffy potato side" should
find "Mashed Potatoes" by meaning.

Columns: `embedding vector(2048)`, `embedding_model text`,
`embedding_claim_holder text`, `embedding_claim_expires timestamptz`
on `public.recipes`. A `clear_recipe_embedding_on_change` trigger
nulls the embedding (and the claim) whenever `title`, `cooklang`,
or `source` change; `recipe_update_with_version` writes those
columns itself, which is what fires the trigger - no extra
clearing code needed.

RPCs: `claim_next_pending_recipe`, `save_recipe_embedding_if_claimed`,
`search_recipes_by_embedding`. Same shape as the wiki RPCs and the
same `for update skip locked` claim discipline. The recipe input
builder is the `recipes` entry in `EMBED_SOURCES`
(`supabase/functions/_shared/embed-input.ts`), drained by the
server-side backfill alongside the registry's other sources
(`recipe-records` joined for the Records feature - see "Records"
below).

Search wrapper: `SupabaseService.searchRecipes({query, queryEmbedding,
limit})` merges semantic hits (RPC, cosine order) and ILIKE hits
(title only) deduped by id and capped at `limit`. The sidebar
(`src/components/RecipeList.svelte`) calls it on debounced
keystrokes; the LLM tool path keeps using `listRecipes`.

## Interactions

- **Tools** (`./tools.md`) - the recipe tools, grouped in the
  `cooking` toolbox and registered in `src/lib/tools/index.ts`'s
  `TOOLS` array. Every tool is declared
  on every request (there is no gating mechanism), so they appear in
  the system-prompt catalog automatically.
- **Chat** (`./chat.md`) - hosts the Cookbook panel, the drawer tab,
  and the footer book icon. Adds a `drawerTab` state local to
  Chat.svelte. Registers the `COOKBOOK_CHANGE_EVENT` listener in
  its `onMount`, and runs the recipes-table realtime relay that
  fires the event, so a model-driven save refreshes the Recipes tab
  live.
- **Settings** (`./settings.md`) - the cooking session persists on
  `profiles.settings` via the shared `activeSessions` map (see
  "Cooking mode" below). Cookbook-wide content preferences (default
  servings, preferred unit system) would land on the same blob if
  and when we grow them.
- **Memory** (`./memory.md`) - scope contrast. A memory is "something
  about the user"; a recipe is "an item the user owns". Share the
  RLS posture and the tool-registry pattern; don't share data.
- **Grocery list** (`./grocery-list.md`) - the ingredient-checkbox
  bridge: `recipeToHtml`'s `ingredientCheckboxes` option, the
  detail pane's delegated handler + checked-state sync, and the
  `clear_stale_grocery_products_on_recipe_change` trigger, which
  deletes a recipe's grocery products whose ingredient names no
  longer parse out of `recipes.cooklang` after a change (a SQL
  regex over the `@`-token syntax; a drift-guard test compares it
  against `parseCooklang`). Any new write path that touches
  `cooklang` inherits that side effect by construction; a write
  path that changes ingredients WITHOUT touching `cooklang` would
  silently skip it (none exists today). Checkbox adds (first add
  AND re-adds) pass the recipe's CURRENT cooklang amount through
  `groceryQtyFromIngredient` - scaled by the recipe's scale
  (see "Scaling"). The scale-change interstitial is a SECOND
  cookbook-to-grocery write path: the D1 Yes rewrites open entry
  amounts from the scaled recipe (see "Scaling"). Cooking mode
  (above) shares the checkboxes with this bridge and shares the
  `activeSessions` settings map with the shopping trip - the two
  features' session writes must go through `updateActiveSessions`.
  The ingredients drawer (see "Ingredients drawer") sits BESIDE
  this bridge, display-only by design: the checkboxes stay the
  authoritative "have I got this" surface - the drawer mirrors
  nothing, writes nothing, and its rows deliberately carry no
  checked state.
- **Ingredients drawer** (see "Ingredients drawer" in this doc) -
  the linkify option and the drawer share the deduped row list
  (`dedupeIngredientRowsByName`), so a linkified name always has a
  drawer row to highlight, by construction. The renderer option is
  off for every other caller; the edge function's renders are
  untouched (mobile-only feature, and the edge has no drawer).
- **Offline cache** (`./offline-cache.md`) - a recipe's `favorite` or
  `upcoming` flag is what saves it offline: the offline-sync reconcile
  mirrors the union of both buckets into IndexedDB. The Cookbook
  detail view routes its existing `getRecipe` deep-link fallback
  through that feature's `getRecipeCached` read-through, and the
  bookmark / edit / delete controls disable when offline. The
  bookmark flags' deliberate no-bump of `updated_at` is what lets the
  cache treat a toggle as "no content change". The back-burner flag
  rides the same paths: it enters the mirror through the shared
  `RECIPE_SELECT` projection (the mirror stores whole Recipe rows),
  and its own no-bump means a reconcile never rewrites a cached row
  for the flag alone - a mirrored recipe picks up a back-burner
  toggle only through the per-recipe read-through the next time it
  is opened online. The revealed view and the Back-burner chip are
  server queries and unavailable offline (the whole controls strip
  hides), matching the sort picker and topic filter.
- **Topics** (`./topics.md` under "Recipe topics") - a server-side
  curation unit
  (`supabase/functions/venice/agents/recipe_topics.ts`) tags each
  recipe with 1-6 short topic strings spanning primary
  ingredients, cuisine, course, and technique. The Cookbook drawer mounts the same
  `TopicsFilter.svelte` component the conversation and Memories
  drawers use; the filter narrows the Upcoming / Favorites / All /
  search buckets uniformly - server-side for the paginated "All
  recipes" list (so each page is filtered before it is sliced),
  client-side for the complete buckets and the capped search
  results. Changing the selection reloads the "All recipes" list
  from page one. Tags are managed by the unit - no manual tagging
  tool exposed to the LLM or the user, by design.
- **Back burner + Topics** - the Back-burner chip lives in the
  controls row (next to the sort picker), NOT the topic-filter row
  below it: it is a view selector, not a filter over the rows. The
  topic filter and the back-burner state compose: the revealed
  view's page query carries both the state filter and the topic
  clause, and the client-side predicate keeps narrowing the
  buckets and search hits as usual.

## Gotchas

- **No automatic rule, ever.** The back burner is set only by the
  user's tap. No code path may read `rating`, `recipe_records`
  outcomes, or cook counts to set, suggest, or auto-apply the flag
  - the UNDECIDED constraint (an unrated recipe means "not yet
  judged", never "worst") holds by construction because no rule
  reads that data. A future "suggest" affordance is a design
  decision to make deliberately, not a UX improvement to slip in.
- **Search never filters on `back_burner`.** The flag removes a
  recipe from the default paged list and NOTHING else. Drift guard:
  `tests/supabase-cookbook.test.ts` pins the ILIKE side's
  filter-free query and that back-burner rows surface in hits. The
  semantic RPC (`search_recipes_by_embedding`) reads
  `public.recipes` with no state filter; its return row does not
  project `back_burner` (irrelevant while search hits render no
  glyph - adding one requires the RPC's return table to grow the
  column first).

- **Inline parser, not a dep.** We deliberately skipped
  `@cooklang/cooklang-ts`. The Cooklang spec is small and stable,
  and owning the parser means a spec tweak doesn't block on an
  upstream release. If the parser ever needs to handle recipe
  references or shopping-list blocks, revisit - but today every
  line of the parser (`_shared/cooklang-parse.ts`) is straightforward.
- **Save-time validation targets silent loss.** The parser never
  throws, so a malformed recipe still saves and simply renders
  wrong - often by dropping text without a trace. The checks in
  `cooklang-validate.ts` exist to turn those cases into a save
  refusal the model can fix in the same turn. Each one names a
  mistake seen in prod: a note written as `# NOTE: ...` (an empty
  section, which the renderer never shows), a parent heading with only
  sub-sections under it (same drop), `20--25 min` (the `--` comment
  rule eats the rest of the line), `## Heading` (renders as a literal
  step), and literal `\n` escapes from a double-escaped tool argument
  (the whole recipe parses as one line). A second family inspects the
  parse output instead of the source: any `{`, `}`, or `@` left in
  rendered text is markup the tokenizer skipped (`{325°F}` - braces
  without `%` are not a bare timer), a `%` or brace left inside a
  parsed qty/unit is a malformed amount (`{1/2%1%tsp}`), and a timer
  with a null unit was written without `%` (`~{12-15 min}`) and
  silently drops out of the Timers list. Timers with a non-time unit
  (`~{6,000%ft}`) are NOT flagged - the renderer filters them out of
  the Timers list on purpose. The empty-section and parse-output
  checks run the real parser, so they agree with the renderer by
  construction; the rest are line regexes that mirror the parser's
  comment and reset order. Edits re-validate the whole body, so a recipe saved
  before a check existed must be fixed before the model can edit it - the error says what to change. Add a check only for text the cook
  would lose or misread, not for style.
- **The preview shows, the validator refuses - different jobs.** The
  save-time checks catch the mistakes that LOSE text and refuse the
  write; they say nothing about the interpretation questions that
  survive a legal parse (did the `>` continuation merge into the
  step the author meant, did the declaration block end where
  expected, which ingredients made the per-section lists). That
  gap is what `rendered_markdown` answers: every save response and
  every `preview: true` get carries the shared renderer's view, so
  the model verifies interpretation itself instead of trusting its
  mental parse. Do not add validator checks for style-level
  surprises the preview already surfaces.
- **The Timers total is all-or-nothing.** The HTML renderer sums
  the deduped timer list into a "Total" row and nests the timers
  under it. If any one duration is unreadable (not a number,
  decimal, fraction, or two-value range), the total is dropped and
  the list renders flat. A partial sum would understate the time
  while looking authoritative. The plain-text and Markdown exports
  carry no total.
- **Timer links are click-intercepted, not native anchors.** Each
  timer label is an `<a href="#cook-step-N">` pointing at its step's
  `<li>` (N is the step's index in `recipe.steps`, so ids stay unique
  across sections). The detail pane, edit preview, and past-version
  view all render the same ids, so a native fragment jump could land
  in the wrong pane and would write the fragment into the URL. Every
  render container therefore has a click handler that resolves the
  id inside itself; a new render surface needs the same handler.
- **The realtime relay is the tools -> UI bridge.** The `recipe_*`
  tools dispatch in the venice function, so the browser learns
  about model-driven writes through a user-scoped
  `postgres_changes` subscription on `recipes`
  (`SupabaseService.subscribeToRecipeChanges`, wired in
  Chat.svelte), which fires `emitCookbookChange` - the `window`
  `CustomEvent` the Cookbook panel and the drawer tab subscribe to
  via `onCookbookChange`. Same shape as the `wiki_articles` and
  `memories` relays.
- **DELETE events need the (id, user_id) replica identity.** A
  DELETE's WAL record carries only the table's replica identity,
  and realtime drops events its `user_id` filter can't match - so
  with the default primary-key identity, server-side deletes never
  reach the panel. `recipes_replident_idx` in `schema.sql` (and its
  wiki_articles / memories / recipe_records twins) exists solely to
  put `user_id` into the old tuple; dropping it silently degrades
  the identity to NOTHING and breaks DELETE replication. The full
  rationale lives on the schema block.
- **Drawer Recipes tab loads lazily.** A session that never opens
  the tab never fetches recipes. The tool layer still loads via
  direct Supabase calls, so a model-driven save works regardless.
  When the tab is opened, subsequent `COOKBOOK_CHANGE_EVENT` fires
  refresh it; before the first open, the event is a no-op (nothing
  to refresh yet).
- **Copy plain text omits cookware on purpose.** AnyList's manual-
  add textarea treats each line as an item - a "saucepan" row would
  sit in the shopping list permanently. Instructions and
  ingredients are the useful parts for transfer.
- **Copy as Markdown deliberately does NOT escape content.** Step
  text, ingredient names, metadata values, and the title pass
  through verbatim. The LLM occasionally drops markdown emphasis
  (`**bold**`, backticks, inline links) into a recipe and the user
  wants that to land in the destination notes app as markdown, not
  as escaped literal characters. Structural markdown (headings,
  list markers, link syntax) is ours to author; content markdown is
  the recipe's. The cost of this choice is that a recipe with a
  stray `*` in an ingredient name will render as italics in the
  paste target - acceptable trade vs. mangling the LLM's intent
  every time.
- **Drawer search is semantic; LLM tool path is not.** The
  embedding pipeline (added after the original "no embeddings"
  design - see "Embeddings" below) feeds `searchRecipes` only.
  The list op the model uses
  still goes through ILIKE-on-title. Two reasons: the model knows
  exactly what title it just wrote so meaning matching adds no
  value on the tool path, and keeping the tool's behavior
  deterministic avoids fuzz on a path the agent reasons about.
- **Cooklang source is the source of truth.** The parsed
  ingredients list you see in the render is derived, not stored.
  This means a future parser bug is a pure read-path issue - nothing persisted needs migrating.
- **Photos live alongside cooklang, not inside it.** The detail
  pane renders the photo strip as a sibling above the
  `.cookbook-render` div, not by injecting into the parsed cooklang
  HTML. Cooklang stays unaware of photos so the parser/renderer
  doesn't grow a new concern. Edit-pane photo controls live in
  their own form-row above the cooklang+preview panes.
- **The edit split is CSS-driven, with one JS escape hatch.** Wide
  viewports show source and preview side by side in two
  `minmax(0, 1fr)` tracks. Bare `1fr` can't shrink below content
  min-width, so one long unbreakable run in the preview (a URL, a
  nowrap line) would crush the textarea to a sliver. At the app's 720px mobile breakpoint a tab
  strip appears and a CSS rule hides the unselected pane; the tab
  state is ignored on desktop. The catch: the cooklang textarea is
  `required`, and a browser silently refuses to submit when the
  invalid control is `display: none`. The textarea's `invalid`
  handler flips back to the Edit tab under `flushSync` so the pane
  is visible before the browser tries to focus it.
- **A tool's echoed row is a claim about live state - read it back.**
  the edit form answered with a hardcoded `photos: []` and echoed the
  `topics` column, and both read as data loss to the model, which
  relayed "your photos and tags are gone" to the user after an edit
  that had preserved every one of them. Photos: the RPC inherits the
  previous version's links when `p_set_image_ids` is false, so the tool
  reads the post-write link set back through
  `readRecipePhotoMeta` (`tools/_recipe_helpers.ts`, shared with
  the get op) instead of asserting a shape. Topics: the
  `clear_recipe_topics_on_change` trigger empties the column so the
  curation unit re-tags the row, and the RPC's `return query` reads the
  row back AFTER that trigger fires - so the field is always `[]` on
  this path and the tool strips it rather than echoing a number that
  only ever means "re-queued" (the row's topics count, echoed after
  the trigger emptied it). The save op's `photos: []` is a
  different case and stays: a create passes `p_image_ids: null`, so
  the recipe genuinely has no photos yet.
  `tests/recipe_save_edit_form.test.ts` (ported to the combo seam) guards both.
- **Photo IDs are stable across versions.** A photo upserted into
  `recipe_images` keeps the same id forever for that user;
  reordering or appending changes the link rows, not the image
  rows. The LLM tools surface these ids in the get op's
  `photos: [{id, position}, ...]` projection so the model can
  chain a photo-remove call against the same id it just saw.
- **Picking a photo twice is refused with a note, not double-linked.**
  The pick loop dedupes: byte-identical files in one Add-photo action
  share a single upload (a batch-local sha map keyed on the
  downscaled bytes - what the storage key uses), and a file whose
  image is already in the draft set (added earlier in this edit or
  already on the recipe) is skipped with a visible "already added"
  note. The guard is load-bearing on the UI path: the versioned save
  RPCs insert photo ids unconditionally, so a duplicate draft would
  PK-fail the save against the link table's composite key. The LLM
  path has its own net there: the attach RPC skips duplicate ids
  server-side. The composite PK upholds the integrity either way.
  Storage-level failures map to friendly copy ("could not upload
  photo") with the filename prefix. A raw Postgres RLS string must
  never reach the UI, and the failure stays visible as an error line
  under the photo grid.
- **Photo lifecycle is link-driven.** Recipe delete cascades
  through `recipe_versions` to `recipe_version_images`; when the
  last link to an image row goes away, the idempotent
  `recipe-image-gc` sweep reclaims the row and its bucket object
  (see "Orphan reclamation" above). Conversation-attachment expiry
  has
  no effect on recipe photos - the bytes are copied into
  `recipe_images` at attach time, so the recipe owns its own copy.
- **Photo labels live on the link, not the image.** The `label`
  column is on `recipe_version_images`, not `recipe_images`, so a
  caption is part of the version's link state and gets snapshotted
  / inherited / reverted alongside positions. The same image
  appearing on two recipes (or on different versions of the same
  recipe) can carry different captions on each link without the
  underlying bytes row changing. The edit form keeps draft
  captions in component state until Save - one save per overall
  edit, not one per keystroke - while the LLM-side
  `recipe_photos` tool (op=label) is the single-photo /
  batch-photo caption update path. Empty strings normalise to NULL
  server-side (and on the wire helper `splitPhotoInputs`) so "no
  caption" reads as one shape everywhere.
- **Section model layers on top of the flat AST.** `== Name ==` and
  `# Name` (line-start + space) introduce a section. The parser
  records a per-step `section: string | null` plus a top-level
  `sections: string[]` for declaration order, and leaves the flat
  `ingredients / cookware / timers` lists untouched so existing
  callers keep working. `recipeToHtml` groups by section when any
  section exists and collapses to the flat layout when none do - no
  data migration, no schema change, just a richer read. `>>` at line
  start is a continuation marker: the parser merges the line into the
  previous step's text and references, joining lines with `\n` so line
  structure survives the parse. Renderers rejoin plain prose lines
  with a space (hard-wrapped prose reads exactly as it always has);
  continuation lines starting with a markdown bullet (`-`/`*`)
  render as a sub-list inside the step (`ul.cook-substeps` in HTML,
  indented bullets in the plain-text and markdown exports). An empty
  `>>` body (bare `>>`) contributes nothing, so a paragraph break
  expressed that way is silently dropped.
- **Declaration lines vs. instruction steps.** A line whose first
  non-whitespace character is `@` is an ingredient declaration (Step
  with `kind: 'declaration'` and empty `text`). Its ingredients flow
  into the flat and per-section ingredient lists, but the renderers
  skip it in the Instructions block. Lets the LLM write cookbook-style
  recipes - a declaration block of `@ingredient{qty%unit}` lines
  followed by prose instructions - without those declarations landing
  as numbered steps. When ANY declaration exists, the ingredient
  render uses declarations only; inline `@ingredient` references in
  instruction prose are cross-references, not new ingredients, so
  they don't double-count against the declared rows.
- **`@?` marks an optional ingredient.** Not in the canonical spec
  (cooklang/spec discussion #50 is still open), but it is the `?`
  component modifier from the official cooklang-rs parser's
  extensions, so it round-trips through other Cooklang tooling.
  `Ingredient.optional` is a required boolean on the parsed shape;
  the dedupe key includes it, so `@salt` and `@?salt` stay distinct
  rows. All three renderers agree on presentation: the HTML list
  appends a `.cook-optional` "(optional)" span, the plain-text and
  markdown exports append " (optional)" to the bullet, and step
  prose shows just the name. Ingredients only - cooklang-rs also
  allows `#?cookware`, but Nak's flat cookware aside (the sidebar
  list of cookware) has nothing to hang optionality off. The image schema's Cooklang spec
  descriptions teach the model the syntax; keep them in sync if the
  rendering changes.
- **Dash-only section reset.** A line whose non-whitespace content is
  only dashes (2+, e.g. `--`, `---`) clears the current `section`. Used
  to end a cookbook-style declaration block so the instructions below
  don't inherit the last `# Section` heading. The check runs BEFORE
  line-level `--` comment stripping (otherwise the dashes would
  collapse to empty and be indistinguishable from a blank line). This
  is an additive extension - a dash-only line used to be a no-op
  comment, so no existing recipe parses differently.
- **TOC ids must stay in lockstep with the renderer.** `recipeToc` and
  `recipeToHtml` are two projections of the same parsed recipe, and the
  detail pane looks the jump target up by id AFTER `recipeToHtml`'s
  output mounts - so a TOC entry whose id doesn't match a rendered
  heading is a silent dead link, not a crash. They are kept honest by
  sharing the private `tocHeadingId` helper (id scheme) and the
  `ingredientBucketRenders` / `instructionBucketRenders` predicates
  (which sections actually emit an `<h4>`). If you change which
  sections the renderer emits, change those predicates rather than
  branching the renderer alone, or the TOC will list a section the body
  doesn't show. Section ids are keyed by index in `recipe.sections`,
  not by a name slug, so the same section name appearing under both
  blocks (`Ingredients > Soup` and `Instructions > Soup`) gets distinct
  ids and a name with odd characters can't collide. `tests/cooklang.test.ts`
  has a lockstep test that asserts every `recipeToc` id resolves to an
  `id="..."` in the rendered HTML - keep it green.
- **The mention linkify is mobile-only at the OPTION, not in CSS.**
  The spans' existence is decided by `detailIsMobile` (a reactive
  matchMedia in Cookbook.svelte, the Chat.svelte composer-collapse
  shape) feeding `recipeToHtml`'s `ingredientMentions` flag - not by
  a media query hiding them. Rotation across the 720px breakpoint
  re-derives `detailHtml`, so spans appear/disappear live and a
  drawer left open across a resize simply stays until closed (its
  opener is gone on desktop; the close paths still work). Do not
  "simplify" this to a CSS-only gate: the long-press listeners and
  the drawer are wired to the spans' existence.
- **The long-press NEEDS its non-passive Svelte action.** The spans
  ride inside an `{@html}` string, so the gesture attaches to the
  detail render container and resolves the span via `closest()`.
  The listeners are registered non-passive because the fired
  gesture's touchend must `preventDefault()` (killing the
  synthesized click); Svelte 5 event attributes delegate to the
  document, where touch listeners are passive and the call is
  silently dropped. This is the Groceries rowTouchAction precedent -
  converting the action to `ontouchstart={...}` attributes will
  silently break the click suppression.
- **The drawer is a read-only legend, not a second checkbox
  surface.** Its rows carry no checked state and dispatch no
  events; the grocery bridge (and cooking mode) remain the sole
  writers for buyable/used state. The dedupe is by lowercased NAME
  (first row wins) rather than the render's
  `name|qty|unit|optional` key, so a sectioned recipe's twin rows
  collapse into one legend row and the single highlight maps to one
  row. Cooking mode's row-keyed used marks are unaffected - they key
  the CHECKBOX rows, which the drawer never renders.
