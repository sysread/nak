# Feedback desk

Use when polling nak's own feedback queue: the chat model files
bug/friction reports about its own tools and feature ideas from the
user into the `feedback_reports` table, and this skill's loop turns
the open queue into landed fixes. Keyed to the administrator
account; the tool refuses every other account at dispatch.

## Watch it (thatch watcher)

A `thatch_watch_command_create` watcher makes the desk proactive -
it wakes a session when the queue has news. Watch this command
(`direnv exec .` is required - see Supervision, known noises):

```sh
bash -lc 'cd <main-checkout> && direnv exec . mise run feedback poll'
```

`poll` exits 0 when a new open/in_progress report OR any new reply
exists since the watermark (exits 1 otherwise, 3 on error).
Register with `repeat: true` (thatch 0.5.x): the watcher fires on
EVERY watched exit - news wakes the desk, and the exit-3 terminal
failures fire too, so a dead poll screams instead of sitting
silent. The watermark still advances (`arm`, or `ack` after the
loop) so repeat-fires only carry genuinely unseen news; cancel the
watcher when the desk closes for the day. The queue state lives
in .gitignored .nak/feedback-poll.json.

## The loop

1. **Poll.** Run `mise run feedback next` - the oldest open report
   with its full thread, read-only; that is usually the whole read
   you need. The default listing (`mise run feedback`) shows the
   open + in_progress queue, newest first. `--all` includes
   done/wontfix; `search <phrase>` matches title/body across ALL
   statuses - always search before treating an idea as new. Every
   id argument takes the short id list prints (a hex prefix);
   a prefix matching several reports lists them and bails.
2. **Verify each report against the source.** A report is a claim,
   not a fact: read the code it names (tool cap, schema, flow) and
   decide CORRECT / WRONG / STALE. A wrong report gets
   `set <id> wontfix --note "why"` - the note is the audit trail
   the model reads back.
3. **Route.** Fix directly (small, clear), coordinate (dispatch a
   delegate session per the project's convention), or hand to Jeff
   (design decisions, anything touching prod). Mark
   `in_progress --note "delegated to <session>"` when work starts
   elsewhere.
4. **Talk back - the thread IS the status channel.** nak is a PWA:
   the reporter has no push wake, so the report thread's replies
   are the only feedback he gets that the desk is alive. Every
   `set <id> <status> <note>` posts the note AS A THREAD REPLY in
   the same atomic statement - one command = transition + audit +
   visible reply (no note given, the transition line itself is the
   reply body). The cadence: on filing - an ack reply promptly; on
   verified/in-progress - what was verified at source and what
   happens next; on questions or ambiguities - ask ON THE THREAD
   (that is the ambiguity-hammering surface; the reporter answers
   in nak chat); on landed - the SHA and the reopen invitation.
   Replies read like a colleague's notes: full sentences, state +
   evidence + next step - not log lines. `reply <id> "<text>"` is
   the standalone form (questions, follow-ups - no status move).
   The UI's close/reopen posts its note the same way through the
   route.
5. **Close the loop.** When the fix lands (merged to main),
   `set <id> done --note "<one-line what changed + the SHA>"`. The
   chat model sees status + note + the thread on its next read - the
   close IS the notification; nothing pushes to it. Finish with
   `arm` (ack + quiet confirm) so the watcher can go back up.

## Approval via the thread (Jeff's ruling, 2026-12-17)

When a fix needs Jeff's merge approval (the dev-workflow
intercept-point), ask for it ON THE THREAD - no separate terminal,
Slack, or in-person confirmation. His reply in nak chat ("ok, have
it merged please") IS the approval. Then merge (squash to main per
the repo flow) and reply on the thread with the landed SHA. The
promise this closes: Nak reports the bug, the desk fixes it and
tells him, he says merge it, the thread shows what landed.

## Supervision (the desk is not passive)

The desk owns a queue that must keep moving without anyone staring
at it. Six standing disciplines:

1. **Probe a watcher before trusting it.** Arming
   `thatch_watch_command_create` on `mise run feedback poll` (with
   `exit_codes: [0, 3]`) is not enough: run the poll command BY
   HAND once against a known state and prove both exit paths (0
   with news filed, 1 with the queue quiet). A watcher whose
   failure branch can never fire is a silent no-op that looks
   armed - a dead poll has hidden for hours (an Invalid Date parse
   kept one from firing for 7 hours).
2. **Timed wake-ups are fallible.** For delayed follow-ups (re-check
   the queue in N minutes, confirm a fix landed later), arm a
   one-shot automation (`{ type: 'at', at: 'in N minutes' }`) and
   CHECK `automation.list` after the due time when the wake
   matters - a missed trigger has happened before (one was missed
   2026-12-03 during plugin churn). The wake-up is a plan, not a
   guarantee.
3. **Delegates are tracked, not assumed.** When the desk dispatches
   subordinate work: track each delegate in the task list, drain
   chat mail every turn, and arm a timed wake-up to confirm the
   delegate is still on task. A delegate terminated mid-work is
   re-dispatched once or escalated to Jeff. A done-report is
   verified against the actual repo state before being believed.
4. **Recurring alerts carry an error counter.** An alert
   automation that can break must count its own failures
   (state.errs) and surface the count - a broken alert must not
   spam, and must not die silently either.
5. **Unattended windows: fast path plus safety net.** The poll
   watcher is one-shot - it fires on the first news, then
   auto-cancels - so a wake that ends without re-arming halts the
   pipeline silently. The standing pattern for unattended
   operation: keep a recurring opencode automation (every 30
   minutes, prompt-action to the desk session) as the safety net.
   Each wake: check `thatch_watch_list`, re-arm the one-shot if
   it is missing, handle any news, stay silent when quiet. The
   one-shot stays the fast path (fires within about a minute of
   a filing); the automation is the never-halts net. Finish every
   handling wake with `arm`: ack consumes the WATCH watermark
   only (the .nak/feedback-poll.json stamp) - report and thread
   status are separate state, and closing the loop is still the
   desk's job.
6. **Known noises - read the exit code, not the text.** A quiet
   poll (exit 1) makes mise print "[feedback] ERROR task
   failed": that is the QUIET path wearing a failure banner,
   expected on every quiet wake (0 = news, 1 = quiet, 3 = error).
   And any watcher or automation poll command must run as
   `direnv exec . mise run feedback poll` - the thatch runner has
   no direnv hook, so a bare `mise run feedback poll` exits 3
   with "No Supabase access token".

## Guards

- **Never ack over unhandled news.** `ack`/`arm` refuse (exit 1,
  nothing consumed) while a non-terminal report's newest news is
  newer than the watermark with no desk-authored reply/status set
  after it - the refusal names the reports. Handle each first,
  then ack. An ack over unhandled news consumed the news: the
  poll never fired again and the report sat unacknowledged for a
  day (report acf1d4b9). A `get` is a read, not a handling - the
  loop closes with a reply or a status set on the thread.
- **Governance is symmetric** (r5): the admin can close/reopen
  from chat ("close that report, it's moot" -> the tool's
  close/reopen ops, actor='account'); the desk's `set` remains
  the working-status flow (actor='desk'). Every transition -
  either side - lands an audit row. When Jeff asks to close or
  reopen a report in chat, use the tool and say what changed.
- **Never blind-write status.** The set command reads the row's
  current status and carries it in the WHERE; a zero-row update
  means another desk moved it - re-read and retry, never force.
- **runSql already retries deadlocks** (4 attempts). Do not add
  retry on top.
- **The local stack is NOT this queue.** `NAK_TARGET=local` runs
  everything against the dev stack for QA and watcher testing;
  real reports live in the linked project (the default target).
- **Admin is granted only via `mise run admin-grant`** - never the
  setup config editor (it cannot carry a uuid list). If every call
  refuses with "no administrators configured", that task is the
  fix.
