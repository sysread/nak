# Feedback reports: the LLM files bug/friction reports and feature ideas

Status: PLAN (REFINED - two review rounds + deep-mode fan-out
on the base feature; AMENDED r5 - symmetric governance, Jeff's
requirement relayed 2026-12-18: chat (admin) governs terminal
transitions too. See AMENDMENT r5 at the bottom).

## SYNOPSIS

A new admin-only combination tool, `feedback`, lets the chat model
file structured reports into a new `feedback_reports` table: bugs and
friction it hit in its OWN tools, and feature ideas the user floats in
conversation. The model can create reports and read them back (list /
get / search, including current status); it can never edit status.
Status is owned by Jeff's local agent sessions, which poll the table
through a new `mise run feedback` task and run a new repo skill (the
"feedback desk": poll, verify, route, set status, close the loop).
Jeff's "poll for incomplete work in coordination mode" is exactly this
desk loop: the mise task is the poll, the skill is the coordination.

Gate: only the administrator account (Jeff) can file or read. The
allowlist lives in `app_config.admin_user_ids` (uuid[]), writable only
by the service role. Family accounts get the tool declared on the wire
(the registry's never-gate-the-wire rule) and refused at dispatch.

Why: Jeff already runs a live intake desk session (bugs + feature
requests routed through a coordinator to delegates, all in chat).
This is the persistent backing store for that flow - reports survive
the conversation, carry status, and any agent session can pick up the
open queue without being told about it.

## BACKGROUND

- **The combo-tool pattern is settled** (the skills precedent):
  one tool, one `op` enum discriminator, flat optional per-op
  params, per-op validation at the edge via `ArgErrors`
  (skills.schema.ts:1-19). The live calibration found the enum form
  smaller on the wire than oneOf and reliably composed
  (skills.schema.ts:5-10). `rules` is the second instance and the
  closer template: schema-only browser export
  (src/lib/tools/rules.schema.ts), self-registering edge impl
  (supabase/functions/venice/tools/rules.ts), char-limit constants
  in a domain module mirrored into a Deno island with a parity test
  (docs/dev/rules.md:96-103).
- **Never gate the wire** (src/lib/tools/index.ts:569-585): the
  serving backend holds the model to the DECLARED tool list and
  silently drops a call to an undeclared tool - empty completion,
  wasted tokens, unfixable by re-roll. So the tool is declared for
  every account; the admin refusal happens at dispatch as a thrown
  Error, which becomes an honest tool-result the model reads
  (the rules tools' `throw new Error` shape, rules.ts:136). The
  rule's origin is git-evidenced: trial `46d33926`, retirement
  `b64d0e8d`, with the full forensics retold at
  docs/dev/tools.md:49-73.
- **The admin check cannot live on `profiles`.** Profiles has a
  self-update RLS policy (`auth.uid() = user_id`, schema.sql:100-101),
  so any user could flip a self-serve `is_admin` column with a
  crafted API call; RLS is the security boundary (schema.sql:61-65).
  `app_config` is the right home: singleton (schema.sql:203-208),
  its only policy is select-for-authenticated (schema.sql:251-253),
  writes happen only through the service role via the Management
  API - the comment says the missing write policy is deliberate
  (schema.sql:247-250). The list being READABLE by family accounts
  is harmless (they can see who is admin; they cannot change it,
  and the gate re-checks server-side per call). One nuance to keep
  visible: app_config's authenticated READ was designed for a
  secret the browser fetches (the Venice key), not for an
  authorization input - the per-call dispatch-time re-check is what
  keeps the readable list safe. A future refactor must never start
  trusting the readable list client-side. Seeding precedent: the
  price-cap columns are plain idempotent `add column if not exists`
  statements on the same table (schema.sql:226-240).
- **A table the browser must never touch needs no policies at
  all**: with RLS enabled and zero permissive policies, a table is
  unreachable through the Data API no matter what the end-of-file
  grant block gives (schema.sql:18856-18870; the "must NOT be
  reachable" anticipation sentence is at :18869). The block's own
  comment endorses this ("RLS remains the actual security
  boundary"); feedback_reports is the first table to rely on it,
  so M1 adds a one-line comment on the table saying why no
  exclusion from the grant block is needed.
  `feedback_reports` gets RLS + no policies; the edge function's
  service-role client bypasses RLS and the b-strict discipline
  applies (every query stamps/filters user_id,
  performToolCall.ts:51-64).
- **New tables sit ABOVE the Data API grant block**
  (docs/dev/rules.md:337-339, enforced by
  tests/schema-grants.test.ts).
- **Trigger teaching must be concrete** (verified live in the
  skills feature, 2026-10-30): abstract category distinctions fail
  at trigger time. The model needs the trigger it SEES (a tool
  failing for a structural reason, a cap tripping, the user
  proposing a feature), a tie-breaker against the adjacent stores,
  a negative boundary, and an empty-store counter. The toolbox
  description is catalog-visible on every request (the catalog is
  state-free and built live from TOOLBOXES:
  src/lib/tools/index.ts:576, src/lib/chat/system-prompt.ts:432,
  tests/tools.test.ts:161-162) - that
  is where the teaching goes. The followups toolbox description is
  the working example of a description carrying the full capture
  trigger (tools/index.ts:412-423); rules and skills use full
  prompt BLOCKS because their routing disputes are subtler. No new
  system-prompt block here.
- **The consumer is local, not in-app**: the linked project is
  reachable from local scripts via the Management API - `runSql(ref,
  sql)` (scripts/lib/supabase.mjs:136), the same path
  `mise run sync` uses (scripts/sync.mjs:37-39), credentialed by
  the Supabase ACCESS TOKEN (`readAccessToken`, bailing loudly when
  absent, scripts/sync.mjs:61-75). The local dev stack is NOT
  Management-API-manageable; QA against it uses the dev-sql psql
  path (scripts/dev-sql.mjs:37-73, loopback-guarded DB_URL from
  `supabase status`).

## DECISIONS (resolved scope, do not re-litigate)

- **D1 - Names.** Table `feedback_reports`; tool `feedback`
  (ops: `report` / `list` / `get` / `search`); script
  `scripts/feedback.mjs`; mise task `feedback`; skill
  `.opencode/skills/feedback-desk/`; doc `docs/dev/feedback.md`.
  "Intake" stays the PROCESS vocabulary (the desk skill, the
  coordinator's flow) - the store is "feedback". `share-intake`
  already occupies "intake" as an identifier
  (tests/share-intake.test.ts).
- **D2 - Admin allowlist in `app_config.admin_user_ids`** (uuid[]
  not null default '{}'), NOT a profiles flag (rationale in
  Background). One idempotent alter in schema.sql. Admin is granted
  ONLY via `mise run admin-grant` - never the setup config editor
  (a gum-input list cannot carry a uuid[]; say so in the feature
  doc so a future session does not "fix" the editor).
- **D3 - Dispatch-time gate.** Tool declared for everyone; the edge
  impl reads `admin_user_ids` and throws the honest refusal on a
  miss. Read per call (calls are rare; no caching layer). The
  refusal distinguishes two cases: allowlist empty ("no
  administrators configured; run `mise run admin-grant`") vs
  caller not on the list ("administrator account only").
- **D4 - The model creates, never updates.** Ops: report / list /
  get / search. No edit, no delete, no status op - status belongs
  to the desk (see the state matrix below) so a report cannot mark
  itself done. The schema description says this so the model does
  not try. List semantics: newest-first, capped at 50 (the
  followups precedent, followups.ts:38-39), UNFILTERED by default
  - the read-back path must see done/wontfix rows to report
  status - with an OPTIONAL `status` filter param for "what's
  open". Overflow is surfaced honestly in the result ("N more
  reports not shown"). Search spans ALL statuses (the dedup
  guard must see a closed report before re-filing it) and rows
  carry `status`.
- **D5 - Kinds and statuses.** kind check `('bug','friction',
  'idea')`; status check `('open','in_progress','done','wontfix')`
  default 'open'; `status_note` carries the desk's one-line
  closure/reopen reason. `thread_id` is stamped server-side from
  ctx.threadId (provenance the server owns, never an argument).
  `tool_name` is an optional free-text arg (64 chars) naming the
  tool the report is about - a bug can be about a flow, not a
  tool, so it stays optional for every kind.
- **D6 - No embeddings in v1.** Search is ILIKE over title + body
  via the quoted logic-tree builder (rules.ts search pattern,
  rules.ts:165-175). The corpus is tiny and human-curated;
  semantic machinery would buy an island mirror + backfill entry +
  dedup dance for nothing. Revisit if the corpus grows.
- **D7 - The desk script targets the LINKED project** (Management
  API via runSql, project ref from .nak/state.json or the
  SUPABASE_PROJECT_REF env override - the sync.mjs ciMode path,
  scripts/sync.mjs:21-26; agent-driven runs may have neither, so
  the script BAILS with a fix-it message, it never prompts).
  `NAK_TARGET=local` spawns `scripts/dev-sql.mjs` as a child
  process (it exports nothing; spawning reuses its loopback guard
  instead of duplicating it). Subcommands: `list` (default; open +
  in_progress, newest first, with an overflow count),
  `get <id>`, `set <id> <status> [--note]`, `search <phrase>`,
  `--all` (include done/wontfix). The script truncates
  `--note` to the 500-char cap. runSql already retries
  (4 attempts with backoff, supabase.mjs:136-158) - the desk and
  the skill add NO retry of their own.
- **D8 - `mise run admin-grant`** (scripts/admin-grant.mjs):
  lists the project's users via `SELECT id, email FROM
  auth.users` through the SAME runSql trust boundary as D7 (no
  service-role key ceremony; verify at implementation that the
  Management API query endpoint reaches the auth schema - the
  sync job's DDL on auth.users triggers proves the postgres role
  can; if it cannot, fall back to the user-edit.mjs service-role
  recipe, scripts/user-edit.mjs:95-131, whose header says to
  extract a helper on a third caller - this IS the third caller).
  Asks which email gets admin, upserts the uuid into
  admin_user_ids (array-union, deduped, uuid validated by shape).
  Re-runnable. This is the entire "already-configured setup"
  story: the COLUMN arrives through the idempotent schema
  re-apply that the deploy job runs on every merge to main (the
  sync-supabase CI job; docs/dev/build-deploy.md:3-5, 13-16), the
  VALUE arrives by running the grant task once.
- **D9 - Desk skill, keyed to the feature.** `.opencode/skills/
  feedback-desk/SKILL.md`: poll via `mise run feedback`, verify
  each report's claim against the source, route (fix directly /
  coordinate / hand to Jeff), then `set` status + note so the model
  sees the outcome on its next read. Close the loop = the status
  write, not a chat message. One line the skill carries: closure is
  invisible to the chat model until it reads - if Jeff wants the
  model to know an idea shipped, he says so in chat.
- **D10 - Reply threads (r4).** `feedback_report_replies` table
  (report_id FK cascade, user_id, author check ('assistant','desk'),
  body 2000, created_at): a back-and-forth between the chat model
  and the desk on one report. The model gains op=`reply`
  (report_id + body; author 'assistant') - replies are CONTENT, so
  they sit inside the existing authority line (the model still
  never touches status); the desk gains `reply <id> <text>`
  (author 'desk'). op=get returns the report WITH its replies
  newest-last; list stays lean (no embed). The teaching: the model
  replies when the user adds context to a filed report ("still
  broken after your fix").
- **D11 - Watcher support (r4).** Two desk subcommands for thatch
  watchers (thatch_watch_command_create treats its command as a
  fast idempotent condition; output discarded, exit code is the
  signal): `poll` exits 0 when a NEW open/in_progress report OR
  any new reply (on any report) is newer than the watermark in
  .nak/feedback-poll.json, exits 1 otherwise; `ack` writes the
  current watermark (the desk loop runs it after working the
  queue). Linked project only (the real queue; local mode bails).
  The skill carries the recipe: watch
  `bash -lc 'cd <main checkout> && mise run feedback poll'`, and on
  notification run the desk loop (which acks).

### State and transition matrix (feedback_reports.status)

Authority: ONLY the desk (scripts/feedback.mjs via the service
role) moves status. The model has create + read only. Nothing
automatic (no triggers touch status).

| From | To | Who | Guard |
| --- | --- | --- | --- |
| (none) | open | model (op=report) | insert defaults |
| open | in_progress | desk | UPDATE where status='open' |
| open | done | desk | UPDATE where status='open' |
| open | wontfix | desk | UPDATE where status='open' |
| in_progress | open | desk | UPDATE where status='in_progress' |
| in_progress | done | desk | UPDATE where status='in_progress' |
| in_progress | wontfix | desk | UPDATE where status='in_progress' |
| done | open | desk (reopen) | UPDATE where status='done' |
| wontfix | open | desk (reopen) | UPDATE where status='wontfix' |

Precedence under concurrency: every desk transition is a
conditional UPDATE carrying the expected current status (the
followups close guard, followups.ts:256-268). A zero-row update
means a concurrent desk moved it: re-read, then retry or surface
to Jeff - never a blind overwrite.

### Deltas from the template (the rules twin)

| Divergence | What rules does | Why feedback differs |
| --- | --- | --- |
| No embeddings | embeds situation verbatim; centered-cosine dedup + nearest lookup; backfill claim pair | D6: tiny human-curated corpus; ILIKE suffices |
| No changelog table | rules_changelog rows on every mutation | status_note column + the desk's audit is the record; history nobody reads is dead weight in a solo queue |
| No browser surface | drawer tab, realtime publication, panel, pill, settings toggle | the consumer is local agent sessions + the desk script; the browser never queries the table |
| Admin gate | every-user tool, no gate | allowlist check at dispatch (D2/D3) |
| Create-only writes | model saves/updates/confirms/disconfirms/deletes | status belongs to the desk; a report cannot mark itself done (D4) |
| Server-stamped thread_id | no thread column | provenance without trusting model args (D5) |

## M1 - Schema

`supabase/schema.sql`, new section immediately before the Data API
grant block:

- `feedback_reports`: id uuid pk default gen_random_uuid(); user_id
  uuid not null references auth.users(id) on delete cascade; kind
  text not null check; title text not null (200); body text not null
  (4000); tool_name text null (64); thread_id uuid null; status text
  not null check default 'open'; status_note text null (500);
  created_at / updated_at timestamptz defaults.
- `touch_feedback_report_updated_at` trigger (the single-writer
  updated_at convention, rules pattern).
- Indexes: `(status, created_at desc)` partial where status in
  ('open','in_progress') - the desk poll (no user_id: the desk is
  the admin's view of the whole queue); `(user_id, created_at
  desc)` - the tool's list.
- RLS enabled, ZERO policies (browser-blind; schema.sql:18856-18870
  makes this airtight), plus the one-line comment on the section
  explaining why no grant-block exclusion is needed.
- `alter table public.app_config add column if not exists
  admin_user_ids uuid[] not null default '{}'::uuid[];` in the
  app_config section.
- `feedback_report_replies` (r4): id, report_id FK
  feedback_reports on delete cascade, user_id (the report
  owner's), author check ('assistant','desk'), body 2000,
  created_at. Same posture as the reports table: RLS + zero
  policies, not in the realtime publication, above the grant
  block. Index: (report_id, created_at).
- NOT added to the `supabase_realtime` publication (no browser
  reader exists).

Tests written first: none new for schema beyond the existing
schema-grants + schema-dml-columns guardrails (both verified to
absorb the additions); the Deno tool test pins the query shapes.

## M2 - Constants island + browser schema + toolbox

- `src/lib/feedback.ts`: MAX_FEEDBACK_TITLE_CHARS (200),
  MAX_FEEDBACK_BODY_CHARS (4000), MAX_FEEDBACK_TOOL_NAME_CHARS
  (64), MAX_FEEDBACK_STATUS_NOTE_CHARS (500),
  MAX_FEEDBACK_REPLY_BODY_CHARS (2000, r4), FEEDBACK_SEARCH_LIMIT
  (20), FEEDBACK_LIST_LIMIT (50), the kind + status unions.
- `supabase/functions/_shared/feedback-limits.ts`: the Deno island
  mirror.
- `tests/feedback-limits-parity.test.ts`: the lockstep pin
  (tests/rules-limits-parity.test.ts template - note it is
  strict-exact: the mirror's export set and the canonical extras
  are both pinned; enumerate completely, do not copy-paste).
- `src/lib/tools/feedback.schema.ts`: schema-only export; ops +
  params per D4/D5; `formatArgs` (Op / Kind / About-tool / Title
  lines, the rules shape); the description carries the trigger
  teaching (concrete triggers; tie-breaker: a report is metadata
  ABOUT nak for the administrator - user conduct is rules, task
  guidance is skills, facts are memories; negative boundary:
  structural problems only, a one-off transient error is not a
  report, and when the user asks for a fix mid-chat the fix is the
  reply, the report is for the pattern; empty-store counter; the
  check-list-first dedup guard - search before filing, all
  statuses; announce every filed report in the reply so nothing
  lands silently).
- `src/lib/tools/index.ts`: `feedbackToolbox` (the skills
  toolbox shape, description carrying the trigger per the
  followupsToolbox precedent) + TOOLBOXES append.

Tests written first: tests/tools.test.ts expectation updated (it
pins the exact TOOLBOXES name array, tools.test.ts:76-87 - the one
intended break); a description-pin test for the trigger teaching
(the cookingToolbox/grocery/skills precedent, tools.test.ts:160-193)
and `feedback` added to the write-leak negative list
(tools.test.ts:145-157). tests/system-prompt.test.ts needs NO
update (verified: its derivation test renders every registered tool
automatically and its name checks are per-name, not exhaustive).

## M3 - Edge tool + admin gate

- `supabase/functions/venice/tools/feedback.ts`: self-registering
  combo (the rules.ts structure): per-op ArgErrors routing,
  b-strict queries (user_id stamped on insert, filtered on reads),
  honest miss shape `{found: false}`, throw-Error failures, quoted
  ILIKE tree for search, thread_id stamped from ctx.threadId.
  Admin gate first in execute(): read admin_user_ids, membership
  check, throw the refusal per D3 (two-case message).
  op=reply (r4): validates the report exists AND belongs to the
  caller (user_id-scoped), inserts author='assistant'; get returns
  the report with its replies.
- Barrel import added to the function's tools index, pinned by a
  NEW feedback membership test in
  `supabase/functions/tests/skills_barrel.test.ts` (the current
  net pins only skills and rules by name and its floor test
  catches removals, NOT forgotten additions - without this test a
  forgotten barrel import ships clean: the browser declares the
  tool, the model calls it, ToolNotImplementedError at dispatch).
- `supabase/functions/tests/feedback_tool.test.ts` (written FIRST,
  rules_tool.test.ts template; the fake's `from()` must handle
  both `'app_config'` and `'feedback_reports'` chains): pins the
  admin refusal (empty allowlist case + not-on-list case), user_id
  stamping, thread_id stamping, kind/status validation, list
  default-unfiltered + optional status filter + overflow line,
  search all-status span + pattern quoting, status immutability
  (no code path writes it), and the list/get projection carrying
  `status` AND `status_note` (journey c's read-back depends on
  both). r4 pins: reply stamps author='assistant' + user_id,
  refuses a foreign/missing report_id, enforces the 2000-char
  body, and get returns the replies array.

## M4 - Desk + grant scripts

- `scripts/lib/feedback.mjs`: the PURE helpers, unit-testable per
  the repo's established scripts/lib pattern (the backup/restore
  work's helper modules + their vitest files): uuid shape
  validation, the list/get/search SQL builders, the conditional
  set builder (reads the row's current status and carries it in
  the WHERE - the state matrix's guard), the array-union upsert
  builder, and note truncation to the 500-char cap. No network,
  no env - SQL strings in, SQL strings out. r4: the reply insert
  builder, the replies select, and the poll/ack watermark SQL
  (greatest of open-report max(created_at) and reply
  max(created_at)).
- `scripts/feedback.mjs` per D7: a thin CLI over the lib +
  transport (runSql for linked, spawn dev-sql for local).
  Imports from scripts/lib (loadState, readAccessToken,
  bail/step/banner) - do not copy sync.mjs's body. runSql's
  SELECT response shape is already exercised in-repo
  (setup-supabase.mjs:101 and restore.mjs:126 both read result
  rows) - confirm the parsed-body shape against those call sites
  during implementation (a cheap probe), do not discover it.
  r4 subcommands: `reply <id> <text>` (author 'desk'), `poll`
  (exit-code condition for thatch watchers: 0 = news since the
  watermark), `ack` (stamp the watermark).
- `scripts/admin-grant.mjs` per D8: same lib + transport shape
  (runSql-based user listing with the user-edit.mjs fallback;
  ask; uuid validation via the shared helper; array-union upsert
  from the lib).
- `knip.json`: add both scripts (and the lib module - it is
  imported by both, so knip sees the graph) to the `entry` list
  (the entry list is hand-maintained; an unlisted script is an
  unreferenced-file error in the gate's knip run - sync.mjs
  survives only because deploy.yml invokes it).
- `.mise.toml`: two new tasks, `raw = true` (args + prompts pass
  through; the setup task precedent). NOTE: the coordinator's
  backup tasks are ALREADY LANDED in .mise.toml (7a6de100) -
  append below them; the merge window is real but small.

Tests written first: `tests/feedback-script.test.ts` (node env)
covering the lib helpers: uuid validation rejects junk, the set
builder carries the expected status in the WHERE and truncates
the note, the upsert builder unions and dedups, the list builders
match the D7 subcommand semantics. The CLIs themselves are
exercised by the QA use case (matching the repo's status quo for
transport-heavy scripts); the bail-early style keeps failures
loud.

## M5 - Skill + docs

- `.opencode/skills/feedback-desk/SKILL.md` per D9 (frontmatter
  name + description, dev-workflow shape).
- `docs/dev/feedback.md`: the full feature doc (Role / Files /
  Entry points / Data model / Contracts / Interactions / Gotchas).
  Gotchas to include: the gate is dispatch-time and re-read per
  call; the list is readable-but-not-writable by family accounts
  (app_config's policy) and must never be trusted client-side;
  no-RLS-policies IS the browser deny; the model cannot edit
  status by design; admin is granted ONLY via admin-grant (never
  the setup editor); status transitions are desk-only and
  conditional on the expected current status.
- `docs/dev/README.md`: index line (alongside Backup & restore).
- Interactions ledger updates: `docs/dev/tools.md` (toolbox list +
  the never-gate rule's second live application),
  `docs/dev/architecture.md` (production-path ownership row:
  feedback_reports writer = function via tool dispatch;
  app_config admin column note in "Where state lives").
- `docs/user/`: a short section on the reports feature (the model
  may file a report mid-chat and say so; reports go to the
  administrator's desk, not to other users) - target page decided
  against the docs/user README index during implementation.
- `docs/qa/use-cases/feedback-reports.md`: walkthrough (preconditions:
  FRESH dev-start (dev-start applies schema only at bring-up -
  a stale stack predating this change lacks the table and the
  column; if reusing a running stack, apply the new DDL via
  `mise run dev-sql` first); dev user granted admin VIA DEV-SQL
  (`update app_config set admin_user_ids = '{<dev user uuid>}'
  where id = true` - admin-grant targets the linked project only;
  the same dev-sql UPDATE with `'{}'` empties the allowlist for
  the refusal check); Venice key
  seeded (dev-start self-seeds from VENICE_API_KEY env -
  scripts/dev-local.mjs:294-316, :581-582)) - steps: file via
  chat prompt, BX check (activity line, formatted args panel,
  announce-in-reply), row exists via `mise run feedback` /
  dev-sql, desk sets status (including the transition-guard
  behavior), model reads status back via op=list, refusal check
  with the allowlist emptied, cleanup. Results rows appended per
  run.

## M6 - QA + self-review loop

- `mise run check` green (un-piped exit code check).
- Playwright pass in the worktree: worktree Vite (next free port;
  main checkout's stack reused only if FRESH per M5's
  precondition - coordinate before touching the shared local
  stack), config seeded cross-origin (the nak-local-config.json
  procedure plus the gitignored `public/nak-qa-config.json`
  fetch-and-seed step, never keys in tool args), sign in
  dev@nak.local, drive a real report through chat, verify the BX
  surfaces + the DB row + the desk flow.
  Screenshots at viewport size (the 64px Venice floor).
- Self-review, fix, re-run until clean.
- Teardown: verify Vite + browser actually down (pgrep/lsof);
  shared stack left up if it was already up (coordinate via thatch
  chat).

## RISKS

- **Catalog growth**: one more toolbox + tool line on every
  request. Accepted - the catalog is the design (state-free), and
  toolbox descriptions are short.
- **Family accounts see the tool and can trigger a refusal**: the
  registry's lesson says declaring beats withholding; the refusal
  is an honest tool-result. Accepted.
- **Report spam from an over-eager model**: the negative boundary
  in the description plus the check-list-first guard (search sees
  closed reports) plus desk-side triage (wontfix exists for a
  reason). Accepted; tighten wording if QA shows over-filing.
- **.mise.toml merge window** with the coordinator's landed backup
  tasks: disjoint task blocks, append below.
- **admin-grant SQL injection**: uuid validated by shape before
  interpolation; the email is matched against listed users, never
  interpolated.
- **Two concurrent desks**: the conditional-update guard (state
  matrix) makes a lost update loud instead of silent.

## VERIFICATION

- Gate green locally (`mise run check`), exit code read directly.
- QA use case executed against the local stack with results rows
  (P/F per step), including the refusal path and the transition
  guard.
- Playwright BX pass documented in the use-case results.
- Teardown verified by process/port checks, not tool strings.

## ACCEPTED RISKS (open findings carried deliberately)

None. All blocker and should-fix findings from the deep-mode
fan-out and round-1 review were folded into the plan above; the
remaining nice-to-haves are folded as plan text. One premise is
named as an implementation-time verification with a fallback: D8's
auth-schema query reach (fallback: the user-edit.mjs service-role
recipe). runSql's SELECT response shape is in-repo verifiable
(setup-supabase.mjs:101, restore.mjs:126 read rows today); the
implementation confirms it against those call sites.

## AMENDMENT r5 - symmetric governance (Jeff, 2026-12-18)

Jeff's requirement: "both sides should have easy to use tools to
govern interactions." The D4 authority split amends as follows;
the base-feature text above stays as the r0-r4 record.

- **D4-v2 - the authority line.** chat (admin) creates + reads +
  replies + CLOSES + REOPENS; desk triages + works. `in_progress`
  and `open` stay DESK-ONLY (working state); terminal transitions
  (`done`, `wontfix`) and `reopen` can come from EITHER side. The
  model gets close/reopen, deliberately NOT a generic status op.
- **D12 - the audit table.** `feedback_status_transitions`
  (report_id FK cascade, actor check ('account','desk'),
  from_status, to_status, note 500, created_at) - append-only,
  zero-policy RLS, above the grant block, index (report_id,
  created_at). Both the desk `set` and the tool's close/reopen
  land a transition row (best-effort on a landed write - the
  rules_changelog contract; the report row's status remains the
  truth).
- **State matrix v2.** Every desk-row transition gains an
  account-actor twin where the guard/authority allows: account
  close = open|in_progress -> done|wontfix; account reopen =
  done|wontfix -> open. The conditional-UPDATE guard is shared
  (read current status, carry it in the WHERE).
- **Tool ops** (the `feedback` combo): `close` (report_id,
  resolution: done|wontfix, note required) + `reopen` (report_id,
  note required). `get` returns the transition history alongside
  the replies.
- **Desk CLI** unchanged in authority (its `set` stays the
  working-status flow) but lands its actor='desk' transition rows
  too.
- **Tests first**: tool pins (actor='account' stamping, the guard,
  close restricted to done|wontfix, reopen restricted to
  done|wontfix sources, note required); script pins (the desk's
  set lands actor='desk' rows); docs (feedback.md authority v2 +
  data model, SKILL.md's shared-authority note, user-doc promise,
  QA use-case row).

### Amendment r5, round-1 review folded: the v2-authority restatement sweep

The v1 authority sentence ("the model can never change status")
is restated across ~10 surfaces; ALL of them restate together or
the shipped tool contradicts its own description. The sweep:

1. **Browser wire schema** (blocker): op enum + close/reopen
   params (resolution, note) + the description's authority
   paragraph rewritten to v2 + a Resolution formatArgs line.
2. **Deltas-from-template ledger** (blocker): the "no changelog
   table / dead weight" row gains a supersession note (r5 added
   the transitions table when the audit trail became the point).
3. **Test net rework**: the fake's `update()` no longer throws
   unconditionally (close/reopen legitimately update); the fake's
   from() allowlist gains `feedback_status_transitions`; the
   status-immutability pins become WHO-pins (only close/reopen
   reach update, actor='account' on the transition insert, desk
   rows actor='desk').
4. **Poll**: buildPollSql's greatest() gains the transitions
   table's max(created_at) - a model-side close must wake the
   desk's watcher; the loop's final ack absorbs the self-news.
5. **Schema comments**: the feedback_reports section's authority
   comment + the touch-trigger comment ("the desk script and the
   touch trigger are the only updaters") rewritten to v2.
6. **Toolbox comment + description** (tools/index.ts): same v2
   rewrite; the description-pin test updated.
7. **tools.md ledger + architecture.md**: authority sentences
   rewritten; architecture's ownership table gains the
   transitions-table row.
8. **QA use case**: steps for close-via-chat / reopen-via-chat /
   transition rows; the "never model-set" Expected line retired.
9. **Unspecified details resolved**: close/reopen's lost-race is
   an honest Error naming the current status (the desk bail's
   twin); actor vocabulary stays asymmetric ON PURPOSE - replies
   carry the AUTHOR ('assistant' = the model's voice), transitions
   carry the SURFACE ('account' = Jeff acting via chat, 'desk' =
   Jeff acting via CLI); close's resolution reuses the 500-char
   note cap (no new constant, no parity churn). Desk transitions
   go ATOMIC via a CTE (runSql takes raw SQL - `with moved as
   (update ... returning ...) insert ... select from moved`); the
   tool path is best-effort per the rules_changelog contract (no
   raw-SQL surface without an RPC).
