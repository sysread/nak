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
  quoted search, and the WHO-tripwire net (only close/reopen reach
  update; actor='account' pinned on their audit rows).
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
  oldest open report with its full reply thread), `get <id>`,
  `search <phrase>`, `reply <id> <text>`, `set <id> <status>
  [--note] [--expected]`, `poll` / `ack` (the thatch-watcher
  condition pair: poll exits 0 on news since the watermark; ack
  stamps it), and `arm` (ack + confirm quiet in one verb - the
  watermark stamps, the poll condition is verified to read quiet,
  and the queue state prints; register the watcher right after).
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
  without the RPC), timestamps. Indexes:
  `(status, created_at desc)` partial where status in
  (open, in_progress) - the desk poll, no user_id (the desk sees
  the whole queue); `(user_id, created_at desc)` - the tool's
  list; `(desk_claim_holder)` partial where non-null - the claim
  lookup.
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
