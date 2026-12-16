# Threads

Every conversation is a thread. The left-hand drawer lists them -
recent conversations first, older ones below, archived at the
bottom. This page
covers how to organize, rename, and clean up threads.

## Creating a new thread

Click **New conversation** at the top of the drawer, type a message,
and send it. A conversation also starts implicitly the first time
you send a message from the brand-new-chat screen.

## The drawer layout

The drawer is a panel listing your conversations. From top to
bottom:

- a search box and a **Topics** filter (see
  [Filtering by topic](#filtering-by-topic) below);
- the **Recent** section - conversations with activity in the last
  while;
- the **Older** section - everything else still active;
- the **Archive** section at the bottom - conversations you've
  archived, collapsed until you open it.

## Renaming a thread

New conversations start with a placeholder title ("New
conversation"). The
assistant names them for you as part of its first reply - it picks a
short topical title from whatever you actually asked about, skipping
greetings and warm-ups. If the topic of an ongoing conversation
shifts
significantly later on, the assistant may rename it again to match
what the conversation has become. You'll see a faded *Renamed to X*
line in the transcript at the point where a rename happened.

To rename a conversation yourself, click its title in the top bar,
type the
new name, and press Enter (or click outside the input). A manual
rename locks the title - once you've set it, the assistant won't
overwrite your choice, even if the topic later changes. To go back
to
automatic titles on a conversation you've renamed, there's currently
no
one-click option; you can rename it to a new title manually, but
the
assistant will still treat it as locked. If that matters to you,
it's worth requesting as a feature - see the project README for
where.

## Archiving and unarchiving

Archiving tidies a conversation away without deleting it. Open the
three-dot menu on its row and choose **Archive**: it disappears from
the Recent and Older sections and lives in the drawer's **Archive**
section at the bottom. You can still open it there, download it, or
search for it. To bring it back, open its three-dot menu and choose
**Restore** - it rejoins the normal list.

## Forking a thread

The three-dot menu's **Fork** item branches the conversation into a
second timeline that shares everything said so far. See
[Forking a conversation](./forking.md) for how forks behave.

## Deleting a thread

Open the three-dot menu on a conversation's row in the drawer and
choose **Delete**. The conversation disappears immediately from
every list and from search, on all your devices.

Under the hood the actual cleanup is deferred: a background sweep
destroys the conversation's data within the hour, and a daily sweep
reclaims any attached files' storage. You will not see any of this - a deleted conversation is gone from the moment you delete it. The
deferral exists for conversation forking: when a conversation's
early history is shared with another conversation, the shared part
survives for as long as anything still builds on it.

## Downloading a transcript

You can save any conversation as a Markdown file. Two ways to get
one:

- **The current conversation**: click the download button (arrow into
  a tray) in the top-right of the top bar, next to the logs toggle.
  On a phone, the same action lives in the three-dot overflow menu
  at the top of the screen, alongside **Daily digest**.
- **Any conversation in the drawer**: open the three-dot menu on its
  row and choose **Download transcript**. This works for archived
  conversations too.

The file is named after the conversation's title (lowercased,
hyphenated) and contains the title, the creation date, and every
user and assistant message with its timestamp. Replies that cite
web sources carry a numbered **Sources** list of links beneath the
message, matching the bracketed reference markers in the text.
Attached files are noted by name; the file contents themselves are not included (see
[Export and import](./export-import.md) for full-account export).
Behind-the-scenes machinery - system prompts, tool calls and their
results - is left out, so the transcript reads as the conversation
you actually had.

The button is greyed out while the conversation is empty, still a
draft, or while the Daily digest panel is open.

## Copying the conversation ID

Next to the download button sits a copy button (two overlapping
pages). Clicking it puts the conversation's internal ID - a UUID - on your clipboard. On a phone, the same action lives in the
three-dot overflow menu as **Copy conversation ID**.

This is handy when you need to point something outside the app at
an exact conversation - for example, an AI coding agent with
database access. Paste the ID instead of describing the thread and
hoping it finds the right one.

The Recipes and Wiki tabs have the same button in the same spot for
the open recipe or article - see
[Cookbook](./cookbook.md#copying-a-recipes-id) and
[Wiki](./wiki.md#copying-an-articles-id).

## Filtering by topic

The conversation drawer has a **Topics** button between the search
box and the thread list. Open it to see a checkbox list of every
topic Nak has assigned across your conversations - check one or
more to narrow the list to only threads tagged with any of those
topics. Selections are joined with OR, so checking `baking` and
`bread` shows everything tagged with either.

Each row shows a count in parens - `baking (7)` means seven of your
active conversations carry that topic. The count spans all your
active conversations, not just the ones currently loaded in the list,
but it excludes archived ones - so it matches what you'll see when you
pick the topic. A topic that lives only on archived conversations
drops off the list.

Each active filter shows up as a pill below the dropdown. Click the
**×** on a pill to remove that one topic from the filter without
reopening the dropdown; **clear** removes all of them at once. The
filter applies to the date-sorted list AND to search results - typing in the search box while a filter is active gives you "search
within these topics".

A special `untagged` row at the top of the dropdown filters to
threads the background agent hasn't reached yet, or threads where
the agent decided no topic fit; its count tells you how many that
is. It's useful when you want to see the backlog draining.

Topics are assigned automatically by a background agent - see
[What runs in the background](./background.md) for what it does and
how the vocabulary stays consistent.

## Responding on multiple devices

If you have Nak open on more than one device or browser tab and
start a reply on one of them, the others know about it. Open the
same conversation on your phone while your laptop is still
producing a response and the phone shows a "Responding on another
device" indicator with the composer disabled until the response
finishes. The reply itself streams in over the regular sync
channel, so you'll see the assistant's message appear on the phone
just like any other update - you just can't *send* a competing
message from the second device while the first one is still
working.

The lock is per-conversation, not global. If your laptop is
producing a reply in thread A and you switch your phone to thread
B, the phone's composer is fully active there - only the
conversation that's currently being responded to is gated. You can
even run two responses at once: start a new conversation and send
while another reply is still streaming, and both run in parallel
(they share your rate limit, so a very fast back-to-back pair can
meet it - either turn would show its own waiting indicator).

If the device producing the response crashes, loses its
connection, or you close its tab mid-reply, the other devices
detect the silence within about a minute and re-enable their
composer automatically. You can also start a fresh response on
another device once that timeout elapses - the new reply takes
over from where things were left.

## The row spinner

While a conversation is getting a response, its row in the drawer
swaps the `...` actions button for a small spinner. This works
across devices too - a reply your phone is producing shows the
spinner on your laptop's list as well. Clicking the spinner still
opens the actions menu, exactly like the `...` button. When the
response finishes, the spinner turns back into `...`. (A
conversation paused on a clarifying question is waiting for you,
not producing, so its row stays `...`.)

## Where to go next

- [Search](./search.md) - find a specific thread.
- [The chat interface](./chat.md) - what happens inside a thread.

---
Back to the [index](./README.md).
