# Chat

The main user-facing surface plus the browser-side orchestration
that drives a single turn. `Chat.svelte` renders the drawer,
composer, and message list; `chat/loop.ts` builds the per-turn
priming chain and the system-prompt preamble, then issues one
`venice.streamChat` call that routes through the venice edge
function's `/stream` route. The function owns the streaming round
chain, tool dispatch, persistence, and error handling end-to-end.
Model-profile resolution and per-thread overrides also live here.

## Role in the app

A chat turn goes:

1. User types in the composer and clicks send. `Chat.svelte`
   `addMessage`s the user row (browser-owned: see
   [Production-path ownership](./architecture.md#production-path-ownership-browser-vs-edge-function)).
2. `Chat.svelte` resolves the effective model profile (per-thread
   pin -> default profile), builds the history in OpenAI shape, and
   calls `runChatLoop`.
3. `chat/loop.ts` runs the per-turn priming layers - samskara
   (the instinct-forming feature; "fire-and-compound" = its
   matched-memory fire plus compound read), intuition (the
   hunch-forming layer), and context recall (the memory /
   conversation retrieval) - stitches their
   synthetic `<think>` blocks into the history, assembles the
   three-layer system-prompt preamble (baseline, user-configured,
   per-turn metadata), and issues a single `venice.streamChat` call.
4. The venice edge function takes over. Its round loop streams
   from Venice, dispatches tool calls server-side, persists each
   non-terminal round (the tool-using assistant row, then one
   `role='tool'` row per call) before looping, commits the terminal
   round via the `commit_assistant_message` RPC, and broadcasts
   typed events on `thread:<id>:stream` so the browser's UI stays
   live.
5. `chat/loop.ts` consumes those events and routes them to the
   UI handler surface (streaming bubble, reasoning panel, tool
   timings, rate-limit indicator, slop-notice cards - cards for
   attempts the local quality checks refused). At the END
   event it captures the persisted assistant row id + terminal
   kind, fires `onAssistantPersisted`, and writes the samskara
   substrate stub (the placeholder row that reserves the turn's
   spot in samskara's write queue before the real analysis
   runs).
6. The auto-title worker (background, not driven from
   `Chat.svelte`) polls for threads still on the `'New
   conversation'` placeholder and titles them. The worker shape
   exists so naming survives a tab close before the title call
   resolves. Realtime subscriptions keep the sidebar in sync
   across tabs and devices. See
   [./auto-title.md](./auto-title.md).

## Files

- `src/screens/Chat.svelte` - the screen itself. Drawer,
  composer, message list, thread lifecycle, plus the call sites
  for every other feature that hooks into chat.
- `src/lib/ui/message-blocks.ts`, `src/lib/ui/thread-buckets.ts`,
  `src/lib/ui/chat-screen.ts` - the screen's pure UI-primitive
  companions: the transcript render plan (tool-result folding, the
  merge of a user turn's consecutive tool rounds into ONE tool-group
  card, recovery-row hiding, the rename / generated-image / ask-user
  sibling blocks), the drawer's four-bucket list maintenance (the
  thread list re-buckets threads across four groups - pinned /
  live / archived / junk - as rows change), and the
  small scoped decisions (platform send-hint copy, rate-limit
  countdown). They sit alongside the per-feature companions the
  screen already used (`completion-status`, `streaming-bubble`,
  ...); the split contract
  is [frontend-organization.md](./frontend-organization.md).
- `src/lib/ui/activity-summary.ts` - the collapsed summary line
  of the ActivityCard (one per tool-group block): state
  precedence (pending > error > ok), the count phrase (the
  "thought" entry for the merged rounds' reasoning, then the tool
  names across all merged rounds), the live
  activity sentence, and the round-total duration pill (first tool
  start to last tool end across the merged rounds). The collapsed
  row never carries the rounds count or the failed note - both
  render at the top of the expanded body (the component takes the
  round count as a prop). `collapsedTimerLine` relocates the
  running duration to its own line beneath the summary while the
  stretch is in flight; settled cards keep the pill in the tail.
  Pure
  builder; the state shapes it returns are pinned by the state
  matrix in `docs/dev/plans/activity-card-plan.md`.
- `src/lib/ui/message-queue.ts` - the send-while-streaming queue's
  primitives: the `QueuedMessage` shape, the three-mode
  `sendButtonState` (send / stop / continue) that resolves the
  composer button's disabled state and labels in one pass, and the
  card-stack copy. The array itself lives on `ExchangeSlot.queued`
  (thread-scoped state); `Chat.svelte` owns the keystroke wiring
  and the drain.
- `src/lib/ui/nav-collapse.ts` - the drawer nav's partial-collapse
  helpers: the collapsed head resolver (`collapsedHead` - the first
  three display-order tabs of `DRAWER_VALUES` plus the active tab
  when it sits outside that head, so a deep link onto a hidden tab
  still shows which panel owns the screen) and the per-device
  persistence pair (`readNavCollapsed` / `writeNavCollapsed`,
  localStorage `nak:nav-collapse:v1`, expanded default, same
  degrade-to-default posture as the theme cache). The toggle button
  lives in Chat.svelte's sidebar header, outside the tablist; the
  hidden-override CSS rule and its regression pin are documented in
  `tests/nav-collapse.test.ts`.
- `src/lib/ui/transcript-export.ts` - pure builders for the
  download-transcript feature: the Markdown document
  (`buildTranscriptMarkdown` - user/assistant turns only, system
  and tool rows dropped, web citations as a per-message Sources
  list with `^N^` markers rewritten to `[N]`), the title-slug
  filename, and the
  top-bar button's enabled gate (`canExportTranscript`). The
  browser download itself goes through `src/lib/download.ts`
  (shared with the wiki export). Chat.svelte triggers it from
  three places: the desktop button beside the logs toggle, the
  chats overflow menu on mobile, and each thread row's kebab
  menu (which fetches that thread's rows via `listMessages`
  when it isn't the active one). Beside the desktop download
  button sits a `<CopyButton>` that puts the active thread's id
  on the clipboard (duplicated into the mobile overflow menu);
  the recipes and wiki tabs render the same trailing copy-ID
  button off `route.recipe` / `route.wiki_article_id`. Pure
  glue, no lib module - the ids come straight off the route.
- `src/lib/chat/loop.ts` - `runChatLoop`, `toVeniceMessage`, and
  the per-turn priming + event-routing orchestration. Issues one
  `venice.streamChat` call per turn; the function-side round
  chain takes over from there. Split from the screen so the
  loop is unit-testable without a Svelte runtime.
- `src/lib/models/index.ts` - `ModelProfile` (+ its coercion and
  the seed profile), `MODELS`, `AGENT_MODELS`, and the resolution
  helpers (`resolveModelProfile`, `defaultModelProfile`,
  `thinkingWireForProfile`, `profileModelSpec`) that every agent
  also imports.
- `src/lib/venice.ts` - the Venice wire-shape facade.
  `VeniceClient.streamChat` posts to the venice edge function's
  `/stream` route, subscribes to the per-thread Broadcast
  channel, and yields a typed `StreamEvent` union. Decision-model
  callers go through `SupabaseService.decide` instead. See
  [Venice adapter](./architecture.md#venice-adapter) for the
  full split.
- `src/lib/supabase.ts` - thread CRUD, user-message inserts,
  message and thread realtime subscriptions, and the
  function-routing chat methods (`complete`, `embed`,
  `extractText`).
- `supabase/functions/venice/` - the function-side round chain,
  tool dispatch, persistence, broadcast fan-out. See
  [`../../supabase/functions/README.md`](../../supabase/functions/README.md).

## Entry points

- **Send button / Enter** - `Chat.svelte`'s `send()` builds the
  history, creates an `AbortController`, and calls
  `runChatLoop(opts)`. The composer read + attachment validation
  (`readComposerPayload`) and the user-row persist
  (`persistUserTurn`) are factored out of `send()` because the
  queued-message drain below produces identical rows through them.
- **Quick send button** - the lightning bolt to the right of the send
  button. A normal turn with `quick: true` on `ExchangeContext`: the
  chat-loop packs `skipPriming: true` and omits the intuition/recall
  inputs, so the server's priming stage runs nothing (the same
  skip path the second-thoughts reviewer uses when it regenerates
  a reply to re-check it, minus that feature's extra doubt probe
  - see
  [`prompt-augmentation.md`](./prompt-augmentation.md) and
  [`second-thoughts.md`](./second-thoughts.md)). Tools, the tool
  catalog, user-configured system prompts, and the metadata block
  all ride as usual; the turn tail (title, the samskara record
  creation, the substrate
  stub) is unaffected. Per-send by design - no sticky toggle: a
  user who cannot see priming help also cannot tell when it is
  missing, so a toggle would only confuse. The
  button disables while a turn streams (only the send button may
  stop) and reuses the idle send's disable rules otherwise
  (`quickSendButtonState` in `src/lib/ui/message-queue.ts`). Retry
  banners and the queued-message drain build fresh contexts and run
  as NORMAL turns - the same policy `isRefinement` follows.
- **Queued messages** - the submit-modifier Enter's second mode.
  While a turn is in flight, Cmd/Ctrl/Shift+Enter routes to
  `queueMessage()` instead of `send()` or stop: the composer's
  contents (text + ready attachment chips) are banked on
  `ExchangeSlot.queued` and the composer clears, while the reply
  keeps streaming. `maybeDrainQueuedMessages(threadId)` fires the
  batch once the turn settles - see the Gotchas entry for the two
  tails it hangs off and the one case that holds the queue back.
  The button is deliberately NOT the same affordance (below).
- **Stop button** - the send button's dual mode. While `sending`
  is true the paper-plane icon swaps for a filled square; the
  click handler calls `cancelStream` (`venice.ts`), which
  publishes a control message on `thread:<id>:control` to tear
  down the function-side round chain, and fires the outer
  `AbortController` to stop the local event consumer. The
  function persists whatever it had accumulated this round as a
  `status='aborted'` row with the `INTERRUPTED_MARKER`
  (`--- user interrupted response`) appended; a stop that landed
  before any text or reasoning streamed still persists a
  marker-only `'aborted'` row (`withInterruptedMarker('')`), so a
  deliberate stop is ALWAYS a first-class row rather than a bare
  user-message tail another device can't tell apart from a crash.
  A mid-tool-execution stop persists the in-flight tool's row with
  an error envelope (no marker on the assistant row in that case - the tool row already records the cancellation). The function
  emits an `END` event with `terminalKind: 'aborted'` so the
  browser knows the stop landed; `ChatLoopResult.interrupted` lets
  the UI suppress the "something went wrong" banner. The
  persisted `status='aborted'` is the cross-device signal: the
  transcript-tail classifier (`classifyTail` and its dead-turn
  predicates in `src/lib/ui/completion-status.ts`) treats an aborted
  tail as a deliberate
  endpoint and never offers it for retry, so a second device that
  opens the thread reaches the same verdict the stopping device
  did.

  With messages queued the button gains a count badge and reads
  "Stop and send N queued message(s) now" (`sendButtonState` in
  `src/lib/ui/message-queue.ts` resolves all three modes), but the
  click path is unchanged - it is the ordinary abort above, and the
  queue drains from the same settled-turn tail a natural finish
  uses. Nothing extra is discarded to make "cancel and continue"
  work: completed tool rows and the partial answer persist exactly
  as a bare stop leaves them, and the queued user rows land after
  them.
- **Draft creation** - "New thread" button creates an in-memory-
  only `Thread` row (`isDraft: true`). It materializes to
  Supabase on first send; never written as an empty shell. This
  prevents the drawer from accumulating empty threads when the
  user hits "new" repeatedly.
- **Realtime INSERT / UPDATE / DELETE** - `subscribeToThreads(userId, handlers)` drives sidebar
  consistency across devices. Each handler is a closure over
  `Chat.svelte`'s thread-list state.
- **Realtime message inserts** - `subscribeToMessages(threadId,
  onInsert)` keeps an open thread in sync when another tab
  answers on it (rare, but we handle it). Dedup is by
  `Message.id` at the append site.

## Data model

- **Threads** - `threads` table; `Thread` TS interface in
  `supabase.ts`. Fields the chat loop reads: `id`, `model`,
  `reasoning_effort`, `verbosity`, `archived`.
  `created_at`/`updated_at` drive sidebar ordering. Drafts are
  never written to Supabase; the `isDraft?: boolean` app-local
  flag keeps them in memory only.
- **Messages** - `messages` table with OpenAI-shape tool support.
  Roles: `system | user | assistant | tool`. Columns the chat
  loop writes or reads: `content`, `tool_calls` (jsonb),
  `tool_call_id`, `name`, `model` (concrete Venice id captured at
  send-time, not the profile id), `usage` (jsonb - Venice's
  trailing `usage` SSE frame).
- **Model profiles** - the user-defined named configurations in
  `profiles.settings.modelProfiles` (`ModelProfile[]` in
  `models/index.ts`): name + Venice model id + default thinking +
  default verbosity + a capability snapshot, exactly one flagged
  default. What persists on a thread is the profile ID
  (`threads.model`, null = track the default profile); the concrete
  Venice id is resolved at send-time via
  `resolveModelProfile(app.modelProfiles, thread.model)`, so renaming
  or re-pointing a profile never orphans stored rows. Unknown ids
  (deleted profiles, legacy pre-profile tier names like
  `'balanced'`) resolve to the default profile. Each profile carries
  a capability snapshot so resolution never has to wait on the
  lazily-fetched model catalog; accounts with no stored profiles get
  `seedModelProfiles()` in memory (one "Default" profile on
  z-ai-glm-5-3-flash, medium thinking, low verbosity). See
  [Settings](./settings.md).
- **Reasoning effort** - the per-thread value is a `ThinkingLevel`
  (`off` | low | medium | high), not a bare `ReasoningEffort`.
  Cascade `threads.reasoning_effort` (override) -> the profile's
  `thinking` default, resolved and split into wire knobs by
  `thinkingWireForProfile`: `off` ->
  `venice_parameters.disable_thinking`, the rest -> `reasoning_effort`.
  Only forwarded when the profile's `supportsReasoning` is true (some
  providers 400 on the unknown field). Some reasoning backends refuse
  the `off` knob outright ("Reasoning is mandatory", or "is a
  thinking-only model; disabling thinking (reasoning_effort='none') is
  not supported" - both observed on GLM 5.3 depending on which backend
  answers); that 400 rides the same two-layer recovery as
  verbosity below, recorded under the
  `venice_parameters.disable_thinking` path, and the Settings profile
  card plus the composer's reasoning picker grey out the Off option
  for models carrying that record
  (`thinkingOffRejectedForModel`). A strict backend can also 400 on
  `reasoning_effort` itself ("Extra inputs are not permitted, field:
  'reasoning_effort'"); that rides the same recovery, recorded under
  `'reasoning_effort'`. No UI control greys out for that record - the
  picker stays live and the edge function just strips the knob.
- **Verbosity** - per-thread `threads.verbosity`, falling back to
  the profile's `verbosity` default at send-time. Forwarded
  unconditionally as `text.verbosity` (OpenAI-shape: nested under
  the top-level `text` object, not a flat field). No capability
  gate - most providers that don't honor the knob silently ignore
  it, but some model backends (GLM 5.x was the first observed)
  400 the whole request with "Extra inputs are not permitted,
  field: 'text'". Venice serves one model id from several upstream
  backends and sometimes flattens the knob before forwarding, so the
  same rejection can also read `field: 'verbosity'`; the parser maps
  that name back to the `text` path Nak (this app) actually
  sends. Which
  backend answers is not purely random: a live probe on 2026-10-18
  found z-ai-glm-5-3-flash rejecting `verbosity` on every request
  that also carried `reasoning_effort` (streaming or not), and
  accepting either knob alone. So the 400 tracks the thread's
  thinking level, which is why it can look intermittent.
  Recovery, all server-side:
  - **Flash special case:** `stripModelQuirkFields` (in
    `supabase/functions/_shared/venice/complete.ts`) drops `text` before the
    first request when the model is z-ai-glm-5-3-flash AND
    `reasoning_effort` is present. Both senders call it. It is a
    hardcoded one-model exception, kept because flash is the default
    model and the retry below would otherwise fire on every
    thinking-on turn. Re-probe before removing it.
  - **Runtime fallback:** a 400 naming a droppable optional field
    (the pydantic extra-field shape, or the "Reasoning is mandatory"
    refusal that maps to `venice_parameters.disable_thinking`)
    strips that path from the body in place and re-issues (see
    `DROPPABLE_WIRE_FIELDS` in `supabase/functions/_shared/venice/complete.ts`),
    and emits a `wire_feature_rejected` signal. The one-shot
    `veniceComplete` helper (background agents, the browser's
    non-streaming completions proxy) does the same strip-and-retry
    but records nothing, so it pays the extra round-trip per call.
    Only advisory knobs are in the droppable set - semantic fields (`tools`, `messages`) always
    surface as errors.
  - **Persistent memory (not for verbosity):** the orchestrator
    records each discovery in the global `model_feature_rejections`
    table (model_id + feature, where feature is a wire field PATH - `'reasoning_effort'`, or the dotted
    `'venice_parameters.disable_thinking'`) and
    strips known-rejected features from the body at turn start
    (`feature-rejections.ts`), so the failing round-trip is paid
    once ever per model+feature, not per turn. Reads/writes are
    best-effort and fail open - the runtime fallback still
    recovers if the table is unreachable. Staleness is accepted
    like the profile capability snapshots: a backend that later
    adds support stays stripped until the row is deleted by hand.
    Verbosity (`'text'`) is retry-only: never recorded, and legacy
    `'text'` rows are ignored (`RETRY_ONLY_FEATURES` in
    `feature-rejections.ts`). A backend's verdict on it depends on
    the rest of the request, so a row would strip it from requests
    that honor it and disable the control for good.

  The verbosity controls (composer picker, Settings profile card)
  never disable.
- **Usage** - `messages.usage` stores
  `{ prompt_tokens, completion_tokens, total_tokens }` from
  Venice. Sourced by passing `stream_options:
  { include_usage: true }` on the request; Venice emits a final
  SSE frame with an empty `choices` array and a populated
  `usage` block. Drives the per-message context ring in the UI.

## Contracts

- `runChatLoop(opts): Promise<ChatLoopResult>` - opts must carry
  `venice`, `supabase`, `thread`, `userId`, `modelId`, `history`,
  `signal`, and optional `reasoningEffort`, `verbosity`,
  `handlers`. `history` is already in `VeniceMessage` shape
  (OpenAI roles, tool_calls, tool_call_id); the loop prepends its
  own system-prompt message each round and does NOT persist that
  prepend.
- `toVeniceMessage(m: Message): VeniceMessage` - projection
  between the DB row and the wire format. Handles the three
  shapes: plain text, assistant-with-tool-calls, and tool-result.
  Every feature that replays history should use this rather than
  building wire messages by hand; the shape is subtle.
- `VeniceClient.streamChat(req): AsyncGenerator<StreamEvent>` - the browser-side handle. POSTs to the venice edge function's
  `/stream` route and subscribes to the per-thread Broadcast
  channel; yields the function-published event union. Event
  kinds include text/reasoning deltas, tool_call (fires once
  per call after the function has assembled fragments), usage
  (final), citations, guard_retry, tool_call_response (carries
  ok/error per dispatched tool), `round_committed` (a non-terminal
  round's assistant row was persisted - the round-boundary signal;
  see Gotchas), END (carries `terminalKind` and any conflict reason
  from `commit_assistant_message`), and control-channel events. Used
  only by this main user-facing chat loop.
- `SupabaseService.complete` was retired: the grocery classifier, its
  only browser-side caller, moved to the beta decision models, and
  the /complete route went with it. Browser callers needing one-shot
  Venice work use `SupabaseService.decide` (the /decisions relay) or
  the streaming path. Edge-side agents never rode this method - they
  call Venice directly through the `veniceComplete` helper
  (`_shared/venice/complete.ts`), which stays.
- The `veniceComplete` helper retries *transient* upstream failures - an upstream 5xx or a connection drop - on a fixed
  `[500, 1500, 4000]ms` backoff before giving up, so a brief Venice
  hiccup no longer fails the whole call (auto-title, intuition,
  context recall, web_search, and the summary/topics/bias agents all
  ride this path). 429 is retried only on the helper's `retryRateLimit`
  opt-in, which the background agents set: they have no browser
  rate-limit loop behind them, so a single "model overloaded" 429
  would otherwise fail the whole sub-call. A 502 from a decisions
  relay therefore means the retry schedule was exhausted (sustained
  outage), and the handler logs `kind`/`status`/message to the
  function logs since the edge gateway records only the bare status
  code. The streaming wrapper
  (`withRateLimitRetry` in `getStreamingCompletion.ts`) carries its
  own retry classes: rate-limit (Retry-After-aware), mid-stream
  truncation, strict-validation strip-and-retry, and - since the
  image turn resilience work - one automatic retry for a failure that
  lands *before the first streamed event*: a non-2xx Venice status
  other than 401/403/429 (`kind='http'`) or a connect failure
  (`kind='network'`). The request never reached inference, so the
  identical body is re-issued after a short fixed backoff
  (`httpRetryBackoffMs` overrides it in tests). Mid-stream failures
  stay terminal - the wrapper refuses to re-issue once events have
  been delivered.
- `ChatLoopHandlers` - the event surface the UI uses: text
  updates, tool start/done/error, persistence events,
  `onGuardRetry` (a function-side output guard discarded a junk
  attempt and is re-rolling). Every handler is optional; the loop
  runs cleanly with none of them. (Generated images are NOT delivered through
  a handler: the function attaches them server-side per round and
  `GeneratedImageCard` resolves them by filename - see
  [./attachments.md](./attachments.md).)
- **Output guards** (`supabase/functions/venice/stream-guards.ts`)
  - generic "the completion came back wrong, re-roll it"
  machinery armed inside the function's streaming round. The
  function's SSE consumer (`getStreamingCompletion`) buffers
  the opening events of an attempt until the guards collectively
  `keep` it (then flushes and passes the rest through live) or
  `retry` it (drops the buffer, tears down that attempt, and
  re-issues with the guard's request mutation - typically a
  bumped temperature). A discarded attempt's events never reach
  the broadcast channel, so junk can't reach the browser. Cap
  `MAX_STREAM_GUARD_RETRIES` (4 retries plus the initial
  attempt); exhaustion routes to a terminal `error` END event
  with `kind: 'guard_exhausted'` for the UI to surface with a
  manual-retry button. First consumer: the **special-token-leak**
  guard, armed on models flagged `ModelSpec.leaksSpecialTokens`
  (`deepseek-v4-flash`, `deepseek-v4` today; the flag is also
  mirrored in `LEAKY_MODEL_IDS` function-side). Detection is
  function-side and **anchored to the opening** of the reply:
  it re-rolls when the response STARTS with a `<｜` / `<|`
  delimiter, walking the `RETRY_TEMPERATURE_SCHEDULE`
  (`[0.8, 1.0, 1.2, 1.4]`) so the re-roll samples differently.
  A server-side stop-sequence would match anywhere in the output
(different from the user's Stop button, which cancels the turn) and
  truncate a legitimate reply that mentions one of these
  sequences mid-stream (a real case for nak, whose users
  discuss these tokens); anchoring to the opening confines the
  guard to the actual failure mode. Models with no configured
  gotchas get an empty guard list and the wrapper is a
  transparent pass-through. UI side: `onGuardRetry` drops a
  transient "oops, all slop!" notice card
  (`ExchangeSlot.slopNotices`, copy from
  `src/lib/ui/slop-notice.ts`) that plays a quick fade-out
  (the classic CRT power-off effect) once the
  replacement persists.
- **Empty-completion re-roll** - a round whose stream ends with
  no visible text and no tool call is unusable whatever its
  finish reason. The historical root cause, established from the
  forensics line (the `streamFromVenice` debug log line quoted in
  `./tools.md`): the serving backend (GLM 5.3 Flash via Venice)
  DROPS a call to a tool the request did not declare, so a write
  call to a toolbox that was not enabled on the request consumed
  ~950 completion tokens and
  delivered nothing. Toolbox gating is gone for good (see
  `./tools.md`, "Toolbox model"); the re-roll stays as the safety
  net for any other empty completion. This is NOT a
  StreamGuard: the guard wrapper decides on the opening of an
  attempt and buffers until it does, and emptiness is only known
  once the stream ends - holding every reasoning delta back until
  then would kill the live reasoning panel. So the orchestrator's
  round loop makes the call after the stream returns
  (`isEmptyCompletion` in `stream-guards.ts`): it publishes the
  same `guard_retry` signal with reason `empty-completion` (the
  browser clears its bubble and drops the "oops, all thinking!"
  notice), bumps the temperature via the shared
  `retryTemperatureBody` schedule, and re-enters the same round
  (`round` is stepped back so `roundsRun` and the `MAX_ROUNDS`
  budget are untouched; the bump stays on the body for the rest
  of the turn). Budget is `MAX_EMPTY_COMPLETION_REROLLS` (2) per
  turn; past it the orchestrator publishes the same
  kind='internal' `error` signal the guard wrapper's
  `GuardExhaustedError` takes on the wire (message opens with
  `Stream guard "`) - the browser keys its retry-exhausted card
  and retry closure on that prefix, and END alone would land in
  the generic "something went wrong inside Nak" bucket - then
  fails the turn with `kind: 'guard_exhausted'`. The finally
  block preserves the last attempt's reasoning as a
  `status='error'` row, which `classifyTail` reads as a
  reasoning-only stall and offers to retry; an attempt with no
  reasoning either persists nothing and the error surfaces via
  `threads.last_error`. Without this, an empty completion fell
  through as `'completed'` with no row at all: the transcript's
  tail stayed a bare user message and the browser painted a "cut
  off" card with nothing behind it, on reload too.
  Forensics: `streamFromVenice` logs
  `[streamFromVenice] empty stream: frames=N finishReason=...
  completion_tokens=... sample=[...]` (function logs, not the
  drawer) with a bounded sample of the RAW frames whenever a
  stream yields nothing, and the orchestrator's per-round
  `events:` line carries `completionTokens=`. Together they
  separate "the model sent zero tokens" from "the model sent a
  delta shape the parser does not read" - the two need different
  fixes and the parsed events cannot tell them apart.
- `MAX_ROUNDS = 24` - guardrail on runaway tool loops, enforced
  function-side in `getStreamingResponse`. When the round loop
  exhausts the budget without the model ever producing a terminal
  text round, the function transitions the assistant row to
  `'error'` and emits an END event with `terminalKind: 'error'`
  and `conflict: 'round_limit'`; the browser maps that onto
  `ChatLoopResult.stoppedByLimit` and surfaces the round-limit
  banner.
- `ChatLoopResult.awaitingUserAnswer` - non-null when the
  function-side round suspended on an `ask_user` tool call. The
  pending tool row is already persisted (carrying the
  `{__ask_user_pending__: true, question, options}` sentinel as
  content) so the wire shape stays valid; the function emits an
  END event with `terminalKind: 'suspended_for_ask_user'`, the
  browser surfaces the question via `AskUserCard`, and on submit
  `Chat.svelte` `UPDATE`s the same row's content to an
  `{__ask_user_answered__: true, answer, via, option_index?}`
  envelope, then re-invokes `runChatLoop` against the post-answer
  history. The substrate stub is skipped on suspend - it fires
  on whichever resumed run actually terminates the turn. The
  turn's streaming placeholder row (born on the first visible text
  delta, blanked at every round boundary) is DELETED at the suspend
  boundary rather than parked: the resumed invocation creates its
  own row, so a parked one persists as an assistant row with no
  content, no tool calls, and no reasoning - a footer-only empty
  card under the answered AskUserCard. Only if that delete fails
  does the row park under `status='suspended_for_ask_user'` (so the
  reconnect probe's dead-turn janitor, which keys on `'streaming'`,
  does not mistake it for a crashed turn - the janitor is the
  server-side sweep that finalizes dead turns). The
  `cancelPendingAskUser` helper in `Chat.svelte` writes an
  `abandoned_on_*` answer envelope when the user reloads (mount-
  time scan in `selectThread`) or sends a new message instead of
  picking an option, keeping the wire shape valid in both cases.
  Abandonment also persists an honest closing assistant row ("the
  question above was left unanswered") right after the sentinel
  when the sentinel is still the transcript tail. The recovery
  synthesizer treats an ask_user sentinel tail as the designed stop
  point it is, NOT an interruption: pending and answered sentinel
  tails synthesize nothing (the resumed round continues from the
  tool block), abandoned tails synthesize the honest closing note
  when no real one landed, and only an incomplete fan-in still
  produces the "interrupted" note (fan-in: a tool-call block
  whose results never all landed). The function-side twin
  (`repairToolCallFanIn` in `_curation_helpers.ts`) always inserts
  an assistant row after a sentinel block (the curation units'
  wire requests push their
  instruction user row after the tail) but picks the body by the
  sentinel's state for the same honesty reason.
  See `src/lib/tools/ask_user.schema.ts` for the sentinel/answer shapes
  and `src/lib/notifications.svelte.ts` for the foreground OS
  notification that fires when the suspension lands while the
  tab is backgrounded.
- **Empty-row sweep** (`venice/empty-rows.ts`) - after the
  `'completed'` terminal commit and before END, the function
  deletes every assistant row on the thread that carries no
  content, no tool calls, and no reasoning (the turn's own row is
  excluded by id; `'streaming'` rows, tool-round rows, and
  reasoning-only error partials are excluded by shape). No write
  path is supposed to leave such a row, so each hit logs at
  **warn** to the drawer - the sweep is a safety net that must
  stay visible, not a silent filter that would hide a regression.
  The deleted ids ride the END event as `prunedIds`; the browser
  consumer fires `onRowsPruned` after the terminal-row hydration
  and `Chat.svelte` drops the rows from the open transcript. That
  event is the only delivery path: `subscribeToMessages` has no
  DELETE handler and `messages` has no replica identity index, so
  a DELETE never reaches the browser via realtime. Older threads
  carrying a parked placeholder from before the suspend-delete
  heal on their next completed turn; a second device viewing the
  same thread sees the removal on its next thread load.

## Interactions with other features

- **Exchange** - the in-flight chat-turn state machine
  (`ExchangeSlot`, `ExchangeStore`, the cross-device claim)
  lives in `src/lib/exchange/`. `Chat.svelte` owns one
  `ExchangeStore` plus a per-tab `holderId`; every "is this
  conversation mid-stream?" UI check reads properties off
  `activeSlot?.`
  and every chat-loop handler writes through the slot that
  `runExchange` resolved from `ctx.threadId`. See
  `./exchange.md` for the full lifecycle and the
  `respondingElsewhere` / observer-side wiring.
- **Forking** - the chat screen owns most of the fork surface: the
  drawer row menu's Fork item and the git-branch row indicator, the
  per-message fork buttons with their hover range preview, the
  shared-region edit-fork paths (delete-from-here and regenerate
  become fork-and-hide when their range touches history a child
  fork depends on, swapping the selection to the fork), the
  child-fork-point cache behind the tooltip switch, and the
  realtime hidden-as-delete branch that removes a thread another
  device hid. The contracts these surfaces lean on (fork-point
  validity, the shared-region rule, verbatim titles on edit-forks)
  live in [`./forking.md`](./forking.md) - read it before changing
  any of them.
- **User message editing**
  ([`./user-message-editing.md`](./user-message-editing.md)) - the send path branches for `pendingDraftId` (draft promotion)
  and `pendingEdit` (atomic edit via `replaceUserMessageContent`
  on the commit RPC); the edit dropdown on user messages; the
  `buildHistoryOnWire` draft filter and `buildEditHistoryOnWire`
  for the atomic edit's synthetic user turn; the reconnection
  `$effect` that loads draft text on thread switch; the
  thread-switch cleanup of `pendingDraftId` / `pendingEdit` /
  `pendingDeleteIds` / `openEditMenuMsgId`.
- **Tools** - the `/stream` envelope carries one tool payload
  assembled on the browser side: `tools: buildToolList(mcpToolboxes)`
  (every tool declared on every request). The function-side
  `performToolCall` dispatches each call against its own (ported)
  tool registry, persists results as `role='tool'` rows, and echoes
  them back into the next round's request. See `./tools.md`.
- **Memory (recall)** - `memory_recall` is a tool; the main model
  calls it whenever it judges prior memory context would help. The
  chat loop dispatches it like any other tool. See `./memory.md`.
- **Conversation recall** - same: `conversation_recall` is a tool
  that drops into the same executor path. See
  `./conversation-recall.md`.
- **Wiki / journal recall** - `wiki_recall` and `journal_recall`
  are their per-layer counterparts; same executor path, dedicated
  sub-agents. See `./context-recall.md`.
- **Umbrella `context` tool** - runs the deterministic three-layer
  gather (`gatherContextIndex`) and returns a structured index
  (memory facts verbatim; conversations + wiki by id); the system
  prompt nudges the model to consider this first when it wants broad
  context on the user. Same executor path. See `./context-recall.md`.
- **Rules** - `Chat.svelte` owns the `rules` drawer tab (the
  `RulesList` sidebar + `Rules.svelte` panel pair sharing
  `rulesStore`, plus the `RulesFired` modal) and the realtime
  relay into the rule event bus (`subscribeToRuleChanges` ->
  `emitRuleChange`, the skills wiring's twin). The chat loop's
  `onRulesFired` handler routes the priming stage's
  `rules_fired` event into the fired-rules rune the pill reads
  (thread-guarded, replace-not-accumulate); the exchange-start
  `clearTurn` keeps a zero-fire turn from inheriting the prior
  turn's payload (the rune has no event to wait for on a
  zero-fire turn). See `./rules.md`.
- **Skills** - `Chat.svelte` owns the `skills` drawer tab (the
  `SkillList` sidebar + `Skills.svelte` panel pair, lazy-mounted
  off `drawerTab`, sharing `skillsStore`) and the realtime relay
  feeding the skill event bus
  (`subscribeToSkillChanges` -> `emitSkillChange`, the
  memories-twin wiring). The chat loop fetches the per-turn
  skills index concurrently with the attachment inventory and
  passes it to `buildMetadataSystemMessage` (see "Wire shape"
  above). The model reaches the store mid-turn through the
  `skills` combination tool. See `./tools.md` and
  [`./skills.md`](./skills.md).
- **Summaries / journal** - no direct call; their triggers
  watch for a terminal assistant message newer than
  `last_summarised_msg_id`. The chat loop creates that
  assistant message; the background workers pick it up on
  their next poll. See `./summaries.md`.
- **Reflection** - no direct call. The chat loop creates the
  terminal assistant message that makes a thread eligible;
  the hourly reflection sweep (reflection's only driver)
  picks the thread up once its newest message is at least a
  calendar day old. Deliberately not tail-driven: because
  eligibility is age-based, edits
  and retries any time before that sweep are what reflection
  sees. See `./memory.md`.
- **Topics** - `Chat.svelte` owns the `selectedTopics` /
  `topicsVocabulary` state for the drawer's topic-filter
  dropdown and threads `selectedTopics` through the three
  bucket fetches + search + window-fetch. The realtime
  `onUpdate` handler refreshes the vocabulary when a row's
  topics column changes. The topics background worker
  populates `threads.topics`; the chat loop has no direct
  call path to it. See `./topics.md`.
- **Settings** - `Chat.svelte` reads `app.modelProfiles` and
  `app.systemPrompts` from the state store. Settings writes
  those values; `app.modelProfiles` feeds `resolveModelProfile` at
  send-time so an edited profile immediately drives the threads on
  it. System prompts configured as `enabledByDefault`
  seed the per-thread active set; per-thread toggles aren't
  persisted. See `./settings.md`.
- **Speech** - the read-aloud toggle in AssistantBody's action bar
  (client-side Web Speech API, no chat-loop involvement). The
  component reads the voice choice off `app.speechVoiceUri`, which
  Settings writes. See `./speech.md`.
- **Auth-session** - the screen renders only after `activate()`
  instantiates `app.supabase` + `app.venice`. A separate
  in-screen gate (`{:else if !session} <Auth />`) handles the
  Supabase auth step. See `./auth-session.md`.
- **Logging** - `Chat.svelte` mounts `<LogsDrawer />` on
  the right edge (same side as `<ExtractedTextDrawer />`)
  and owns the document-glyph button at the right end of
  the top bar that toggles it. Every diagnostic
  breadcrumb from any worker or tool surfaces there
  without needing devtools. See `./logging.md`.
- **Cookbook** - the recipes top bar renders the tab's
  copy-ID button and (mobile only) the clipboard-list
  button that toggles the cooking drawer
  (`cookingDrawer` rune, `src/lib/cooking-drawer.svelte.ts`);
  `<IngredientsDrawer />` itself is mounted by
  Cookbook.svelte, which owns the rows and the lifecycle
  closes. The button gates on `drawerTab === 'recipes' &&
  route.recipe` - the same branch as the copy button -
  because Chat cannot see the parsed recipe cheaply. See
  `./cookbook.md`, "Ingredients drawer".

## Gotchas

- **A send that "does nothing" - check the guard's refusal log
  first.** `send()`'s entry guard (`sendGuardDecision` in
  `src/lib/ui/send-guard.ts`) refuses silently to the USER (the
  composer keeps its text, nothing reacts), so a swallowed send
  looks identical to a dead click. Every refusal logs its reason to
  the Logs drawer (source `chat`): `thread-streaming` (that
  thread's exchange is running), `setup-in-flight` (a send is
  between entry and its runExchange handoff - the
  createThread/materialize/pre-exchange-persist window), and
  `queueMessage`'s own swallows log the same way. The flag releases
  at the runExchange handoff so cross-thread sends pass; if
  cross-thread sends start refusing again with `setup-in-flight`,
  the handoff release regressed.
- **The mobile on-screen keyboard is handled twice, once per
  platform family.** Android Chrome overlays the keyboard on the
  page by default (it stopped resizing the layout viewport in
  Chrome 108), so the viewport meta tag in `index.html` carries
  `interactive-widget=resizes-content` to restore the resize
  behavior. iOS Safari ignores that key entirely; there
  `src/lib/keyboard-inset.ts` mirrors the layout-vs-visual
  viewport gap into the `--keyboard-inset` CSS variable, and the
  root height rule in `styles.css` subtracts it so the composer
  rides above the keyboard. `dvh` units do NOT cover this - they
  track the URL bar, not the keyboard, by spec. The listener
  approach exists specifically for the "switch away and return
  with the keyboard still open" case, where no focus event fires
  to trigger the browser's own scroll-into-view. Untested on real
  iOS hardware (the author has no iOS device): a keyboard drawn
  over the app without the app reacting means this seam is the
  likely culprit.
  - **Fixed-position panels opt in separately.** The root height
    shrink does not reach `position: fixed` elements - they anchor
    to the viewport, not to `<html>`. The mobile sidebar and logs
    drawer set `bottom: var(--keyboard-inset, 0px)` themselves; any
    new full-height fixed panel with a text field needs the same,
    or iOS draws the keyboard over its lower half.
  - **Text fields under 16px make iOS zoom on focus**, which pans
    the view away as the keyboard opens. The phone root font size
    is 15.5px, so even `1rem` trips it. The sidebar search inputs
    pin a literal `16px` on phones for this reason.
  - **The drawer nav collapses while a search box has focus.** The
    stacked section buttons leave less room above the keyboard than
    the search input needs. A focusin/focusout pair on the sidebar
    (`src/lib/ui/sidebar-search-focus.ts`) sets `.search-focused`,
    and a phone-only rule hides `.sidebar-nav` plus the collapse
    toggle (leaving the toggle alone under a hidden nav would orphan
    it). The restore is
    delayed on purpose: blur fires before the click on a tapped
    result, and an instant restore would slide the list under the
    finger. Any new drawer tab gets this for free if its search
    input carries `.sidebar-search-input`.
  - **The nav collapse's `hidden` attribute needs its display:none
    override.** The tab rows are `.row` wrappers, and `.row`'s
    `display: flex` outranks the UA stylesheet's
    `[hidden] { display: none }` - the attribute alone hides
    nothing. The explicit
    `.sidebar-nav .thread-row[hidden] { display: none }` rule in
    `styles.css` is load-bearing; `tests/nav-collapse.test.ts` pins
    it. Any future row-hiding on `.row` wrappers needs the same
    override.
- **The mobile composer trades browser text-editing aids for tap
  reliability.** The textarea collapses on blur, and the expanded
  state carries a ~35px bottom padding dead zone
  (`.composer-textarea` rules in the 720px media query in
  `styles.css`) so cursor-move taps aimed at the last line of a
  draft can't land on the send button below it. The element also
  opts out of browser spell-check on mobile
  (`spellcheck={composerIsMobile ? false : undefined}` in
  Chat.svelte): Chrome's correction popup anchors to
  red-underlined words - half-typed words included - and eats the
  next tap, so placing the cursor would keep summoning corrections
  nobody asked for. The keyboard's own autocorrect and suggestion
  strip are IME-owned and still run; desktop keeps the default
  spell-check.
- **System prompts are re-assembled every round, browser-side.**
  The baseline tool-framing system message is NOT persisted - it's
  built from the tool registry at request-time by
  `buildSystemPrompt` in `chat/loop.ts`. User-configured prompts
  from Settings ride AFTER the baseline so a custom "you are a
  pirate" prompt still wins on voice while the tool framing stays
  in force. If you add a new tool, the model learns about it on
  the next turn automatically. (The function never edits the
  system preamble; it forwards what the browser sent.)
- **Concrete vs. abstract model ids.** `messages.model` stores
  the *concrete* Venice id captured at send-time, not the profile
  id - a historical record of which model answered the row.
  Nothing reads it back today (the context ring measures against
  the thread's current model, not this column); it's kept as
  provenance. `threads.model` stores the abstract profile id, so
  a profile edit flows through to its threads and a deleted
  profile never orphans a thread (unknown ids resolve to the
  default profile).
- **The trailing `usage` SSE frame is optional.** Not every
  provider sends it, and a cancelled stream may drop it. `usage`
  is nullable in `messages` and the context ring renders nothing
  when usage is missing. The ring's denominator is the thread's
  CURRENT profile's context window (passed into `AssistantBody`),
  not a lookup on `messages.model` - so an old row is measured
  against the model the user is on now, which is the window they
  actually have to manage. There is no retired-model registry.
- **Realtime echo of your own write.** `subscribeToMessages`
  delivers an insert event for every row including your own.
  The dedup-by-id at the append site handles both orderings
  (you resolve the `addMessage` promise before or after the
  realtime echo lands). If you add a second write path that
  doesn't pipe through the same `Message.id`, you get a
  duplicate render.
- **The messages subscription must not read the thread list.** The
  `subscribeToMessages` effect keys on `activeThreadId` plus the
  memoized `activeThreadIsDraft` boolean. A direct `findThread(...)`
  read inside the effect subscribes it to every thread-row change
  (the commit RPC's `updated_at` bump, auto-title, topics tagging,
  priming-payload writes), and each re-run tears the channel down
  and re-creates it. realtime-js returns the still-leaving channel
  for a repeated topic and `subscribe()` on it is a no-op, so the
  thread silently loses its echo stream. The normal send path hides
  this (the user row is appended locally, the reply arrives on the
  stream). The destructive-edit replacement row is the write whose
  live delivery is only the echo; its backstop is the post-commit
  `reconcileTranscript` re-fetch in `runExchange`. The
  second-thoughts verdict also rides an UPDATE echo, but
  `scheduleVerdictBackfill` re-fetches the row about 20s later, so
  a missing verdict is not by itself evidence of a dead channel. The
  same rule covers the per-user relays: they key on the memoized
  `sessionUserId` string, not the `session` object, which is
  reassigned on every auth event. Every postgres_changes helper in
  `src/lib/supabase/realtime.ts` also suffixes its topic with a
  per-subscription sequence number so a fast resubscribe can never
  collide with a channel that is still leaving; the Broadcast helpers
  cannot (the topic is the publisher's address) and rely on the
  memoized keys alone.
- **The messages channel's echo can die while the threads channel
  lives - transcript correctness rests on the reconciles, not the
  echo.** Observed in QA (three sightings, reproduced 2026-11-03): a
  tab's messages subscription joins and then delivers NOTHING - a
  second tab froze at its opening snapshot through a full image turn
  (zero console errors, threads-echo title updates arriving live on
  the same socket); a sending tab went deaf the same way, hiding the
  turn's tool rows and generated-image card until reload. Root cause
  unidentified (leading theory: the channel joins before the socket
  holds the auth token and its postgres_changes RLS check runs as
  anon - unverified; a follow-up). Three backstops heal the
  transcript deterministically, all through `reconcileTranscript`:
  (1) the SUBSCRIBED catch-up - the channel's status callback (see
  `messagesSubscribeDecision` in `src/lib/chat/realtime-recovery.ts`)
  pairs the join with a refetch that also closes the
  fetch-then-async-join race between `selectThread`'s opening
  snapshot and the join; (2) the cross-tab backstop - a threads
  UPDATE echo for the active thread while this tab isn't itself
  sending schedules a trailing-debounce reconcile (the threads echo
  is the one signal that survives the messages echo dying; the
  trigger is `!exchangeStore.peek(id)?.sending`, NOT a holder
  comparison - `holderId` is device-level on purpose, so two
  same-origin sibling tabs share it and a sibling's turn reads as
  our own); (3) the END-time reconcile in `runExchange`'s settled
  tail for the sending tab (skipped when a queued drain is about to
  fire - the drained turn's own settle is that window's heal).
  Resubscribe policy: one per consecutive-failure streak, then warn
  logs only - a channel that never joins must not churn, and the
  reconciles carry correctness without it. `CLOSED` is debug-only
  (own teardown echoes through it). The channel's state-and-
  transition matrix, as implemented in `messagesSubscribeDecision`:

  | State | Entered when | Actions on entry |
  | --- | --- | --- |
  | JOINING | effect run; no status ack yet | streak counter unchanged (per-thread, survives resubscribe re-runs) |
  | SUBSCRIBED | status `SUBSCRIBED` | streak resets; ONE catch-up reconcile; debug log |
  | RESUBSCRIBE_PENDING | failure, streak was 0 | warn log; resubscribe tick bumped (fresh channel + topic) |
  | FAILED | failure, streak already >= 1 | warn log only; reconciles carry correctness |
  | removed | effect teardown | `removeChannel`; pending cross-tab debounce cleared |

- **Auto-titling runs server-side, not from `Chat.svelte`.**
  The curation tail in the venice function
  (`supabase/functions/venice/agents/auto_title.ts`) claims
  threads still on the `'New conversation'` placeholder after
  each completed turn and titles them via the fast agent
  model; an hourly sweep catches what the tail missed.
  Surviving page closes / refreshes is the whole point - a
  fire-and-forget call from `Chat.svelte` would lose work
  whenever the user closed the tab before the title call
  resolved. The seed is always the *opening* user message
  (fetched in the same RPC that claims the row), so a retry
  titles the conversation's original topic rather than
  whatever follow-up triggered the retry. See
  [./auto-title.md](./auto-title.md).
- **The round boundary needs an explicit signal; the browser
  can't derive it.** The round loop runs inside the edge function
  now, so the browser sees only a flat stream of deltas. The live
  streaming buffers (`slot.streamingText` / `streamingReasoning`)
  accumulate `response_text` / `reasoning_text` deltas and reset
  ONLY on `onAssistantPersisted` (plus `stream_retry` / abort).
  The function fires that reset between rounds by publishing an
  `assistant_round_committed` event (carrying the just-persisted
  non-terminal round's row id) right after `persistRoundAssistantRow`;
  `venice.ts` maps it to a `round_committed` `StreamEvent` and the
  chat-loop consumer routes it through the same `onAssistantPersisted`
  hand-off the terminal round gets at END - reset the buffers, hand
  off to the persisted row's card. Without this event the buffers
  never clear between rounds: every round's text/reasoning
  concatenates into one live bubble that duplicates the per-round
  cards arriving over the messages realtime subscription, and
  reasoning interleaves across rounds out of order. The terminal
  round is NOT covered by this event - it commits via
  `commit_assistant_message` and is signaled by END. If you change
  how rounds persist, keep the boundary event paired with the
  non-terminal row insert or the live view silently regresses to
  the concatenation bug.
- **The terminal row is moved to the transcript tail at every round
  boundary so it sorts after the tool rows.** The function streams
  into one reused assistant row (`assistantRowId`), created lazily on
  the first `response_text` of the WHOLE turn. When the model narrates
  a preamble before calling tools, that row is born early - before the
  round's tool-result rows - and `commit_assistant_message` reuses the
  same id without touching `position`. Since every position-ordered
  view (`mergeMessagesById` on thread switch, `listMessages` on
  refetch) sorts ascending, an un-moved terminal row sorts AHEAD of
  its own tool cards: the live arrival-order view reads `[tool1,
  tool2, tool3, response]`, then the response jumps to the front of
  the round on the first re-sort. The fix lives in
  `getStreamingResponse.ts` at the round-boundary reset (right after
  the UPDATE that wipes the carried row's content to ''): the
  `move_message_to_tail` RPC assigns the thread's next tail position
  under the same thread-row lock the insert trigger takes, after the
  round's tool rows are persisted. The row's `created_at` keeps the
  birth time on purpose - position owns ordering, created_at is
  display metadata. If you stop reusing the streaming row across
  rounds, or move the commit off that row id, this move is the thing
  that was holding the card order together.
- **Regenerate's replaced rows are deleted by the commit RPC, not
  the browser.** Regenerate-from-here anchors the new stream on the
  turn's original user message while the replace range - the old
  assistant turn plus every later row, later user turns included
  - stays in the DB so a failed re-roll can restore the greyed
  row without data
  loss. Those ids ride the `/stream` request as `supersededIds`
  (`ExchangeContext` -> `runChatLoop` -> `streamCtx` -> the request
  body, uuid-validated in `handleStream`) into
  `commit_assistant_message`, which excludes them from its
  newer-user-message conflict check and deletes them in the same
  transaction that flips the new row to 'complete'. Without the
  exclusion, every mid-thread regenerate false-positives as a
  cross-device race at terminal commit ("This conversation was
  updated on another device...") because the slated-for-delete user
  rows are newer than the anchor. Browser-side, `runExchange`'s
  post-loop block only animates and prunes the view; its branch
  condition (non-empty trimmed text, no conflict) mirrors the RPC's
  own delete guard so the view never drops rows the server kept.
  Synthetic recovery rows never ride `supersededIds` (they have no
  DB row; see `persistedRowIds` in `src/lib/ui/regenerate.ts`) but
  stay in `pendingDeleteIds` for the in-memory prune.
- **Delete-from-here is a DIRECT client delete, not the commit RPC.**
  The trash button on a user message (`deleteFrom` in `Chat.svelte`)
  removes that message and every row after it with no re-run, so there
  is no `/stream` turn to carry `supersededIds`. It calls
  `SupabaseService.deleteMessages(ids)` straight against the table,
  gated by the "messages are self-deletable via thread" RLS policy.
  Correctness rests entirely on the schema's FK contracts, NOT on app
  cleanup: `message_attachments` cascade (their bucket objects are
  reclaimed best-effort inline - unlike whole-thread delete, which is
  now hide-then-GC with the daily attachment-gc reclaiming objects);
  every
  `threads.last_*_msg_id` watermark and `bias_observations`
  `evidence_message_id` is `ON DELETE SET NULL`, so the next
  reflection/summary/topics/wiki/evaluation cycle re-runs from a
  cleared mark; `samskara_substrate.user_message_id` and
  `samskara_fires.user_round` are soft pointers (no FK) whose rows
  survive and may end up pointing a few messages away from the
  true position (off-by-N), which the samskara design accepts. The
  range is computed by `computeDeleteFromRangeIds`
  (`src/lib/ui/message-delete.ts`) - the inclusive slice from the
  clicked user row to the tail, the mirror of regenerate's
  exclusive-of-the-anchor range. The fade-out/prune animation is the
  shared `fadeOutAndPruneRows` helper both this and regenerate call;
  on a delete failure the rows survived server-side, so the handler
  clears the greying and surfaces the error instead of pruning.
- **Reconnect POLLS the DB row; it does NOT resume the live stream.**
  When `selectThread` finds an in-flight turn no local slot is
  producing (fresh tab, hard reload, a backgrounded mobile PWA that
  got discarded), `reconnectInflightTurn` (`Chat.svelte`) re-attaches by
  POLLING `/stream reconnectOnly` via `awaitStreamSettled`
  (`venice.ts`) until the probe reports `noStreamInFlight`, showing a
  "Reconnecting" throbber (the `ExchangeSlot.reconnecting` flag) over
  the partial-so-far, then re-fetches the thread with `listMessages`
  and renders the committed rows. It deliberately does NOT re-subscribe
  to the Broadcast channel: those events are ephemeral with no replay,
  so a tab that was away missed whatever fired meanwhile - including the
  single END that signals completion. Re-subscribing only ever caught
  events from that point on, which is why the old broadcast-based
  reconnect surfaced a spurious "disconnected" banner (re-subscribe
  timing out on a not-yet-recovered mobile socket) or a wait for an
  END that already fired. The DB row's terminal status is the
  canonical
  "done" signal; the server-side dead-turn janitor (the cron
  sweep that finalizes turns whose stream died ungracefully)
  guarantees the poll
  always terminates.
- **Liveness is the heartbeat, not the row.** A `status='streaming'`
  row and an open Broadcast channel look identical whether the
  function is running or was hard-killed - the Supabase edge runtime
  enforces a per-worker CPU-time budget (the same one that caps the
  embeddings backfill batch), and a streaming turn that exhausts it
  dies with `CPU Time exceeded` and NO finally: no terminal row
  write, no END, no socket drop. The one signal that separates the
  two is `threads.stream_heartbeat_at`: the orchestrator stamps it at
  turn entry (before priming), refreshes it every 15s, and clears it
  after the terminal write. Every reader applies the same 60s
  ceiling - `resolveStreamContext` (server probe),
  `streamLikelyInFlight` in `src/lib/ui/stream-inflight.ts`
  (browser), and `nak_sweep_stale_streams` (cron) - so a dead
  turn is finalized and cleaned up within about a minute
  wherever it is first noticed.
  Before the heartbeat, the signal was a one-shot entry stamp aged
  against twice the wall deadline (~12.7 min): a killed turn's
  throbber spun for that long, Stop published a cancel nobody
  heard, and Regenerate latched onto the dead turn's row through
  the duplicate-send guard. A second burial vector surfaced 2026-11-03 (instrumented
  repro, `./plans/upscaler-liveness-image-models-plan.md`): the
  image ops' per-character base64 conversion blocked the
  isolate's event loop for minutes, starving the heartbeat
  interval while the turn still lived. The server probe then
  judged the turn dead and the cron sweep's residue-clear nulled
  `stream_heartbeat_at` mid-op. The beat write can never undo
  that null: each refresh only writes while the column is still
  set, so a mid-op null silences every later beat. The
  conversion now yields between chunks (`base64FromBytesChunked`,
  `_shared/venice/image.ts`); the four-reader op-deadline extension remains
  a documented standby in the plan if the burial failure mode ever
  recurs.
- **The heartbeat also covers the pre-row window.** The streaming
  row only exists from the first content delta, so it cannot
  represent the priming stage (the pre-first-token window where
  samskara / intuition / context recall run)
  or a long reasoning-only stretch. `selectThread` arms the reconnect
  when EITHER a streaming row exists OR the heartbeat is fresh; the
  same freshness verdict suppresses the orphan-draft check and the
  cut-off card in the completion-status derivation - before the
  stamp existed, a refresh during the pre-first-token window
  found no streaming
  row, concluded the turn was dead, and offered "response was
  interrupted" retry banners for a turn still running under
  `waitUntil`. The `/stream` probe honors it too (returning an
  in-flight envelope with `assistantRowId: null`), which also extends
  the duplicate-send guard across the priming window. Two
  operational notes. (1) `selectThread` reads the heartbeat via a
  `getThreadStreamState` point read, NOT via `findThread` - on a cold
  page load the route effect opens the URL's thread before the
  sidebar buckets have fetched, so the local thread copy doesn't
  exist yet and a bucket-based read misses it on exactly the reload
  this path exists for. (2) The whole path emits Logs-drawer
  breadcrumbs at debug: the browser logs thread-open signals,
  reconnect arming/settling, and every completion-status transition
  (with a DOM census that warns if more than one status-card node
  ever renders) under the `chat` source; the function logs the
  heartbeat stamp/clear and each probe's verdict under the `stream`
  source.
- **The live drain has a silence watchdog, and silence is a question,
  not a verdict.** A dead publisher closes nothing, so the drain in
  `stream-transport.ts` cannot wait for a disconnect that never comes.
  After 30s without an event it asks the server (`/stream
  reconnectOnly`, the same probe the reconnect poll uses) whether the
  turn is alive; a `noStreamInFlight` answer flips the drain into the
  `StreamDisconnectedError` path below, which hands off to the
  reconnect poll and renders the buried row. Any other answer keeps
  draining - a long tool call or a slow prefill is legitimately quiet,
  and treating silence itself as death would abort healthy turns. An
  event that lands while the probe is in flight outranks its verdict.
- **A live stream that drops mid-turn hands off to the same poll.**
  The case the `selectThread` reconnect could NOT cover: a tab whose JS
  context SURVIVED a background cycle (or hit a transient network blip)
  keeps draining its ORIGINAL live subscription, which silently went
  dead. Broadcast has no replay, so the terminal END may have fired into
  the dropped socket; the drain would otherwise await it forever (hung
  spinner) or unwind without it (spurious "cut off" banner) even though
  the edge function finished the turn and committed the row. The fix is
  disconnect-driven, not visibility-driven: `setupStreamSubscription`
  (`src/lib/chat/stream-transport.ts`) keeps listening to the channel's
  status callback after
  the initial SUBSCRIBED, and a later `CHANNEL_ERROR` / `TIMED_OUT` /
  `CLOSED` that this tab did not initiate flips `disconnected` and closes
  the drain, which then throws `StreamDisconnectedError`. That propagates
  through `chat/loop.ts` to `runExchange`'s catch, which releases the
  slot and calls `reconnectInflightTurn` - the exact poll-the-row path
  above, seeded with the partial the dropped stream had buffered. So a
  mid-turn drop degrades gracefully to the reconnect poll instead of
  lying about the turn's outcome. Tradeoff: a transient blip downgrades
  the REST of that turn from token-by-token live rendering to the ~2.5s
  reconnect-poll cadence; correctness over smoothness, since any gap
  risks a missed END. A caller abort (user Stop) is exempt - the server
  publishes its own END(aborted) and the abort signal suppresses the
  disconnect throw.
- **The initial stream-channel join is bounded and retries once with a
  fresh socket.** The join's 10s phoenix push timeout only runs once the
  join push is SENT; a join queued on a disconnected socket never gets
  sent, so the subscribe would wait forever for a reconnect that may
  never arrive (the reconnect loop can itself die mid-attempt: an
  upgrade that neither opens nor errors leaves it unserved). Both
  shapes were reproduced 2026-09-09 against the local stack. The retry
  wrapper in `streamChatViaFunction` (`stream-transport.ts`) races each
  attempt against a 15s bound (just past the built-in timeout), tears
  the failed attempt down (swallowing its late status rejection), and
  forces a fresh websocket between attempts
  (`realtime.disconnect()` + `connect()`) - which also recovers the
  silently-dead reconnect loop. The dominant live failure (first send
  after the tab idles: stale-but-thinks-open socket, join times out)
  clears on the retry. Exhausted attempts throw a kind-'network'
  `VeniceError`, which the exchange catch renders as the Network error
  card; its retry intent derives from the unanswered-tail verdict and
  re-enters the same exchange context. A full-outage failure therefore
  ends as "press Retry in a few seconds", not a raw "Channel
  TIMED_OUT" card. QA walkthrough: [QA: chat-stream-join-recovery](../qa/use-cases/chat-stream-join-recovery.md).
- **A cut-off reply's partial is preserved as a card, not dropped.**
  Two coupled pieces make this work, and they break as a pair if you
  touch one without the other. (1) Server: `ensureAssistantRow` fires
  on the first `response_text`, so a turn that streamed only reasoning
  (then errored, or "thought" without answering) would leave
  `assistantRowId` null and persist nothing. The terminal-write block
  in `getStreamingResponse.ts` therefore creates the row at finally
  time: for an `error` terminal only when content or reasoning
  accumulated (an empty error row has nothing to show and renders
  through `threads.last_error` instead), so the partial lands as a
  `status='error'` row carrying the reasoning. An `aborted` terminal
  ALWAYS creates the row even with nothing accumulated - a deliberate
  stop must persist as a `status='aborted'` marker-only row so it is a
  first-class, cross-device-visible record rather than a bare
  user-message tail another device would read as a crashed turn and
  offer to retry. (2) Browser: the live streaming bubble is
  gated on `activeSlot.sending` alone, so it unmounts the instant the
  turn ends - the persisted DB row is the ONLY thing that can show the
  partial afterward. The drain in `venice.ts` no longer `close()`s on
  the `error` broadcast event (END is the sole terminal), and
  `consumeStreamEvents` (`chat/loop.ts`) stashes the terminal error
  instead of throwing immediately, throwing only AFTER the post-loop
  `onAssistantPersisted` hydration has handed the persisted partial to
  its card. Without the deferral the throw races ahead of hydration and
  `runExchange`'s catch clears the buffers into a void; without the
  server-side row there's nothing to hydrate. The retry affordance
  (the completion-status card for a partial-text or reasoning-only
  tail) then replaces the card on click - see
  `retryCompletion` and `src/lib/ui/completion-status.ts`.
- **The streaming reasoning panel opens once, then yields - it is
  never re-pinned open.** The first `reasoning_text` delta of a round
  opens the panel (and stamps `slot.reasoningStartedAt`); from there
  the ONLY automatic close paths are (a) it crosses a length/sentence
  boundary mid-thought (`reasoningShouldCollapse` in
  `src/lib/ui/reasoning-panel.ts`: collapse once the thought is
  between 80 and 600 chars and lands past its first sentence
  end), or (b) ~600ms after
  the first answer delta. A short thought that never crosses the
  boundary stays open to the hand-off. Crucially the panel is NOT
  re-opened on every delta - the prior shape did that, which made a
  mid-stream collapse impossible because the next delta snapped it
  back open. A header click - or a click anywhere on the open body,
  which collapses it (guarded by `clickShouldCollapse` in
  `src/lib/ui/collapse-click.ts` so drag-selections don't count) - sets `slot.reasoningUserToggled`, which latches OFF every automatic
  open/close for the rest of the round (the user's choice is law); it
  resets per round in `onAssistantPersisted`. While streaming the header carries two pills
  - elapsed-ms (frozen at `reasoningEndedAt`, the first answer delta)
  and a live char count - driven by the same rAF `nowMs` ticker as the
  tool-duration pills; that ticker's `$effect` gate now also runs while
  reasoning is live, and the outer `finally` freezes
  `reasoningEndedAt` so an abort mid-thought can't spin it forever.
  None of this timing is written to Supabase. At persist time
  `onAssistantPersisted` freezes the final pills into the in-memory
  `reasoningPillsById` map (keyed by message id, active thread only),
  which `AssistantBody` reads so the pills survive the handoff from
  streaming bubble to persisted card and stay on the row for as long as
  the thread is loaded. A cold reopen has no in-memory entry and renders
  the header bare - same elision as the tool-duration pills. Terminal
  rows only: tool rounds render their reasoning inside the collapsed
  ActivityCard, which has no pills header to feed.
- **A tool round's reasoning delivers COLLAPSED inside its
  ActivityCard.** The old round-handoff pin
  (`reasoningSurvivesRoundHandoff` + `reasoningOpenById`) delivered the
  tool-group card with its ReasoningPanel OPEN when the user was
  mid-read of the live panel at the round boundary - a fix for the
  reasoning visibly vanishing at handoff. The ActivityCard replaces
  that surface: each tool round renders as ONE collapsed summary line
  (state matrix in `docs/dev/plans/activity-card-plan.md`), the
  round's reasoning folds INSIDE the card's expanded body behind its
  own collapsed-by-default "Reasoning" disclosure row (the card's
  per-call-row idiom - one tap on the card summary, one more on the
  row), and no automation opens either after delivery. The trade-off,
  accepted in that plan: a user mid-read of the live panel sees it
  close at the boundary and re-opens it with two taps on the
  delivered card. The old vanish-bug cannot recur - the reasoning is
  never destroyed, only tucked away.
- **The queue drains from two turn-settled tails, not one.**
  `maybeDrainQueuedMessages(threadId)` is called after the
  try/catch/finally of BOTH `runExchange` and
  `reconnectInflightTurn`. One tail is not enough: a turn whose live
  stream drops mid-answer `return`s out of `runExchange`'s catch into
  the reconnect poll, so a queue attached to exactly the flaky-network
  turns users most want to bank against would strand. It is called
  AFTER the finally, not inside it, so the new exchange acquires the
  cross-device claim the settling one has already released - and it is
  deliberately not awaited, so a long queue chains as sibling turns
  rather than nesting one promise inside the last. The drain asserts
  `slot.sending = true` synchronously before its first await, mirroring
  `send()`'s `claimedSlot` pattern, so the composer never flickers back
  to its idle shape in the handoff gap.

  Two things it deliberately does not do:

  - It does not drain when the
  settled turn left a `streamingError` on the slot (rate-limit
  exhaustion, a foreign response claim, a commit conflict). The user
  needs to read that banner, and a fresh turn would both bury it and
  most likely fail the same way, so the queue survives as visible cards
  and drains at the tail of whichever later turn succeeds.
  - It does not anchor the new exchange on the FIRST queued row -
  it anchors on the LAST. Every entry becomes its own
  `role='user'` row, so anchoring on the
  first would make the batch's own siblings trip
  `commit_assistant_message`'s newer-user-message conflict check.
- **Drafts must not enter realtime state.** The draft's in-memory
  id is a freshly-minted UUID; if a draft leaks into `addMessage`
  before being materialized, the realtime `INSERT` handler sees a
  thread it doesn't have, and the list gets out of order. The
  `isDraft` flag gates this; don't remove it.
- **The main chat loop does not ask Venice to auto-inject
  reference material into the user turn.** Both
  `enable_web_scraping` and `enable_web_search` are caller-gated
  in `venice.ts` and neither is set on the main loop's request.
  Live web search flows through the `web_search` tool (see
  `./tools.md`), which runs its own one-shot sub-completion with
  `enable_web_search: 'on'`, `enable_web_citations: true`, and
  `enable_web_scraping: true` (so a research query that quotes
  a URL can pull the page content), and returns
  `{answer, citations}`. The chat loop harvests those citations
  into a turn-scoped list and persists them on the terminal
  assistant row so the `CitationsPanel` and `^N^` superscript
  rendering have data to draw against.

  Historical context: scraping was unconditional on every
  completion, which auto-inlined any URL the user pasted into
  the user turn. The model misread that content as
  user-authored (observed: thanking the user for links they
  never sent, quoting snippets back as their words). The
  mitigation at the time was structural - a system-prompt
  boundary block plus an unconditional `<user_message>` fence
  around the current turn, with a `<datetime>` tag and an
  optional `<system_reminder>` directive riding outside the
  fence. With the URL-scraping flag flipped off, the fence
  came off too: the user message rides bare, datetime and
  title nudges moved into a dedicated per-turn metadata system
  message (see "Wire shape" below).

- **Wire shape (the request the browser ships to `/stream`).**
  `runChatLoop` assembles all four layers once per user turn
  and ships them as the initial request body. The function-side
  round loop appends new assistant / tool rows to the history
  between rounds but does not rebuild the layers; the trailing
  metadata block's wall-clock paragraph is therefore captured
  at send-time and stays static across tool rounds within the
  same turn. Four layers:

  1. **Baseline system prompt** (`buildSystemPrompt`) - identity, voice, the uncertainty / anti-fabrication
     protocol (admit the gap or close it with tools before
     answering; never invent citations or specifics to sound
     authoritative), recall framing, journal/wiki framing,
     every-tool-available framing, activity-narration rule,
     dynamic catalog. Fully stable across rounds - nothing in
     this layer varies per turn.
  2. **User-configured system prompts** - whatever's enabled
     in Settings -> Prompts for this thread, in order.
     `Chat.svelte` ships them at the head of `history`; the
     chat-loop walks the preamble in `splitSystemPreamble`
     and re-emits them right after the baseline.
  3. **Conversation** - the user/assistant/tool rows the chat
     loop is responding to, plus synthetic ephemeral
     `<think>` blocks pushed after the user turn in the
     priming chain: context-recall (one note stitched from
     its three persistent layers - memories, prior
     conversations, wiki - plus its follow-ups arm),
     samskara's compound prose (the
     instinct summary), samskara's situational fire (the
     matched-memory note, with parenthetical confidence
     hedges chosen from the memory's confidence score),
     and intuition synthesis. Each push is
     skipped when its source has nothing to say so we never
     burn tokens on empty `<think>` blocks.
  4. **Per-turn metadata system message** (`buildMetadataSystemMessage`) - a single system row composed once per turn, pinned at the
     TAIL of the request (after the conversation), carrying
     identity facts (user name + location when set), a
     wall-clock prose paragraph (local ISO 8601 + IANA zone +
     UTC + a "since your last reply" sentence on mid-thread
     turns), the thread-attachments inventory, the
     emphasis-markdown nudge when the toggle is on, and the title
     nudge (loud nag when
     the title is still the schema placeholder, soft drift hint
     when a model-set title might need refreshing). The opening
     turn is silent on the title - the auto-title worker owns
     naming there. With a reliable worker the loud nag rarely
     fires; it's the safety net for the case where the worker
     hasn't polled the row yet. The skills index is the final
     section, after the title nudge: one `name: description`
     line per saved skill, flattened and entry- and byte-capped,
     fetched per turn concurrently with the attachment
     inventory (one `Promise.all` in `loop.ts`; a failed fetch
     degrades to no section). It is the model's trigger surface
     for loading a matching skill's body on demand through the
     `skills` tool.

  **Why metadata rides at the tail, not before the conversation.**
  Venice (like every OpenAI-compatible backend) can only reuse a
  cached prompt prefix that is byte-identical from token 0. The
  metadata block carries a wall-clock timestamp that changes every
  turn, so positioned ahead of the conversation it shifted the
  first-differing byte to the top of the transcript and forced the
  entire history to be re-encoded on every turn and every tool round - the conversation never cached. Pinned after the conversation, the
  stable baseline + user-system + growing history form a cacheable
  prefix; only this small trailing block (plus the regenerated
  `<think>` priming, volatile turn-to-turn regardless) falls outside
  the cache. The tradeoff: the model reads ambient context after its
  `<think>` chain rather than just before the user turn, and the final
  wire row is `role:system` rather than the intuition `<think>`.

  `buildDatetimeParagraph` formats the wall-clock paragraph in
  ISO 8601 at **minute granularity** (local with offset, UTC Z form,
  IANA zone label). Seconds are dropped deliberately so the trailing
  metadata block stays byte-stable across tool rounds inside the same
  minute - a seconds-precision clock would defeat the prefix cache on
  the very block the tail-pinning is meant to keep cacheable.
  The "Your last reply on this thread was ..." sentence rides
  only on mid-thread turns where `lastAssistantTimestamp` is
  set - `Chat.svelte` walks its `messages` array for the
  latest persisted `role==='assistant'` row that isn't in
  `pendingDeleteSet`, and `formatRelativeDuration` buckets the
  wall-clock delta into a coarse human-friendly string. The
  sentence is OMITTED on the opening turn (no prior assistant
  to anchor against) and when the supplied timestamp doesn't
  parse, so a fresh thread never carries a misleading "just
  now". Synthetic ephemeral injections (intuition /
  context-recall / samskara `<think>` blocks) aren't persisted
  and therefore not eligible anchors - the semantic is "how
  long since you last actually replied to the user?", not
  "since any assistant-role row appeared on the wire."

## Where to go next

- `./tools.md` - the tool registry + two executors pattern.
- `./memory.md` - recall is a tool invocation from here; this is
  the other end of that wire.
- `./components.md` - `<Markdown>`, `<ActivityCard>`,
  `<ContextRing>`, `<ReasoningPicker>` are all mounted here.
- `./architecture.md` - the boot flow that gets us to this
  screen.
