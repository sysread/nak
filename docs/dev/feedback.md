# Feedback reports

The administrator's intake pipeline: the chat model files structured
reports - bugs and friction it hit in its OWN tools, plus feature
ideas the user floats in conversation - into a `feedback_reports`
table through the `feedback` combination tool; Jeff's local agent
sessions work the queue via `mise run feedback` and close the loop
by setting status where the model sees it on its next read. It is
the persistent backing store for the live intake-desk coordination
that otherwise lives in chat.

## Role in the app

Content has two writers; governance is symmetric; every transition
is audited. The chat model CREATES reports, REPLIES on them, and
READS them back (list / get / search, including current status,
note, reply thread, and transition history); as the
administrator's account it GOVERNS terminal transitions - close
(done/wontfix, note required) and reopen - because "close that
report, it's moot" from chat must just work. The desk (the
`scripts/feedback.mjs` CLI, driven by the
`.opencode/skills/feedback-desk/` skill) triages, works the queue
(watcher-driven via `poll`/`ack`), replies, and owns the WORKING
transitions (open, in_progress). Every transition lands an audit
row in feedback_status_transitions naming the actor ('account' =
Jeff via chat, 'desk' = Jeff via CLI). The browser never touches
the tables at all.

The feature is the third combination tool (the skills/rules
pattern), and the first nak surface gated on an ADMINISTRATOR
allowlist rather than per-user ownership: Jeff's account can file
and read; the family accounts get the tool declared on the wire
(the never-gate-the-wire rule) and an honest refusal at dispatch.

## Files

- `supabase/schema.sql` (feedback_reports section, immediately
  before the Data API grant block) - the table, the reply-thread
  table (`feedback_report_replies`), their two + one indexes, the
  touch trigger, and RLS enabled with ZERO policies (see
  Data model); plus the `admin_user_ids` column on `app_config`.
- `src/lib/feedback.ts` - the canonical char limits + kind/status
  unions.
- `supabase/functions/_shared/feedback-limits.ts` - the Deno-island
  mirror; `tests/feedback-limits-parity.test.ts` pins the pair.
- `src/lib/tools/feedback.schema.ts` - the browser wire schema:
  the op enum (report / list / get / search / reply), per-op
  params, the detail-panel `formatArgs`, and the capture-trigger
  teaching in the description.
- `src/lib/tools/index.ts` - `feedbackToolbox` + the TOOLBOXES
  append (last position).
- `supabase/functions/venice/tools/feedback.ts` - the edge
  implementation, self-registering. The admin gate runs FIRST in
  execute; b-strict throughout.
- `supabase/functions/tests/feedback_tool.test.ts` - the Deno
  behavioral tests (gate cases, stamping, list semantics,
  quoted search, the WHO-tripwire net (only close/reopen reach
  update; actor='account' pinned on their audit rows), and the
  v2 chat-image pins (user pin, copy, refusals)).
- `supabase/functions/tests/skills_barrel.test.ts` - the feedback
  membership pin (the net caught nothing for ADDITIONS before
  this; the barrel import line is now load-bearing).
- `scripts/lib/feedback.mjs` - the desk script's pure SQL builders
  (transition guard, LIKE escaping, allowlist union, note
  truncation, id-prefix resolution, the poll/arm news expression)
  plus the arg-plumbing helpers the mise usage-spec contract needs
  (rebuildArgv, splitShellWords, parseTuplesRows);
  `tests/feedback-script.test.ts`.
- `scripts/feedback.mjs` - the desk CLI (`mise run feedback`).
- `scripts/admin-grant.mjs` - the ONLY grant path
  (`mise run admin-grant`); the setup config editor deliberately
  has no admin field (a gum-input list cannot carry a uuid[]).
- `knip.json` - both CLIs in the `entry` list (unlisted scripts
  fail the gate's files rule).
- `.mise.toml` - the `feedback` + `admin-grant` tasks.
- `.opencode/skills/feedback-desk/SKILL.md` - the desk loop the
  coordinator/desk sessions run, with the watcher recipe.
- `docs/user/feedback-reports.md` - the end-user manual page (the
  in-app Help renders it).
- `docs/qa/use-cases/feedback-reports.md` - the walkthrough +
  results log.

## Entry points

- **`feedback` tool call** - the chat model's op dispatch. The gate
  reads `app_config.admin_user_ids` (per call - the row is also
  readable by family accounts, so the server-side re-check is what
  keeps the readable list safe) and throws the two-case refusal
  (unseeded allowlist -> "run admin-grant"; non-member ->
  administrator-only).
- **`mise run feedback`** - the desk: `list [--all]`, `next` (the
  oldest open report with its full reply thread), `get <id>` (one
  report - body AND reply thread), `search <phrase>`, `reply <id>
  <text>`, `set <id> <status> [--note] [--expected]`, `poll` /
  `ack` (the thatch-watcher condition pair: poll exits 0 on news
  since the watermark; ack stamps it, REFUSING with exit 1 and the
  unhandled reports named while a non-terminal report's news is
  newer than the watermark with no desk-authored reply/transition
  after it - handle first, never ack over it), and `arm` (ack +
  confirm quiet in one verb - the same refusal applies; the
  watermark stamps, the poll condition is verified to read quiet,
  and the queue state prints; register the watcher right after).
  The desk's reads stamp the report's
  `desk_seen_at` receipt (get/next per report; ack/arm for every
  report with unseen activity) - the UI's desk-read receipts (the
  report card's "Seen by desk" marker, the reply cards' "Read:"
  line), which land LIVE: an advancing read emits a quiet desk-seen event
  on the log relay (never for a read that advances nothing).
  Ids accept the full uuid or a hex PREFIX (the short id list
  prints): exactly one match proceeds, several list and bail, none
  bails not-found. `--help` renders the task's usage spec (through
  mise) or the full help (direct runs). Linked project via the
  Management API; `NAK_TARGET=local` spawns dev-sql for QA and dev
  watcher testing (poll/ack/arm included) - the real queue is the
  linked project. Never prompts - it bails when the token or
  project ref is missing (agent-driven runs fail loudly).
- **`mise run admin-grant`** - lists the project's users
  (`select id, email from auth.users` through the same runSql
  trust boundary; fallback: the user-edit.mjs service-role
  recipe) and upserts the picked uuid into the allowlist.
- **The feedback-desk skill** - the coordination loop the desk
  sessions run (poll -> verify -> route -> close the loop).

## Data model

- **`feedback_reports`**: `id`, `user_id` (FK auth.users), `kind`
  check (bug / friction / idea), `title` (200), `body` (4000),
  `tool_name` (64, null), `thread_id` (null - server-stamped
  provenance, never an argument), `status` check
  (open / in_progress / done / wontfix, default open),
  `status_note` (500, null), `filed_by` (nak | human, default
  nak - the writer identity), the desk-claim pair
  (`desk_claim_holder` text null, `desk_claim_expires`
  timestamptz null - the claim-RPC pattern's columns and TTL
  without the RPC), `desk_seen_at` (timestamptz null - the desk's
  read-receipt watermark, below), timestamps. Indexes:
  `(status, created_at desc)` partial where status in
  (open, in_progress) - the desk poll, no user_id (the desk sees
  the whole queue); `(user_id, created_at desc)` - the tool's
  list; `(desk_claim_holder)` partial where non-null - the claim
  lookup.
- **`desk_seen_at` - the read-receipt watermark** (feature
  4dc3ef40). ONE nullable timestamptz on the report, advanced to
  now() by every desk-side read; the UI derives per-message
  read receipts from it (message `created_at <=
  desk_seen_at`; the reply cards render them as a "Read:" meta
  line, the report card inline as "Seen by desk"). Design (b) of the two shapes the feature brief
  outlined - chosen over (a), a per-reply `read_at` column stamped
  in bulk at desk-read time: a bulk stamp writes N reply rows to
  encode one fact (all stamps in one pass are identical), needs a
  column on the replies table, and its information is fully
  derivable from one watermark. One column, one write per read,
  idempotent, monotone (reads only move it forward), and the
  derived rendering means a message filed after the stamp shows no
  marker until the desk reads again - the honest state.
  **Authority: the stamp is a DESK-side write** - the CLI's
  get/next (per-report) and ack/arm (every report with unseen
  activity), plus the ops module's get op; the browser's /feedback
  route opts out (`stampDeskSeen: false`) because the panel's own
  detail loads and quiet refetches are the reporter reading, and
  stamping them would forge receipts. The browser renders the
  marker (`deskSeenMarker` in src/lib/ui/feedback.ts) and never
  writes the column - the authority line stays intact. The stamp
  update rides the touch trigger, so a desk read refreshes
  `updated_at` too; `updated_at` means "last write OR desk read",
  and the desk stamp creates no poll news (the news expression
  reads created_at columns only).
- **`feedback_report_replies`**: `id`, `report_id` (FK
  feedback_reports on delete cascade), `user_id` (the report
  owner's, selected from the report row so a foreign insert lands
  zero rows), `author` check (assistant = the chat model's reply
  op; desk = the CLI), `body` (2000), `created_at`. Index:
  `(report_id, created_at)`. Replies are content - they never
  move status.
- **`feedback_status_transitions`** (r5): `id`, `report_id` (FK
  feedback_reports on delete cascade), `actor` check (account =
  Jeff via chat; desk = the CLI), `from_status`, `to_status`,
  `note` (500, null), `created_at`. Index:
  `(report_id, created_at)`. Append-only - no update or delete
  path exists. The desk's write is ATOMIC (one CTE: update +
  audit insert in one statement); the tool path's audit insert is
  best-effort (the rules_changelog contract).
- **`touch_feedback_report_updated_at`** - the single-writer
  updated_at convention (the desk script, the tool's
  close/reopen, and the trigger are the only updaters).
- **RLS enabled, ZERO policies, NOT in the realtime publication.**
  The first table to rely on the grant block's own rule that a
  table without a permissive policy is unreachable no matter what
  the block grants (schema.sql, "Data API reachability grants"
  comment). The section's comment says why no exclusion is needed;
  do not "fix" the missing policies.
- **`app_config.admin_user_ids`** - uuid[] not null default '{}'.
  Written only via the service role; READABLE by any authenticated
  member (app_config's one policy) - harmless because the gate
  re-checks server-side per call, but never trust the readable
  list client-side: the column is an authorization input, not a
  browser-fetched secret like the Venice key.

## Contracts

- **The authority line (v2, r5 - symmetric governance)**: the
  admin's ACCOUNT governs terminal transitions (close =
  done/wontfix, reopen) from chat; the DESK owns the working
  transitions (open, in_progress). Every transition is a
  conditional UPDATE carrying the row's CURRENT status
  (`where status = <expected>`) - a concurrent move reads as a
  zero-row update and the actor gets a re-read-and-retry error,
  never a blind overwrite. Reopen (done/wontfix -> open) can come
  from either side. The model deliberately has NO generic status
  op.
- **The desk's liveness + claims**: the CLI's poll/ack/arm stamp
  `app_config.feedback_desk_last_seen` (the heartbeat); the tool's
  `intake_status` op reads it + the open count - `desk_alive`
  within the 45-min window (the ~30-min safety net plus margin),
  'unattended' beyond - so the model answers "is anyone
  listening?" honestly. Claims: `set ... in_progress` claims the
  report with the checkout's desk id (30-min TTL, self-healed on
  death); a live foreign claim blocks the desk's write; the
  reporter's account is never claim-blocked; the read paths show
  claimed-by + expiry.
- **The read receipt**: a desk-side read of a report advances its
  `desk_seen_at` watermark (see Data model), and the UI renders the
  receipt on thread messages at or before it - the report card's
  inline "Seen by desk" marker and the reply cards' stacked
  From / Sent / Read meta lines (the "Read:" row carries the
  receipt stamp; deskSeenMarker returns the bare stamp so the two
  renderings share one qualification). The CLI's
  `get` prints the reply thread for the same reason it stamps: the
  desk otherwise had no CLI path to a CLOSED report's thread at
  all (next only reads the oldest open report) - the exact thread
  a read receipt on Jeff's closed-thread reply asks about.
  **The receipt is live**: every stamping path reads an advance
  gate FIRST (the same unseen-activity predicate the bulk stamp
  applies - the gate must run before the stamp, which destroys the
  pre-watermark it compares against), then emits ONE quiet
  `desk_seen` event per gated report on the logs relay
  (`buildDeskSeenGateSql` / `buildDeskSeenNewsGateSql` +
  `deskSeenEvent` in scripts/lib/feedback.mjs). A read that
  advances nothing emits nothing; the ack/arm pass emits once per
  advanced report, never per stamped message. The emit reuses the
  notify DO block's transport with the notify flag OFF - the Seen
  marker is the signal, never a banner (report 20ac0d7e).
- **The ack refusal (report acf1d4b9)**: `ack` and `arm` REFUSE
  (exit 1, nothing consumed - no watermark write, no receipt
  stamps, no heartbeat) while a non-terminal report (status
  open/in_progress) carries news newer than the poll watermark
  with no desk-authored reply/transition after it. The refusal
  names each report's short id + title; the desk replies/sets on
  each first, then acks cleanly. The handling evidence is
  DESK-authored activity only: desk rows are themselves news, so
  "desk activity older than the newest news" is exactly "the
  newest news is not desk-authored" - a `get` is a read, not a
  handling (the receipts it stamps are the separate desk_seen_at
  feature). A report the HUMAN closed from chat (terminal status
  set by the account actor) is handled-by-the-human and never
  blocks; terminal rows never block. This closes the ack-swallow
  bug: an ack used to consume news the desk never read - the
  report's created_at fell under the new watermark, so the poll
  never fired again, the report sat unacknowledged for a day, and
  the ack had even stamped its desk_seen_at receipt unread. The
  gate shares the poll's per-report news expression
  (`REPORT_NEWS_GREATEST` in scripts/lib/feedback.mjs), so the
  refusal and the news can never drift apart.
- **The never-gate-the-wire application**: the tool is declared
  for every account; the refusal is dispatch-time with an honest
  error result. Withholding the tool for non-admins would trade a
  readable refusal for the silent-empty-completion failure class.
- **list unfiltered by default**: the read-back path must see
  done/wontfix rows to report what the desk did; the optional
  status filter narrows. search spans ALL statuses so the dedup
  guard sees a resolved report before filing a duplicate.
- **The audit trail**: every transition lands a
  feedback_status_transitions row with its actor; the desk's is
  atomic with its write (one CTE), the tool's is best-effort on a
  landed write (the rules_changelog contract). The poll's
  greatest() includes the transitions table, so a chat-side close
  wakes the desk's watcher.
- **No embeddings** (deliberate divergence from rules/skills): the
  corpus is tiny and human-curated; search is the quoted ILIKE
  logic tree. Revisit only if the corpus grows.
- **Approval arrives via the thread** (Jeff's ruling, 2026-12-17):
  for a desk fix that needs his merge sign-off, the ask happens on
  the report's reply thread, and his nak-chat reply ("have it
  merged please") IS the dev-workflow intercept-point approval -
  no separate confirmation channel. The desk merges (squash to
  main) and replies with the landed SHA.
- **The capture trigger lives in the toolbox description** (the
  catalog renders it on every request): concrete triggers only -
  structural failures, recurring friction, user-suggested
  features; one-off transient errors are not reports; the
  check-before-filing dedup guard; announce-in-reply.

## Rendered surfaces + the filing form (report a93ef0dc)

The UI panel's readability fixes, decided 2026-12-18:

- **Markdown rendering.** Report bodies and reply bodies are
  model- or admin-authored markdown, so the panel renders them
  through the shared `Markdown.svelte` component (marked + the
  DOMPurify allowlist in `src/lib/markdown.ts` - sanitization is
  the renderer's, never raw HTML). Status notes and transition
  notes stay plain text: they are governed one-line whys, not
  documents. The plain-text `white-space: pre-wrap` styles come
  off the bodies that render markdown.
- **Panel scroll + padding.** The panel body adopts the wiki
  panel's shape: `.feedback-panel { flex: 1; min-height: 0 }`,
  `.feedback-body { flex: 1; min-height: 0; overflow-y: auto;
  padding: 1rem 1.25rem 2rem }`. This is also the Android
  keyboard fix (reports a93ef0dc + b52b1b10): the filing form's
  textarea previously sat in a non-scrollable panel, so nothing
  could lift it above the on-screen keyboard; a scrollable body
  lets the browser scroll the focused textarea into view, and the
  shell's existing keyboard plumbing
  (`interactive-widget=resizes-content` + `--keyboard-inset`) does
  the rest. It is likewise the mobile scroll-architecture fix
  (report 839f203d): overflow content - the reply composer,
  the status history - becomes reachable.
- **Back affordance + issues-list rows** (report b52b1b10): the
  detail card gains a mobile-only "Back to reports" button (the
  sidebar covers wide viewports, so the 720px media query hides
  it there); deselecting routes `{feedback_report_id: null}` and
  the shell's `onDeselect` auto-opens the drawer on mobile (the
  cookbook panel's deselect flow). The sidebar rows read as an
  issues list: leading status dot + title on line one, status
  word / kind / filed date as the meta line. A trailing accent dot
  marks a report with unseen activity (the live-refresh consumer
  below); opening the report clears it.
- **Label/content color hierarchy** (report acf1d4b9): the detail
  view's meta stamps (kind, filed, about, Seen-by-desk) and the
  section headings render as muted uppercase micro-labels (the
  `.rules-card-heading` vocabulary), while the title, the bodies,
  and the notes pin `--text` at full contrast - structure recedes,
  content pops. Status chips keep their semantic colors; bare
  timestamps stay `.subtle`. In the terminal style the reply cards
  join the informational-card side-bar family (styles.css terminal
  deltas).

**Stamp display zone** (report 70a316ab): every feedback stamp -
the sidebar's filed date, the detail's filed line, thread
timestamps, transition stamps, the Seen-by-desk marker - renders in
the browser's LOCAL time zone (Jeff's 2026-12-23 ruling; previously
UTC). The conversion is strictly display-time: stored values stay
UTC, and the comparison surfaces (`deskSeenMarker`'s watermark
check, `deskLiveness`'s age math) run on parsed Date instants,
never on rendered strings. The formatters (`filedDateLabel` /
`threadStampLabel`) take an optional IANA `timeZone` parameter that
exists only for test determinism: production omits it, tests pin
exact strings with `'UTC'` or `'America/Denver'` and assert the
default path against the runtime's own resolved zone (see
src/lib/ui/feedback.ts). The desk-liveness pill's "seen N min ago"
is relative, so it needs no zone.

## The desk-liveness indicator (the drawer's heartbeat pill)

At the top of the Feedback panel a small status row answers "is
anyone watching the queue right now?" - the browser-side consumer
of the same heartbeat the intake_status op reads. The same verdict
also renders as a dot in the diagnostic-pills registry (see
"Cross-surface" below). Three bands:

- **Green, "Desk on watch · seen N min ago"** - the heartbeat is
  under `DESK_POLL_FRESH_MINUTES` (15) old: the desk's poll
  cadence is beating.
- **Yellow, "Desk quiet · last seen N min ago"** - under
  `DESK_ALIVE_WINDOW_MINUTES` (45) but past the poll cadence: the
  machine may be napping. This is the SAME 45-minute window the
  edge tool's `intakeStatusOp` uses
  (`supabase/functions/venice/tools/feedback-ops.ts:736-778`),
  imported from the canonical constants file (`src/lib/feedback.ts`)
  rather than copied - the parity pin
  (`tests/feedback-limits-parity.test.ts`) keeps the Deno mirror
  honest, and the verdict helper cannot drift from the op.
- **Gray, "No desk watching"** - older than the window, or no
  stamp at all. Absence reads as absence (Jeff's ruling: gray, not
  red - it is not an alarm), and the label never shows a stale
  time dressed up as live.

Mechanics:

- **The signal** - `app_config.feedback_desk_last_seen`, stamped
  by every desk poll/ack/arm (`buildHeartbeatSql`); the desk's
  10-minute automation keeps it fresh while Jeff's machine is
  awake (see "Unattended operation" below).
- **The read** - `getFeedbackDeskLastSeen` in the settings slice
  (`src/lib/supabase/settings.ts`), delegated one-for-one through
  the facade; the price-caps/admin-allowlist read pattern
  (selects only the stamp column, never `venice_api_key`). Any
  error or missing row returns null, which the pill renders as
  the gray state: a failed read degrades to honest absence, never
  to a live-looking guess.
- **The verdict** - `deskLiveness(lastSeen, nowMs)` in
  `src/lib/ui/feedback.ts` (pure, injectable clock, truth-table
  tested with both band boundaries pinned). It normalizes pg's
  two-digit-offset text form the same way the edge op's
  `normalizeTs` does, so a stamp that parses there parses here.
- **The refresh** - the headless `FeedbackDeskWatch` poller
  (mounted once in Chat.svelte's signed-in branch) reads on start
  and every `DESK_REFRESH_MS` (30s), recording into the shared
  `deskLivenessWatch` rune store (`src/lib/desk-liveness.svelte.ts`)
  - including null on a failed read, which degrades to the gray
  state rather than a stale stamp. This panel reads the store and
  runs no interval of its own: the mounted-only lifecycle was
  report fae3a7a4's real gap (the drawer tab's `{:else if}` chain
  destroys the panel on tab switch, which used to kill the poll).
  The poll is gated on `app.supabase && app.isAdmin` - non-admins
  neither poll nor see a pill. No realtime: the stamp only moves at
  the desk's poll cadence, so a half-minute re-read is all the
  honesty the pill needs.

### Cross-surface (the registry's desk pill)

The same verdict also renders as a DOT in the diagnostic-pills
registry - the bottom slot of the desktop column (and the mobile
wharf), admin accounts only, present in ALL three states (the
green is the reassurance; gray is honest absence, never an alarm).
It reuses the exact `deskLiveness()` verdict and the same
theme-aware dot colors (`--ok` / `--warn` / `--muted`), and taps
through to this tab. Visibility follows the pill surfaces: the
desktop column lives in the chats/artifacts tabs' main panel, so
on other drawer tabs the dot is absent while the poll keeps
running - returning to this tab (or the chats tab) shows a fresh
verdict immediately. See `./diagnostic-pills.md` for the registry
mechanics.

## Attachments (the filing form's screenshot + the chat-image copy)

Design decided 2026-12-18 (report a93ef0dc's third ask). One
screenshot per report; the row carries the pointer.

- **Bucket `feedback`** (private), keys
  `<user_id>/<client-uuid>/<filename>` (row-id-keyed: re-uploads
  get distinct keys, so three policies - select / insert / delete
  - not the content-addressed four). Policies are the house
  self-prefix predicate ANDed with the ADMIN gate:
  `auth.uid() = any((select admin_user_ids from public.app_config
  where id = true))` - the same allowlist the ops module's gate
  reads, subqueried (app_config is authenticated-readable, so the
  policy can read it; qualified `public.` because the storage
  runtime's search_path is the one unknown). Service-role writers
  (the edge function, the GC) bypass RLS as everywhere.
- **Schema**: `feedback_reports.attachment_path text null`
  (`add column if not exists`) plus a plain index on it - the GC
  anti-join probes the column per bucket object, so it must stay
  index-probable (the `wiki_record_files_storage_path_idx`
  rationale).
- **Upload path (browser-direct)**: the filing form gains an
  image picker (accept image/*, preview + remove before filing).
  The size cap is the attachments module's `MAX_ATTACHMENT_BYTES`
  (`src/lib/attachments.ts`) - no new feedback-specific limit
  constant, which would trip the feedback-limits parity pin. On
  submit the browser uploads to the bucket at a client-minted
  uuid path, then passes `attachment_path` to the report op.
  Upload-then-fail leaves an orphan object - the GC sweep is the
  backstop.
- **Read path**: the get/list ops return `attachment_path`; the
  detail panel mints a short-lived signed URL client-side (the
  admin's own JWT passes the bucket's admin-gated SELECT) and
  renders the image.
- **Ops module**: `reportOp` accepts an optional
  `attachment_path`, validated to the caller's own
  `<user_id>/` prefix with no `..` segments. The CHAT tool's wire
  schema does not declare it - the upload path belongs to the
  filing form (validateToolArgs rejects the unknown key); the
  model's own image attach is the separate `attachment_filename`
  param below.
- **GC sweep `feedback-attachment-gc`** (daily): orphan bucket
  objects - no `feedback_reports.attachment_path` claims them,
  1-hour age grace - a direct clone of wiki-record-file-gc
  (reusing its pure driver), backed by the
  `list_orphan_feedback_objects` RPC and its own line in
  deploy.yml. Reports are never deleted, so orphans come only
  from upload-then-abandon (form cancelled after upload, or a
  failed report op).
- **v2 (the chat tool's image attach, shipped)**: the wire
  schema's `attachment_filename` names an image from the CURRENT
  conversation. The param is a filename on purpose - it is the only
  handle the attachments system gives the model
  (`<thread_attachments>` advertises filenames; ids and storage
  paths never reach its context), so a path-or-id param would train
  fabrication and could never succeed. reportOp then: pins the
  thread's OWNER at the ops layer (`threads.user_id` must equal the
  caller - b-strict: the ops module owns its boundary and does not
  lean on the chat dispatch's upstream thread validation), resolves
  the image through the shared `findImageAttachmentByFilename`
  (thread-scoped, images only, the miss diagnostics the
  attachment-vision-tools tests pin), and COPIES the bytes into the
  `feedback` bucket at a fresh `<user_id>/<uuid>/<filename>` key,
  storing THAT path. Copy-vs-reference decided for COPY: the panel's
  signed-URL read is feedback-bucket only and the two buckets share
  the same key shape (a stored chat path would be unrenderable AND
  indistinguishable), and a chat attachment can be deleted while a
  report lives forever - the wiki record_file_attach precedent. A
  failed copy files nothing (the report must not claim a path that
  does not exist); the refusals are the no-thread-context case (the
  /feedback route files with threadId null and never sends the
  param), the foreign-thread pin, the resolver's miss/non-image
  diagnostics, the expired source, and the failed upload. The
  copied object is claimed by the report row, so the GC sweep
  ignores it.
- **Completion sweep**: the observable-behavior changes (screenshot
  picker, markdown rendering, scroll/back/issues-list UX) update
  `docs/user/feedback-reports.md` and the
  `docs/qa/use-cases/feedback-reports.md` walkthrough in the same
  PR, with the mobile steps executed at a 360x640-class viewport
  and results rows appended per run.

## Unattended operation

The desk runs unattended (overnight) on a two-layer watch. The
one-shot watcher is the fast path: `thatch_watch_command_create`
on `direnv exec . mise run feedback poll` (exit_codes [0, 3])
fires within about a minute of a filing, then auto-cancels. A
recurring opencode automation (every 30 minutes, prompt-action
to the desk session) is the safety net: each wake checks the
watcher list, re-arms the one-shot if it is missing, handles any
news, and stays silent when the queue is quiet. Handling ends
with `arm`; never leave the pipeline unarmed. ack consumes the
WATCH watermark only - report and thread status are separate
state. Known noises: a quiet poll (exit 1) prints "[feedback]
ERROR task failed" through mise - that is the quiet path,
expected; and `direnv exec .` is required in any watcher or
automation command because the thatch runner has no direnv
hook: a bare `mise run feedback poll` exits 3 ("No Supabase
access token"). The desk skill's Supervision section is the
full contract.

## Notifications on feedback events (report bc314e8f, refined design)

State changes ride the LOG-RELAY channel, not a realtime
publication: the feedback tables are zero-policy RLS (browser-blind
by construction), and adding publication membership would need
admin-keyed RLS SELECT policies - the rejected model. So every
state-changing event publishes as a structured log entry on the
existing `logs:<userId>` Broadcast topic (source `feedback`, the
edge-to-main relay in `logging.md`) carrying the `notify: true`
flag, and the browser's ingest honors the flag.

**The flag is the decision, made at the emit site.** The browser
never re-classifies: a flagged entry fires the notify surface at
ingest; an unflagged one stays drawer-only whatever its payload.
The decision lives once in `_shared/feedback-log.ts`
(`isNotifyWorthy`): status changes are always notify-worthy (any
actor), replies only for the NON-SELF author (`desk` - out-of-band;
`nak` replies happen inside Jeff's own conversation, `human` replies
are typed by him in the UI). Creation is deliberately NOT an event -
the reporter is right there when a report is filed.

**Three writers, one shape** (the `FeedbackLogEvent` json detail:
`{event, report_id, ...}` - `status_change` or `reply`):

- **The edge tool** (`feedback-ops.ts`): close / reopen / reply emit
  via `createEdgeLogger(userId, 'feedback')`, flag through
  `isNotifyWorthy`, and `await flush()`.
- **The desk CLI** (`scripts/feedback.mjs` set / reply): mirrors the
  same event - always notify-flagged (its writes are out-of-band by
  definition) - through `buildNotifySql`
  (`scripts/lib/feedback.mjs`), a `realtime.send(...)` DO block
  appended after the write, deriving the topic's user_id from the
  report row. The desk has no service key for the broadcast HTTP
  endpoint, so the DB-side send is the only mirror; the DO block's
  exception handler makes it best-effort by construction (a missing
  `realtime.send` must never fail a write that landed). The .mjs
  message copy is pinned for parity with the TS builder by
  `tests/feedback-script.test.ts`.
- **The stream's terminal events** (the browser's terminal-event
  handler in `Chat.svelte`): completion AND error emit the
  notify-flagged entry (`turn_complete` / `turn_error` payload) in
  the SAME code path as the terminal event - never as a side effect
  of logging. This unifies every PWA notification on one surface.

**The browser** (`logging.md`'s ingest + `src/lib/ui/notify-route.ts`):
the logger fires the registered ingest handler synchronously at
ingest, the router maps the flagged entry to its surface (feedback
copy, turn complete/failed with per-tab `isActive` +
click-to-thread, or a generic fallback for an unshapable payload -
a flagged entry is never dropped), and the notifications module's
surface functions own the gates (the SAME `notifyOnComplete` toggle
as turn completions, permission, tab visibility). The drawer
pass-through is unconditional: `appendFromEdge` runs first, routing
never filters visibility.

**Two load-bearing invariants (tested)**:

1. Notify-flagged entries fire at INGEST and the cap rotation never
   evicts one (`evictionIndex` skips flagged entries; an all-flagged
   buffer holds over cap) - a lossy diagnostic channel must not eat
   notifications. `tests/edge-log-ingress.test.ts`.
2. The stream terminal's notify emit lives IN the terminal-event
   handler (the completion branch / the failure catch), not in a
   logging side path. Pinned structurally by the router tests
   (`turn_complete` / `turn_error` routes) and by the QA use case's
   stream-completion step.

**The live-refresh consumer (the Feedback screen's realtime)**: the
same ingest also drives the UI. Chat.svelte's notify-ingest handler
extracts the feedback event payload from any feedback-source entry -
FLAGGED OR NOT, the data event and the attention decision are separate
extractions (`feedbackEventFromEntry`) - and calls the feedback
store's `handleFeedbackLogEvent(supabase, report_id, event)`, which
quietly refetches the affected surfaces (no spinner): the open detail
when the named report is the one on screen, otherwise just that
report's sidebar row (a single op=get, whole-row upsert - never a
full list re-query, which would flash the loading state and fight
the capped list's ordering). The refresh rides the event PAYLOAD,
not the OS-notification delivery, so it works with notifications
disabled. A report that is not on screen gets an unseen mark
(`unseenReportIds`, session-local) that the sidebar renders as an
accent dot; opening the report (loadFeedbackReport) clears the mark,
and an errored open keeps it - nothing was seen. The desk's
`desk_seen` receipt is the one quiet event: it refreshes only the
open detail (its Seen markers are the surface), never marks unseen -
a desk read adds nothing Jeff hasn't seen.

## Interactions with other features

- **Tools** - the third combo tool in the registry; the toolbox
  list, the write-leak tripwire, and the description-pin test all
  gained a feedback entry.
- **System prompt / catalog** - no new block: the catalog derives
  the tool line from the registry (the derivation test covers the
  shortDescription automatically). The trigger teaching rides the
  toolbox description.
- **Build & deploy** - the admin_user_ids column and the table land
  via the sync-supabase job's schema re-apply on every merge to
  main; the grant VALUE is a one-time `mise run admin-grant` run.
- **Background agents** - none: librarian/reflection toolboxes are
  explicitly enumerated and do not include feedback, so reports
  file only from the main chat's dispatch.
- **Logging** - feedback state changes (edge tool close/reopen/
  reply, desk set/reply) publish structured events on the
  `logs:<userId>` relay channel under the `feedback` source, and the
  desk CLI is an emitter in its own right for the read receipt: an
  advancing `desk_seen_at` stamp emits ONE quiet `desk_seen` event
  per advanced report (notify flag OFF - the Seen markers are the
  signal, never a banner). The browser classifies the flagged
  entries into OS notifications AND drives the Feedback screen's
  live refresh from the event payload (the feedback store's
  `handleFeedbackLogEvent` quietly refetches the open detail or the
  named list row, and marks unseen activity for the sidebar's dot;
  the desk_seen receipt refreshes the open detail only and never
  marks unseen). See `logging.md` and "Notifications on
  feedback events" above.
- **Settings** - the desk-liveness indicator reads its heartbeat
  through the settings slice's `getFeedbackDeskLastSeen`
  (`src/lib/supabase/settings.ts`, the same app_config
  advisory-read pattern as the price caps and the admin allowlist).
  The settings slice is the only coupling - no settings BLOB key
  is involved. See `./settings.md`.
- **Diagnostic pills** - the desk-liveness verdict's second home:
  the diagnostic-pills registry renders a desk dot (bottom slot of
  the desktop column and the mobile wharf, admin accounts only)
  from the shared `deskLivenessWatch` rune store. The store's ONLY
  writer is the headless `FeedbackDeskWatch` poller mounted once in
  Chat.svelte's signed-in branch (30s cadence, `DESK_REFRESH_MS`);
  this panel's top pill reads the same store and runs no poller of
  its own - one verdict source (`deskLiveness()` in
  `src/lib/ui/feedback.ts`), three renders. The registry pill opens
  THIS tab (`navigate({ drawer: 'feedback' })` - the first
  drawer-target pill in the registry). See
  `./diagnostic-pills.md`.

## Gotchas

- **The desk skill carries a supervision contract** (.opencode/
  skills/feedback-desk: "Supervision"): probe a poll watcher's
  both exit paths by hand before trusting it; treat timed wake-ups
  as fallible (verify `automation.list` after the due time); track
  dispatched delegates in the task list and verify done-reports
  against the repo; recurring alert automations embed an error
  counter so they neither spam nor die silently; unattended
  windows run a one-shot watcher (fast path) plus a 30-minute
  automation (safety net) so the pipeline never sits unarmed.
- **The gate is per-call, not per-session** - an allowlist change
  takes effect on the very next dispatch. It also means the gate
  read is an extra query per feedback call; acceptable because
  calls are rare, and it is what makes the family-readable list
  safe.
- **The refusal distinguishes two cases** - an unseeded/empty
  allowlist says "run admin-grant" (a setup gap); a non-member
  says "administrator only" (a policy refusal). Read which one you
  got before debugging.
- **The desk script never prompts** - missing token or project ref
  is a loud bail, because agent sessions have no TTY. Set
  SUPABASE_PROJECT_REF or run supabase-init once.
- **The task's usage spec makes mise consume argv** - the op and
  its positionals arrive as usage_* env vars, never argv (probed
  live on mise 2026.11.3). scripts/feedback.mjs rebuilds argv via
  rebuildArgv in scripts/lib/feedback.mjs; a variadic prose slot
  (reply text, search phrase) arrives as ONE shell-rendered string
  that splitShellWords un-renders - its test vectors are the exact
  renderings mise produced, so a mise dialect change fails the
  gate instead of corrupting a desk reply. Positionals in the spec
  are optional so the SCRIPT owns every "requires X" message.
- **A full uuid skips the resolution query; a prefix costs one** -
  get/reply with a full uuid behave exactly as before. set always
  resolves (prefix or uuid): the resolution query doubles as the
  transition guard's current-status pre-read, which is also why
  the old "local set needs --expected" limitation is gone.
- **A stale dev-start stack predates the DDL** - dev-start applies
  schema only at bring-up; apply the new DDL via `mise run
  dev-sql` before QA on a running stack.
- **status_note truncates at the script boundary** (500) - the DB
  check is the backstop, the builder is the first wall.
- **Render order is query order, store-wide** - the sidebar list,
  the detail thread, and the transition history are all created_at
  descending straight from the ops module's queries, and every
  consumer renders the arrays as-is: no component re-sorts or
  reverses, and the store whole-replaces its arrays on every fetch
  (never appends), so a quiet refresh cannot land rows out of
  order. A new surface wanting a different order changes the
  convention in the store, not one component.
