# Recipe Tool Rendered-Markdown Preview

Status: LANDED - kept for the design rationale. The living
reference is [`../cookbook.md`](../cookbook.md) (the tool preview
contract + the preview-vs-validator gotcha); the QA walkthrough is
[`../../qa/use-cases/cookbook-save-validation.md`](../../qa/use-cases/cookbook-save-validation.md).
Refinement record: cold read, seven-lens deep round, then reviewer
rounds to a quiet consensus (both audits PASS every round). Read
[`../cookbook.md`](../cookbook.md) first; this plan assumes its
parser/renderer vocabulary and gotchas.

Terminology used throughout: the renderer module carries THREE
render projections (HTML, plain text, markdown) plus the TOC helper
(a navigation aid, not an export) and their shared internal helpers.

## SYNOPSIS

The `recipes` combination tool gives the model raw Cooklang source
and grammar-refusal errors, but never shows how the app will actually
render what it wrote. This plan moves the Cooklang renderers into the
shared cross-runtime folder and has the tool echo a
`rendered_markdown` preview: always on `save`, opt-in (`preview:
true`) on `get`. The model sees its sections, continuation merges,
and ingredient bullets exactly as the app interprets them, in the
same response that reports the write, and can self-correct without a
second round trip.

## PURPOSE

The model authors Cooklang against a prose spec in the tool schema
(`src/lib/tools/recipes.schema.ts:109-150`), and its only feedback is
`validateCooklangSource`, a grammar refusal list
(`supabase/functions/_shared/cooklang-validate.ts`). The validator
catches the mistakes that LOSE text, but interpretation questions are
invisible: did the `>` continuation merge into the step I meant, did
the declaration block end where I expected, did my `===`
sub-section nest at the depth I wrote, which ingredient lines made
the per-section lists. The schema description encodes the rendering
rules in prose (write-side contract), but the model cannot verify its
own source against them - it writes blind.

The exact preview surface already exists: `recipeToMarkdown` renders
the parsed AST as human-readable markdown
(`src/lib/cooklang-render.ts:1084-1216`), one of three parallel
projections the app ships today. It lives browser-side, and the edge
function cannot import it - the Deno island does not cross-import
from `src/lib` (`supabase/functions/README.md:59-64`). Only the
parser and validator already live in the sanctioned shared zone
(`_shared/cooklang-parse.ts`, `_shared/cooklang-validate.ts`).

## DESCRIPTION

### How the relevant code behaves today

- **Tool surface.** The `recipes` tool dispatches edge-side
  (`supabase/functions/venice/tools/recipes.ts`): `get` returns the
  raw `cooklang` column plus metadata and photos (lines 130-159);
  `save` validates the submitted body, refuses on grammar errors
  (lines 197-204, 313-328), and echoes the write's row back
  (create: 272-287; update: 364-397, with `topics` dropped because
  the change trigger always empties it). Both versioned RPCs return
  the FULL post-write row including `cooklang`
  (`supabase/schema.sql:3645-3658` update; create
  `supabase/schema.sql:3493-3506`). No response
  field today carries any rendered form. The model-visible tool
  result is assembled and persisted edge-side BEFORE the browser
  observes it (`performToolCall.ts:184-187`; the browser-side
  server-tool wrapper's `execute()` THROWS - it is schema-only,
  `src/lib/tools/server_side.ts:7`, wired at
  `src/lib/tools/index.ts:129`) - so the preview render must happen
  edge-side; decorating the result in the browser is not available.
- **Renderer location.** The module carries the three render
  projections (HTML, plain text, markdown), the TOC helper, and
  their shared helpers in `src/lib/cooklang-render.ts`
  (1216 lines). Its only real importer is the browser barrel
  `src/lib/cooklang.ts:21` (Cookbook.svelte imports from
  `$lib/cooklang` at line 50; the other "cooklang-render" hits in
  that file are a CSS comment mention, not imports). The barrel also
  re-exports the parser and validator from `$shared/*`
  (`src/lib/cooklang.ts:9-10,53`) - the established pattern for
  browser access to `_shared` code, aliased at `tsconfig.json:26`
  and `vite.config.ts:51-59`.
- **Renderer dependencies.** The module imports `parseCooklang`
  from the BARREL `./cooklang` (line 23 - a cycle the barrel
  tolerates today) and `parseCooklangNumber` / `splitCooklangRange`
  / type `ScaledIngredient` from `./cooklang-scale` (lines 25-26).
  The number grammar is used only by the timer-total machinery
  (lines 209-228) - the markdown projection has no direct scale
  import. `ScaledIngredient` is read via a cast for the optional
  `preciseQty` badge (lines 450, 487-491, inside the HTML
  projection and `ingredientBulletLine`, which the markdown and
  plain-text projections share).
- **The scale boundary is deliberate.** `cooklang-scale.ts` states
  the scaled types are browser-local extensions - "the shared parser
  file in the Deno island is untouched, so the edge function cannot
  see or set preciseQty" (header, lines 1-19). `scaleRecipe` and
  `ScaledIngredient` must NOT move.
- **The module is Deno-clean.** Pure string builders; the only
  "document" hit is a comment word (grep verified). No DOM, no
  Svelte, no browser globals.
- **Tests.** `tests/cooklang.test.ts` (61 KB) imports the barrel
  (`../src/lib/cooklang`, line 18) - the move is invisible to it.
  `supabase/functions/tests/recipe_tools.test.ts` pins call shapes
  and specific response properties (`assertEquals(out.found, true)`
  style, lines 113-192), not full deep-equals of save responses.
- **Escape handling on the render path is already settled.** The
  write path refuses literal `\n` escape sequences outright
  (`_shared/cooklang-validate.ts:96-98`, landed in 28a3c953), and
  the main-chat tool layer recovers double-escaped tool arguments
  before dispatch (`recoverEscapesInString`,
  `src/lib/tools/wire.ts:183-196`). There is NO DB read-path
  normalization, so the edge render needs none either: the preview
  renders the same stored source the pane renders, through the same
  renderer - agreement on old rows (if any literal-`\n` row still
  exists, both surfaces show it as one line) holds by construction.
- **The preview will include a Timers block.** The markdown
  projection emits a Timers section between Cookware and
  Instructions (name: duration for named timers, truncated step
  context for anonymous ones, filtered to time units). That is a
  feature for this use: timer syntax (`~{N%unit}`) interpretation
  is one of the things the model currently cannot see.

### What changes

1. **The renderer module moves to `_shared` whole** (the three
   render projections, the TOC helper, and their shared helpers -
   one module, no projection fork):
   `src/lib/cooklang-render.ts` ->
   `supabase/functions/_shared/cooklang-render.ts`.
   - Its `parseCooklang` import and the parser-type imports
     (`Recipe`, `Step`, `Ingredient`, `Timer`) retarget to
     `./cooklang-parse.ts` (Deno-style relative, explicit `.ts`
     extension), which also breaks the existing barrel cycle.
   - The `ScaledIngredient` cast becomes a local structural type
     (`type MaybePrecise = Ingredient & { preciseQty?: string }`) -
     the shared module cannot import the browser-local scale type.
     `Ingredient` is already in the shared zone
     (`_shared/cooklang-parse.ts`; the barrel re-exports it at
     `src/lib/cooklang.ts:10`), so the structural type composes
     from a shared import. Edge-side rendering (unscaled
     ingredients) simply never has the field, and the badge path
     is skipped.
   - The number grammar (`parseCooklangNumber`,
     `splitCooklangRange`) moves to a new
     `_shared/cooklang-number.ts` so the shared renderer's timer
     total keeps working. `cooklang-scale.ts` imports it from there
     and RE-EXPORTS it, so `src/lib/cooklang.ts`'s export surface
     (line 33) and every existing import stay stable.
   - `src/lib/cooklang-render.ts` is DELETED;
     `src/lib/cooklang.ts:21-22` re-exports from
     `$shared/cooklang-render` instead. One browser import surface,
     matching the parser precedent ("the browser reaches it only
     through src/lib/cooklang.ts", `docs/dev/cookbook.md` Files).
2. **The `save` response carries `rendered_markdown`.** After a
   successful create or update (including the natural-key-matched
   update routed through `doUpdate`), the tool renders
   `recipeToMarkdown(title, parseCooklang(cooklang), { source,
   sourceUrl })` from the echoed row on BOTH paths - the create RPC
   inserts `p_cooklang` (and title/source/source_url) verbatim
   (insert at `supabase/schema.sql:3555-3557`), so the echo equals
   the accepted submission. This follows the house rule that a
   mutating tool's response must describe state it actually read
   back (`docs/dev/cookbook.md` Contracts). Mechanical change the
   builder needs: `doCreate` currently narrows the RPC row to
   `{id, title, updated_at}` (`recipes.ts:273-286`) - it widens to
   read `cooklang` / `source` / `source_url` off the returned row
   (the RPC returns all three). The extra row fields feed the
   RENDER only; the create response's own shape gains ONLY
   `rendered_markdown` (plus the existing `photos`), it does not
   start echoing source fields the old response omitted. The render
   call maps row fields to
   the renderer's camelCase opts explicitly (`source_url` ->
   `sourceUrl`) - the same mapping both browser call sites do
   (`Cookbook.svelte:1132-1134`,
   `recipe-records-export.ts:67-70`). Refused writes never render -
   validation throws first. On response SHAPE: both save forms
   return flat row-derived objects, so `rendered_markdown` lands
   TOP-LEVEL on save; get nests under `recipe` (change 3), matching
   each op's existing shape. Response size: save roughly doubles
   too (the render rides along with the echo), same 20K-char bound
   as the source - accepted, it is the feature.
3. **`get` gains an optional `preview` boolean** (default false).
   `preview: true` adds `rendered_markdown` to the returned recipe
   object, rendered from the fetched row. Default `get` responses
   stay lean - design judgment, not a measured usage claim: a
   preview roughly doubles every get response, and the render is
   one flag away when the model wants it.
4. **The wire schema documents both surfaces**
   (`src/lib/tools/recipes.schema.ts`): the tool description states
   that `save` returns `rendered_markdown` showing how the app
   renders the Cooklang just written (sections, continuation
   merging, ingredient bullets) and that the model should check it
   matches its intent; the `get` op documents the `preview` flag.
   The `cooklang` parameter's grammar spec is untouched.

### What deliberately does NOT change

- Renderer OUTPUT: this is a pure relocation. Any behavioral drift
  in the rendered markdown is a bug in this plan's execution.
- The validator: refusal checks stay as they are. The preview is
  informational and complementary (refusal = "this loses text";
  preview = "here is how the accepted text reads").
- `recipe_photos` / `recipe_records`: untouched.
- The scale feature: `scaleRecipe` / `ScaledIngredient` stay
  browser-local; the edge renders authored-size recipes only.
- No UI changes: the tool-result panel renders the response JSON
  generically today; making the preview pretty in the panel is out
  of scope.

## Decisions

Recorded so a future session does not re-litigate:

- **This follows the established `$shared` dedup pattern, and does
  not violate the venice-duplication rule.** Three precedents exist
  for cross-runtime extraction: `cooklang-validate.ts` (the
  validator was duplicated three ways with diverged errors),
  `edge-log.ts` (log wire types carried a "MUST stay structurally
  identical" comment with no parity test), and `clarity.ts` - the
  closest profile match (pure text + pure functions, no globals,
  consumed by browser UI, prompts, AND edge). The pattern: single
  source in `_shared`, browser imports via the `$shared` alias,
  edge via relative path. The concern-split file name follows the
  existing `_shared` convention (`bias-math.ts` / `bias-format.ts`
  siblings). The deliberate `venice.ts` duplication
  is a DIFFERENT decision about still-settling wire shapes
  (`supabase/functions/README.md:59-88`); it is not a ban on
  `_shared` sharing, which the repo practices.
- **Whole module moves; no markdown-only fork.** The three
  projections are parallel by construction (shared
  `groupStepsBySection` / `dedupeFromSteps` / `formatQtyUnit`), and
  the validator's parse-output checks agree with the renderer
  BECAUSE of that one-code-path property (`docs/dev/cookbook.md`
  Gotchas, "Save-time validation"). A `_shared` markdown-only copy
  would fork that agreement. The module qualifies for `_shared`
  wholesale because it is pure logic (string builders, no DOM) -
  the logger precedent kept UI-only helpers browser-side; the
  renderer has none.
- **`rendered_markdown` always on save, opt-in on get.** The save
  response is the write-verification moment - zero extra round trip
  when it matters most. Get stays lean by default because most gets
  are field reads; doubling every get response for a render the
  model rarely asks for is waste.
- **Render from the read-back row, not the patch.** The update path
  may omit `cooklang` entirely; the echoed row is the truth the
  response must describe.
- **Number grammar gets its own `_shared` file, not a home inside
  `cooklang-parse.ts`.** The source tokenizer and the amount-string
  grammar are different concerns; keeping them apart keeps the
  parser file stable, and `cooklang-scale.ts` remains the browser's
  scale home with a re-export for import compatibility.
- **Import surface policy:** browser code keeps importing
  `$lib/cooklang` (the barrel); the barrel re-exports from
  `$shared/*`. Direct `$shared/cooklang-render` imports are allowed
  only in the barrel itself, per the parser precedent.
- **No render fallback on get or save.** A preview render can never
  throw: the parser contract is "never throws, malformed input
  produces a partial result" (`docs/dev/cookbook.md` Contracts,
  pinned in `cooklang-parse.ts:471-478`) and the renderer is pure
  string building. The pane renders the same
  stored source with no fallback either - the preview's contract is
  faithfulness to the pane, not prettiness, so a degraded old row
  shows identically in both. If a future renderer change ever
  threw, a successful write would report an error and the model's
  retry would route through the natural-key path, stacking a second
  version row - that consequence is accepted on the strength of the
  contract, not defended with a try/catch.

## Milestones

- **M1 - Renderer relocation (behavior-preserving).** Create
  `_shared/cooklang-number.ts`; create `_shared/cooklang-render.ts`
  (moved module: structural `MaybePrecise`, direct
  `./cooklang-parse.ts` import, `.ts` extensions, JSDoc links
  updated); shrink `cooklang-scale.ts` to scale logic + grammar
  re-export; retarget and delete `src/lib/cooklang-render.ts`.
  Sweep the in-code comment pointers in STAYING files that reference
  the old browser path: `_shared/cooklang-validate.ts:49`,
  `_shared/cooklang-parse.ts:91` and `:158`, `cooklang-scale.ts:14`
  and `:104`, and the barrel's own renderer block
  (`src/lib/cooklang.ts:15-19`).
  Existing browser tests pass unchanged (the barrel surface is
  stable). Gate: `mise run check` green - with reach spelled out
  honestly: knip's project set is `src/**` + `scripts/**` only
  (`knip.json:19-26`) and cannot see `_shared/` at all; the browser
  graph is proven by tsc/svelte-check through the barrel, and
  Deno-portability of the moved file is proven by an explicit
  `deno check --config supabase/functions/deno.json
  supabase/functions/_shared/cooklang-render.ts` (a bare module
  path - `functions-check`'s five entrypoint graphs do not import
  the renderer until M2 wires it).
- **M2 - Tool preview (tests FIRST).** Pins go where the ops'
  harnesses live: `recipe_tools.test.ts` covers list/get ONLY (its
  header says so, and its `fakeCtx` hardcodes the rpc stub,
  line 74 - it cannot inject RPC return rows), so save pins go to
  the suites with the rpc-recording harness: create +
  natural-key-matched-update pins in `recipe_save.test.ts`, the
  update pin in `recipe_save_edit_form.test.ts`; get pins
  (no field without `preview`, field present with `preview: true`,
  nested under `recipe`) in `recipe_tools.test.ts` - whose table
  stub must carry a `cooklang`-bearing row for the render (the get
  path has no rpc stub; the fakeCtx rpc note applies to save only).
  Extend the stub
  RPC rows (`recipe_save.test.ts:52`,
  `recipe_save_edit_form.test.ts:56`) with the full field set the
  widened builder reads. Pins compare the tool's
  `rendered_markdown` against a direct `recipeToMarkdown` call over
  the same post-write row - wiring proof, not render duplication.
  Then implement in `supabase/functions/venice/tools/recipes.ts`.
- **M3 - Schema docs.** Update the tool description + `get` op
  description + a `preview` param in
  `src/lib/tools/recipes.schema.ts` (and `formatArgs` key list).
  Byte-alignment check: no agent-side copy of the recipes wire
  schema exists (verified - the `recipes` tool is main-chat only;
  edge `ToolDef` is name+execute, `performToolCall.ts:93-99`).
- **M4 - Docs.** `docs/dev/cookbook.md`: Files (new `_shared`
  paths, deleted browser module), Contracts (the preview fields +
  tool-side rendering rule), Gotchas (preview-vs-validator roles),
  Interactions ledger unchanged shapes. `docs/dev/tools.md` recipes
  entry. `supabase/functions/README.md` Layout tree: add the
  cooklang files (the tree already omits `cooklang-parse.ts` /
  `cooklang-validate.ts` - add all four while in there).
  `docs/user/cookbook.md`: one prose note that saving via
  the model now shows it exactly how the recipe will read.
- **M5 - QA.** Extend
  `docs/qa/use-cases/cookbook-save-validation.md` with a
  rendered-markdown step (the successful save's tool result shows
  the fixed interpretation: note as plain line, single-hyphen
  range, Serve section). The dev-stack claim protocol lives in
  project memory, not this repo - the mechanics, stated here so a
  builder needs nothing else: announce the stack window over
  cross-session chat before start/stop, verify the edge runtime
  serves THIS checkout (container StartedAt + functions mount path)
  before trusting in-situ results, register the session's ZZQA
  fixture prefix when seeding, and append baseline
  (pre-change) and post-change rows.

## Validation

- `mise run check` green BEFORE the M2 commit (M1 is a move: the
  existing 61 KB renderer/parser suite is the regression net) and
  after every milestone. At M1 the explicit
  `deno check ... cooklang-render.ts` module check runs alongside
  (see M1 - the entrypoint graphs do not see the file until M2).
- The M2 pins compare the tool's `rendered_markdown` against a
  direct `recipeToMarkdown` call over the same source - wiring
  proof, not render duplication - in the suites named in M2.
- QA use-case rows (baseline + post) in
  `cookbook-save-validation.md` before any claim of done.
