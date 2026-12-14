# What runs in the background

Most of Nak is the chat window in front of you, but a handful of
features do their work silently between messages: generating
conversation titles, summarizing old conversations, tagging
conversations and memories with topics, learning long-term facts
about what you're working on, keeping the wiki and memories tidy,
building the search index, cleaning up
stored files, and searching the web when a question needs it. This
page
explains what each one does, what (if anything) you see when it runs,
and what knobs exist to control it.

None of this sends your data anywhere except to Venice, the AI
service, when Nak sends your messages to it. Everything
else - storage, the search index, and the background jobs
themselves - stays inside your own Supabase project: the one whose URL
and key you entered during [getting started](./getting-started.md).

## Auto-titling

Right after your first turn (one message from you plus the reply)
completes, a background job on your
Supabase project looks for conversations (threads) still on the
`New conversation` placeholder. It asks the fast model (the cheaper
AI
Nak reserves for background work) for a 3-6 word title based on
your first message, and swaps the title in. If the request fails (a
network
blip, an error response from Venice) an hourly catch-up pass retries.
The work
happens server-side, so a closed tab or a refresh while the title is
being generated never leaves the thread permanently blank.

What you see: the sidebar entry for the thread flips from
`New conversation` to a real title within a few seconds of your
first send. You can always click the title bar to rename manually;
the auto-title only sets the first value, and a manual rename
takes over for good.

Cost: one short, cheap AI request per new conversation.

No toggle. A setting would be more hassle than the tiny cost it
would save.

## Thread summaries

After a conversation picks up new replies, a background job on your
Supabase project asks the fast model to write (or refresh) a 2-3
sentence summary of it.
The summary is stored on the thread in Supabase but never
shown in the app. It exists so [search](./search.md) and the recall
job (described under "Memory reflection and recall" below) can find
old threads by meaning, not just by matching words.
Both are described below.

What you see: nothing directly. Indirectly, searches across old
conversations start returning better results once a thread has been
summarized. A conversation you just finished may take a moment to
become fully searchable.

Cost: one fast-tier request per thread, once. Long threads are
summarized from the first 40 and the last 80 messages only - the
middle doesn't make it into the summary - so
cost stays roughly constant. A summary can miss things that happened
in that middle stretch; the full text stays searchable (see
[Embeddings](#embeddings) below).

No toggle.

## Topic tagging

A separate background job on your Supabase project reads each thread
and
picks 1-4 short topic tags for it (`baking`, `sourdough`,
`programming`, etc.). The
tags drive the **Topics** filter dropdown in the conversation
drawer - see [Threads](./threads.md) for how to use it.

The job reads your existing topic vocabulary every time it runs and
reuses tag names that fit, so the dropdown stays a small stable
list instead of sprawling into near-duplicates. New conversations
seed new topics; the same conversation gets re-tagged after
several more turns so the tags stay current with how the thread
evolved.

What you see: nothing while it runs. After the job tags a
thread, that thread starts matching the corresponding filters in
the Topics dropdown.

Cost: one fast-tier call per thread, with a re-tag after a thread
materially grows. Long threads get condensed the same way summaries
do.

No toggle.

A similar job tags your memories: each memory
gets 1-4 short subject-area tags ("allergies", "tooling",
"family") and the **Memories** drawer tab has the same
**Topics** dropdown as the conversation drawer. See
[Memory](./memory.md) for the user-facing side. Editing a
memory's text re-queues it for tagging on the next pass; changes
that only adjust a memory's confidence score (the reaffirm and doubt
actions on the [Memory](./memory.md) page) leave the
tags alone.

A third job tags your recipes with up to 6 tags each - enough room
to cover all four dimensions (primary ingredients,
cuisine, course, and technique), since one dimension can need more
than one tag. The **Recipes** drawer tab
has the same **Topics** dropdown. See
[Cookbook](./cookbook.md) under "Filtering by topic" for usage.
Editing a recipe's title or text re-queues it for tagging;
bookmark / rating changes do not.

## Memory reflection and recall

Two background jobs power the [Memory](./memory.md) feature.
**Reflection** writes long-term memories after a conversation has
been quiet for a bit (never while you're mid-chat). **Recall** reads
them back when a new conversation starts or the topic changes. That
page is the primary source; this section only
describes how the jobs run.

Reflection runs on the fast model tier, one pass per conversation
that has gone quiet, and writes or updates your memories.

Recall fires automatically at topic boundaries: at the start of a
fresh thread, after the conversation's title changes (the strongest
"topic shift" signal), after the [mood emoji](./samskara.md) shifts,
and
when the last recall is more than an hour old. Each time recall
runs, it searches three sources in
parallel - your stored memories, the topical summaries of your prior
conversations, and your [wiki](./wiki.md) articles - and hands the
assistant a short list of what it found. The assistant reads that
list before writing its next reply, as leads worth checking rather
than settled facts. Matching memory facts are included
verbatim;
related conversations and wiki articles come in as a short list of
titles (with a short excerpt) the assistant can open and read in
full if one looks
relevant. No extra AI pass rewrites the findings into prose, so what
the assistant recalls is exactly what those searches found. The
assistant can also search your memories, conversations, and wiki
directly when you ask it to look something
specific up; these are direct lookups on top of the automatic
topic-boundary search.

What you see: while a recall run is in progress, the reply that's
still being written shows a short checklist: a spinner
next to **Recalling**
that ticks over to a checkmark once the candidates list is
assembled.
The [intuition](./intuition.md) layer (Nak's read of the current
conversation) shows its row as **Predicting**; the
[samskara](./samskara.md) layer (its instincts about you) shows
**Reacting**. Both rows appear when they run, and
the whole
checklist fades out as the reply starts streaming.

No toggle for either. If you want recall to skip a specific turn,
tell the model directly ("don't look up prior context for this
one") and it will.

## Samskara instinct formation

The [samskara](./samskara.md) layer - the instincts Nak forms about
you, shown in the bottom-right mood pill - is formed by background
jobs on your Supabase project. Right after each turn
completes, a job summarizes the turn,
connects it to earlier turns, and occasionally creates a new
instinct. An hourly catch-up job picks up anything the first job
missed and does the slower work: removing near-duplicates and
rebuilding the short instinct summary Nak reads with every reply.
None of it
needs a tab open.

What you see: the mood emoji in the bottom-right pill updates when
a new instinct lands - typically a couple of turns after the turn
that earned it: each turn gets summarized first, and the instinct
pipeline reads that summary when it forms the next instinct. The
[Samskara page](./samskara.md)
covers the tab where you can inspect everything it has formed.

Cost: a handful of short AI requests per turn, plus the hourly pass.

No toggle.

## Embeddings

Embeddings are computed for every memory, conversation,
recipe, wiki article, and a few other saved texts. An embedding is a
way of indexing text by meaning rather than exact wording. They are
what let memory search, conversation search, and the drawer
searches find things by meaning rather than by exact keyword match.

Your conversations are indexed by **what was actually said in them**,
sliced into pieces small enough for the embedding model to read (a
small model built into Supabase, not a Venice model). That
is what lets the assistant find a conversation from the words you
used rather than the words in its title - asking about "the loaf
where I ran out of lentils" can find that conversation even though it
is filed under something like "Bread Recipe Modification Advice".
When it finds a match that way, it can open the conversation at the
part that matched instead of at the most recent messages.

Unlike the summaries above (which only see the first 40 and last 80
messages of a long conversation), the search index covers the whole
conversation; every part of it is searchable. A conversation you just
messaged in takes a few minutes to catch up, and until it does, it
can still be found by title but not yet by its newest content.

What you see: nothing. A memory you just wrote waits up to a few
minutes for the next scheduled pass. During that window, searches
still find it by exact words; once its embedding is ready, they find
it by meaning too.

Cost: none. Embeddings are computed inside your Supabase project
with its built-in model - no external API call. The
schedule handles a limited number at a time and finishes the rest on
later runs, so a large backlog catches up gradually instead of all at
once.

No toggle.

## Where all of this runs

None of the work on this page runs in your browser tab. Web search
(below) is the one feature whose work itself runs on Venice's
servers when you turn it on; everything else only sends requests to
Venice and runs here. Every
other job runs on your Supabase project on a schedule, so it keeps
working with no tab open - close the laptop and yesterday's
conversations still get titled, tagged, and indexed.

The cadence by section: titles, summaries, topic tagging, and
samskara instinct formation run right after each turn, with
hourly catch-up passes. Embeddings run every few minutes.
Reflection, the
[autonomous wiki agent](./wiki.md) (which maintains your wiki
articles), the helpers that keep the wiki and your memories tidy
(described on the [Wiki](./wiki.md) and [Memory](./memory.md)
pages), and the storage cleanup below all run on hourly schedules.
None of it needs the app open in a tab.

## Storage cleanup

Files you attach to a chat (and images Nak generates) are **kept
until you delete them**, with the 30-day inactivity expiry described
in [Attachments](./attachments.md). You manage them yourself from the
[Artifacts tab](./attachments.md#managing-your-files-the-artifacts-tab);
images are downscaled and recompressed on upload so they stay small
in storage.

The only thing that runs in the background here is a **cleanup
pass**: when you delete a whole conversation, its attachment entries
go
with it, but the stored files themselves can take a moment to clear.
A scheduled
job on your Supabase project deletes any leftovers the deletion
missed.

What you see: nothing. This is invisible housekeeping - it never
touches files that still belong to a live conversation.

Cost: none - it only deletes, no model calls.

No toggle.

## Web search

Venice supports server-side web search: when enabled, the model can
signal that an answer needs live results, Venice fetches and cites
them, and the citations appear inline in the assistant's reply.

What you see: citations in the reply, and occasionally a short delay
while Venice resolves the search. Results the model chose not to
cite don't appear.

Controlled by the **web search** toggle in
[Settings -> AI](./settings.md). Off by default. Turning it on adds
a line to the model's private instructions (the system prompt)
saying the capability is
available; it's still the model's choice whether to invoke it for
any given turn.

Cost: Venice's own search add-on pricing; see
[their documentation](https://docs.venice.ai) for current rates. No
cost when the toggle is off.

## What's NOT happening in the background

A few things people often assume are happening but aren't:

- **Your prompts go to exactly two places**: Venice (the AI
  service) and your own Supabase project (where they're stored).
- **No analytics or telemetry back to the Nak project.** Nak has no
  server of its own.
- **No cross-account memory.** Memories are per-account; a second
  user signing in sees nothing you've accumulated.
- **No automatic history trimming yet.** The model receives a
  conversation's full history; nothing is trimmed. Starting a new
  conversation begins with an empty history. The
  [context ring](./chat.md) next to the message box shows how close
  the conversation is to the model's context window (how much
  conversation the model can hold at once).

## Where to go next

- [Memory](./memory.md) - the user-facing side of reflection and
  recall.
- [Security model](./security.md) - what's stored where, and how
  your data is protected.
- [Search](./search.md) - the user-facing side of the embeddings
  pipeline.
- [Models & reasoning](./models.md) - the fast tier that all
  background work runs on.

---
Back to the [index](./README.md).
