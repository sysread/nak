# Working intentions

Intentions are the one feature where Nak **changes how it helps you**
over time, rather than only keeping notes about you. Where the
instinct system
([Samskara](./samskara.md)), the [bias profile](./bias-profile.md),
[memory](./memory.md), and the [wiki](./wiki.md) all *describe* who
you are, an intention is a standing **goal
Nak forms about how to help you grow** - "help you test a belief
before committing to it," "lean on your knack for reframing when you
sound stuck." Nak forms these quietly from the patterns it already
observes, and lets those intentions gently shape how it responds
(details
below).

This is **off by default.** It only runs when you turn it on under
**Settings -> AI -> Working intentions**.

## What it does when enabled

Once a day, Nak reviews its intentions (the review runs on your
Supabase project; no tab needs to be open, and an open one doesn't
get in the way):

- **forms** a new intention when it sees a real, repeated pattern and
  a plausible way to help with it,
- **pauses** one whose topic has stopped coming up,
- **lets go of** one that isn't working - if the chance to help keeps
  coming up but nothing changes, Nak decides the approach is wrong and
  drops it,
- **revives** one worth another try, when it sees the pattern return.

Letting go is deliberate. Nak is meant to change its mind, not collect
intentions forever.

When intentions are active, a short **"working intentions"** note
joins the behind-the-scenes instructions Nak gives itself for each
reply. It
shapes *how*
Nak engages - never *what* you can ask for.

## Seeing them

The **seedling** (the leaf icon) sits at the bottom of the
bottom-right icon column in the chat view, just below the mood emoji
and
above the scroll-to-latest arrow; on a narrow screen it's the last
tile in the menu of the small bottom-right icons. It opens a
read-only view that also
lists Nak's [follow-ups](./followups.md); with intentions on, a
**Working intentions** section appears there, showing what Nak is
working toward, grouped into **Active** (shaping
replies now), **Paused** (set aside while the topic has stopped
coming up), and
**Let go** (abandoned, kept for the record).

Each intention shows its goal in **bold** and the situation it
applies to ("when you sound stuck") in *italic*, so you can tell
the what and
the when apart at a glance. Each one also shows what it's trying to
change, an assessment of
whether it's working ("too new to tell", "landing", "not landing", or
"open-ended" when there's no measurable target), and why Nak formed
it. You can see everything; you can't hand-edit an intention - Nak
manages the set itself, like its
[instincts](./samskara.md).

The **Let go** group is the record of dropped intentions, and it gets
long, so only the five most
recent are shown; a **"Show N more"** link under them tells you how many
are hidden and reveals the rest in place. Active and paused intentions
are never collapsed - those are still shaping replies.

If Nak lets a goal go and later takes it back up, the new active card
is marked **"reconsidered"**; without the mark, the goal would show
in both places at once. A revival reads as deliberate, not as a
duplicate
entry.

With the feature off, the seedling and the
view still exist (they still show your follow-ups), but no intentions
section appears and none are formed.

## The guardrails

- **Your explicit instructions always win.** If you've told Nak to do
  (or not do) something, an intention can never override that. An
  intention that would conflict with your stated wishes is dropped.
- **Never announced, never clinical.** Intentions gently influence
  Nak - they aren't an agenda it announces, and they aren't
  diagnoses. They're set aside entirely during jokes, banter, and
  role-play.
- **Honest by design.** Nak only counts an intention as "working"
  when the thing it targets actually improves after the intention is
  active - and it checks that improvement against how similar
  exchanges went before, so a change it didn't cause doesn't count.

## Turning it off

Flip the toggle off and everything described above goes idle
immediately - no
forming, no influence on replies. Your existing intentions are kept,
not deleted, so turning it back on resumes where you left off.
