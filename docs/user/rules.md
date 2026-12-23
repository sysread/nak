# Rules

A rule is a one-line standing instruction for how Nak should
behave with you: "when I ask for code, lead with the diff",
"give me the short version first", "don't call me sir". Each
rule names the situation it applies to, and Nak applies it
automatically whenever a message matches - no button, no
per-chat toggle.

Rules are one of Nak's knowledge surfaces, and the split is
deliberate:

- **Memory** ([Memory](./memory.md)) - facts about you and your
  world.
- **Skills** ([Skills](./skills.md)) - how a task is done:
  formats, procedures, checklists.
- **Rules** - how Nak treats you: behavior, tone, what to
  include or avoid.
- **Custom prompts** (Settings -> Prompts) - voice and persona
  shaping that ride every reply wholesale.

## Rules and instincts

Rules are not the only thing Nak learns. There is a second
layer, Samskara ([Samskara](./samskara.md)): instincts Nak
notices about you on its own, from watching your conversations.
The difference:

- **Rules** are instructions Nak follows because you said them
  or approved them. Every rule is yours to read, edit, pause,
  or delete.
- **Samskara** is what Nak noticed about you on its own. You can
  look at it, but you do not write it, and nothing in it waits
  for your approval.

Sometimes both shape the same reply in the same direction - a
rule you set and an instinct Nak formed can agree. That is
expected, not a glitch: two views of the same preference. And
because a rule is your instruction while an instinct is only a
hunch, the rule is the one that binds if they ever point
different ways.

## How Nak uses rules

Every message you send, Nak quietly matches your rules against
it and attaches the ones that fit. Matched rules read as
standing instructions for that reply. Two safeguards are built
in:

- **A rule is a default, not a cage.** If a rule conflicts
  with something you explicitly ask for in the moment, your
  live words win. "Normally short answers" does not stop
  "give me the full detail this once".
- **Nothing changes silently.** When Nak creates, updates,
  confirms, or deletes a rule, it says so in its reply.

## Nak maintains them for you

Nak does not wait for you to write rules:

- When you state a standing preference ("always give me the
  short version first"), Nak captures it as a rule.
- When you correct how Nak just behaved, Nak captures the
  general case as a rule, not just an apology for this
  exchange.
- As you uphold a rule ("good, exactly like that") or push
  back on it, Nak records the signal. Rules carry a confidence
  that moves with that evidence; the history page shows it.
- **Mining past conversations.** A background pass also reviews
  conversations after they have been quiet for a day and distills
  standing preferences Nak never captured into candidate rules.
  This runs by default; to turn it off, set `rulesCaptureEnabled`
  to `false` in your profile settings (a Settings row is coming -
  the key is honored today).

## Reviewing mined candidates

Mined candidates are triaged twice over - once by evidence, once by
you:

- **Automatic triage.** Each new candidate is judged against your
  past conversations: Nak finds the exchanges that would have
  triggered the rule and checks whether they show you actually
  expressing, enforcing, or relying on that preference. Grounded
  twice with no contradiction, the candidate activates on its own;
  clearly contradicted, it is discarded; anything thinner stays
  pending. Every automatic decision lands in the history with a
  note ("Auto-promoted...", "Auto-deleted...", "Never
  evidenced..."), and a machine's verdict is never final where you
  are: you can veto anything it promoted (below).
- **Your review.** A pending candidate shows a badge in the Rules
  sidebar, and the rule's page shows an Approve / Decline pair.
  **Approve** makes the rule live - it fires from then on, exactly
  as if you had said it in chat. **Decline** is permanent: Nak
  discards the candidate and will not suggest the same preference
  again.
- **The veto works on live rules too.** Decline appears on active
  rules as well, not just pending ones - declining a rule (whether
  it was auto-promoted or captured by hand) is a permanent human
  verdict: the rule stops firing and the same preference will not
  be suggested again. New candidates must be at least two days old
  before the automatic judge may dispose of them, so you always
  get first crack at the review.

Capturing a rule yourself in chat (stating the preference) also
approves a matching pending candidate - your live words are the
strongest signal.

## The Rules tab

The **Rules** tab (the drawer, next to Chats and Skills) is
where you browse and manage them. It opens on a diagnostics
page (below); click a rule to read or edit it.

- **Diagnostics** - the page the tab opens on: what the rules
  corpus looks like and whether the maintenance machinery is
  keeping up. It shows how many rules are active, pending
  review, or declined; the pending queue and how it drains
  (being judged, waiting out the two-day first-crack window,
  waiting on embeddings, pinned, or held for your review);
  the judging ledger (how many exchanges were judged, how
  many verdicts grounded or contradicted a rule, and the
  automatic promotions, deletions, and reaps to date); worker
  health (when the hourly maintenance sweep last ran and
  what it did, plus any stuck workers); and fire totals.
  Each row carries a green/amber/red dot when it needs
  attention; the headline at the top summarizes the worst
  of them. Refresh re-reads everything immediately; the page
  also re-reads itself every 30 seconds while it is open,
  and once more whenever you return to the tab.
- **Changelog** - the top-bar clock action: every create,
  edit, confirm, push-back, and delete, newest first, each
  with the note explaining what happened. Click an entry to
  open that rule.
- **Search** - the sidebar's search box matches what a rule
  says and where it applies. With the search empty, the list
  pages through everything, newest first.
- **Detail** - click a rule to read its statement, the
  situation it applies to, why it exists, its confidence, and
  the last time it fired. From there you can edit it (a
  one-line change note is required and lands in the history),
  confirm or push back on it yourself, or delete it (also
  with a note).
- **Pause** - a rule that sometimes misfires can be disabled
  without deleting it: disabled rules render gray, never
  fire, and can be re-enabled any time. Deleting a rule
  removes it for good.

## The fired-rules pill

When a reply was shaped by rules, a small pill appears with
the other diagnostic indicators (bottom-right on desktop; in
the three-dot menu on mobile). It shows how many rules
applied to that reply; click it to see which ones. The pill
describes the latest reply only: a reply no rule shaped
leaves it grayed out rather than carrying an older reply's
count.
