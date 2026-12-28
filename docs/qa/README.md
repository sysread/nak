# QA use-case walkthroughs

Manual verification procedures, in a fixed format so any session
(human or agent) can execute them and record results. They exist
because the interesting failure modes in nak live in the seams -
edge function to drawer, cron to claim RPC, realtime to panel -
where unit tests cannot reach and "it compiled" proves nothing.

Not user documentation (the Help modal bundles only `docs/user/`)
and not architecture documentation (`docs/dev/` owns that). A
use-case here describes how to PROVE a feature works end to end,
against a named environment.

## When to execute

- **Before changing an existing feature**: if the feature has a
  use-case, execute it against the UNCHANGED code first - that pass
  is the baseline the post-change run is compared against. If it
  has no use-case yet, backfill one and execute it before touching
  the feature (see CLAUDE.md, "QA use-cases").
- **After the change**: re-execute and log both runs. The
  before/after pair is the regression evidence; a lone post-change
  pass only proves the new behavior is self-consistent.
- **Before a release-shaped merge**: run the use-cases touching the
  changed subsystems against the local stack (`mise run dev-start`).
- **After a production deploy**: run the same cases against the
  hosted project. Several behaviors (pg_cron scheduling, hosted
  waitUntil lifetime, private-channel broadcast delivery) only
  exist hosted - local passes do not cover them.

New features ship their use-case in the same PR - a feature without
a walkthrough has no repeatable proof.

## Format

One file per use-case under [`use-cases/`](./use-cases/), named
`<area>-<slug>.md`. Sections, in order:

- **Covers** - the features/subsystems this case exercises, with
  links to the relevant `docs/dev/` pages.
- **Preconditions** - environment, data, and state required before
  starting. Include how to MAKE the state when it doesn't occur
  naturally (SQL to reset a pointer, clear a cache, null an
  embedding).
- **Steps** - numbered, imperative, one observable action each.
  Shell commands verbatim; UI actions by their visible labels.
- **Expected** - the observable result per step (or per group of
  steps), phrased so a checker can answer yes/no. Name WHERE to
  look (drawer source tag, DB column, panel).
- **Cleanup** - how to undo any state the case dirtied, when it
  matters.
- **Results log** - a dated table: date, environment
  (local/hosted), commit, pass/fail per expectation, notes. Append,
  never overwrite - the history is the point.

## Conventions

- Cases assume the local stack via `mise run dev-start` with the
  dev login (`dev@nak.local` / `devpass123`) unless they say
  hosted. Hosted-only expectations are marked **[hosted]**.
- Service-role curl examples read the key from
  `supabase status -o json`; never paste keys into the doc.
- Keep cases independent: executing one must not require having
  run another first (preconditions may share setup SQL, stated in
  each).

## Index

- [chat-streaming-turn](./use-cases/chat-streaming-turn.md) - a
  full streaming chat turn: fresh stream, operational drawer lines,
  reconnect, dead-turn janitor.
- [nav-collapse](./use-cases/nav-collapse.md) - the drawer nav's
  partial collapse: the [ \/ ] toggle, the collapsed head (first
  three tabs plus the active tab when hidden), per-device
  persistence, the mobile search-focus hand-off, and the four
  theme arms.
- [chat-dead-publisher-recovery](./use-cases/chat-dead-publisher-recovery.md) -
  a turn whose function is hard-killed mid-stream (no END, no socket
  drop) is buried within about a minute by the heartbeat rule: the
  live tab's silence watchdog, a refresh's reconnect poll, and the
  cron sweep all converge on the same cut-off card.
- [chat-reasoning-collapse](./use-cases/chat-reasoning-collapse.md) -
  the live reasoning panel's open / auto-collapse / manual-latch
  behavior, its elapsed-ms + char-count header pills, and the
  click-anywhere-to-collapse body affordance shared with tool-call
  cards.
- [chat-recall-agents](./use-cases/chat-recall-agents.md) - the
  mid-turn recall agents (memory_recall and siblings), their drawer
  sources, and memory_conversation seeding.
- [tools-untrusted-content-notice](./use-cases/tools-untrusted-content-notice.md) -
  the untrusted-content tag on web_search (search + fetch) and
  MCP-routed results, including an adversarial page that tries to
  instruct the model.
- [context-recall-priming](./use-cases/context-recall-priming.md) - the
  boundary-triggered recall pipeline: the smoothed, laundered, cited
  `<think>` recollection, its citations UI, the timeless reflection
  writer + librarian reshape that keep the store clean, and the umbrella
  `context` tool.
- [intuition-pipeline](./use-cases/intuition-pipeline.md) - the
  subconscious perception / drive / synthesis pipeline, its
  trigger and cache logic on `threads.intuition_payload`, and the
  `<think>`-tagged injection ahead of the next completion.
- [intent-mint-pipeline](./use-cases/intent-mint-pipeline.md) - the
  daily intent pass: the toggle-gated claim, efficacy evaluation
  (target-vs-control sampling into the posterior), the minter's
  create/retire/dormant/revive portfolio plan, and the run stamp.
- [intent-injection-toggle](./use-cases/intent-injection-toggle.md)
  - the chat-turn side: the `intentsEnabled` toggle, the "Working
  intentions" system-prompt block after the bias appendix under the
  shared cap, and the `intent_active_at_turn` snapshot.
- [intent-inspector](./use-cases/intent-inspector.md) - the read-only
  surfacing: the always-present seedling pill (copy and section
  toggle-gated), the shared modal's active/paused/let-go grouping,
  the honest efficacy labels, and the empty state.
- [intent-employment](./use-cases/intent-employment.md) - the
  settled-thread judge: the toggle/day-gated claim, the per-intention
  opening/acted/reaction writes to `intent_employments`, the
  efficacy-firewall check, and the minter consuming the telemetry.
- [followup-capture](./use-cases/followup-capture.md) - both
  follow-up writers (volitional save op, reflection
  backfill), the reschedule verb, the reflection close backstop, and
  the dedup between the writers.
- [followup-semantic-recall](./use-cases/followup-semantic-recall.md) -
  the open loop riding the context-recall gather with unresolved
  framing, and the close-on-answer lifecycle. Its baseline arm runs
  against PRE-feature code and reproduces the outcome hallucination -
  execute it before the feature branch merges.
- [followup-date-due](./use-cases/followup-date-due.md) - the
  date-due off-topic ask at thread open, the surfacing cooldown, and
  expiry.
- [followup-inspector](./use-cases/followup-inspector.md) - the
  always-present seedling pill, the follow-ups section of the shared
  inspector modal (groups + status chips), and the intents-off shape.
- [priming-disconnect-survival](./use-cases/priming-disconnect-survival.md)
  - proves turn-entry priming runs server-side under `waitUntil`: a turn
  whose tab closes mid-priming comes back fully primed, and the spinner
  / modals / log sources stay driven by the published priming events.
- [chat-ask-user](./use-cases/chat-ask-user.md) - the ask_user
  tool's suspend/resume lifecycle and the AskUserCard's
  pre-populated question/options.
- [chat-message-ordering](./use-cases/chat-message-ordering.md) -
  transcript ordering end to end: display vs DB order, tool-round
  ordering, and the two explicit-placement paths (mid-transcript
  recovery persistence at fractional positions, round-boundary
  move-to-tail). M0 baseline ran pre-position; post-M1 runs prove
  the same observable order under the position sort.
- [chat-delete-from-here](./use-cases/chat-delete-from-here.md) -
  the trash button on user messages: visibility, hover preview,
  delete-through-tail semantics incl. attachment reclamation, and
  the mid-send disabled state. Baseline for the forking work's M1
  and M6.
- [chat-regenerate-from-here](./use-cases/chat-regenerate-from-here.md) -
  the regenerate button's visibility (every assistant reply,
  including tool-call-only cards from a stopped turn), the hover
  preview, replace-range semantics, and abort restore.
- [chat-edit-user-message](./use-cases/chat-edit-user-message.md) -
  the edit dropdown on user messages: destructive edit in the private
  tail (composer pre-population, red highlighting, supersede on send),
  shared-region gate (only "Fork and edit" offered), and abandon.
- [chat-fork-and-edit](./use-cases/chat-fork-and-edit.md) -
  fork-and-edit with draft messages: fork before the user message,
  draft row invisibility, composer reconnection on navigation, send
  promotes the draft, first-message edge case.
- [chat-cutoff-retry](./use-cases/chat-cutoff-retry.md) - retrying a
  dead tail (partial-text cutoff or reasoning-only stall) red-outlines
  and replaces it rather than appending a continuation.
- [chat-cutoff-banner](./use-cases/chat-cutoff-banner.md) - when the
  "cut off" retry banner should fire (genuine failed completion) vs.
  when it should not (draft tail, aborted, pending ask_user, settled).
- [chat-stop-deliberate-abort](./use-cases/chat-stop-deliberate-abort.md) -
  the Stop button persists a `status='aborted'` row (marker-only even
  when nothing streamed), is never offered for retry, and reads the same
  on a second device.
- [chat-queued-messages](./use-cases/chat-queued-messages.md) - the
  submit-modifier Enter banks a message while a reply streams instead
  of cancelling it; the queue drains on any settled turn, the stop
  button becomes "stop and send these now", and an errored turn holds
  the queue back.
- [chat-recovery-banner](./use-cases/chat-recovery-banner.md) - one
  recovery banner at the transcript tail, never stacked: precedence
  error > interrupted-draft > cut-off, suppressed while a live claim
  means the detached run is still finishing.
- [chat-pregame-refresh-reconnect](./use-cases/chat-pregame-refresh-reconnect.md) -
  refreshing during the pre-response pregame (priming) reconnects to
  the still-running server turn via the `stream_heartbeat_at` stamp
  instead of surfacing interrupted/cut-off retry banners.
- [exchange-per-thread-slots](./use-cases/exchange-per-thread-slots.md) -
  per-thread streaming slot isolation: navigate away mid-stream and
  back, concurrent multi-thread streams, no throbber/text bleed.
- [reflection-drain](./use-cases/reflection-drain.md) - the
  chat-tail drain, the hourly catch-up sweep, and the attempt cap.
- [wiki-fleet](./use-cases/wiki-fleet.md) - autonomous wiki sweep,
  skipped-thread retry, librarian sweep + manual run with live
  narration.
- [wiki-clarity-self-heal](./use-cases/wiki-clarity-self-heal.md) -
  the librarian's prose-conformance pass: the heal, the
  facts-survive arm, the locked-article arm, and the toggle
  notices.
- [wiki-chat-crud](./use-cases/wiki-chat-crud.md) - the chat model's
  direct article + record writes (the `wiki` and `records`
  combination tools), with the changelog audit.
- [wiki-records](./use-cases/wiki-records.md) - dated records:
  manual add/edit/filter/search/export, the extraction sweep, the
  librarian promoting learnings while preserving records.
- [wiki-record-files-and-links](./use-cases/wiki-record-files-and-links.md) -
  attaching files to a record (panel + the record_file_attach tool's
  copy-from-chat), the directed labelled cross-link graph, and the
  wiki-record-file-gc orphan sweep.
- [memory-librarians](./use-cases/memory-librarians.md) - rem and
  deep-sleep sweeps, manual runs from the Memories panel, the
  shared in-flight guard.
- [realtime-relays](./use-cases/realtime-relays.md) - server-side
  writes refreshing open panels (wiki articles, memories, recipes),
  including DELETE delivery via the replica-identity indexes.
- [offline-cache](./use-cases/offline-cache.md) - favoriting to save a
  wiki article / recipe offline, reading it with no network, the
  read-only gating + photo placeholder, and cross-device eviction that
  never fires on a network blip.
- [background-maintenance](./use-cases/background-maintenance.md) -
  embed backfill, attachment expiry, recipe-image GC, and their
  per-user drawer summaries.
- [embeddings-local-inference](./use-cases/embeddings-local-inference.md) -
  the local gte-small embedding model: `/embed` route output dims,
  stored vector dims, semantic search finding a test memory, manual
  backfill re-embedding a nulled row.
- [curation-units](./use-cases/curation-units.md) - the venice
  function's five curation units (auto-title, thread topics, memory
  topics, recipe topics, summary) on both drivers: chat-turn tail
  and hourly sweep.
- [bias-pipeline](./use-cases/bias-pipeline.md) - the bias sweep's
  analyze and aggregate phases, their DB writes, and the
  diagnostics modal + prompt-block readers.
- [samskara-decay](./use-cases/samskara-decay.md) - the
  relevance-gated health posterior: verdict-apply math, the p0
  prior, and the dead-row reaper, exercised deterministically via
  SQL; the live judge as the hosted tail.
- [samskara-cap-eviction](./use-cases/samskara-cap-eviction.md) -
  `samskara_evict_for_mint`'s three victim passes (transition
  wiring since the evidence reaper took them over), the shared
  cap-or-evict mint gate, and the Health-panel pool readouts that
  mirror them.
- [samskara-density-admission](./use-cases/samskara-density-admission.md) -
  the mint-time density check (the cap replacement): rejection,
  entrenchment mitigation, the reinforce-target provenance, the
  cold-start skip, and the evidence reaper's three passes.
- [samskara-formation](./use-cases/samskara-formation.md) - the
  seven-phase formation rotation (assimilate through
  compound-regen) plus the mint toast surface.
- [samskara-association-mint](./use-cases/samskara-association-mint.md) -
  the sweep-only association mint phase: minting from the
  association graph, the consumption stamp, mixed-kind provenance.
- [samskara-dormancy](./use-cases/samskara-dormancy.md) - the
  event-time release path for never-engaging claims: the 15-streak
  standard, the 5-thread floor, the pending guard, the streak
  field's run semantics, and the UI surfaces.
- [samskara-backfill](./use-cases/samskara-backfill.md) - the
  evidence-backfill warmup pool: quarantine at mint, candidate
  exclusions (both provenance paths), fold weights, the activation
  gate and never-engaged pin, the grandfather one-shot, and the UI
  states. The load-bearing guard for the SQL RPCs (no SQL test net).
- [attachments-lifecycle-ux](./use-cases/attachments-lifecycle-ux.md) -
  attaching files from the composer, waiting for processing,
  post-send previews, extracted-text drawers, and expired-file
  surfaces.
- [attachments-pdf-page-rendering](./use-cases/attachments-pdf-page-rendering.md) -
  PDFs rasterized at attach time, `analyze_pdf_page` reading a scan and
  a chart, `analyze_image`'s mime-aware miss diagnostic, and page-object
  reclamation on delete and on the GC sweep.
- [chat-generated-image-card](./use-cases/chat-generated-image-card.md) -
  the dedicated generated-image card resolving by filename and
  rendering without a reload (the per-round attach never echoes over
  realtime).
- [chat-read-aloud](./use-cases/chat-read-aloud.md) - the speaker
  toggle on assistant replies (browser-side text-to-speech, stop
  control, unmount-cancel) and the voice picker in Settings -> AI,
  including the no-voices degradation arm.
- [settings-image-model-picker](./use-cases/settings-image-model-picker.md) -
  the Settings image-model dropdown, the imageModel settings round-trip,
  and the image tool (op=generate) resolving the configured model (with default
  fallback).
- [threads-management](./use-cases/threads-management.md) - thread title
  generation, manual rename pinning, topic-filter pills, and the
  per-thread multi-device reply lock.
- [threads-delete-gc](./use-cases/threads-delete-gc.md) - deleting a
  conversation as hide-then-sweep: instant disappearance from every
  surface, the deferred DB destruction via the fork GC, sweep
  idempotence, and the realtime hidden-as-delete echo.
- [threads-edit-fork](./use-cases/threads-edit-fork.md) - delete
  and regenerate inside a shared region: the tooltip switch, the
  fork-and-hide swap, the inherited-anchor completion, and the
  private-tail path staying destructive.
- [threads-fork-from-message](./use-cases/threads-fork-from-message.md) -
  the per-message fork button: which rows offer it, the hover range
  preview, the mid-conversation prefix cut, and the reparent rule
  when forking a fork at an inherited row.
- [threads-fork](./use-cases/threads-fork.md) - forking a
  conversation from the drawer: open-on-create, the fork indicator,
  segment sharing (nothing copied), independent continuation, null
  worker cursors, shared-prefix survival when the parent is
  deleted, and search resolving hits to the visible fork.
- [threads-transcript-export](./use-cases/threads-transcript-export.md) -
  downloading a conversation as a Markdown transcript from the
  top-bar button, the mobile overflow menu, and the thread-row
  kebab menu, with the disabled states and content filtering.
- [copy-entity-ids](./use-cases/copy-entity-ids.md) - the top-bar
  copy-ID buttons for the open conversation / recipe / wiki
  article, the per-tab gating, and the chats tab's mobile
  overflow duplicate.
- [memory-browser-actions](./use-cases/memory-browser-actions.md) - the
  Memories tab's browse/search/filter flows, edit/reaffirm/doubt,
  relate/unrelate, delete, and recall visibility.
- [wiki-editor-agent-update](./use-cases/wiki-editor-agent-update.md) -
  wiki article browse/search/create/edit/delete, per-article agent
  previews, and skipped-item retry/dismiss controls.
- [library-document-workflow](./use-cases/library-document-workflow.md) -
  Library upload, processing/searchability states, document-backed
  answers, and document management actions.
- [search-cross-tab](./use-cases/search-cross-tab.md) - the shared drawer
  search UX across Chats, Recipes, Memories, and Wiki, including
  scanner loading and substring fallback.
- [cookbook-recipe-lifecycle](./use-cases/cookbook-recipe-lifecycle.md) -
  recipe authoring in Cooklang, version log + revert, photos +
  lightbox, Upcoming / Favorites bookmarks, click-to-rate, the copy
  exports, and a model-driven recipes (op=save) landing via the relay.
- [recipe-records](./use-cases/recipe-records.md) - the cooking log:
  chat-capture (create with the dedup guard, get-then-merge update),
  the detail pane's Records section, the outcome filter end to end,
  cross-recipe search click-through + highlight, the delete confirm's
  record count, export, backfill, and offline degradation.
- [grocery-list-lifecycle](./use-cases/grocery-list-lifecycle.md) -
  the Groceries tab: ingredient checkboxes on bookmarked recipes,
  the recipe-edit invalidation wipe, the needed / acquired shopping
  flow, add-input history suggestions, section management, and item
  photos.
- [grocery-tool](./use-cases/grocery-tool.md) - the `grocery` chat
  tool: model-driven list reads (op=list with the sections
  payload), idempotent batch adds with revive-before-create and
  model-chosen section filing, un-plan removals that never stamp a
  purchase, entry-quantity edits, the recipe-linked rename refusal,
  and the realtime refresh of an open Groceries tab.
- [cookbook-cooking-mode](./use-cases/cookbook-cooking-mode.md) -
  the recipe detail pane's cooking mode (Make this now): used-mark
  checkboxes, the N-of-M counter, per-recipe sessions in the shared
  settings map, reload persistence, expiry, and the grocery bridge
  staying intact outside cooking mode.
- [cookbook-timers-list](./use-cases/cookbook-timers-list.md) -
  the recipe detail pane's Timers block: the summed total with the
  timers nested beneath it, range totals, the flat fallback, and
  wrapped step text with inline emphasis.
- [cookbook-continuation-lines](./use-cases/cookbook-continuation-lines.md) -
  the >` continuation extension: prose continuations rejoining the
  step, bullet continuations rendering as a sub-list inside the step,
  tap-highlight resolving through sub-bullets, and the export nesting
  in Markdown and plain text.
- [cookbook-save-validation](./use-cases/cookbook-save-validation.md) -
  the save op refusing text the renderer would drop (a note written as
  a heading, `##` headings, glued `--`, literal escapes) and the
  model's fixed resubmission rendering it.
- [settings-account-and-updates](./use-cases/settings-account-and-updates.md) -
  Settings pane independence, update-check/reload flow, background-job
  toggles, usage refresh, and credential/export actions.
- [settings-usage-per-key-spend](./use-cases/settings-usage-per-key-spend.md) -
  the Usage pane's two scopes: the per-key trailing-7-day headline vs the
  account-wide per-model chart, that the headline ignores the date pickers,
  and that the two failure domains are independent.
- [settings-custom-prompts](./use-cases/settings-custom-prompts.md) - the
  Custom prompts pane: add/edit/delete autosave, drag-and-drop reorder,
  and the order flowing through to the chat composer's prompt toggles.
- [settings-model-profiles](./use-cases/settings-model-profiles.md) - the
  Model profiles pane: the seeded starter profile, add/edit/delete with
  the exactly-one-default and last-profile invariants, unique-name
  validation gating the autosave, catalog re-snapshot on a model pick,
  and drag reorder.
- [chat-model-profile-selection](./use-cases/chat-model-profile-selection.md) -
  the composer's profile picker pinning `threads.model`, send-path
  resolution of model/reasoning/verbosity through the profile, the
  pickers badging profile defaults (including Off), and the
  deleted-profile / legacy-tier fallback to the default profile.
- [setup-config-transfer](./use-cases/setup-config-transfer.md) - first
  launch setup, local config persistence, and config-only export/import
  across browsers.
- [help-modal-docs](./use-cases/help-modal-docs.md) - the in-app Help
  modal: rendering the bundled user manual, internal `.md` link
  navigation with the Scanner transition, external-link new-tab, and
  heading-anchor scrolling.
- [auth-session-lifecycle](./use-cases/auth-session-lifecycle.md) - the
  Supabase auth gate, sign in/up toggle, sign out reset, and session
  restore on reload.
- [appearance-terminal-style](./use-cases/appearance-terminal-style.md) -
  the terminal UI style: the Style picker's live apply, `data-style`
  on `<html>`, square/flat/borderless rendering with side-border chat
  bubbles in both color modes, boot-cache reload (including legacy
  two-field blobs), and Supabase sync of `uiStyle`.
- [skills](./use-cases/skills.md) - the Skills drawer tab CRUD round
  trip (create / edit / delete, duplicate-name refusal, sidebar
  search, deep link), the chat-driven `skills` tool round trip
  (save with realtime delivery to an open panel, get on a matching
  task, search), and the per-turn skills index landing on the next
  turn's request wire.
