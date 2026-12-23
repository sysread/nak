# Feedback reports

Nak can report on itself. When the assistant hits a bug or friction
in its own tools - a cap that is too tight, a search that keeps
missing - or when you float a feature idea in conversation, it can
file a structured report to the project's administrator. The
administrator (the account that owns the project - Jeff) works
through that queue outside the app, and the fix or decision shows
up as a status on the report.

## What gets reported

- **Bugs**: a tool behaved wrongly or failed for a structural
  reason.
- **Friction**: a tool works but fights the task - limits, schemas,
  parameters that keep missing what is needed.
- **Ideas**: features you suggest in conversation ("you should be
  able to...") or capabilities worth adding.

Nak files a report on its own when a problem looks structural
(not a one-off network blip or rate limit), always telling you it
did. It checks the existing reports first, so the same issue is not
filed twice. You can also just ask it to file a report directly:
"file a feedback report about the image tool being slow."

## Who can use it

The feedback tool is administrator-only. On a project with several
accounts (a family, for example), only the owner's account can file
or read reports; every other account gets a plain refusal. Reports
never contain anything you did not say or experience in your own
conversations - they go to the administrator's queue and nowhere
else.

## What happens to a report

Each report carries a status: **open** (filed), **in progress**
(someone is working it), **done** (with a one-line note of what
changed), or **wontfix** (with a reason). Reports also have a reply
thread: the assistant can add follow-ups ("still broken after the
fix", what it tried), and the administrator's desk replies back -
you can ask "what did the desk say about that idea?" and the
assistant reads the thread. The assistant sees those statuses and
replies when it reads reports back, so in a later conversation you
can ask "did anything come of that idea I had?" and it can check
the queue.

Every desk read leaves a receipt: once the desk has read a report,
its thread messages show a small **Read** line - the time of the
desk's last read. A message you filed after the desk's last read
shows no line until the desk reads the thread again. A missing line
means exactly that - not read yet; it never means your message was
lost.

The full loop can run without leaving Nak: when the desk fixes a
bug it tells you on the thread, and if you reply "have it merged,
please" that reply IS the sign-off - the desk merges and posts the
landed change back to the thread. Report a bug, hear it's fixed,
say merge it, see it landed.

You can also govern reports straight from chat: "close that
report, it's moot" or "reopen it, it's back" - Nak makes the
change and says so, with your reason recorded in the report's
audit trail. Only the working state ("in progress") stays with
the desk side.

Ask "is anyone listening?" and Nak checks the desk's heartbeat -
when the desk has gone quiet (its watcher died, the laptop
closed), it tells you plainly instead of leaving reports to sit.
When the desk IS working a report, the report shows it (claimed,
with an expiry - a dead desk's claim expires on its own).

## Notifications

If you have [reply
notifications](./chat.md#reply-notifications) enabled in Settings
(and this device has permission), Nak nudges you when a report
moves without you: when its status changes (the desk picks it up,
marks it done), and when the desk replies on its thread. Replies
you witnessed yourself - Nak answering in your own conversation,
or a note you typed in the Feedback screen - don't notify; neither
does the moment a report is filed. Every feedback update also
lands in the log drawer, tagged `feedback`, whether or not the
popup fired.

## The Feedback screen

The drawer's Feedback tab is the administrator's window on the
queue. At the top of the screen a small status pill shows whether
the desk is watching the queue right now. A green dot with
"Desk on watch · seen 2 min ago" means the desk is actively
checking in. A yellow dot with "Desk quiet" means it checked in
recently but has gone still - the desk watches the queue while
your machine is awake, so a nap or a closed laptop shows up here
as quiet, not as a problem. A gray dot with "No desk watching"
means there is no live desk on the queue: nothing is broken, but
new reports will wait until the desk wakes up. The pill refreshes
about every half minute.

The same status also lives outside the tab: on a desktop-sized
window a matching dot sits at the bottom of the small icon column
at the chat's bottom-right (and in the mobile diagnostics menu),
so you can see at a glance that the desk is on watch without
opening this tab. Tapping it brings you here.

The list reads like an issues list: each row shows a status
dot, the report's title, and (under it) the status, the kind, and
the day it was filed - all times shown in your device's time
zone. The screen is live: when the desk replies or
moves a report's status, the open report and its list row update
on their own, and a report with activity you haven't opened yet
carries a small accent dot on its row until you open it.

Opening a report shows the full body, the
reply thread, and the status history; on a phone, a "Back to
reports" button at the top of the report returns to the list.
The report's filed stamp there keeps full precision (down to
the second); the list rows stay compact.
Each thread message carries its own labeled meta lines - who sent
it and when, and a **Read** line with the desk's receipt when the
desk has read past it - and the stamp appears live - no reopen
needed when the desk reads while you have the report open.

Report bodies and replies render as markdown (headings, lists,
code blocks), and the page scrolls - the whole thread is reachable
on a small screen. Within the report page the parts read at a
glance: the labels and section headers (kind, filed, Seen by desk,
from, sent, read, Thread, Status history) sit small, grey, and
capitalized, while the report's words and every reply render at
full contrast - the content stands apart from the surrounding
chrome.

## Attaching a screenshot

The "File a report" form accepts one screenshot: pick an image,
see the preview, remove it if you picked wrong, and it uploads
when you file the report. The screenshot shows on the report's
page (tap it for the full-size image). Use it to show what broke -
a screenshot of an error beats a description of one.

Nak can attach a screenshot itself when it files the report: say
"file a report about X and attach that screenshot" and it will use
an image from your conversation - one it generated or one you
posted. The image is copied to the report, so it survives even if
the conversation (or the original file) is deleted later. Reports
take images only, and only from the conversation Nak is in.

Screenshots live in the project's private storage with the rest of
your files: only the administrator's account can read them, and
ones that never end up attached to a filed report are cleaned up
automatically.
