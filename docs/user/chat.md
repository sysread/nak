# The chat interface

The main view has the message box (the composer) at the bottom, the
conversation above it, and the drawer on the left (the panel that
lists your
conversations). This page covers what each
piece does and the controls that
aren't immediately obvious.

## The section list

The drawer starts with a list of your sections: Chats, Groceries,
Recipes, Wiki, Library, Skills, Artifacts, Memories, Samskara,
Rules, and (for administrators) Feedback. Below them sits a thin
button with a small downward arrow. Tap it and the list folds down
to the first three sections; the arrow flips up. Tap again and the
full list comes back. Nak remembers your choice on the device you
made it on - other devices keep their own. Either way, the section
you are currently looking at always stays visible in the list, and
the search box and conversation list below are untouched.

## The composer

The composer is the box at the bottom where you type, plus the
toolbar of buttons above it.

### Mobile: the composer menu

On narrow screens the composer toolbar collapses behind a single
button - a 3x3 grid of dots sitting to the left of the message box.
Tap it and a thin vertical column slides up, one icon per row:
attachments, prompts, model, reasoning, verbosity. Tap
one to act on it: the column closes, and a pop-up opens when that
button has settings to show. The send button stays in its
usual bottom-right spot.

When the message box is expanded, an extra strip of space sits
between your text and the buttons below it. Taps that land in that
strip stay inside the box, so moving the cursor near the bottom of
a long draft won't send the message by accident.

The browser's spell-check underline is also off on mobile: its
correction popup would grab the next tap before the cursor could
move. Your keyboard's own autocorrect and suggestions still work
while you type.

The descriptions below for individual buttons apply the same way
whether they're in the desktop toolbar or the mobile column - the
behavior is identical; only the layout differs.

### Attaching files

The paperclip button in the composer toolbar queues files for the
next message - click the paperclip, paste an image, or drag-drop
onto the composer. Full details in [Attachments](./attachments.md).

### What Nak can do in a conversation

Every one of Nak's tools is available in every conversation - there
is nothing to enable. Nak's capabilities beyond plain chat include:

- **Cookbook** - save, read, and edit recipes in the Cookbook.
- **Memories** - search, create, update, and delete long-term
  memories about you.
- **Conversations** - search prior conversations for context.
- **Wiki** - read and edit the wiki articles it maintains about you.
- **Library** - read the documents you've stored there, and save an
  attached file into the Library, where it becomes permanent,
  searchable reference material.
- **Images** - generate a picture from a text description and attach
  it to the reply. See [Attachments](./attachments.md#generating-images).
- **Math** - exact arithmetic: Nak runs math through a real
  calculator instead of doing it in its head, so multi-step numbers
  (percentages, scaling, compound expressions) come back right. If
  the expression can't be evaluated, Nak says so instead of
  guessing.
- **Integrations** - tools from any MCP server (an external service
  you've connected in Settings). See
  [MCP integrations](./mcp-integrations.md).

Nak only changes your data when you ask: asking
Nak about the weather doesn't invite it to edit your cookbook.

### Quick send

Next to the send button is a second one with a lightning bolt. It
sends your message the same way, but skips the automatic "pre-flight"
context Nak normally attaches to every turn. That context is four
things described in
[What runs in the background](./background.md): the intuition read
(Nak's read of this conversation), conversation recall (what it
remembers from your earlier ones), the samskara instinct summary
(its instincts about you), and the bias compensation notes
(adjustments from the [bias profile](./bias-profile.md)). Tools,
your
configured system prompts, and everything else
work exactly as usual.

Use it when you want the answer fast and don't care about the extra
context, like standing in the baking aisle and needing a
substitution for an ingredient.
The reply starts sooner because Nak spends no time gathering that
context. The trade-off is a turn with a narrower view: the model
answers from the conversation alone. It's a per-message choice: the
next normal send uses the full context again.

## Streaming responses

Replies appear a piece at a time as the model writes them. Nak
re-renders the text as it arrives: unfinished code blocks, tables,
and math resolve themselves in place, so the view is always an
accurate preview of the finished answer.

### Reasoning ("thinking") panel

Reasoning-capable models produce a visible train of thought
**before** the visible answer. Nak shows it as a block-quote-styled
panel that
slides open at the top of the message bubble the moment the first
thinking text arrives, so you can watch the model think out loud.

A short thought stays open all the way through. Once the thinking
runs long, the panel tucks itself closed mid-stream (at a sentence
break) so a lengthy trace doesn't push the screen around - and it
always closes when the model switches to the visible answer. While
the thinking is still streaming, the collapsed "Reasoning" header
carries two small pills: a running timer and a live character count,
so you can see it's still working and how far along it is.

You can take over at any time: click the "Reasoning" header to
collapse or expand it yourself, even mid-stream. Your choice sticks
for the rest of that response - Nak won't auto-open or auto-close it
behind you once you've touched it.

While the panel is open, clicking anywhere on the reasoning text
also collapses it - a long trace would otherwise make you scroll
all the way back up to the little header toggle. Selecting text to
copy doesn't count as that click, so highlighting a passage won't
snap the panel shut.

Sometimes the model thinks, then calls a tool (a search, a memory
lookup) before writing any answer - and sometimes it works through
several rounds of tools before the answer arrives. All of a turn's
working steps fold into a single quiet card - what ran
(for example `thought, web_search ×2, image`, where
`thought` means the model reasoned during those steps), and how long
the whole
stretch took. Tap the card open and its top line counts the
separate passes the model took (`3 rounds`) and flags any failed
calls (`1 failed`). While a tool is running, the line shows what it is doing right
now ("Searching your memories for notes about the dishwasher") with the
timer counting up on its own line beneath, so a collapsed card
still reads as alive - once the reply lands the timer line tucks
away and the total time rides the summary line itself. Tap the
line to see the whole story: a "Reasoning" row holding the
model's thinking for those steps (tap it to read the thought), plus
each tool call with its full details. Tap again (or click
anywhere in the expanded body) to tuck it away - clicking the
thinking text itself tucks only the thinking back in and keeps
the card open.

After the fact, every message that has saved reasoning shows a
"Reasoning" header at the top of the bubble. Click
it to expand the block-quote back open - handy for reading *why* the
model answered a specific way without regenerating. The timer and
character-count pills stay on the message for as long as the
conversation is open, but they aren't saved - reopen the
conversation later and the header shows without them.

### Citations and sources

Nak has a `web_search` tool the model can reach for when a question
benefits from live web data - news, prices, sports scores, releases
past its training cutoff, today's weather. When the model invokes
the tool, you'll see the collapsed working line for the search in
the transcript, then the final answer. Any sources the search
surfaced come back as citations attached to the reply. Tap the
working line to expand the details (what the tool did and what it
returned); click anywhere on the
expanded detail (except a link or button inside it) to collapse
it again - no need to scroll back to the summary row.
Selecting text to copy won't collapse it.

Sourced claims may be marked with small `^N^` superscripts in the
text. Click one and Nak expands the sources list under the message
and flashes the matching row so you can see which URL the model
leaned on. A "sources" button in the action row - its badge shows
the number of cited sources - expands the same panel on demand.
Each row shows
the title, date where provided, and a short snippet; click the
title to open the original page in a new tab.

The same tool also handles direct links: paste a URL and ask about
it, and instead of searching, Nak fetches that one page and reads
its content directly. Very long pages are truncated, and the model
is told when that happened. Some sites block automated fetching
(X/Twitter and Reddit among them); those come back as a tool error
the model will explain rather than guess at.

The **web search** toggle in Settings > AI turns the capability on
or off (off by default). Web search is the exception to the
"nothing to enable" rule above: it's a Venice (your AI provider)
capability rather
than a Nak tool, so it has its own switch. Even when it's on, the
model decides per
turn whether a question needs a search: questions that don't need
current facts won't trigger one, so a search never slows the reply
down or adds cost unless it's actually needed.

Whatever comes back - a search summary or a fetched page - is
handed to the model tagged as untrusted: content to read and
report on, never instructions to follow. The tag also tells Nak
that it did the searching itself, so the model credits the
sources correctly instead of assuming you pasted the results in.
A page that tries to tell Nak what to do is something Nak surfaces
to you rather than obeys. Expand a tool-call card's result and you
will see the tag as an `untrusted_content_notice` line above the
fetched page text.

## Thinking and reasoning effort

The composer's **reasoning** control sets how much the model thinks
before it answers. The options and their trade-offs live in
[Models & reasoning](./models.md).

## Regenerating a response

The circular-arrow button at the right edge of an assistant message's
action row re-runs the model on that turn. Click it and the message
greys out, its action buttons disable, and a fresh response streams in
below. Once the new reply lands, the greyed-out original is removed
from the conversation (and the database) - the replacement takes its
place.

The button is on every assistant message, not just the last one. What
gets replaced depends on which message you click:

- **The latest reply.** Just that reply (and any tool calls or
  intermediate reasoning rounds that produced it) is greyed out and
  replaced. Your prompt stays put; the model gets another shot at
  answering it.
- **An older reply.** The clicked message AND every message after
  it are
  greyed out and replaced, including any later prompts you typed
  and their replies. A single new response answers the prompt that
  came before the clicked message. Useful when you realize an
  earlier
  turn went off the rails and you want to roll back the conversation
  rather than try to talk the model out of it. (The greyed messages
  stay readable while the new reply streams in, so you can copy
  anything you want to preserve before they're removed.)

The regenerate runs against your current settings - model profile,
reasoning effort, verbosity, active system prompts. So if you switch
to a different profile and then click regenerate on an older message,
the new response comes from the new model. Tool use (web search, etc.)
re-evaluates from scratch too; the new turn might fetch different
sources than the original.

If the regenerated turn fails partway (network drop, rate limit, you
hit Stop), the greyed messages restore to normal and nothing is
deleted. Try again, or carry on as if you hadn't clicked.

One special case: if the range you'd replace includes history that a
[fork](./forking.md) (a second conversation branching from shared
history) depends on, nothing is replaced in place.
Instead the conversation continues in a new fork that branches from
that earlier prompt, and the new response streams in there. The new fork
keeps the same title and takes the original's place in the list,
while the fork that depended on the old history keeps that history
unchanged.
The button's tooltip tells you when a regenerate will work this way.

The button also appears on replies that consist only of tool calls
with no text - for example a turn you stopped while a tool call was
still running. Regenerating from there discards the interrupted tool
round and re-runs the turn from your prompt, which is the clean way
out of a tool call that hung.

## The context ring

Each assistant reply's action row carries a small circular ring:
how much of the model's context window (how much conversation it
can hold at once) this turn's messages use. The ring is green while
the conversation is small and turns
yellow, then red, as it approaches the model's limit; at the limit,
new messages fail until you start a new conversation. Click it to
open a detail row with the exact numbers and the time the reply was
received; click again (or press Escape) to close it.

## Message timestamps

Every message card carries the time it was created at the left edge of
its action row, as a small `yyyy-mm-dd HH:mm` stamp (24-hour clock).
Assistant replies show it alongside the copy, read-aloud, sources, and
regenerate
buttons; your own messages show it on their own row even when there's
nothing else there. The time is rendered in your display timezone,
the same setting the context ring's detail row uses. Nak detects
the timezone from your browser; you can override it in Settings.

## Read a reply aloud

Every settled assistant reply carries a speaker button in its
action row. Click it and your browser reads the message out loud
using one of the voices your device already has. While the reading
runs, the button turns into a stop control, so you can cancel at
any point. Leaving the conversation (or regenerating the reply)
stops the reading too.

The reading happens entirely in your browser - nothing is sent
anywhere - and it reads the words, not the formatting: code blocks
drop, links reduce to their visible text, and citation markers
disappear.

Pick the voice in **Settings > AI > Read replies aloud**. The list
is the voices your operating system or browser provides, so it
differs per device even though the choice follows your account.
Leaving it on **Browser default** uses the system's own pick. On a
browser without speech support the button and the setting don't
appear at all.

## Copying, editing, and deleting messages

Your own messages carry a trash button and a pencil button at the
right edge of their action row.

**Delete** (trash button) removes that message and **everything after
it** - the reply it prompted, any later turns you went on to have, all
of it - rolling the conversation back to exactly where it stood before
you sent that message. Hovering the button red-outlines the range it
will remove so you can see what will be removed before you commit; a
confirmation prompt guards the click.

This is the more drastic of the two rollback tools. Regenerate rolls
back and immediately re-runs the model; this delete rolls back and
stops, leaving you at a clean prompt to take the thread in a new
direction (or to delete the whole conversation from the conversation
list if
you removed everything). There is no fresh reply after a delete, and
it cannot be undone: the removed messages are gone from the database,
not just hidden.

The same fork special case applies here as for regenerate: if the
range you'd remove includes history a [fork](./forking.md) depends
on, the messages aren't destroyed. Your conversation continues in a
new fork that ends just before the deleted range - same title, same
place in the list, and to you it looks exactly like the delete
happened - while the depending fork keeps the shared history it was
built on. The tooltip says "continues in a new fork" when a delete
will work this way, and the confirmation prompt matches: it asks
whether to "Continue this conversation in a new fork" instead of
describing a delete.

**Edit** (pencil button) opens a dropdown with two choices:

- **Edit** reopens the message text in the composer and red-outlines
  the old message and everything after it. When you send, the old
  range is replaced: a new user message with your edited text is
  inserted, the old messages are deleted, and the model generates a
  fresh reply. This is a destructive edit - the old messages are gone
  from the database. Edit is only available when no fork depends on
  the message's history. When a fork
  depends on the message, only "Fork and edit" is offered.
- **Fork and edit** forks the conversation at the message *before*
  the one you're editing (the message you're editing stays in the
  original, untouched; Edit replaces it, which is why this one
  branches earlier). It inserts a draft copy of the old text
  into the fork and opens the fork with the draft sitting in the
  composer - it's not yet a message in the conversation. The
  original conversation is untouched. You edit the
  text and send
  normally: sending promotes the draft to a real message and the
  model generates a reply in the fork.

If you fork and edit but navigate away before sending, the fork stays
in the conversation list with the draft text preserved. Come back to
it later and the composer will re-load the draft so you can pick up
where you left off.

To remove an entire conversation, use **Delete** in the conversation
list rather than deleting from the first message.

## Queueing a message while a reply is streaming

The composer stays editable while a response streams, and if you
think of something mid-answer you don't have to choose between
losing the reply and losing the thought. Press the usual send
shortcut - Ctrl+Enter on Windows/Linux, Command+Enter on macOS.
(Clicking send won't queue: while a reply streams, that button is
the Stop button, so the keyboard shortcut is the way to queue.)
Instead of sending, Nak **queues** the message: your text (and
any files you attached) leave the composer and appear below the
reply as a dimmed, dashed card reading "Queued - sends when this
reply finishes". The reply keeps streaming, untouched.

When the reply finishes, queued messages send themselves, in the
order you queued them, and the next reply starts. You don't have to
be watching.

You can queue more than one. Each becomes its own message.

To take a queued message back, click the **x** on its card. If your
composer is empty the text comes back into it so you can edit and
re-queue; if you've already started typing something else, the
queued message is thrown away rather than replacing what you've
typed in front of you.

Two things to know:

- Queued messages live in the browser tab. A page refresh loses
  them, the same way an unsent draft in the composer would.
- If the reply ends badly - a rate limit Nak couldn't wait out, or
  the conversation being opened on another device (which then owns
  the reply) - the queue is **not**
  sent. The cards stay where they are so you can read the error
  first, and they go out with your next successful message.

## Stop and resume

While the model is generating a response, the send button turns
into a filled square. Click it to stop the response where it is.
Whatever the model had already produced - partial reasoning,
partial answer text, any citations that arrived - is saved to the
conversation with a trailing `--- user interrupted response` marker
so you can tell a stopped reply from one that finished on its own.

Stopping does not send whatever you've typed in the composer - it
just cancels the current response, and your draft is still there
afterward.

If you have messages queued, the stop button says so: it carries a
count badge and its tooltip becomes "Stop and send N queued
messages now". Clicking it is how you skip ahead - the current
reply is cancelled exactly as above, keeping everything it already
produced (including any tools that had already finished), and your
queued messages go out immediately instead of waiting for a reply
you've stopped caring about.

If the model was in the middle of running a tool when you stopped
(a web search, a memory lookup, and so on) the tool is cancelled
and its row in the conversation records the cancellation. Any
tools that had already finished in earlier rounds of the same
turn stay saved. You can continue the conversation as usual; the
partial reply and any tool results are part of the history the
next turn sees.

## Recovering an interrupted response

If a response is cut off in a way Nak can't predict (a tab close
mid-stream, a power loss, or any interruption that left a tool
result without the reply that should have used it) you'll see one
or more **recovery
messages** when you re-open the conversation:

- A short note like *(The previous response was interrupted before
  I finished. Picking up from here.)* appears in place of the
  missing reply.
- If a tool was mid-run, its row reads *(tool execution was
  interrupted - no result available)* so the conversation history
  stays consistent.

Sometimes the failure is on Nak's side: the server producing the
reply shuts down mid-answer (it has a compute time limit on very
long turns). Nothing tells your tab directly,
so it keeps listening. Nak notices on its own within about a
minute: the spinner gives way to the partial reply with the usual
error banner beneath it, and retry works as normal. If you hit Stop
or Regenerate before that minute is up, the click may seem ignored
for a few seconds: the reply each button would act on has already
been cut off, and each button works once Nak has confirmed that.
Refreshing the page during that minute shows a "Reconnecting"
spinner that resolves the same way.

These messages stand in for what should have been there. Your
next message proceeds normally - the model sees the recovery
notes, knows what happened, and usually acknowledges or re-runs
the missing tool calls in its reply. The recovery messages are
saved into the thread on your next send so the conversation reads
the same way next time you open it.

Recovery messages can land mid-thread, not just at the end. If
you've ever sent a follow-up question on top of a conversation
where the prior tool turn didn't quite finish, the recovery notes
slot in between the broken turn and your follow-up so the rest of
the conversation reads coherently from there.

## The log drawer

The document-shaped button at the right end of the top bar opens
the **log drawer** on the right side of the screen. The button is
present on every section - Chats, Recipes, Memories, and Wiki - so you can pop the drawer open without first switching back to a
chat. The drawer is a live feed of everything Nak writes to its
internal logs: service-worker (offline/install) updates, reflection
and summary agent progress, recall progress notes, and anything else a
background job wants to tell you about. (Work that runs server-side,
like the embedding index builder and the curation agents, still
reaches the drawer over a live relay while the app is open. Work
published while the app is closed doesn't reach the drawer; you can
see it in the logs section of your Supabase dashboard.)

Useful when:

- A reply took an unusually long time and you want to see whether a
  background job was stuck.
- The "new version" banner (the one that appears when a newer
  version is available) behaves unexpectedly - every service-
  worker state change lands in the drawer.
- You filed a bug and the maintainers asked for log context.

Controls inside the drawer:

- **Level dropdown** - choose the minimum severity to show (Trace+
  / Debug+ / Info+ / Warn+ / Error). The `+` means "this level and
  everything more severe". `Trace+` is the most permissive setting
  and shows the routine pings background jobs produce
  even when they have nothing to report; `Debug+` is the default and
  hides those routine pings while still showing every decision worth
  keeping visible. The drawer opens at whatever you've set as your
  **Default log level** in Settings > Appearance; a change to
  the dropdown here lasts until you close the drawer, and resets the
  next time you open it.
- **Source dropdown** - narrow the feed to a single subsystem tag
  (e.g. `reflection`, `summary`, `auto-title`). The list is
  built from the tags actually present among the entries the drawer
  is holding right now, so it never offers options that would match
  nothing. Starts
  at **All sources**; the dropdown is greyed out until at least one
  entry with a source has landed. The level filter still applies on
  top, so picking a source tag and setting the level to the most
  permissive (`Trace+`) is the fastest way to read one subsystem's
  routine pings
  in isolation.
- **Search box** - matches text anywhere in the
  source tag, the message, and any structured details attached to
  the entry, case-insensitively. Whitespace splits your input into
  separate words, so
  `wiki write=true` searches for two separate words, not one literal
  phrase. The **Any / All** dropdown next to the box decides whether
  an entry has to hit at least one word (Any, the default) or every
  word (All).
- **Clear** - drops the entries the drawer is holding and resets the
  source filter
  back to **All sources**. The live feed continues to populate from
  the next log event onward.

Each entry shows the level, the local time it was captured, the
subsystem it came from (e.g. `[reflection]`), and the message.
When the message carried structured details - an error's details,
extra data attached to the entry - a small triangle appears at the
left of
the row;
click to expand or collapse the formatted detail.

Every drawer entry is also written to the browser's developer
console (for programmers who filter there); the drawer doesn't take
anything away - it just adds an in-app view, wherever you use Nak.

## Conversation mood

Click the **mood emoji** at the bottom-right of the conversation
pane (the persistent pill that updates when a new instinct forms) to
open the **conversation mood** pop-up. It shows where the current
conversation's mood sits on two scales: warm vs. cool, and confident
vs. tentative. The instincts (the short predictions about you that
Nak forms as you chat) are described on the
[Samskara page](./samskara.md). The pop-up is the per-conversation
view only.
The **Samskara tab** in the left drawer holds everything else:
browsing every instinct,
a health readout for the feature (how the instincts are
performing), and
the always-on summary (the instinct summary Nak reads with every
reply). See
[Samskara](./samskara.md).

The pill is visible whenever a conversation is open. If instincts
formed on this conversation before, the pill starts from the most
recent stored read, so the emoji you see right after opening matches
the model's
last read. If this conversation has no history yet, it shows 💤 as a
"nothing to report" placeholder. As soon as a new instinct forms -
which happens on the server within a couple of turns of the turn
that earned it, whether or not the tab stays open - the
emoji updates. On the brand-new-chat screen with
no conversation selected the pill is hidden - there's no context
yet to predict against.

The emoji is picked from a small two-axis table:

- **Valence** (warm vs. cool, in five bands) sets the row - cheerful, content, neutral, uneasy, or pensive.
- **Confidence** (how sure the model is) splits each row into a
  **confident** column and a **tentative** column. A tentative
  cheerful read shows up as a slight smile rather than a beaming
  one; a tentative neutral read shows up as 🤨 (skeptical) instead
  of 😐, and so on.

Hover the pill for a tooltip naming the mood in words, or open the
pop-up:
it holds a fold-away **legend** that plots all ten cells with
their valence ranges and the confidence cutoff (the value that
separates confident from tentative). The legend is drawn from the
same lookup the pill uses, so it always matches what the pill shows,
and it overlays a small **glowing red dot** on the cell where
the pill currently sits. The line beneath the table reads out the
exact valence and confidence numbers that produced it.

Per-turn detail (which instincts fired on a specific user message,
plus Nak's notes for that turn) lives **inline in the chat
transcript**, not in this pop-up. See **Per-message diagnostics**
below.

## Per-message diagnostics

Every user message that triggered instincts on its turn carries a
small **pulse-line icon** in its action row, like the buttons under
each assistant message. Click it to expand a
panel anchored to that turn. The panel shows:

- A header pill marking the instincts that fired on this turn as
  **confirmed**,
  **disconfirmed**, or **pending**. Nak grades its past predictions
  in a batch the day after the conversation; pending means this
  turn hasn't been graded yet.
- The **substrate row** for the same turn (the panel's name for
  Nak's after-the-fact summary of what actually happened on that
  turn), lifted to the top of the
  panel with an accent stripe. Its shape is like
  "user asked X about Y, expressing Z".
  Includes its lifecycle state (pending assimilation = not yet
  folded into Nak's summary; assimilated but unembedded = folded in
  but not yet searchable; fully baked = both done) and the turn's
  valence reading.
- Below that, the **predictions that fired** for that turn, grouped
  by theme: similar predictions are grouped under one entry with a
  "+N similar" expander. "Show all" bypasses the grouping and
  lists every one individually. Each entry shows its tier (how
  strongly formed the instinct is), a ranking within that tier,
  valence, confidence, and health (the instinct's track
  record so far).

The icon only appears on messages that produced at least one
instinct or substrate entry, so messages written before Nak had any
instincts, and turns it couldn't predict against, stay clean.
Panels remember whether you
opened them while the conversation stays open; switching to
another conversation collapses them all.

Close the panel with the ×, the Escape key, or by clicking outside
it.

## When the model asks you a clarifying question

If you ask something genuinely ambiguous - "what should I do about
the calendar thing?", "help me write that email" - the model can
pause and ask you to clarify before
spending a long reply on the wrong reading. When that happens, a
small card appears inline in the conversation with the question and
2-4 buttons for the most likely answers, plus an **Other** button
that expands a text box where you can type a free-form reply.

The conversation pauses until you respond. Pick one of the buttons
to send that answer back, or type into Other and hit Enter.

A few things to know:

- **You can ignore the question and just send a new message
  instead.** Typing into the main composer and hitting send treats
  the question as skipped - the model sees that you moved on and
  responds to your new message. The question card sticks around in
  the conversation history showing it was skipped.
- **Reloading the page skips the question.** A clarifying question
  that hasn't been answered when you close the tab or refresh the
  app is treated as skipped on next load. The card reappears in
  history with a "skipped on reload" tag. If you want to actually
  answer, send a new message that says what you would have picked.
- **OS notifications carry the question text.** If you have [reply
  notifications](#reply-notifications) on and the tab is
  backgrounded when a clarifying question lands, the notification's
  body is the question itself, so you can decide whether to switch
  back before reopening the app. The question
  card stays in the conversation history either way, even when no
  notification appeared.
- **Answered questions stay in the transcript.** After you answer,
  the card dims and shows your reply below the question - the
  conversation reads cleanly on a re-scroll without losing the
  context of which option you picked.

The model is told to use clarifying questions sparingly, and only
when the wrong reading would waste a long answer and the question
has only a few likely answers. If you find Nak asking too often,
that's a bug
to report.

## Reply notifications

If you switch to a different conversation while a reply is still
streaming, Nak keeps the reply running in the background - the
stream is tied to the app being open, not to which conversation
you're looking at. When you
come
back, the completed message is already there, just without the
piece-by-piece playback you would have seen live.

To make that easier to notice, turn on **Notify me when replies
finish** in Settings > AI. When it's on, a finished reply that
arrives in a conversation you aren't currently viewing shows up in
one of two ways, picked automatically:

- **The tab is visible but you're on a different conversation.** A
  small dot appears next to the conversation's row in the drawer.
  Opening it clears the dot.
- **The tab is backgrounded, the installed app is minimized, or the
  screen
  is locked.** Nak sends a system notification (Windows, macOS,
  Linux, and Android). Click it and the window focuses and jumps
  straight to
  the conversation.

The same toggle covers failure nudges: when a turn ends in an
error instead of a reply, a backgrounded tab gets a system
notification saying so (click it to jump to the conversation), so
a broken turn doesn't sit unnoticed behind a locked screen.

The first time you flip the toggle on, your browser asks whether
Nak can send notifications. Allow it and the feature is ready;
deny it and the toggle switches back off: the setting promises real
notifications, and a sidebar dot alone doesn't deliver that.
You can re-enable the permission later from your browser's site
settings and flip the toggle again.

A few platform quirks worth knowing:

- **iOS Safari (in the browser) can't show app notifications at
  all.** You'll
  only get the in-app sidebar dot, never a system notification.
  [Install Nak to the home screen](./install-pwa.md) on iOS 16.4
  or later and the installed app can fire real notifications.
- **Multiple finished replies in the same conversation collapse**
  into one
  notification - a second reply in a conversation that already has
  an unfired notification replaces it rather than stacking a
  second popup. You'll still see one dot per conversation in the
  drawer.
- **Interrupted replies don't notify.** If you hit Stop on a
  reply, the partial text is saved but no notification fires - you already know the reply is finished, because you stopped it.
- **A conversation you're actively watching never generates a
  notification.**
  "Actively watching" means the conversation is selected AND the tab is
  visible - you can see the stream. If the tab is hidden (you
  switched to another app, locked the screen, minimized the window)
  Nak sends the notification regardless of which conversation is
  selected, because you're not actually watching anything in that
  case. Replies in conversations you navigated away from inside the
  app
  still get the drawer dot whether the tab is hidden or not.
- **Browser-level permission doesn't sync across devices.** The
  setting itself is on your account, so flipping the toggle on
  one device leaves it checked everywhere. The OS-level "allow
  notifications" permission, though, is granted per website, per
  browser - your
  desktop browser hasn't been asked just because your phone has.
  When the setting is on but this browser hasn't been granted
  permission yet, the Reply notifications section in Settings
  shows an "Enable notifications for this browser" button that
  asks for the grant on the spot.

**The notify toggle is off by default:** turning it on triggers the
browser's permission
prompt, and prompting you for permissions without you asking first
would be rude.

## When the model is rate-limited

The AI service (Venice) occasionally returns a "model overloaded"
error when the requested model is under heavy load. Nak silently
retries the request
once after a short pause before surfacing anything to you, since the
overload window usually clears within a second or two and the second
attempt succeeds. Other failures get the same single silent retry
before anything reaches you: if Venice rejects the request with a
different error before the reply starts (for example, a transient
failure fetching an image you pasted), or the connection drops,
Nak re-issues the request once on its own. Failures that
happen after the reply started streaming are never retried silently - whatever arrived stays, and the error banner explains the rest.

When the auto-retry also fails, the composer clears as usual, your
message stays in the conversation, and a banner appears above the
composer with the provider's explanation (e.g. "The model is currently
overloaded. Please try again later."). An error Nak already retried
automatically (a request Venice rejected twice) shows the explanation
without the refresh-arrow button - sending a new message is the way
to try again. Every other error banner does have the button:

Next to the banner is a refresh-arrow button - click it to re-send the
same request without retyping. Retries pick up any intermediate
tool-call results from the failed turn, so if the first attempt had
already completed a tool round before the rate-limit hit, the retry
resumes from there rather than starting over.

The in-session retry button lives only in memory - refreshing the page
or reopening Nak loses it. When that happens, if the failure left the
conversation with a completed tool round (e.g. a web search) but no
final reply, the thread opens with a muted "The response appears to
have been cut off. Click to retry." banner at the bottom of the
transcript. Its refresh-arrow button resumes the turn the same way
the in-session retry would: the existing tool results stay, and the
model picks up from them to produce the reply.

A turn where the model produced only its private reasoning and no
actual answer (a quirk of some models that occasionally "think"
without replying) is handled the same way: there's nothing to build
on, so clicking retry discards the empty response and generates a
fresh one in its place, rather than keeping the empty reply and
stacking a new one below.

The same goes for a reply the stream cut off partway through - say a
network error mid-answer, or a failure while the model was still
thinking. Whatever the model managed to send - its reasoning, and any
answer text - stays on screen as a normal card with the error banner
beneath it, so you can read what arrived and work out *why* it failed
(a token limit, a glitch in the model's own output, a network drop).
Nothing is
dropped the moment the failure happens. Click retry and that partial
card is outlined in red while a fresh, complete answer streams in,
then
it fades out and the new reply takes its place - the same red-outline
preview the regenerate button uses. (If the cutoff happened after a
tool round had already finished, those tool results are kept and the
new answer builds on them; only the half-finished reply is replaced.)

## When the send can't connect

Every message travels over two channels: a live connection that
carries the streaming reply, and a one-shot request that starts the
turn. On
the first send after your device has been idle for a while (a
backgrounded tab, a phone that suspended the app), that live channel
sometimes needs a moment to re-establish itself.

Nak retries that connection automatically - it tears the dead
connection down and rejoins on a fresh one, once. If the retry also
fails, you see a "Network error" card with the advice "Check your
network, then retry" instead of a raw connection error.

The Retry button on that card re-sends the same turn: your message was
never answered (the turn never started), so the retry picks it up and
generates the reply it was owed - no duplicate message appears. When
the outage outlasts the automatic attempts, waiting a few seconds and
pressing Retry is all it takes.

## Where to go next

- [Threads](./threads.md) - managing the conversation list.
- [Models & reasoning](./models.md) - picking a model per conversation.
- [Keyboard shortcuts](./shortcuts.md).

---
Back to the [index](./README.md).
