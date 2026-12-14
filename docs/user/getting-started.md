# Getting started

The fastest path from "I just opened Nak" to "I'm chatting with a
model." This page walks you through the one-time setup: getting a
Supabase project ready, adding the Venice API key to it, signing in,
and sending your first message.

Pick the role that's yours:

- **I'm setting up my own Nak** (the self-hosting owner). Read the
  whole page. If you cloned the repo and run commands in a terminal,
  the setup wizard does most of it for you.
- **Someone set Nak up and invited me.** Skip the creating and
  key-adding sections: ask the owner for two values (the **Supabase
  URL** and **publishable key**) and an account, then jump to
  [First-time sign-in](#first-time-sign-in).

## What you'll need

- A **Supabase** account and a new project on it. Supabase is an
  online database service; the project is your own private database
  there. The free tier
  is fine. Nak stores your conversations, memories (long-term notes
  about you), recipes (your saved recipes in the Cookbook), and
  attachments in it.
- A **Venice.ai** account and API key. Nak sends its chat, image
  generation, and background work (automatic jobs like titles and
  summaries - see
  [What runs in the background](./background.md)) to Venice.
  (Search indexing - how Nak finds old conversations by meaning -
  runs inside Supabase and doesn't need Venice.) The key
  is saved into your Supabase project's database once; you never
  paste it into the app itself.

## Creating your Supabase project

Create a free account at [supabase.com](https://supabase.com) and
start a new project. When the project is ready, open its API
settings in the Supabase dashboard: you'll find the **Project URL**
and the **publishable key** you'll enter during sign-in below.

## Adding the Venice API key

The Venice key lives in your Supabase project's database
(the `app_config` table), not in your browser. Setup installs a
small helper program inside your Supabase project (it happens
automatically); that helper reads the key when Nak talks to
Venice. You set it once, and it works for everyone on the project -
no per-person setup.

**The wizard path (you cloned the repo):** run the interactive
setup wizard, `mise run setup` (the project README covers both the
tool and the wizard). It replaces the two sections above and this
one: it creates a new project or connects to one you already have,
sets up the database tables, and asks for the Venice key in your
terminal (paste the key from
[venice.ai/settings/api](https://venice.ai/settings/api)).

**The dashboard path (everything else):** if the key isn't set yet
(chat will fail with an error naming the Venice key), set it by
hand. In the Supabase dashboard's SQL Editor, run:

```sql
update app_config set venice_api_key = 'your Venice API key';
```

Replace `your Venice API key` with the real key - get one at
[venice.ai/settings/api](https://venice.ai/settings/api) if you
don't have one yet - and keep the
quotes. This is a safe, one-line change: it sets one setting
value and touches nothing else.

## First-time sign-in

When you open Nak for the first time, it asks for two values:

- the **Supabase URL** (the **Project URL** from the dashboard).
  Invited users: the owner sends you this.
- the **publishable key**. Same source - your dashboard's API
  settings, or the owner. The publishable key can't read your data
  on its own; access also needs a signed-in account. That's why
  it's fine to paste into the app.

Nak stores both in this browser's local storage so you don't have
to re-enter them on every refresh.

Then sign in. Two cases:

- **The owner** signs in with the account created during setup
  (the wizard offers to create it, with the email pre-confirmed).
- **An invited user** signs in with the account the owner created
  for them - or uses the sign-up form, if the project allows
  sign-ups. The owner decides that in the Supabase dashboard's
  auth settings.

The email and password are the project's own accounts - not your
supabase.com dashboard login.

## Sending your first message

Click **New conversation** at the top of the drawer (the panel that
lists your conversations), type a message
in the message box, and send it. The reply appears as the model
(the AI your Venice account provides) writes it. From here, the
rest of this manual covers what
everything does.

## Where to go next

- [The chat interface](./chat.md) - what the composer and the
  response area can do.
- [Settings overview](./settings.md) - tour of the Settings window.
- [Security model](./security.md) - what's stored locally, what's
  stored remotely, and what the publishable key actually
  protects.

---
Back to the [index](./README.md).
