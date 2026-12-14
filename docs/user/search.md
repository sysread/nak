# Search

Every drawer tab in Nak - Chats, Recipes, Memories, Wiki - has a
search box at the top. They all work the same way: type a query,
wait briefly while Nak converts your phrase into a description of
its meaning (called an embedding), and the matches come
back ordered by how well the meaning matches - not alphabetically or
by date.

## How matching works

Each search runs in two passes and merges the results:

1. **Meaning match.** Your query is converted to an embedding and
   compared to a precomputed meaning-description for every item in
   that tab.
   The closer the meaning, the higher the rank. This is how
   "fluffy potato side" finds *Mashed Potatoes*.
2. **Word match.** A simple case-insensitive text search
   over the obvious text fields (conversation titles, recipe
   titles, article and memory text). These appear after the meaning matches, so a freshly
   added item that hasn't been embedded yet is still findable - just not yet rankable by meaning.

If an item matches both ways it appears once, and the list is
limited per tab.

## Loading feedback

When you type, Nak waits briefly (so it isn't converting every
keystroke), then shows a small scanner animation in place of the
list while it checks your phrase against the index.
The actual results appear once they arrive, replacing the scanner.
Searches typically complete in under a second.

If your network is offline, or the meaning check times out (the
search service can need a few seconds to wake up when it hasn't
been used recently), Nak
falls back to the word-only pass quietly - your search will
still return matches, just ranked by recency rather than meaning.

## Ordering

| Tab | Empty query | Active query |
| --- | --- | --- |
| **Chats** | Recent / Older / Archived buckets | Exact title hits first, then by meaning match |
| **Recipes** | Most-recent or by rating (your choice) | By meaning match to your query |
| **Memories** | Most-recent first | By meaning match to your query |
| **Wiki** | Alphabetical by title | By meaning match to your query |

The Wiki list switches from alphabetical to relevance order only
while there's text in the search box. Clearing the box returns it
to the alphabetical browse view.

The Recipe list hides its sort picker while you're searching - the
meaning-match ranking is the sort during a search.

## Searching on a phone

On a phone, tapping a search box hides the section buttons (Chats,
Recipes, and the rest) so the box moves to the top of the drawer,
clear of the keyboard. The buttons come back a moment after you
leave the search box - tap a result, tap elsewhere in the drawer,
or close the keyboard with "done".

On Android, closing the keyboard with the back gesture leaves the
search box focused, so the buttons stay hidden until you tap
somewhere else in the drawer.

## Why a search might miss something

- The item was just added and the scheduled indexing pass hasn't
  reached it yet. A plain word match still catches it;
  meaning matches will catch up within a few minutes.
- The phrase you typed is too short or too generic for the model
  to anchor on. Try adding a noun or a context word.
- You typed a long query and the word match found nothing (no item
  contains the words you typed); the meaning matches that came back
  weren't close. Try different words.

## Where to go next

- [Chats](./threads.md) - the conversation drawer.
- [Recipes](./cookbook.md) - the cookbook drawer.
- [Wiki](./wiki.md) - the wiki drawer.
- [Keyboard shortcuts](./shortcuts.md) - focusing the search box.

---
Back to the [index](./README.md).
