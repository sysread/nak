# Samskara

Samskara is the layer of **instincts** Nak quietly forms about you as
you chat. A samskara is a one-line predictive hunch - "in situations
like X, this user tends to Y" - that Nak builds in the background from
your conversations and uses to calibrate its replies. The forming
happens on your own Supabase project, right after each turn plus an
hourly catch-up pass - no tab needs to stay open, and a new instinct
typically shows up a turn or two after the message that prompted
it. Most of the time they stay invisible: the only in-chat cue is the
small mood emoji in the bottom-right pill. The surfaces below are where
you can deliberately look under the hood.

Everything here is **read-only**. You can see what Nak believes, but not
edit or delete it. A wrong instinct isn't permanent - it loses "health"
on its own as later conversations contradict it, and eventually stops
mattering. Instincts that never connect at all fade too. A instinct is
"released" (dropped from the collection) when it goes 45 days
without a single genuine engagement - a reply it shaped actually
landing with you. And when the collection is full, a new instinct
displaces the weakest of:

- one that fired many times but never actually mattered,
- one that proved itself only once, long ago, and hasn't engaged
  since, or
- one whose health sank well below the collection's own baseline
  through repeated failed predictions.

You can see samskara from three places, by how specific the information
is:

- **The Samskara tab** - everything global: browsing every instinct
  (the Corpus), the pipeline's health readout, and the always-on
  summary.
- **The mood pill** - the read for the *current conversation*.
- **The pulse icon under a message** - the instincts that fired on a
  *single turn*.

## Instincts and rules

Samskara is not the only layer guiding a reply. Rules
([Rules](./rules.md)) are standing instructions Nak follows
because you said them or approved them; Samskara is what Nak
noticed about you on its own. You never write an instinct and
none waits for your approval - the opposite of Rules, where
every line is yours to read, edit, pause, or delete.

The two can shape the same reply in the same direction. That is
expected, not a glitch: two views of the same preference. If
they ever point different ways, the rule binds - it is your
instruction; the instinct is only a hunch.

## The Samskara tab

A tab in the conversation drawer (alongside Chats, Memories, Wiki, and
so on). It opens on the **Overview** - the global, always-on read. One
button in the top row of the panel jumps back to it; the per-instinct
**Corpus** detail opens when you click an instinct in the list.

### Overview

It's the
global read - everything here covers the whole instinct-forming
pipeline
across all your conversations, not any one instinct - which is why
it's
the landing page. The **Overview button** in the top row of the
panel jumps back here from an instinct's detail. The **Refresh**
button re-reads everything on the page at once.

At the top is the always-on **summary**: a short paragraph capturing
Nak's current read on who you are, which rides along in every reply,
rebuilt in the background as new instincts form. It is written for
Nak, not for you, and it is meant to be accurate rather than kind:
expect it to name the things you push back on, habits that work
against you, and ways Nak has misread you before, alongside the rest.
A short note above it orients you on what samskara is.

Below the summary is a live **health** snapshot that makes background
failures visible - the instinct-forming machinery runs entirely behind
the scenes on your Supabase project, so a stall would otherwise be
invisible:

- **Backlog** - work waiting to be processed. A few items is normal; a
  large, persistent pile means the pipeline isn't keeping up.
- **Inconsistencies** - bookkeeping counts that should stay near
   zero; a persistently nonzero number is worth reporting.
- **Staleness** - how many new instincts have formed since the
  always-on
  summary was last rebuilt, against the point where a rebuild is
  due. A
  rebuild only happens while you're actively chatting, so the
  summary's raw age (shown alongside) is not itself a problem.
- **Activity** - how many instincts formed and fired (fired means
  Nak used them to shape a reply) recently, and how often Nak
  learned from them. Expect the learned-from fraction (the
  resolution rate) to be low: fired instincts are judged in a batch
  the day after a conversation
  settles, so recent fires are always still pending, and
  one-question conversations are skipped on purpose (too little
  signal to judge).
- **Corpus** - headline counts: total instincts; how many are
  near-dead or have never fired; how many are due for release
  (never used and past their trial window) or eligible to be
  displaced; and the observation totals behind them.

The dot at the top is green when healthy, amber when worth a look, and
red when something genuinely needs attention - a deep backlog, a
bookkeeping problem, or a pile of new instincts the summary hasn't
absorbed yet.

### Corpus

Browse, search, filter, and sort every instinct Nak has formed:

- **Search** finds instincts by meaning, not just wording.
- **Sort** by newest, strongest, most-fired, or recently-fired.
- **Hide similar** folds near-duplicate instincts under one
  representative; the slider controls how aggressively, and a line under
  it shows how many remain after folding. The slider can go below
  zero: 1.0 folds only near-identical instincts, 0 folds anything
  sharing a topic, and below zero folds progressively looser
  matches. Move the slider toward 1.0 to fold less; toward zero to
  fold more.

Click any row to see its detail - confidence, health, how often it
has
fired, how often those fires actually mattered (the
**engagement** stat),
and a one-line **release status**: whether the instinct is established
by real tests, weakly established but long idle (and so displaceable
when a new instinct needs the room), still waiting on its first
judgment, counting down toward being released as never-relevant, **dormant**
(its last several judged fires were all loose matches - instincts
like that are what the hourly cleanup pass collects), or - for the newest instincts - still
**warming up**. A warming-up instinct
does not influence replies yet: Nak first checks it against your own
past conversations (each one judged separately, at half weight) so the
instinct arrives with evidence instead of a guess. If your history
never engages it, it is released as never-relevant without ever
shaping a reply. Below that, "Where it came from" lists the moments it
was formed from, and - for an instinct built from recurring patterns
across different conversations - the relations Nak noticed between
them.

## Mood (per conversation)

The little emoji in the bottom-right **mood pill** reflects *the current
conversation* - where its latest read sits between warm and cool,
confident and tentative. It opens in its own pop-up (the tab shows the global view):
**click the mood pill**
to see the map and where the current conversation lands on it. It clears
when you switch conversations.

## What fired on a message (per turn)

Each of your messages carries a small **pulse icon** in its action row.
Click it to expand a panel showing exactly which instincts fired on that
turn - the ones that shaped Nak's reply to that specific message - along
with how strongly each matched. The panel also shows a row labeled
**substrate**: Nak's own after-the-fact summary of what happened on
that turn. This is the most granular view: the tab
is the whole collection, the mood pill is the conversation, and the pulse
panel is one turn.
