# Nak - Developer Notes

Architecture, conventions, and per-feature deep-dives for
people working on Nak itself. End-user documentation lives
next door in [`../user/`](../user/README.md).

These docs are GitHub-rendered only - they are not bundled
into the app and don't appear in the in-app Help modal.
The in-app manual covers user-facing behavior; this tree
covers the implementation.
Adding dev docs in-app would be a new feature, not a
packaging tweak.

## How this is organized

A set of overview docs frame the codebase, followed by one doc
per coherent feature.
Each feature doc follows a common pattern - Role, Files,
Entry points, Data model, Contracts, Interactions, Gotchas - but the exact headings may vary slightly by feature.
The goal is consistency, not rigidity.

The "Interactions" section is meant to fight rot: when two
features drift apart it's usually because the coupling was
tacit.
Feature docs list the other features they actually touch,
with the specific coupling named.
Treat this as a best-effort ledger to cross-check before
changing a contract that other features depend on.

## Contents

### Overview

- [Architecture](./architecture.md) - boot flow, phase state
  machine, background-job model, data-layer conventions, and the
  Venice adapter (Venice is the AI provider). The one doc to read
  first.
- [Frontend organization](./frontend-organization.md) - how
  UI logic splits between pure primitives in `src/lib/ui/`
  and Svelte composition in `src/components/`. Read before
  adding or refactoring anything under either directory.
- [Components](./components.md) - the reusable Svelte
  components screens compose.
- [File storage](./file-storage.md) - how user file bytes are
  stored: private Storage buckets, signed-URL reads,
  `storage_path` pointers, and the server-side expiry / GC
  sweeps. Read before touching attachments, the Library, or
  cookbook photos.

### Core features

- [Auth & session](./auth-session.md) - Supabase auth, the
  plaintext local config, and session lifecycle.
- [Chat](./chat.md) - chat screen + chat-loop + models +
  realtime thread list.
- [Exchange](./exchange.md) - per-thread streaming state
  (`ExchangeSlot` / `ExchangeStore`) and the cross-device
  "this device is producing the response" claim
  (`ThreadClaimCoordinator` + the `threads.response_holder_id`
  / `response_claim_expires_at` columns).
- [Conversation forking](./forking.md) - explicit message
  positions, the segment/forest data model, the
  thread_transcript resolver, hidden threads (delete = hide),
  and the fork GC.
- [User message editing](./user-message-editing.md) - the
  edit dropdown on user messages (two entries: Edit, which
  destructively replaces the message, and Fork and edit, which
  forks first), the draft message lifecycle, and the atomic edit
  via
  `commit_assistant_message`.
- [Attachments](./attachments.md) - per-message file
  attachments, the Venice text-parser integration, and their
  GC sweep.
- [Tools](./tools.md) - the browser-side toolbox catalog +
  the edge-side dispatch (chat tools and agent loops).
- [Image editing](./image-editing.md) - the image tool's edit /
  upscale / remove_bg ops: Venice image-edit wire
  helpers, the shared `_image_ops` machinery, edit-model selection +
  caps, and the attachment provenance split.
- [MCP integrations](./mcp-integrations.md) - remote MCP
  server connections: OAuth discovery + DCR + PKCE, per-user
  token storage, dynamic toolbox popup, edge-side dispatch,
  daily catalog refresh sweep, and the Settings Integrations
  pane.
- [Memory](./memory.md) - `memories` store + reflection
  agent + memory recall.
- [Wiki](./wiki.md) - flat encyclopedic articles about
  the user, the autonomous wiki agent, the per-article
  manual update flow, the `wiki_*` tools, and the Wiki
  drawer tab.
- [Skills](./skills.md) - the `skills` store, the first  combination tool (one tool exposing several operations behind
  an `op` parameter - the pattern the later combos copied), the
  per-turn skills index, and the Skills
  drawer tab: reusable task guidance the user and the chat
  model both maintain.
- [Rules](./rules.md) - the `rules` store: one-line standing
  instructions for how Nak should treat the user, each bound
  to a situation; the `rules` combination tool (the second
  combo), the priming stage's centered-cosine fire and
  system-role injection block, the fired-rules pill, and the
  Rules drawer tab (search / detail / changelog history).
- [Conversation digest](./conversation-digest.md) - the daily
  per-user recap of a day's conversations: the day-gated claim
  RPC (a thread becomes claimable once its last message falls on
  a prior day in the owner's timezone), the hourly digest sweep
  agent, the
  `conversation_digests` table, and the Daily digest panel on the
  Chats tab.
- [Cookbook](./cookbook.md) - `recipes` store + Cooklang
  parser + the recipe_* tools + the Cookbook panel and
  drawer tab.
- [Grocery list](./grocery-list.md) - the `grocery_products` /
  `grocery_list_entries` / `grocery_sections` store (durable
  product catalog + list-membership events), the Groceries drawer
  tab (all-items browse sidebar + section-card shopping panel),
  the ingredient-checkbox bridge from recipes, the recipe-edit
  invalidation trigger (deletes a recipe's grocery products whose
  ingredient names no longer appear in the edited source),
  shopping trips with the
  In-cart section, and the item-photo bucket plus its GC sweep.
- [Library](./library.md) - persistent uploaded documents:
  the `documents` table (whole extracted text, no chunking - the
  chunked schema is retired), the Storage
  bucket for originals, browser-side extraction,
  exact regex search over the extracted text, the `docs`
  combination tool, and
  the Library drawer tab + panel.
- [Offline cache](./offline-cache.md) - the per-device IndexedDB
  mirror of favorited articles and favorited/upcoming recipes, the
  reconcile + read-through that keeps it fresh without evicting on a
  network blip, and the offline indicator. Read before touching the
  wiki/recipe read paths or the connectivity UI.
- [Conversation recall](./conversation-recall.md) - recall
  over thread summaries.
- [Context recall](./context-recall.md) - topic-boundary
  recall pipeline. Fires on the same triggers as intuition,
  fans out to the memory-recall and conversation-recall
  agents in parallel, stitches their notes into one
  `<think>`-tagged priming block.
- [Follow-ups](./followups.md) - pending questions the model
  saves for itself ("ask how the lasagna turned out") so later
  conversations treat unknown outcomes as unknown; surfaces
  semantically and date-due through the context-recall gather,
  captured and resolved by the chat model + reflection.
- [Summaries](./summaries.md) - the server-side curation unit
  (a small background job in the curation family) that writes
  each thread's summary.
- [Topics](./topics.md) - the server-side tagging units (threads,
  memories, recipes) plus the drawer's topic-filter dropdown.
- [Auto-title](./auto-title.md) - server-side curation unit
  that fills in titles for threads still on the placeholder.
- [Embeddings](./embeddings.md) - the server-side embed
  backfill (a pg_cron schedule POSTing to the venice edge
  function) plus the canonical
  claim-RPC pattern.
- [Samskara](./samskara.md) - the chat model's progressively-
  built predictive model of the user. Raw per-turn observations
  (the substrate) compound into samskaras (instinct records),
  and the strongest samskaras feed a prose summary that lives
  always-on in the system prompt; each newly created record
  (a "mint") surfaces in the subtle
  bottom-right mood pill.
- [Clarity](./clarity.md) - the settings-gated quality loop
  behind
  the Clear writing toggle: the baseline block of positive
  writing rules (in the chat and wiki prompts), the composite
  post-message judge (clarity + smoothing
  scores, with the samskara-built per-user rubric), and the
  auto-rewrite posted as a second message below the original.
  The librarian's background passes also bring existing wiki
  articles into conformance with the block.
- [Intuition](./intuition.md) - the subconscious layer. A
  perception agent + five drives + a synthesis agent that
  produces a `<think>`-tagged internal monologue, injected
  ahead of the next completion. Cached per-thread; refreshed
  on title changes, mood-band shifts, and when the staleness
  fuse fires (a cache-age limit).
- [Second thoughts](./second-thoughts.md) - the post-game
  metacognitive twin of intuition. A fast reviewer (thinking
  pass disabled)
  runs in the completed-turn tail, re-reads the answer over a
  narrow turn slice, and writes a per-message doubt verdict;
  a doubt surfaces a panel + a user-triggered refinement that
  appends a reconsidered answer. Deferred: automatic correction.
- [Bias profile](./bias-profile.md) - silent server-side pipeline
  (hourly cron sweep in the venice function) that analyzes past
  conversations for cognitive biases and
  System-1 heuristics, aggregates evidence via a Bayesian
  Beta-Binomial posterior with recency decay, and injects
  compensation guidance for the strongest-evidence biases into
  the main chat LLM's system prompt.
- [Diagnostic pills](./diagnostic-pills.md) - the shared
  bottom-right glance column (recall / intuition / bias /
  samskara mood / intents) and its mobile drop-up twin. One
  registry + one component drive both surfaces; read before
  adding a pill or touching either layout.
- [Prompt augmentation](./prompt-augmentation.md) - the
  cross-feature contract for everything that shapes one chat
  turn: the injection order of the bias appendix + the
  context-recall / samskara / intuition `<think>` chain + the
  per-turn metadata block, plus freshness, failure degradation,
  and observability rules. The spec is what `chat/loop.ts`
  implements.
- [Settings](./settings.md) - the settings modal +
  `profiles.settings` JSONB + theme.
- [Speech](./speech.md) - the read-aloud button on assistant
  messages + the voice-selection setting (client-side Web Speech
  API; no backend surface).
- [Help](./help.md) - in-app rendering of `docs/user/`.
- [Logging](./logging.md) - the `createLogger` surface, the
  in-app log drawer, and the edge-to-main log relay.
- [Edge function auth](./edge-function-auth.md) - the b-strict
  service-role client model for the venice edge function (the
  service-role client bypasses row-level security, so application
  discipline replaces it), and
  why streaming turns can't rely on the user's session JWT.

### Build & deploy

- [Build & deploy](./build-deploy.md) - Vite, PWA,
  GitHub Pages, the sync-on-deploy schema workflow.
- [Feedback reports](./feedback.md) - the administrator's intake
  pipeline: the chat model files bug/friction/idea reports via the
  admin-gated `feedback` combo tool; local desk sessions work the
  queue via `mise run feedback`.
- [Backup & restore](./backup-restore.md) - the operator
  backup/restore CLI: archive shape, the pCloud push (--auth /
  --push, age-encrypted), the restore source picker, and key
  custody.
- [Local dev stack](./local-stack.md) - a throwaway local
  Supabase backend (`mise run dev-start`) isolated from the
  linked cloud project, for schema work without touching prod.
- [Testing](./testing.md) - the three test islands (vitest,
  Deno, Playwright), the vitest node/jsdom environment split
  and how to register a new DOM test, the CSS + markdown
  guardrail tests, and integration-test gating.

### Future work

- [Planned changes](./planned-changes.md) - deferred features
  that we tried and reverted (or scoped out and haven't
  started). Lessons learned and the "correct way" captured so
  the next attempt doesn't redo the dead-end investigation.
- [Plans](./plans/) - historical planning docs for shipped
  features (samskara tiering, association minting, decay,
  observability). Kept for the design rationale; the
  implementation may have diverged since.

## Writing conventions

- **Column-wrap prose around 65 chars**, breaking at
  sentence or phrase boundaries where possible so
  individual lines carry meaning on their own.
  Keeps diffs tight and matches the comment voice in
  `src/lib/*.ts`.
  Avoid collapsing several sentences onto a single
  long line - the readability loss isn't worth the
  saved bytes.
- **Internal links prefixed with `./` or `../`.** Repo-wide
  convention mandated by `CLAUDE.md`'s "User-facing
  documentation" section; nothing automated checks it in the
  dev tree, so review keeps it consistent.
- **File paths point at real files.** Never copy code
  bodies into a doc - the file moves, the doc rots. Name
  the path, name the function or column, trust the reader
  to open the file.
- **"Gotchas" sections are the load-bearing part.** They
  surface the non-obvious constraints - the same constraints
  code comments guard in place. If you delete a comment in a
  file, check
  whether the corresponding Gotcha here needs updating
  too.

## When to update these docs

- A schema change (anything in `supabase/schema.sql`) -> the
  affected feature doc's Data model section.
- A new tool, agent, or worker -> the relevant feature doc's
  Files + Entry points + Interactions sections.
  Add a link from `architecture.md` if it introduces a new
  subsystem pattern.
  Maintainer policy; no code enforces it.
- A new Svelte component under `src/components/` -> a new
  section in `components.md`.
- A feature that starts calling into another feature for
  the first time -> both docs' Interactions sections.

Dev docs should move in the same PR as the code change. A
commit that adds a subsystem without updating `docs/dev/`
is incomplete in the same way a user-visible change
without a `docs/user/` update is incomplete.
