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
11. Chat-image attach (v2): in the same chat thread, have an image
    exist first (generate one with the image tool, or attach one as
    the user). Then send: "File a feedback report about the image
    tool - and attach the screenshot you just made." The tool call
    carries `attachment_filename` (visible in the tool-call panel's
    labeled args); the report row's `attachment_path` points into
    the `feedback` bucket under the dev user's OWN folder (psql),
    the object exists there, and the SOURCE chat attachment is
    untouched (its `message_attachments` row and bucket object both
    still live). The Feedback tab's detail renders the image from a
    signed URL (naturalWidth > 0). Refusal path: the same ask naming
    a file that is not an image (or no file at all) is refused
    honestly - the model says what failed and files without the
    attachment.
12. Cleanup: `mise run dev-sql "delete from feedback_reports;"` to
   clear the QA rows (local stack only - never run this against
   the linked project; replies and transitions cascade).

### The UI pass (mobile-small viewport; the 2026-12-18 UX reports)

Run at a 360x640-class viewport (plus one tall-narrow variant,
e.g. 412x915) signed in as the dev user. These cover the
consolidated UX reports: markdown rendering (a93ef0dc), the
keyboard/textarea collision, the scroll architecture (839f203d),
the back affordance + issues-list rows (b52b1b10), post-submit
layout stability, and screenshot attachments (v1).

1. Issues list: open the Feedback drawer tab. Each row shows a
    status dot + title, with the status word, kind, and filed date
    on a meta line under it. File one report via chat (step 1)
    first so the list is not empty.
2. Detail scroll reachability (839f203d): open a report with a
    reply thread and a status history (steps 4-7 produce one).
    Assert the full content is scrollable into view: the reply
    composer's Reply button and the status-history block each
    scroll fully into the viewport (0 <= bounding rect within the
    scroll container's visible area).
3. Back affordance (b52b1b10): the detail shows a "Back to
    reports" button at 360x640 (and none at desktop width); tapping
    it returns to the landing surface AND auto-opens the drawer
    (the list is visible again) - no dead end.
4. Filing form + keyboard shape: open the File a report form at
    360x640. Assert the textarea is scroll-into-view (its rect
    inside the panel's visible scroll area, not clipped by the
    viewport bottom); with a keyboard-height allowance reserved
    (the visualViewport pattern the shell maintains), the focused
    textarea's rect stays above the reserved keyboard top.
5. Post-submit layout stability: from the filing form, submit a
    report and sample a bottom-anchored element's bounding rect
    across the transition (form -> loading -> detail). Assert no
    jitter: the sampled rects differ by < 4px once the detail has
    rendered (a scroll-container position assertion, not a pixel
    diff of the whole page).
6. Screenshot attachment (v1): in the filing form, pick a small
    PNG (a preview thumbnail appears; Remove works and clears it;
    a non-image or over-cap pick is refused with the validation
    message). Re-pick a real image and file the report. Assert the
    detail page renders the screenshot (an image element with a
    blob-free signed URL, naturalWidth > 0), the row carries
    attachment_path in psql, and the object exists in the
    `feedback` bucket under the dev user's folder. Note the orphan
    source is upload-then-failed-report-op (a pick alone uploads
    nothing - the upload happens at submit); verify the GC sweep's
    RPC lists unclaimed objects with the 0-second grace form
    (`select name from list_orphan_feedback_objects(0, 10)` -
    QA-only: a real orphan probe, a direct service-role upload with
    no report row, appears in that list and is protected by the
    1-hour grace at `list_orphan_feedback_objects(3600, 10)`).
    Also probe the admin gate on the BUCKET: with the allowlist
    emptied, the Feedback tab disappears (the UI's non-admin
    posture) and a signed direct upload as the dev user RLS-fails
    ("new row violates row-level security policy"); restoring the
    allowlist re-enables both.

### The notifications pass (report bc314e8f)

Run on a device/tab where the OS-notification path works:
Settings -> enable **Response notifications** and grant the
browser Notification permission. The desk CLI runs with
`NAK_TARGET=local` (this is the local stack). The classifier runs
client-side on the `logs:<userId>` relay, so every desk write below
must surface BOTH a drawer line (source `feedback`) and - with the
tab backgrounded - an OS notification.

1. Creation is silent: file a report from chat (the step-1 flow).
   With the tab backgrounded during the turn, NO OS notification
   fires for the filing, and no `feedback` source line appears in
   the drawer for the creation itself.
2. Status change notifies: with the tab hidden/backgrounded, run
   `NAK_TARGET=local mise run feedback set <id> in_progress --note
   "desk picked it up"`. The OS notification "Feedback report
   updated / Status: open -> in_progress" fires, and the drawer
   gains the `feedback` line `report <short>: open -> in_progress`.
3. Desk reply notifies: still backgrounded, `NAK_TARGET=local mise
   run feedback reply <id> "checked on the desk"`. OS notification
   "Desk replied on your report" fires with the body text;
   drawer line `desk replied on report <short>`.
4. Self replies stay silent: foreground the tab and have the model
   reply on the report in conversation (op=reply). The drawer shows
   `nak replied on report <short>`, but NO OS notification fires
   (the self-reply skip). Same for a note typed in the Feedback
   screen's UI (author=human).
5. Foreground is quiet: with the tab visible, another desk `set`
   fires no OS notification (attention only when the user is
   elsewhere); the drawer line still lands.
6. Stream completion rides the same channel: background the tab and
   send one more chat message. The turn's completion fires the OS
   notification ("Nak replied to ...", the turn surface) from the
   notify-flagged `turn complete` entry - the drawer gains the
   entry (source `chat`) and the notification reuses the same
   toggle gate. A failing turn (e.g. a request that errors) fires
   the failure surface ("Nak hit a problem") the same way.

### The live-refresh pass (the relay's consumer-side UI)

Run with the Feedback drawer tab open and the tab foregrounded (no
OS notification is involved - the feedback store consumes the same
relay entries and refreshes quietly):

1. Unseen dot + live row refresh: with a report's row visible in
   the sidebar list and the report NOT open, run
   `NAK_TARGET=local mise run feedback set <id> in_progress --note
   "desk picked it up"`. Within a few seconds the row's status word
   flips to "In progress" with no manual refresh and no loading
   flash, and the row carries the trailing accent dot (unseen
   activity).
2. Dot clears on open: click the dotted row. The accent dot
   disappears (opening the report clears the mark).
3. Live detail refresh: with a report open in the detail panel,
   run `NAK_TARGET=local mise run feedback reply <id> "checked on
   the desk"`. The reply appears in the open thread within a few
   seconds (no spinner), and no accent dot appears (an open
   report's activity counts as seen).
4. Scope check: with the list showing report A and the detail open
   on report B, `set` A's status. Only A's row updates; B's detail
   stays untouched (no error line, no loading state).

### The read-receipt pass (feature 4dc3ef40)

Run with the local stack up (the schema's `desk_seen_at` column is
new - a stack started before it lacks the column; bring up fresh
or apply the DDL). The desk CLI runs `NAK_TARGET=local`. This pass
replays the original bug: a reply on a thread, and the human
unable to tell whether the desk saw it.

1. No receipt before a read: file a report via chat (step 1's
   flow), open it in the Feedback tab. NO "Read:" line appears on
   any reply card, and the report card carries no "Seen by desk"
   marker (psql: `desk_seen_at` is null). `psql "select
   desk_seen_at from feedback_reports;"` confirms.
2. Desk read stamps: run `NAK_TARGET=local mise run feedback get
   <id>` - the output now includes the reply thread (get is the
   full detail read) - and the report's `desk_seen_at` in psql is
   stamped. With the report open in the panel, the report card
   shows "Seen by desk <YYYY-MM-DD HH:MM:SS>" and every reply card
   gains a "READ: <YYYY-MM-DD HH:MM:SS>" row under its Sent line -
   all LIVE (the advancing read emits the quiet desk-seen event; a
   reopen shows the same markers if the tab missed it). Stamps
   render in the browser's LOCAL zone (2026-12-23 ruling): when
   cross-checking against psql, convert the stored UTC value first -
   a literal string match against the UTC form is not the expected
   shape.
3. Unseen reply: reply on the (closed) thread from chat (the
   model's op=reply). Re-open the panel: the new reply shows NO
   Read line; the older replies keep theirs. (This is the bug's
   shape: the human can now SEE the reply is unread instead of
   assuming the desk ignored it.)
4. The receipt appears on the desk's read: run the desk `get`
   again. With the panel open on the report, the previously-unseen
   reply picks up a "READ: <new time>" row live, without a
   reopen.
5. The browser never stamps: with the panel open (its loads run
   op=get through the /feedback route), psql shows `desk_seen_at`
   UNCHANGED from the desk's stamp - the reporter's own reads
   never forge a receipt.
6. Ack/arm fold the queue's news: run `arm` after new activity on
   another report; psql shows that report's `desk_seen_at`
   advanced too (rows with unseen activity are stamped; rows
   already read past are untouched).

### The ack-refusal pass (report acf1d4b9)

Run with the local stack up. The desk CLI runs `NAK_TARGET=local`;
the watermark file (`.nak/feedback-poll.json`) may be edited
directly - the same probe discipline the ergonomics pass used.
This pass pins the bug's fix: an ack must refuse (loudly, naming
the reports) while unhandled news exists, never consume it.

1. Refusal: seed an open report whose news is newer than the
   watermark (`mise run dev-sql "insert into feedback_reports
   (id, user_id, kind, title, body) select gen_random_uuid(),
   id, 'bug', 'zz ack-refusal probe', 'seeded', user_id from
   auth.users limit 1;"` - note its short id), write an OLD
   `last_seen` into `.nak/feedback-poll.json`, and run
   `NAK_TARGET=local mise run feedback ack`: exit 1, and the
   output names the report's short id + title. Consumed NOTHING:
   the watermark file is unchanged, and psql shows the report's
   `desk_seen_at` still null (no receipt forged either).
2. Handle, then consume: `NAK_TARGET=local mise run feedback
   reply <id> "handled"` (the desk-authored activity that makes
   the news handled), then `ack` again: exit 0, the watermark
   file's `last_seen` advanced, and the report's `desk_seen_at`
   stamped.
3. Human-closed exception: close the report from chat (the model's
   op=close, actor=account) or seed a `done` row with an account
   transition, restore an old watermark, and `ack` again: exit 0 -
   a report the HUMAN closed is handled-by-the-human; terminal
   rows never block.
4. Arm refuses too: with an unhandled open report seeded again,
   `NAK_TARGET=local mise run feedback arm` exits 1 with the same
   refusal (arming asserts a handled queue); after handling,
   `arm` exits 0 with the arm line.

### The desk-liveness pass (the drawer's heartbeat pill)

Run with the local stack up. The pill reads ONLY
`app_config.feedback_desk_last_seen`, so no report rows are
needed; every state change is a SQL write to that one column.
The desk CLI runs `NAK_TARGET=local`.

1. Green: with the Feedback drawer open and the dev user on the
   admin allowlist, run `NAK_TARGET=local mise run feedback poll`
   (exit 1 quiet is the expected shape - the poll stamps the
   heartbeat either way). Within one refresh tick the pill reads
   "Desk on watch · seen just now" (or "seen N min ago") with the
   green dot.
2. Live refresh, then yellow: leave the drawer open and backdate
   the stamp (`mise run dev-sql "update app_config set
   feedback_desk_last_seen = now() - interval '25 minutes';"`) -
   WITHOUT reloading, the open drawer's 30s tick flips the pill to
   "Desk quiet · last seen 25 min ago" with the yellow dot (the
   tick both re-reads and re-ages the label).
3. Gray, both shapes: backdate past the window (`... - interval
   '2 hours'`) - the next tick reads "No desk watching" with the
   gray dot and shows NO time; then set the stamp null (`set
   feedback_desk_last_seen = null`) - the same gray "never ran"
   shape.
4. Four theme arms at 390px: cycle dark/light x soft/terminal
   with the pill visible in each band; the dot's computed
   background is var(--ok) / var(--warn) / var(--muted) resolved
   per arm and the three dots stay distinguishable (yellow keeps
   contrast on the light arms - --warn is the dark #b45309 there,
   not the samskara dot's hard-coded #f59e0b).
5. Cleanup: restore the stamp (`update app_config set
   feedback_desk_last_seen = now();`) - the desk's next poll keeps
   it fresh anyway; no report rows were created.

### The registry-pill pass (the desk dot's second home)

Runs on the same stack and SQL writes as the desk-liveness pass;
the surface under test is the diagnostic-pills registry's desk
pill (desktop column + mobile wharf), which reads the same
shared store. The dev user must be on the local admin allowlist
(the watch polls only for admins).

1. Desktop, green at the bottom slot: signed in as the admin on
   the chats tab with a fresh stamp, the bottom-right column's
   lowest pill is the desk dot at `bottom: 3.6rem`,
   `data-state="watching"`, green (--ok), title carrying the
   same verdict wording as the panel's pill.
2. Live tick from a NON-Feedback tab: backdate the stamp
   (`... - interval '25 minutes'`) while the CHATS tab is open -
   WITHOUT reloading, the column dot flips to `quiet` yellow on
   the watch's 30s tick, and the label re-ages in the tooltip
   (this is report fae3a7a4's fixed behavior: the poll no longer
   lives only while the Feedback panel is mounted). A 2-hour or
   null stamp reads the gray `unattended` state; a restored
   fresh stamp returns green on the next tick.
3. Wharf + tap-through: at 390px, open the composer's
   diagnostics wharf (the three-dot trigger); the desk tile is
   last, dot state matching the desktop column; tapping it
   navigates to `?drawer=feedback`, where the panel's top pill
   shows the same fresh verdict (the shared store's, not a
   first-read gray).
4. Theme arms: sample the wharf dot's computed colors per arm -
   the registry dot resolves the same --ok/--warn/--muted vars as
   the panel pill, so the arms match the desk-liveness pass's
   sampled values (dark/soft green #22c55e, dark/terminal yellow
   #eab308 + terminal-gray #909090, light/soft green #15803d +
   amber #b45309 + gray #52525b, light/terminal gray #4f4f4f).
5. Cleanup: restore the stamp and the default theme arm.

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
- The notifications pass: desk set/reply fire the OS notification
  when the tab is hidden (and the `feedback` drawer line always);
  creation and self replies stay silent; a foregrounded tab gets
  the drawer line only.
- The UI pass: issues-list rows (dot, status word, kind, date);
  the detail's full content scroll-reachable at 360x640 (reply
  button + history in view after scrolling); the back affordance
  returns to the list and re-opens the drawer; the filing form's
  textarea sits above the reserved keyboard shape; no post-submit
  layout jitter; the attached screenshot renders on the detail and
  orphans are listed by the GC RPC after the grace window.
- The live-refresh pass: a desk set/reply lands on the open detail
  or the list row within seconds, no spinner; a non-open report's
  row carries the accent dot until opened.
- The read-receipt pass: no marker before any desk read; the desk's
  get/next/ack/arm advance the watermark and the markers appear on
  the report card and every message at or before it; a reply filed
  after the watermark shows no marker until the desk reads again;
  the browser's own reads never move the watermark.
- The ack-refusal pass: an ack over unhandled news exits 1 with
  the reports named and consumes nothing (watermark file and
  receipts untouched); after the desk replies/sets on each, ack
  exits 0 and the watermark advances; a human-closed terminal
  report never blocks; arm refuses the same way.
- The desk-liveness pass: a fresh stamp reads "Desk on watch" with
  the green dot; a 25-minute-old stamp flips the open drawer to
  "Desk quiet" (yellow) on its own tick, no reload; past the
  window or null, the pill reads "No desk watching" (gray) and
  shows no time; the three dots stay distinguishable across all
  four theme arms at 390px.
- The registry-pill pass: the desk dot is the column's lowest pill
  (3.6rem) on the chats tab, present in all three states; a
  backdated stamp flips it on the 30s tick from a non-Feedback tab
  with no reload; the wharf tile matches and taps through to the
  Feedback tab whose pill reads the same fresh verdict; the dot's
  colors resolve the same theme vars as the panel pill in all four
  arms.

## Results log

| Date | Environment | Commit | Result |
| --- | --- | --- | --- |
| 2026-12-17 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | ccc4731f+r4-fixes (pre-squash) | Steps 1-2 P: report filed (friction, user_id + thread_id stamped, status open), activity line + announced in reply; model corrected the premise (real cap 50) in the body. Step 3 P: desk list + get (NAK_TARGET=local). Step 4 P: guarded set landed; stale --expected write matched 0 rows (psql UPDATE 0; the linked-mode bail message is linked-only). Step 5 P: model read back status done + note. Steps 6 P (reply thread both authors; bogus-id reply lands 0 rows). Step 7 P after fix: poll 0 on news / 1 quiet / 3 error; ack stamps. Step 8 P: idea filed after dedup search. Step 9 P: empty allowlist -> setup-gap refusal, nothing filed, draft retained; allowlist restored. Step 10 P: cleanup cascaded replies. |
| 2026-12-17 | same | same | BUG FOUND BY MODEL QA, fixed same session: op=search sent a bare quoted pattern to .or() (not a valid logic tree) - PostgREST "failed to parse logic tree"; the model filed it as its own bug report (author=assistant, kind=bug) and recovered with op=list. Fix: full `title.ilike."%",body.ilike."%"` tree; Deno test pins the exact tree. Second bug same class: poll's Date.parse choked on pg's '+00' offset (NaN -> permanent "no news"); normalized + pinned. |
| 2026-12-17 | linked project, READ-ONLY desk ops (local stack under another session's claim - steps 1-2, 4-6, 8-10 not run; no reports filed or mutated) | feedback-ergonomics pre-squash | Ergonomics-pass verification. Step 3 P (read-only parts): `list` + `list --all` render through the new usage spec (args arrive as usage_* env, rebuilt); `get <short id>` unique prefix -> full report; `get ffffffff` -> not-found bail; `next` -> clean empty-queue message (the only report was in_progress; the populated next path is pinned by unit test + shares get's rendering). `search ergonomics notes` (prose through the mise variadic round-trip) -> 1 hit. Step 7 P (arm/poll half): `arm` -> one arm line (0 open, 1 in_progress, watermark stamped) and `poll` -> exit 1 quiet; `poll` with an old watermark -> exit 0 news; watermark file restored after both probes. Reply/set against prod deliberately NOT run (no-mutation constraint): their wiring rides the same resolution + builders unit tests pin. `mise run feedback --help` renders the task spec; direct `node scripts/feedback.mjs --help` renders the full help. |
| 2026-12-18 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-ui pre-squash (r1-r3 + M1-M3 + liveness + claims) | UI walkthrough P: the Feedback tab renders for the admin (hidden for a seeded family account - signed in family@nak.local, no tab); the drawer list + empty state + ?drawer=feedback deep link; UI filing landed (filed_by=human verified in psql); UI reply author=human (rendered You); UI close with the required-note guard -> Status history open->done, actor=account verified; the privacy floor: a crafted POST /feedback with the family JWT -> 400 administrator-only. Chat side: the thread is the status channel (set posts the note as a desk reply atomically - CTE verified); intake_status reads the heartbeat. QA rows + family user deleted after. |
| 2026-12-18 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-governance pre-squash (64b6c86f + ergo + QA fix) | Steps 1-6 P on the r5 surface: close-via-chat filed then closed (op=close, wontfix, note required) - audit row actor=account open->wontfix verified in psql; desk reopen via set -> actor=desk wontfix->open (the CTE, after fixing its RETURNING alias bug - INSERT RETURNING cannot see non-inserted columns); read-back narrated the full transition history with actors + notes; the model ran the dedup search first and honestly flagged that the scripted rationale did not hold before applying the close as instructed. Two transient missing-op tool failures at QA start - self-recovered, judged non-structural by the model (not filed). Step 7 poll/arm semantics composed with the ergonomics pass (transitions term folded into LATEST_NEWS_EXPR). |
| 2026-12-18 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-ui-ux pre-squash (f7f203b2: markdown + scroll panel + attachments + back + issues list) | UI pass at 360x640 (plus 412x915 + 1280x800 probes), all six steps P. Chat-side filing (step 1) P: the model filed friction a8491d42 with thread_id stamped; desk set/reply/close/reopen landed the history. (1) Issues-list rows: status dot + title, status word / kind / filed date meta line. (2) Scroll reachability: .feedback-body overflow-y auto (scrollHeight 1357 vs client 592); reply button + status history fully in view at scroll-bottom, 263px clearance below the composer. (3) Back: "Back to reports" present at mobile widths, display:none at >=720.01px; click returned to the landing AND auto-opened the drawer. (4) Filing form keyboard shape: meta viewport carries interactive-widget=resizes-content; at a 340px simulated layout viewport the focused textarea scrolls fully visible with a 19px gap above the keyboard top (scroll-margin-bottom). (5) Post-submit stability: .feedback-card-title sampled every 150ms for 4s after File - pinned at 105px from the first post-submit sample, scrollHeight constant; no jitter. (6) Attachment: non-image pick refused ("must be an image file"); preview (object URL) + Remove + re-pick P; filed with screenshot -> detail rendered the 600x400 image from a /storage/v1/object/sign/feedback/... signed URL, attachment_path + storage.objects row verified in psql. Bucket admin gate probed both ways: allowlist seeded -> service upload ok; emptied -> RLS refusal + the tab disappears; restored. GC RPC: list_orphan_feedback_objects(0,10) lists a real unclaimed probe upload; (3600,10) protects it (0 rows). markdown (bold) rendered in the filed body. Cleanup: QA rows deleted (4, cascade verified), bucket objects removed via the Storage API (0 remaining). |
| 2026-12-18 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-chat-image (v2 chat-image attach, pre-squash) | Step 11 P, both halves, first real-model run. Attach: the model dedup-searched first (empty), stumbled once on the wire (forgot `op` - the validator's honest missing-param error), self-recovered, and re-sent the full payload WITH `attachment_filename: generated-1797569842598.webp` (its own image-tool output). Report fa0c28b6 landed: filed_by=nak, thread_id stamped, attachment_path = the COPY at `<dev-user>/c8262b2e-.../generated-1797569842598.webp` in the `feedback` bucket (a fresh uuid - not the source attachment's `36fb5905` key); the source `message_attachments` row and its attachments-bucket object both still live (copy, not move); the Feedback detail rendered the copy from a `/storage/v1/object/sign/feedback/...` URL (naturalWidth 1024, complete=true); the tool-call panel's labeled args showed `Attachment: generated-1797569842598.webp` next to `About tool: image`. Refusal half: the ask naming `missing-screenshot.png` was refused with the honest miss, NOTHING was filed, and the model narrated the failure and offered to file without (it chose to ask first rather than auto-file - within the step's intent). Announce-in-reply present ("Filed. Report fa0c28b6 ..."). Cleanup: QA rows deleted (1, cascade n/a), the copied bucket object removed via the Storage API (0 remaining). Teardown VERIFIED by process/port checks: zero supabase containers, ports 54321/54322/5173 silent, edge `functions serve` + Vite pids killed and confirmed dead, no Playwright chrome left. Protocol note: the window claim/release could not be broadcast over thatch chat - subagent registration is forbidden (the shared-stack protocol's own rule 3); ports were verified silent before hosting, and the only live same-project sessions (the coordinator that dispatched this QA and the intake desk, which works the linked project) were read off the roster first. |
| 2026-12-18 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-notifications (10f7b4de, refined notify design) | Notifications pass, all P, against the local stack (admin granted, recorder-class Notification + document.hidden getters driven at runtime). (1) Creation silent: chat-side filing (idea daa092ad, filed_by=nak) with the tab hidden fired ZERO feedback notifications during the turn. (2) Status change notifies: FIRST ATTEMPT EXPOSED A BUG - the local stack's realtime.send signature is (payload, event, topic, private), payload FIRST; the builder's topic-first call matched no overload and the DO block swallowed the mismatch silently (no drawer line, no notification). Fixed buildNotifySql + pinned the payload-first order in the desk-lib test; after the fix the notification ("Feedback report updated / Status: ...", tag feedback:<id>) fired on both a raw-SQL probe and the full CLI set path. (3) Desk reply notifies: "Desk replied on your report" with the body text. (4) Self-reply skip: the model's in-conversation reply (author nak) produced NO feedback notification - only the turn completion; the drawer still shows the nak line. (5) Foreground quiet: visible tab + desk set -> notification count unchanged, drawer line landed. (6) Stream terminal events: hidden-tab completion fired "Nak replied to <thread>" from the flagged turn-complete entry; a bogus-venice-key turn fired "Nak hit a problem" (key restored from .envrc after, length-verified). Drawer pass-through: every feedback line visible in the Logs drawer, including the two drawer-only (self, foreground) ones. Transport proven END-TO-END locally (desk SQL -> realtime.send -> logs:<userId> broadcast -> browser ingest -> notify surface); OS banners observed via the in-page recorder (Playwright cannot see the OS banner itself). Cleanup: QA report deleted (cascade), key restored, teardown verified (ports, dev-local/functions/vite/playwright processes, nak containers all verified gone). |
| 2026-12-18 | local stack + worktree Vite (:5173), desk-CLI-driven (no model turns) | feedback-live f7ecc2e7 (live re-render + unseen dot + full stamps) | Live-refresh pass, all 4 steps P. (1) Unseen dot + live row refresh: desk `set <A> in_progress` (write window 01:10:46.5-52.0Z) flipped row A's status word to "In progress" with the trailing accent dot, flip observed at 01:10:51.4Z (inside the write window, no manual refresh); a MutationObserver on the list saw ZERO "Loading reports" flashes and row B's row element was never replaced (single-row op=get upsert, not a list re-query). (2) Dot clears on open: clicking the dotted row removed the dot (URL deep-linked to the report). (3) Live detail refresh: desk `reply <A> "checked on the desk"` (write window 01:11:24.6-29.3Z) appeared in the open thread as "Desk 2026-12-19 01:11 / checked on the desk" - no spinner, and NO unseen dot (an open report's activity counts as seen). (4) Scope check: with the detail open on B, desk `set <A> done` updated only A's row (status "Done" + unseen dot, matching the not-open contract); B's detail DOM node was untouched (marker-preserved identity), no error line, no loading state. Timestamp-format verdict PASS: every probed stamp renders the full "YYYY-MM-DD HH:MM" (UTC) form - list meta "filed 2026-12-19 01:10", thread reply stamps (01:10, 01:11), status history "Desk - 2026-12-19 01:10"; a page-level regex sweep found only full stamps and ZERO month-day ("Dec 18"-style) stamps. Cleanup: both ZZQA reports deleted (replies/transitions cascade, verified 0). Teardown verified by observation (pgrep/lsof/docker, below). |
| 2026-12-19 | local stack (fresh: desk_seen_at DDL applied at bring-up) + worktree Vite (:5173), Venice GLM 5.3 flash | feedback-receipts pre-squash (4dc3ef40 read receipts) | Thread steps 1-7, 9-10 P with a live model: filing (friction 99873114, thread_id + filed_by stamped; the model dedup-searched, corrected the scripted "20 cap" premise to the real 50, and announced the filing; one transient op-omission wire stumble, honest validator error, self-recovered); desk list/get/next P (get now prints the thread - the closed-thread gap closed); guarded set P (in_progress -> done; stale --expected write matched 0 rows); chat read-back P (full transition history narrated, actor+notes); reply thread P (nak 02:08 + desk 02:08:41, both read back); governance P (chat close wontfix, actor=account; audit trail: 2 desk + 2 account rows); idea filing P (06aaf59d); refusal P (empty allowlist -> the setup-gap wording, nothing filed, draft held; allowlist restored). READ-RECEIPT PASS all 6 steps P: (1) no marker before any desk read (desk_seen_at null); (2) desk get stamped 02:07:04 + printed the thread; markers "Seen by desk 2026-12-19 02:10" (arm stamp) on the report card + all 4 replies after the arm; (3) a chat reply at 02:12:42 on the closed thread rendered NO marker (the bug's shape - the human sees "unseen" honestly); (4) desk get re-stamped 02:13:16 and the marker appeared on re-open; (5) the browser's own detail loads (route op=get with stampDeskSeen:false) left desk_seen_at at 02:13:16.876 UNCHANGED - verified in psql after two loads; (6) arm's unseen-activity stamp advanced the report (02:10:01) as asserted. Cleanup: QA rows deleted (2, cascade verified 0). Teardown VERIFIED by process/port checks: dev-local SIGTERM'd directly (the first pkill hit only the mise wrapper - the doc's gotcha, observed), vite + functions serve dead, zero supabase containers, ports 54321/54322/5173 silent, Playwright browser closed. |
| 2026-12-21 | local stack + worktree Vite (:5173) | pill-and-stamps pre-squash | PASS (stamp precision split live). Jeff's 2026-12-21 ruling: the DETAIL page's filed line gets SECONDS, the sidebar's filed line stays minute-compact. Fix: the detail card's meta line in Feedback.svelte switched filedDateLabel -> threadStampLabel (the seconds-always formatter, 7c9f7800); the sidebar (FeedbackList.svelte) untouched. LIVE: report seeded via SQL (created_at 2026-12-21 13:24:09.555 UTC, nonzero seconds so the split is visible) - sidebar row meta read "filed 2026-12-21 13:24" (NO seconds), the detail card's meta line read "filed 2026-12-21 13:24:09" (WITH :09); same timestamp, two precisions on the two surfaces. Unit: tests/feedback-ui.test.ts extended - the two formatters' same-minute divergence pinned (sidebar form collapses a :30/:59 pair to one stamp, detail form keeps them apart) plus a source-level wiring pin (ordering-guardrail pattern: detail template calls threadStampLabel, sidebar calls filedDateLabel). Doc comments on both formatters updated (filedDateLabel no longer claims the detail's filed line). docs/user/feedback-reports.md notes the detail's full-precision stamp. Console clean. Cleanup: seeded probe report deleted (verified 0 rows). |
| 2026-12-21 | local stack + worktree Vite (:5173), Playwright attached as dev user (admin granted) | tab-order pre-squash (drawer strip reorder only) | PASS (drawer tab-strip order, both viewports). Change: the bottom three nav blocks in Chat.svelte moved Rules/Feedback/Samskara -> Samskara/Rules/Feedback - a pure 11-line block move (git diff: 11 ins / 11 del, all Samskara-block lines); the drawerTab union, the onPick* routers, and every `{:else if drawerTab === ...}` chain untouched. Order-semantics audit (the reorder is safe because nothing keys off markup order): drawerTab derives from `route.drawer ?? 'chats'` (URL identity, so deep links ?drawer=<name> and the default tab are order-independent); the tablist has NO arrow-key nav (the only ArrowUp/Down handler in the file is scoped to the conversation-search input); the tablist exists exactly once (no mobile twin - the mobile surface reuses the same sidebar-nav). LIVE desktop 1280x800: strip asserted Chats/Groceries/Recipes/Wiki/Library/Skills/Artifacts/Memories/Samskara/Rules/Feedback (Feedback visible, dev user in admin_user_ids); click-through of all three - ?drawer=samskara + active tab + Samskara panel (compound summary/pipeline health), ?drawer=rules + Rules panel, ?drawer=feedback + Feedback queue. LIVE 390x844: same strip order asserted; all three click-through again (URL, active state, panel visible with the right content). Console clean. Gate: mise run check exit 0 unpiped (functions-check + functions-test 1079 passed + vitest green inside). Side note (reported, unchanged): the strip is thematic, not chronological - the only placement fitting no obvious scheme is Skills (Oct) between Library (May) and Artifacts (Jun); plausibly paired with Artifacts, left alone per the no-other-changes instruction. A happy accident of the reorder: the admin-gated Feedback tab moving to LAST means the strip's visible tail no longer shifts between admin and non-admin accounts. Teardown: verified below. |
| 2026-12-22 | local stack + worktree Vite (:5173), Playwright attached as dev user (admin granted), 390x844 viewport | feedback-color pre-squash (label/content color hierarchy) | PASS (all four theme arms). Change: the detail view's meta stamps (kind, filed, about, Seen-by-desk) and section headings render as muted uppercase micro-labels (.feedback-meta-label / .feedback-card-heading, the .rules-card-heading vocabulary); the title, bodies, and notes pin --text; status chips keep their semantic colors; bare timestamps stay .subtle; the terminal arm adds the reply cards to the informational-card 2px muted side-bar family (styles.css terminal deltas). Report seeded via SQL (bug 4c55088c, tool_name set, desk reply, two transitions, desk_seen_at stamped so every marker rendered); detail opened via the ?drawer=feedback&report=<id> deep link. LIVE getComputedStyle assertions at 390x844 on ALL FOUR arms: .feedback-meta-label color == --muted with textTransform uppercase (and the meta strip renders BUG / Open chip / FILED <stamp> / SEEN BY DESK <stamp> / ABOUT MEMORY_SEARCH - digits unaffected by the transform); .feedback-card-title, .feedback-card-text, .feedback-reply-body, .feedback-note-text color == --text in every arm; label color != body color in every arm (the distinction itself); open chip == --warn; .feedback-card-heading muted + uppercase; terminal arms: .feedback-reply border-left 2px solid --muted, soft arms stay 1px. Viewport screenshots eyeballed on light/soft, dark/terminal, and light/terminal: the hierarchy reads (labels recede, content pops), no contrast loss, reply card's left bar visible in terminal. Console clean. Cleanup: probe row deleted (replies + transitions cascade verified 0); QA screenshots parked in scratch/qa-artifacts (gitignored). STACK LEFT RUNNING deliberately: a foreign "zz ack-refusal probe" report row (filed_by=nak) landed mid-window from another session's live QA - teardown is that session's to run (my browser verified down: zero ms-playwright processes). |
| 2026-12-22 | local stack (schema applied fresh at bring-up), desk CLI only, no browser | ack-refusal pre-squash (the ack-swallow fix, report acf1d4b9) | Ack-refusal pass, all 4 steps P. (1) Refusal: open probe seeded, OLD watermark written by hand; `ack` exit 1 naming `[00000000] zz ack-refusal probe` with the handle-first instruction; watermark file byte-identical after; `desk_seen_at` still null (no receipt forged either). (2) Handle + consume: desk `reply` exit 0, then `ack` exit 0 - watermark advanced to the queue's newest news, `desk_seen_at` stamped. (3) Human-closed exception: `done` report seeded with an account-actor transition, old watermark restored; `ack` exit 0 (terminal rows never block). (4) Arm refuses too: `arm` exit 1 naming the unhandled probe; after a desk reply, `arm` exit 0 with the arm line ("Queue quiet: 2 open, 0 in_progress" - both open reports desk-handled, the gate correctly not counting them). Unit layer: 56 tests green incl. the executed truth table (unhandled/desk-replied/human-closed/reopened/model-replied-after-desk) and both CLI exit paths against the sandboxed cwd (symlinked scripts, shimmed `supabase status`). Cleanup: probe rows deleted, cascade verified 0. |
| 2026-12-22 | local stack (fresh bring-up) + worktree Vite (:5173), harness Playwright MCP as dev user (admin granted), 390x844 | desk-liveness pre-squash (0792f1ee + docs) | Desk-liveness pass, all 4 steps P, driven through the harness Playwright MCP (the repo Playwright's pinned browser revision was missing from the cache - note for next session: the MCP browser works; a scratch .mjs against node_modules' @playwright does not unless `playwright install` runs). (1) GREEN: a real `NAK_TARGET=local feedback poll` (exit 1 quiet - still stamps, age verified 4s in psql) rendered "Desk on watch · seen 1 min ago", dot rgb(21,128,61) = --ok, pill visible at 390px. (2) YELLOW via LIVE TICK: backdating the stamp 25 min while the drawer stayed open flipped the pill to "Desk quiet · last seen 25 min ago" (dot rgb(180,83,9) = light --warn #b45309) on the open panel's own 60s tick - no reload. (3) GRAY stale (2h backdate): "No desk watching", dot = --muted, NO time shown; GRAY absent (stamp nulled + drawer remount): identical honest shape. (4) All four theme arms sampled (colorMode/uiStyle written into profiles.settings via SQL + reload): dark/soft #22c55e/#eab308/#8b94a3, dark/terminal #22c55e/#eab308/#909090 (terminal overrides --muted only), light/soft #15803d/#b45309/#52525b, light/terminal #15803d/#b45309/#4f4f4f - three pairwise-distinct dot colors per arm; the yellow-on-light worry is moot because light --warn is dark amber #b45309 (the samskara dot's hard-coded #f59e0b would have washed out). Screenshots eyeballed (yellow + gray on light/soft): the pill reads at a glance above the panel content. Console clean (0 errors across 40 messages). Cleanup: stamp restored to now(); no report rows created (the pill reads only app_config). Teardown VERIFIED by process/port checks: dev-local + vite + functions pids killed (the mise wrapper survived the first kill - the doc's gotcha again - SIGKILL on the node pid landed), supabase stop, ports 54321/54322/5173 silent, 0 supabase containers, 0 playwright/chrome processes. |
| 2026-12-23 | local stack (shared, pre-running) + local-stamps worktree Vite (:5177), isolated headless Chrome-for-Testing (the shared Playwright browser was in use by another session) | local-stamps pre-squash | PASS (stamp display zone, all four theme arms, 8/8 checks each, console clean). Jeff's 2026-12-23 ruling (report 70a316ab): feedback datetimes render in the browser's LOCAL zone; the conversion is strictly display-time - stored/compared values stay UTC. Probe seeded via SQL (created_at 2026-12-23T18:30:45.123Z, desk reply 18:31:20.5Z, desk transition 18:32:10Z; browser page zone America/Denver): sidebar row "filed 2026-12-23 11:30" (minute, MST), detail meta "FILED 2026-12-23 11:30:45" (seconds), thread reply stamp 11:31:20, status history "Desk - 2026-12-23 11:32:10" - each the stored UTC value minus 7h, cross-checked as literal strings; ZERO "18:30" (the UTC form) anywhere in the detail card + thread. Seen-by-desk marker chased the LIVE watermark: the desk watcher re-stamped desk_seen_at (20:24Z) mid-run and even replied "handled by the ack-gate test" on the probe - the desk is alive on this stack - so the marker was asserted against the current watermark per run (rendered 2026-12-23 13:24 MST). Liveness pill stayed relative ("Desk on watch · seen N min ago") - no zone involved. Unit: tests/feedback-ui.test.ts - the formatters take an optional IANA timeZone param (the determinism pin; production omits it = local): UTC + America/Denver pins incl. a DST case, the default path paired against the runtime's own resolved zone, the precision-split pins re-zoned, deskSeenMarker pinned by composition (no zone literal). Cleanup: probe row deleted (replies + transitions cascade verified 0), profiles.settings restored (captured pre-run), the QA Vite killed and :5177 verified silent, shared stack left running (not this session's window). |
| 2026-12-23 | local stack (restored from backup) + worktree Vite (:5175), harness Playwright MCP as dev user (admin granted via dev-sql) | registry-pill pre-squash (fae3a7a4: shared watch store + registry desk dot + 30s cadence) | Registry-pill pass, all 4 steps P, driven through the harness Playwright MCP. (1) GREEN bottom slot: on the chats tab (desktop 1280x800) the column's lowest pill is the desk dot at bottom 3.6rem, data-state=watching, bg rgb(21,128,61) = light --ok #15803d, title "Desk on watch · seen just now - view the Feedback queue"; samskara/rules correctly absent on the new-chat screen. (2) LIVE TICK from a NON-Feedback tab: backdated the stamp 25 min while the CHATS tab stayed open - within one 30s tick the dot flipped to quiet / rgb(180,83,9) = light --warn #b45309, label re-aged to "last seen 25 min ago", NO reload (navigation entry count stayed 1) - fae3a7a4's mounted-only lifecycle fixed at the source; 2h backdate -> unattended gray rgb(82,82,91) (--muted), null stamp -> identical honest gray, restored fresh stamp -> green again on the next tick; the Feedback tab's top pill reads the same store (fresh verdict on arrival, no first-read gray beat) and the pill click navigates to ?drawer=feedback. (3) WHARF + TAP-THROUGH at 390x844: wharf open shows the desk tile last with the same state; tap -> ?drawer=feedback + panel pill "Desk on watch · seen 1 min ago". (4) THEME ARMS at 390px (wharf dot sampled per arm): dark/soft green rgb(34,197,94) #22c55e; dark/terminal yellow rgb(234,179,8) #eab308 + gray rgb(144,144,144) #909090 (terminal overrides --muted only); light/soft green rgb(21,128,61) + yellow rgb(180,83,9) #b45309 + gray rgb(82,82,91) #52525b; light/terminal green + same amber + gray rgb(79,79,79) #4f4f4f - three pairwise-distinct colors per sampled arm, values matching the desk-liveness pass's pinned panel-pill vars (the registry dot uses the same vars by construction). Console clean (0 errors, 4 messages). Cleanup: stamp restored to now(), settings restored to dark/soft; no report rows created. Teardown VERIFIED by process/port checks: browser closed (no chromium pids), dev-stop ran (supabase stop; the still-running dev-start then completed its own documented teardown), ports 54321/54322/5175 silent, supabase status errors on the missing container. Note for the next session: the shared local stack is tug-of-war prone - another worktree session's teardown stopped the containers under this session's first dev-start (which then ran its own teardown); check the stack before assuming a bring-up survived. |
| 2026-12-23 | local stack + worktree Vite (:5173), harness Playwright MCP as dev user, 390x844 | reply-meta-stacked pre-squash (019f2a55 stacked meta) | STACKED-META PASS (visual only, seeded rows - no chat filing or desk reads; the receipts' write paths were already validated by the 2026-12-19 pass and this change touches rendering only). Seeded one report (desk_seen_at = 10:00Z) + 4 replies: 3 created before the stamp (nak/desk/human) + 1 after. All checks P at 390px across ALL FOUR theme arms (light/soft, dark/soft, light/terminal, dark/terminal, verified via data-theme/data-style after profile-settings swap + reload): every reply card renders stacked labeled lines FROM: <author> / SENT: <stamp>, one fact per line, no mid-stamp wrap at 390px, labels readable (muted micro-caps on all four arms), SENT/READ stamps tabular-aligned down the column; the three under-watermark replies carry READ: <stamp> and the post-stamp reply shows NO Read row (honest absence); the report card keeps its inline SEEN BY DESK marker. deskSeenMarker now returns the bare stamp (tests updated); the "Seen by desk" wording moved into the report card's markup. Cleanup: QA rows deleted (1 report, 4 replies cascade), profile settings restored to system/blue/soft. Teardown VERIFIED by process/port checks: dev-local SIGTERM'd directly, vite dead, 0 supabase containers, ports 54321/54322/5173 silent, Playwright browser closed. |
