# Nak - User Guide

Nak is a chat app that runs in your browser and can install to your
home screen, taskbar, or dock. You bring your own accounts: a
Supabase project (an online database you create during setup) stores
your data, and a Venice account (an AI service) supplies the AI.
This manual covers what you can do from the chat interface, how to
set the app up, and how to keep your data yours.

Developer material lives
next door in [`../dev/`](../dev/README.md); you can ignore it unless
you want the internals.

## How this is organized

Pages are grouped by what you're trying to do. Each page is
self-contained: start at whichever topic matches your question. Most
pages link out to related pages where the topics overlap.

You can reach these pages two ways:

- From inside the app - click the **Help** button at the bottom of
  the conversation drawer (the panel that lists your chats). The
  index you're reading now is the landing page.
- On GitHub (the site hosting this project) - browse the
  `docs/user/` folder directly.

## Contents

### Getting started

- [Getting started](./getting-started.md) - sign up, connect your
  Supabase and Venice accounts, pick a default model, send your first
  message.

### Using Nak

- [The chat interface](./chat.md) - the message box, why replies
  appear a piece at a time, thinking mode, regenerating a reply, and
  copy/edit/delete.
- [Attachments](./attachments.md) - attach files to a message; how
  they're stored, who can see them, how pictures shrink when you
  attach them, and managing files from the Artifacts tab (Nak's file
  manager).
- [Image editing](./image-editing.md) - asking Nak to edit, upscale,
  or remove the background of pictures it already has: what to ask
  for, the edit-model
  picker, and what the privacy badges mean.
- [Threads](./threads.md) - your conversations (Nak calls them
  threads): the conversation drawer, pinning,
  archiving, renaming, deleting.
- [Forking a conversation](./forking.md) - branch a conversation into
  a second copy that starts with the same history: try a different
  direction without losing the one you have.
- [Daily digest](./daily-digest.md) - the day-by-day journal of your
  conversations: once a day Nak recaps what you discussed, one card
  per day, reachable from the calendar button next to "New
  conversation".
- [Memory](./memory.md) - the long-term store Nak builds up about you
  across conversations: what gets remembered, how to correct or
  forget something, and what only you can see.
- [Follow-ups](./followups.md) - the questions Nak saves for itself
  ("how did the lasagna turn out?") so it asks about unknown outcomes
  instead of assuming them. If you mention a date, Nak asks the
  saved question once the date passes.
- [Wiki](./wiki.md) - an encyclopedia about you: titled articles
  about projects, people, places, and topics, maintained by both you
  and Nak itself. Nak can search these articles on its own while
  chatting with you.
- [Skills](./skills.md) - reusable task guidance (formats, procedures,
  checklists) that Nak loads when your task matches. Nak can also
  save
  new skills straight from chat, and the Skills drawer tab manages
  the ones you have.
- [Rules](./rules.md) - one-line standing instructions for how Nak
  should treat you ("when I ask for code, lead with the diff"),
  applied automatically when a message matches. Nak captures them
  from your preferences and corrections, and the Rules drawer tab
  manages them with a full history.
- [Feedback reports](./feedback-reports.md) - how Nak reports its
  own bugs, friction, and your feature ideas to the administrator
  (owner account only; other accounts on the project never see
  the reports).
- [Library](./library.md) - upload documents (contracts, insurance
  policies, tax docs) to keep as permanent, searchable reference
  material. The assistant can search inside them to answer your
  questions, and they never expire the way chat attachments do.
- [Intuition](./intuition.md) - Nak's subconscious read of the
  current conversation: what the brain icon in the
  bottom-right corner means, and what the inline cards mean.
- [Second thoughts](./second-thoughts.md) - the self-doubt reflex that
  re-reads each reply and shows a confidence verdict below it: what
  the verdicts mean, and why a low-confidence verdict is worth a
  glance, not a worry.
- [Clear writing](./clear-writing.md) - an optional setting: every
  reply gets scored for clarity, and a clearer rewrite is posted
  below the original when the original needs one.
- [Bias profile](./bias-profile.md) - the chart icon in the
  bottom-right corner. Nak reads your past conversations for cognitive
  biases and adjusts its replies to compensate; this page covers what
  it tracks, how the scoring works, and how to see what it has
  recorded about you.
- [Cookbook](./cookbook.md) - your personal recipe collection, stored
  in Cooklang (a plain-text recipe format), with a dedicated editor
  and a tab in the conversation drawer.
- [Grocery list](./grocery-list.md) - the Groceries drawer tab: a
  phone-friendly shopping list organized by store section. New items
  are filed into your sections automatically (you manage the sections
  in the tab); anything that fits none stays in Other. Add items by
  ticking ingredient checkboxes in a recipe, typing them in, or
  asking the assistant.
- [Samskara](./samskara.md) - instincts about you, built up across
  many chats: the read-only Samskara tab (browse everything it has
  formed,
  plus a status readout for the feature), the per-conversation mood
  pill, and the per-message pulse icon showing which instincts
  influenced this reply.
- [Working intentions](./intents.md) - the opt-in feature where Nak
  forms standing goals about how to help you grow (like "test a
  belief before committing to it"), works toward them across
  conversations, and drops a goal on its own when that goal isn't
  helping. Off
  by default.
- [Search](./search.md) - finding a thread (conversation), recipe, or
  wiki article by meaning rather than exact words.
- [Keyboard shortcuts](./shortcuts.md) - the keys that save you the
  most time.

### Configuration

- [Settings overview](./settings.md) - tour of the Settings window
  and what each pane controls.
- [Models & reasoning](./models.md) - choosing a model tier (quality
  level), how much
  reasoning the model does, and turning web search on or off.
- [Appearance](./appearance.md) - color modes, accent colors, and the
  two UI styles (Soft and Terminal).
- [MCP integrations](./mcp-integrations.md) - connect external
  services (Fastmail, etc.) through MCP (the Model Context Protocol)
  so
  the assistant can read your mail, manage your calendar, and reach
  other tools.

### Data & security

- [Security model](./security.md) - what's stored where, how your
  data is protected in the database, and why the Supabase key stored
  in your browser (the "publishable key") is safe there.
- [Export & import](./export-import.md) - moving your Supabase URL
  and publishable key to another browser.

### Under the hood

- [What runs in the background](./background.md) - automatic thread
  titles, summaries, the search index that finds things by meaning,
  and the web-search toggle: what's running on your behalf between
  messages, and what you can control.

### Installing as an app

- [Install as a PWA](./install-pwa.md) - getting Nak onto your home
  screen, taskbar, or dock as an installed app (a PWA), and what
  works offline.

## When docs and reality disagree

If something in the app doesn't match what these pages say, the app
is the source of truth - the docs are stale. Report it so the
mismatch gets fixed (the README on the project's GitHub page says
where).
