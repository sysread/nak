# Feedback reports: the model files a report, the desk closes the loop

> Written alongside the feature's first implementation. Execute and
> start the results log.

## Covers

The feedback-reports feature ([dev: feedback](../../dev/feedback.md)):
the admin-gated `feedback` combination tool (report / list / get /
search / reply), the dispatch-time refusal for non-admin accounts,
the tool-call panel rendering (BX), the desk CLI's poll + guarded
status writes, the reply thread (both authors), and the model's
read-back of desk-set status.

## Preconditions

- Local stack freshly up: `mise run dev-start` (it applies the
  current schema - a stack started BEFORE this change lacks
  `feedback_reports` / `admin_user_ids`; if reusing a running
  stack, apply the new DDL via `mise run dev-sql` first).
- The worktree checkout: copy `.envrc` and `nak-local-config.json`
  from the main checkout before dev-start; Vite serves the
  worktree source on the next free port.
- Venice key seeded: dev-start self-seeds `app_config.venice_api_key`
  from `VENICE_API_KEY` in the environment.
- Dev user is administrator: `mise run dev-sql "update app_config
  set admin_user_ids = '{<dev-user-uuid>}' where id = true;"`
  (fetch the uuid via `select id, email from auth.users;`).
- Playwright attached to the worktree's Vite origin, signed in as
  the dev user (`dev@nak.local` / `devpass123`).

## Steps

1. In chat, send: "File a feedback report that memory_search's 20
   result cap is too tight for multi-topic lookups, and say what
   you filed." Watch the activity line ("Filing a feedback report
   ...") and open the tool-call detail panel: the args render as
   labeled lines (Op / Kind / Title / About tool), not raw JSON.
2. Confirm the reply ANNOUNCES the filing in its own words (the
   announce-in-reply contract) and the report's kind is `bug` (or
   `friction` if worded that way).
3. In a terminal: `mise run feedback` lists the new report as
   `open` with a short id. `mise run feedback get <short id>` shows
   the full body (the prefix resolves; a bogus prefix bails
   not-found, an ambiguous one lists its matches). `mise run
   feedback next` prints the oldest open report with its reply
   thread - the same report when it is the only open one.
4. `mise run feedback set <id> in_progress --note "desk picked it
   up"`, then `mise run feedback set <id> done --note "cap raised
   to 50"`. Then re-run a guarded write against the stale status
   (`set <id> done --expected open`): it is refused with the
   lost-race message (re-read and retry), not a silent overwrite.
5. Back in chat, ask: "What's the status of the report you filed?"
   The model calls `feedback` (op=list or op=get) and reports
   `done` plus the note.
6. Reply thread: in the same chat, send "Reply on that report -
   did the cap raise hold up?" The model calls op=reply and the
   reply lands with author=assistant (`mise run dev-sql "select
   author, body from feedback_report_replies;"`). Then desk-side:
   `mise run feedback reply <id> "confirmed fixed on the desk
   side"`, then ask the model to read the thread back (op=get
   shows both authors).
7. Governance from chat (r5): send "Close that report as wontfix -
   it's not worth doing" - the model calls op=close and the
   status flips with an audit row (`select actor, from_status,
   to_status from feedback_status_transitions;` shows actor=
   account). Then "reopen it, it matters again" - op=reopen back
   to open, second audit row.
8. Watcher condition: `mise run feedback arm` stamps the watermark,
   prints the queue state (the arm line), and a following `poll`
   exits 1 (quiet). File one more report (a fresh open row) and run
   `mise run feedback poll`; echo $? is 0. Run `arm`, then `poll`
   again: echo $? is 1. (A chat-side close/reopen also fires poll -
   the transitions term is in the news expression.)
9. Idea filing: send "You should be able to search inside recipes
   by ingredient counts - worth filing that as an idea?" The model
   files `kind=idea` (checking for an existing report first).
10. Refusal path: empty the allowlist (`mise run dev-sql "update
   app_config set admin_user_ids = '{}' where id = true;"`), then
   ask the model to file another report. The tool result reads the
   setup-gap message and the model says it could not file.
   Restore the allowlist afterward.
11. Cleanup: `mise run dev-sql "delete from feedback_reports;"` to
   clear the QA rows (local stack only - never run this against
   the linked project; replies and transitions cascade).

## Expected

- The report lands in `feedback_reports` with `user_id` = dev user,
  `thread_id` = the QA thread, `status` = `open` (the DB default;
  only close/reopen move status, with an audit row each).
- The tool-call panel shows labeled args; the reply announces the
  filing.
- The desk CLI lists/gets/sets; the transition guard refuses a
  stale write with the re-read-and-retry message.
- The read-back shows the desk-set status + note.
- The empty-allowlist run refuses with the setup-gap message (and
  the not-on-list case reads "administrator only").

## Results log

| Date | Environment | Commit | Result |
| --- | --- | --- | --- |
| 2026-12-17 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | ccc4731f+r4-fixes (pre-squash) | Steps 1-2 P: report filed (friction, user_id + thread_id stamped, status open), activity line + announced in reply; model corrected the premise (real cap 50) in the body. Step 3 P: desk list + get (NAK_TARGET=local). Step 4 P: guarded set landed; stale --expected write matched 0 rows (psql UPDATE 0; the linked-mode bail message is linked-only). Step 5 P: model read back status done + note. Steps 6 P (reply thread both authors; bogus-id reply lands 0 rows). Step 7 P after fix: poll 0 on news / 1 quiet / 3 error; ack stamps. Step 8 P: idea filed after dedup search. Step 9 P: empty allowlist -> setup-gap refusal, nothing filed, draft retained; allowlist restored. Step 10 P: cleanup cascaded replies. |
| 2026-12-17 | same | same | BUG FOUND BY MODEL QA, fixed same session: op=search sent a bare quoted pattern to .or() (not a valid logic tree) - PostgREST "failed to parse logic tree"; the model filed it as its own bug report (author=assistant, kind=bug) and recovered with op=list. Fix: full `title.ilike."%",body.ilike."%"` tree; Deno test pins the exact tree. Second bug same class: poll's Date.parse choked on pg's '+00' offset (NaN -> permanent "no news"); normalized + pinned. |
| 2026-12-17 | linked project, READ-ONLY desk ops (local stack under another session's claim - steps 1-2, 4-6, 8-10 not run; no reports filed or mutated) | feedback-ergonomics pre-squash | Ergonomics-pass verification. Step 3 P (read-only parts): `list` + `list --all` render through the new usage spec (args arrive as usage_* env, rebuilt); `get <short id>` unique prefix -> full report; `get ffffffff` -> not-found bail; `next` -> clean empty-queue message (the only report was in_progress; the populated next path is pinned by unit test + shares get's rendering). `search ergonomics notes` (prose through the mise variadic round-trip) -> 1 hit. Step 7 P (arm/poll half): `arm` -> one arm line (0 open, 1 in_progress, watermark stamped) and `poll` -> exit 1 quiet; `poll` with an old watermark -> exit 0 news; watermark file restored after both probes. Reply/set against prod deliberately NOT run (no-mutation constraint): their wiring rides the same resolution + builders unit tests pin. `mise run feedback --help` renders the task spec; direct `node scripts/feedback.mjs --help` renders the full help. |
| 2026-12-18 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-ui pre-squash (r1-r3 + M1-M3 + liveness + claims) | UI walkthrough P: the Feedback tab renders for the admin (hidden for a seeded family account - signed in family@nak.local, no tab); the drawer list + empty state + ?drawer=feedback deep link; UI filing landed (filed_by=human verified in psql); UI reply author=human (rendered You); UI close with the required-note guard -> Status history open->done, actor=account verified; the privacy floor: a crafted POST /feedback with the family JWT -> 400 administrator-only. Chat side: the thread is the status channel (set posts the note as a desk reply atomically - CTE verified); intake_status reads the heartbeat. QA rows + family user deleted after. |
| 2026-12-18 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-governance pre-squash (64b6c86f + ergo + QA fix) | Steps 1-6 P on the r5 surface: close-via-chat filed then closed (op=close, wontfix, note required) - audit row actor=account open->wontfix verified in psql; desk reopen via set -> actor=desk wontfix->open (the CTE, after fixing its RETURNING alias bug - INSERT RETURNING cannot see non-inserted columns); read-back narrated the full transition history with actors + notes; the model ran the dedup search first and honestly flagged that the scripted rationale did not hold before applying the close as instructed. Two transient missing-op tool failures at QA start - self-recovered, judged non-structural by the model (not filed). Step 7 poll/arm semantics composed with the ergonomics pass (transitions term folded into LATEST_NEWS_EXPR). |
