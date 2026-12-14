# Security model

Nak is bring-your-own-infrastructure. Your Supabase project (the
online database service holding your data) stores everything. The
Venice API key saved in that project pays for your chat, image
generation, and background jobs (the automatic work described in
[What runs in the background](./background.md)).
This page covers what's stored where and what protects it.

## What's stored where

- **Browser `localStorage`** holds the **Supabase URL** and
  **publishable key** in plaintext under `nak:config:v2`. The
  publishable key is not a secret: it can't read your data by
  itself, so it's fine to keep in the app.
- **Browser `localStorage`** also holds your signed-in session
  (a sign-in token called a JWT, plus its refresh token) under
  `sb-<project>-auth-token` (managed by Nak's sign-in library).
- **Browser `sessionStorage`** holds the id of the last conversation
  you had open, so a refresh re-opens it. Cleared on sign-out.
- **Supabase tables** hold everything else: conversations, messages,
  attachments metadata, memories, recipes, wiki articles,
  profile settings.
- **Supabase Storage buckets** hold the bytes of any files you
  attach (chat attachments, library docs, recipe photos).
- **The Venice API key** lives in the project's `app_config`
  table. Nak's helper code running inside your Supabase project
  reads it there; the
  browser never sees it.

## What row-level security (RLS) does for you

Every Supabase table has row-level security (RLS) enabled: the
database only serves rows to the account that owns them (in the
dashboard you'll see the policy as `auth.uid() = user_id`). The
publishable key by
itself can read *nothing* - it always needs a signed-in
session, and every lookup is limited to your own data because your
sign-in token carries your identity. Sharing a Supabase project
with someone is
safe: they sign in with their own Supabase account, get their
own identity, and the same RLS policies isolate their data
from yours.

## Signing out

The **Sign out** button in Settings -> About signs you out of
the Supabase session and clears the saved record of which
conversation was open.
The local config (URL + publishable key) stays, so the
sign-in screen on the next visit is one step instead of two.
The app also wipes its in-memory copy of the previous account's
preferences, so the next person signing in never sees the previous
account's settings, even for the moment before theirs load.

## Where to go next

- [Export & import](./export-import.md) - moving the
  Supabase config to another browser.
- [Settings overview](./settings.md) - tour of the panes,
  including Security and API keys.

---
Back to the [index](./README.md).
