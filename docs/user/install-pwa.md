# Install as a PWA

Nak is a Progressive Web App (PWA) - your browser can install it so
it opens in its own window like a regular app and works when you're
offline.

## Installing on desktop

- **Chrome or Edge:** open Nak in a tab, then click the install
  icon at the right end of the address bar (a screen with a down
  arrow), or open the browser menu: Chrome - **Cast, save and
  share > Install page as app**; Edge - **Apps > Install this site
  as an app**.
- **Safari (macOS Sonoma or later):** open Nak, then choose
  **File > Add to Dock**.

The installed app opens in its own window, without browser tabs or
the address bar, and shows up in your system's app list.

## Installing on iOS

Open Nak in Safari (iOS 16.4 or later for notifications; the app
installs on earlier versions too). Tap the **Share** button, then
**Add to Home Screen**. The installed app supports system
notifications; a browser tab does not.

## Installing on Android

Open Nak in Chrome. Tap **Add to Home screen** / **Install app**
when the banner appears, or choose it from the browser menu
(the three dots). The installed app can also receive shares from other apps and
show system notifications (both described below).

## What works offline

Once Nak is installed, the app itself opens with no connection - the
interface is cached on your device. What it can *show* you offline
depends on what you saved ahead of time.

**Saving things for offline.** Mark a wiki article or a recipe as
a **favorite**. Recipes can also be marked **upcoming** (see the
[Cookbook](./cookbook.md)). Both marks save for offline: anything
in those groups is mirrored onto your device the next time you're
online,
so you can open it later with no signal. Favoriting is what saves
it:
the article you favorite today is readable from the trailhead
tomorrow.

- The sidebar's **Favorites** section and the recipes' **Upcoming**
  section are the groups saved for offline use.
- Saving syncs in the background while you're connected. Favorite
  something, stay online a moment, and it's stored.
- When you're offline, a small banner appears at the bottom of the
  screen telling you so, and how many articles and recipes are
  available.

**What works with no connection:**

- Opening the app and navigating around.
- **Browsing your saved groups in the sidebar.** Open the Wiki or
  Recipes tab offline and the sidebar lists your saved items - the
  **Favorites** section (and the recipe **Upcoming** section) - so you
  can pick one to read without typing a web address. The sidebar
  shows only those saved sections offline; the complete alphabetical list and search
  need a connection and are hidden until you reconnect.
- Reading any favorited article and any favorited or upcoming recipe,
  including its text, ingredients, and steps.
- The in-app **Help** manual (these pages).

**What needs a connection:**

- Chatting with the assistant (it talks to Venice, your AI
  provider, over the network).
- Editing, creating, or deleting articles and recipes, and changing
  favorites - these are disabled while offline, with a tooltip saying
  so. Reconnect and they work again.
- **Recipe photos** - they aren't stored offline, so a recipe you
  open with no signal shows "Photos are only available online" in
  place of the photo row. The text and steps are all there.
- Anything you never favorited - if it wasn't saved, it can't load
  without a connection.

**Across devices.** Favoriting something saves an offline copy on
the device you favorited it on; open Nak on your phone while online
and it saves a copy there too. Un-favorite
something and it's dropped from each device's offline copy the next
time that device syncs. An offline device keeps whatever it last
saved - going offline never wipes your saved copies. Only an
un-favorite removes them. An un-favorite made while offline takes
effect when the device is back online.

## Sharing into Nak from other apps

Once Nak is installed on your home screen (or desktop), it appears
in the share sheet when you tap the share button in another app -
a browser, a reader, a notes app - alongside the usual suspects. Picking it opens Nak with the shared content prefilled in
the composer (the message box), ready for you to edit and send.

### What comes through

- **Links.** Sharing a URL drops the page title and the link itself
  into the composer. If the source app includes selected text (for
  example a highlighted excerpt from an article), that lands in the
  composer too.
- **Plain text.** Any selection you share as plain text becomes the
  text of your message.
- **Text files.** Source code, markdown, JSON, CSV - anything
  text-based (up to 256 KB) - is pasted into your message as a code
  block
  so the assistant can read it directly. Larger text
  files become attachments instead, so a
  single share can't blow past what the model can read in one
  message (its context window).
- **Other files.** Images, audio, PDFs, and other non-text files -
  plus any text file too big to paste in - land as attachments:
  the
  same chips you'd see if you'd picked the files from the composer's
  paperclip button or dragged them into the message box. Images are
  downscaled so the assistant can see them clearly; PDFs and other
  documents
  are converted to text so the assistant can read their contents.
  Remove a chip from the composer if you didn't mean to share it.

### Where the content lands

- If a conversation is already open, the shared content is appended
  to whatever you were typing (you don't lose draft text).
- If Nak wasn't running, it launches straight into the chat screen
  with the shared content waiting in the composer.
- If you're signed out when the share arrives, the content is held
  until you sign in - nothing is sent anywhere or saved to
  your Supabase project (where your data lives) until you press
  send.

### Platform notes

- **Android (Chrome, Edge, and other Chrome-family browsers).** Full support for text,
  links, and files. Works reliably once the PWA is installed.
- **iOS (Safari 16.4+).** Links and text work. File sharing is
  limited and inconsistent across iOS versions; a shared image may
  come through as a link to the file, or not at all, depending on
  the source app. If nothing appears in the composer after sharing,
  try sharing the same item as a link or as copied text.
- **Desktop browsers.** Desktop systems generally have no share sheet
  for installed apps: copy the content, then paste it into Nak
  instead.

Sharing only works while the app is installed. A plain browser tab
visiting Nak won't show up as a share destination.

## Updating the installed app

Nak updates itself in the background. When a new version is
available, a banner appears at the bottom of the screen; tap it (or
just reload the app) to switch to the new version. Your data lives
on Supabase, so updating changes nothing you've saved.

## Uninstalling

Remove it like any installed app:

- **Phone:** press and hold the home-screen icon, then choose
  **Remove** / **Delete** (wording varies by device).
- **Desktop:** open the app's menu (the three dots), choose
  **Uninstall**, or remove it from your system's app list.

Uninstalling removes the app from the device but not your data:
conversations and files stay in your Supabase project, and the
sign-in details (URL and key) stay saved in this browser (see
[Export & import](./export-import.md) to move or clear them).

## Where to go next

- [Getting started](./getting-started.md) - the one-time setup that
  follows install.

---
Back to the [index](./README.md).
