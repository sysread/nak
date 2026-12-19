# Logging

The logger is the app's single entry point for diagnostic output.
Every subsystem calls into `createLogger('<source>')` and gets a
five-method surface (`trace` / `debug` / `info` / `warn` / `error`)
that feeds an in-app log drawer and, for the actionable levels
(info and above),
also writes to the browser console. `trace` and `debug` are
drawer-only - they don't mirror to the console at all, because
the per-cycle pipeline breadcrumbs that ride those tiers
flooded the browser console even at its default filter level. `info` / `warn` /
`error` still mirror through `console.log` / `console.warn` /
`console.error`. No call site in `src/` talks to `console.*`
directly - the one exception is `logger.svelte.ts` itself, which
is allowlisted in `eslint.config.js`.

## Level guidance

- `trace` - per-rotation breadcrumbs (a rotation is one pass of
  the cron schedule) that fire whether or not a pipeline found
  work to do ("probe found nothing", "no coherent cluster"). The
  edge agent fleets produce several of these per cron fire. They sit below `debug` and the drawer
  filters them out at the default tier.
- `debug` - decisions worth keeping visible whenever the drawer is
  at its default tier. Examples: a phase claimed a row, an agent
  returned a result, a save was rejected.
- `info` - one-shot lifecycle events worth seeing at a quieter tier:
  a new samskara record created (samskara is Nak's
  instinct-forming feature), a compound summary saved, a tool
  dispatched.
- `warn` / `error` - actionable problems. Routed through
  `console.warn` / `console.error`.

Console mirroring: only `info` / `warn` / `error` reach the
browser console. `trace` and `debug` are drawer-only, so the
actionable tiers stay legible in devtools while the noisy
per-cycle breadcrumbs are still searchable in the in-app drawer.

## Role

Two jobs, one module:

1. **Mirror the actionable levels to the browser console.** A user
   with devtools open sees `info` on `console.log`, `warn` on
   `console.warn`, and `error` on `console.error`. `trace` and
   `debug` skip the console mirror entirely and live only in the
   in-app drawer, where level filtering and search keep the
   high-volume pipeline breadcrumbs usable.
2. **Feed a capped in-app ring buffer.** The `logs` rune store
   exposes an `entries` array read by `LogsDrawer.svelte`. The
   drawer sits on the right edge of the Chat screen (same side
   as `ExtractedTextDrawer`; in practice only one of the two is
   open at a time, so having both open at once is tolerated but
   not optimized for) and renders the buffer with level
   filtering, source-tag filtering, substring search, and a
   clear button. The source-tag dropdown is built dynamically
   from the tags present in the buffer (sorted, deduped), so it
   stays in sync with whatever subsystems have actually emitted - no separate registration step when adding a new `createLogger`
   call site.

## Files

- `src/lib/logger.svelte.ts` - the logger module. Holds the
  reactive buffer, the drawer open/close singleton, and the
  edge-to-main relay ingress (`appendFromEdge`). Two ingestion
  paths only: direct main-thread `createLogger` calls and
  `appendFromEdge`.
- `supabase/functions/_shared/edge-log.ts` - the edge-side
  `createEdgeLogger`. Mirrors the browser logger API but publishes
  each entry to the user's `logs:<id>` Realtime Broadcast topic (see
  "Edge-to-main relay"). The Deno-side counterpart to this module.
- `src/components/LogsDrawer.svelte` - the right-side drawer.
  Reads `logs.entries` and `logsDrawer.state.open` reactively.
  Composition only: the filter runes, the three `$effect`s
  (re-seed filters on open, Escape listener, scroll-pin tail),
  the clipboard orchestration, and the markup. Every decision
  the panel makes is delegated to the primitives module next
  door.
- `src/lib/ui/logs-drawer.ts` - pure UI-behavior primitives.
  `entryMatches(entry, filter)` + `splitNeedles(search)` for
  the filter predicate; `availableSources(entries)` for the
  source-tag dropdown; the `hasStructuredDetails` /
  `inlineStringDetails` / `structuredDetails` partition over
  detail arrays; `formatStructured` and `normalizeDetail` for
  the structured-render and clone-safe-snapshot paths;
  `highlightSegments(text, needles)` for the multi-needle
  range-merge highlight algorithm; `formatTimestamp`,
  `nearBottom`, `emptyMessage`, and `buildLogSnapshot` for the
  rest. Unit-tested directly at `tests/logs-drawer.test.ts`
  with plain vitest (50 cases, no mount, no harness).
- `src/screens/Chat.svelte` - mounts `<LogsDrawer />` and owns
  the scroll-icon button in the top bar that toggles it.

## Entry points

```ts
import { createLogger } from '$lib/logger.svelte';

const log = createLogger('samskara');

log.info('fire: recorded cohort', cohortId);
log.warn('fire: embed failed', err);
log.debug('payload', { foo, bar });
```

Pick a short, stable source tag. Existing tags:

- `update` - service-worker update lifecycle
- `reflection`, `wiki`, `wiki-librarian`, `rem`, `deep-sleep`,
  `bias` - the reflection agent, the autonomous wiki agent, the
  wiki librarian, the memory librarian's two passes (`rem` and
  `deep-sleep`), and the bias pipeline (analyze + aggregate),
  which run in the venice edge function and reach the drawer over
  the Broadcast log channel (see "Edge-to-main relay"). The
  bias-profile priming render at turn entry (`applyBiasPriming`
  in the venice function's priming stage) is edge-side too, so
  the whole feature groups under one drawer filter
- `auto-title`, `topics`, `summary`, `memory-topics`,
  `recipe-topics` - five of the six curation units (also edge-side,
  in the
  venice function; the sixth, rechunk, has its own `rechunk`
  source), driven by the chat-turn tail (the work that
  runs right after a chat turn completes) and the hourly curation
  sweep; one source per unit so the drawer can isolate a
  single queue
- `stream` - the streaming chat orchestrator
  (getStreamingResponse), also edge-side. The browser renders the
  turn's content off the stream channel; this source carries the
  operational layer: tool dispatch and outcomes per round (info),
  the turn's terminal kind (how the turn ended; info), retry signals - rate-limit
  waits, truncated-stream re-rolls, output-guard retries - (warn),
  and failures (error). Round transitions and event tallies ride at
  debug. Each line starts with the per-turn runId correlator.
- `recall`, `conversation-recall`, `wiki-recall` - the mid-turn
  recall agents (edge-side, spawned by chat tool calls): input
  preview at debug, run summary at info, failures at error
- `context` - the umbrella context-gather tool (edge-side): derived
  query at debug, per-layer counts at info, layer failures at error
- `attachment-gc` - the cron attachment orphan-object GC sweep's
  per-user "reclaimed N orphaned attachment object(s)" summary
  (edge-side); reclaims bucket objects left behind by a deleted thread
- `recipe-image-gc` - the cron recipe-image GC sweep's per-user
  "reclaimed N orphaned recipe image(s)" summary (edge-side)
- `embeddings` - the cron embed backfill's per-user "embedded N
  item(s)" summary (edge-side); ticks that drain nothing emit
  nothing
- `feedback` - the feedback subsystem's state changes (edge-side via
  createEdgeLogger: the tool's close/reopen/reply; desk-side via a
  realtime.send DO block in the CLI's SQL - set/reply notify-worthy,
  and the desk-seen read receipt emits QUIET (notify off) whenever
  the desk_seen_at stamp advances past unseen messages, once per
  advanced report). Each entry carries one
  structured json detail (the FeedbackLogEvent in
  `_shared/feedback-log.ts`); the emit site sets the notify flag
  per `isNotifyWorthy` (status changes; non-self replies only) -
  see docs/dev/feedback.md, "Notifications on feedback events".
  Creation is deliberately not an event - the reporter is
  right there when a report is filed
- `wiki-manual` - the per-article "Ask agent to update" flow. One
  tag for both halves (same pattern as `samskara` / `bias`): the
  edge `/wiki-manual-update` route logs the start + preview-stage
  outcome (info/debug), and the browser panel logs the user's
  accept/decline choice (debug) and the DB commit (trace) on Accept
- `samskara` - the samskara formation pipeline (edge-side, turn
  tail + hourly sweep, via the Broadcast log channel) plus the
  browser chat-loop helpers in `src/lib/samskara/` (the fire
  write, the stub reservation, the compound read). Deliberately one tag for both halves so the
  feature groups under a single drawer filter, same pattern as
  `bias`
- `chat-loop` - the browser-side turn orchestrator
  (`src/lib/chat/loop.ts`). Notably carries `venice request wire` at
  debug: the full `requestMessages` array sent for the turn's opening
  round, priming `<think>` chain included. Round-1 wire only (later
  tool rounds run edge-side under `stream`). Switch the drawer's
  level filter to `Debug+` when a
  turn answers the wrong thing - it shows exactly what was on the wire
- `chat` - main screen one-offs (e.g. attachment persist failures)
- `offline` - the offline cache (`src/lib/offline-sync.svelte.ts`,
  browser-side). Connectivity transitions (info), the per-sync
  headline "saved N article(s), M recipe(s) (wrote X, evicted Y)"
  (info) with a per-store breakdown in the details, a skipped sync
  when the server is unreachable (warn - the never-evict-on-failure
  path), and per-record read-through outcomes - fetched / served from
  cache / not cached (debug). This is the surface for confirming on a
  real device that favorited records actually downloaded

Rest arguments after the message string are "details". The drawer
renders string details inline as a second line under the message;
Error instances, objects, and arrays get an expand caret that shows
a pretty-printed stack or JSON body.

## Data model

```ts
interface LogEntry {
  id: number;              // monotonic, buffer-local
  timestamp: number;       // Date.now()
  level: 'trace' | 'debug' | 'info' | 'warn' | 'error';
  source: string | null;   // from createLogger(source)
  message: string;
  details: unknown[];      // rest args, with Error/JSON preserved
}
```

The buffer is capped at `MAX_ENTRIES` (2000). When exceeded, the
oldest entries are dropped from the head so the drawer's scroll
position stays meaningful across bursts.

## Edge-to-main relay

Background work that runs in the venice edge function (reflection,
the wiki agents, the memory-librarian passes, the five curation
units, the samskara formation pipeline, the mid-turn recall
agents, and the streaming orchestrator itself) has no direct path
to the drawer - its `console.log` lands only in Supabase's
function logs.
`createEdgeLogger(userId,
source)` in `supabase/functions/_shared/edge-log.ts` restores the
drawer as the single observability surface. It mirrors the browser
`createLogger` API (`trace` / `debug` / `info` / `warn` / `error`)
and, for each entry:

1. Console-mirrors to the function log (all tiers - the function
   log has no devtools-noise problem, so it keeps a complete record
   even when the drawer is closed or disconnected).
2. Serializes the entry to the **same `SerializableLogEntry` shape**
   the browser buffer stores and POSTs it to the Realtime broadcast
   HTTP endpoint on the private `logs:<userId>` topic.

The browser subscribes via `SupabaseService.subscribeToUserLogs`
(wired in `Chat.svelte` on the same auth lifecycle as the thread
subscription) and feeds each payload to `appendFromEdge`, which
lands it in the same ring buffer as local logs - a server-side
`reflection` entry renders indistinguishably from a browser one.
Authorization is the "log channel: owner subscribe" policy on
`realtime.messages` (the topic name carries the owner id, so a user
only ever sees their own logs); the function publishes under
service_role and bypasses it.

`createEdgeLogger` exposes a `flush()` that awaits every in-flight
broadcast POST. A caller running under `EdgeRuntime.waitUntil`
(the chat-turn curation + samskara + reflection tail) MUST
`await log.flush()` before
settling, or the runtime can tear down the last un-awaited send - typically the outcome line, the one most worth seeing. The wiki
sweep flushes per processed thread for the same reason. The console
mirror means a dropped broadcast still survives in the function log,
so flush is about drawer fidelity, not data safety.

### The notify flag

An entry may carry `notify: true` (the emit site sets it via the
logger's `notify()` method - both the edge and browser loggers have
one). The ingest contract, on both origins:

1. **Fires at ingest.** The logger calls the registered ingest
   handler (Chat.svelte registers the notify-ingest router)
   synchronously when the entry arrives - the notification is never
   deferred to a render cycle or a later read.
2. **Exempt from the cap.** The ring buffer's rotation never evicts
   a notify-flagged entry (`evictionIndex` in `logger.svelte.ts`);
   an all-flagged buffer holds over cap. A lossy diagnostic channel
   must not eat notifications.

The notify DECISION belongs to the emit site; the handler (the
router, `src/lib/ui/notify-route.ts`) honors the flag blindly and
only shapes the delivery. Never re-classify handler-side.

## Contracts

- **No direct `console.*` in `src/`.** Enforced by the default
  `no-console` ESLint rule; overridden only for
  `src/lib/logger.svelte.ts`.
- **Logger writes are synchronous and fire-and-forget.** The
  edge broadcast path swallows failures (logged to the function
  console). The console mirror has already carried the entry on
  both sides, so a dropped broadcast loses drawer fidelity, not
  information - except trace/debug in the browser, which are
  drawer-only and have no console fallback.
- **The ring buffer is capped.** Code that spins in a tight error
  loop can't OOM the tab through logging.
- **`logs.clear()` is destructive.** Bound to the drawer's Clear
  button. Nothing else should call it.

## Interactions

- **Chat** - mounts `<LogsDrawer />` and owns the top-bar toggle
  button. See `docs/dev/chat.md`.
- **Build & deploy** - the service-worker update lifecycle
  (`src/lib/update.svelte.ts`) is the noisiest main-thread source;
  the `update` source tag is load-bearing for debugging
  spurious-banner and reload-hang reports. See
  `docs/dev/build-deploy.md`.
- **Embeddings**, **Memory**, **Summaries**, **Topics**,
  **Auto-title**, **Attachments**, **Samskara** - each background
  pipeline emits progress breadcrumbs through `createEdgeLogger`;
  browser-side helpers use `createLogger`.
  See the respective feature docs for which transitions log
  what.
- **Feedback reports** - the `feedback` source carries the
  subsystem's state-change events (edge tool + desk CLI),
  notify-flagged at the emit site; the ingest router delivers them
  to the notify surface, and the same route decision drives the
  Feedback screen's live refresh (the feedback store refetches the
  named report's surfaces quietly and marks unseen activity for the
  nav dot). See `feedback.md`, "Notifications on feedback events".

## Gotchas

- **`.svelte.ts` suffix is required.** The module uses `$state`
  runes for the buffer and the drawer open/close singleton; the
  Svelte transformer only runs on files matching `*.svelte` or
  `*.svelte.ts`.
- **Error instances don't survive the Broadcast channel.** The
  edge serializer flattens them into `{name, message, stack}` and
  `appendFromEdge` reconstructs a plain Error-like object.
  The drawer's renderer reads `.stack` off whatever it gets, so
  local and relayed entries are indistinguishable to the UI - but
  a downstream consumer that wanted a real `Error` instance would
  need to reconstruct it.
- **Edge logs are ephemeral in the drawer.** Broadcast has no
  backlog: an entry published while the browser isn't subscribed
  (drawer-bearing tab closed, or before the `subscribeToUserLogs`
  channel joins) is not in the drawer. It still lives in Supabase's
  function logs - the console mirror is the durable record. Don't
  treat the drawer as a complete server-side audit trail.
- **The log channel must be subscribed with `private: true`.** That
  flag engages the `realtime.messages` RLS policy that scopes the
  topic to its owner. A plain `private: false` subscribe would join
  a public room and never receive the edge function's private-flagged
  broadcasts.
