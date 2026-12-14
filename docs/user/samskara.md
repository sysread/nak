# Samskara

Samskara is the layer of **instincts** Nak quietly forms about you as
you chat. A samskara is a one-line predictive hunch - "in situations
like X, this user tends to Y" - that Nak builds in the background from
your conversations and uses to calibrate its replies. The forming
happens on your own Supabase project, right after each turn plus an
hourly catch-up pass - no tab needs to stay open, and a new instinct
typically surfaces within a couple of turns of the turn that earned
it. Most of the time they stay invisible: the only in-chat cue is the
small mood emoji in the bottom-right pill. The surfaces below are where
you can deliberately look under the hood.

Everything here is **read-only**. You can see what Nak believes, but not
edit or delete it. A wrong instinct isn't permanent - it loses "health"
on its own as later conversations contradict it, and eventually stops
mattering. Instincts that never connect at all fade too: one that goes
45 days without a single genuine engagement is quietly released, and
when the collection is full, a new instinct can displace one that has fired
many times without ever actually mattering, one that proved itself
only once, long ago, and hasn't genuinely engaged in months - or one
whose health has sunk well below your collection's own baseline through
repeated failed predictions.

You can see samskara from three places, by how specific the information
is:

- **The Samskara tab** - everything global (the whole corpus, pipeline
  health, the always-on summary).
- **The mood pill** - the read for the *current conversation*.
- **The pulse icon under a message** - the instincts that fired on a
  *single turn*.

## The Samskara tab

A tab in the conversation drawer (alongside Chats, Memories, Wiki, and
so on). It opens on the **Overview** - the global, always-on read. One
button in the top row of the panel jumps back to it; the per-instinct
**Corpus** detail opens when you click an instinct in the list.

### Overview

The tab's home page, and what you land on when you open it. It's the
global read - everything here covers the whole instinct-forming
pipeline
across all your conversations, not any one instinct - which is why
it's
the landing page. Jump back here any time
with the **Overview button** in the top row of the panel. One **Refresh**
re-reads everything on the page at once.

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
- **Inconsistencies** - internal bookkeeping that should stay near zero.
- **Staleness** - how many new instincts have formed since the always-on
  summary was last rebuilt, against the point where a rebuild is due. A
  rebuild only happens while you're actively chatting, so the summary's
  raw age (shown alongside) is not itself a problem - the dot tracks the
  backlog of unincorporated instincts, not the clock.
- **Activity** - how many instincts formed and fired recently, and how
  often Nak learned from them. A low resolution rate is expected - fired instincts are judged in a batch the day after a conversation
  settles, so recent fires are always still pending, and one-question
  conversations are skipped on purpose (too little signal to judge).
- **Corpus** - headline counts: total instincts, how many are
  near-dead or have never fired, how many are due for release (never
  genuinely engaged and past their probation window) or eligible to be
  displaced by a new instinct when the corpus is full, and the
  raw-observation and pair-association totals behind them.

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
  matches - use the gentlest setting that leaves only the distinct
  instincts showing.

Click any row to see its detail - confidence, health, how often it has
fired, how often those fires genuinely engaged (the **engagement** stat),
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
shaping a reply. Below that is where it came
from. "Where it came from" lists the moments it
was formed from, and - for an instinct built from recurring patterns
across different conversations - the relations Nak noticed between them.

## Mood (per conversation)

The little emoji in the bottom-right **mood pill** reflects *the current
conversation* - where its latest read sits between warm and cool,
confident and tentative. Because it's specific to one conversation, it
opens in its own pop-up rather than on the tab: **click the mood pill**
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
