# Auth & session

One authentication gate sits in front of the chat UI:
**Supabase email/password**. Nak is bring-your-own-backend: each
user supplies their own Supabase project, and that project's
row-level security is what protects the data.

The browser keeps a plaintext
configuration blob with the Supabase URL + publishable key so
the user doesn't have to retype them on every visit. There is no
password ceremony around that blob, for two reasons. The
publishable key is safe to ship: it cannot read data without a
signed-in account, and RLS is what protects the data. And the
Venice
API key (Venice is the AI API provider) lives
server-side, so the browser never holds a real secret.

## Role in the app

From a cold start, a user passes through:

1. `loading` - `App.svelte` runs its session-restore check.
2. Then either the `setup` phase (no stored config) or straight
   to `unlocked` (a stored config: `nak:config:v2` present in
   localStorage). (`loading`, `setup`, and `unlocked` are the
   app's phase names - the top-level screen states.)
3. `Chat.svelte` mounts and gates an internal `<Auth />`
   screen on the Supabase session. If `supabase.getSession()`
   yields no session, `Auth.svelte` renders in-place. User
   signs in (or signs up), gets a JWT, and the chat UI
   takes over.

There is no master-password gate. The encrypted-blob layer the
app used to ship was retired: keeping a key derivation around
to protect data that was either publishable or held server-side
made the user type a password every session and bought no real
attack-surface reduction. The blob is now plaintext JSON, and the boundary
that matters is Supabase's row-level security.

## Files

- `src/lib/config.ts` - plaintext config store in localStorage
  (`nak:config:v2`), plus the JSON export/import format.
  `loadConfig()` / `saveConfig()` / `clearStoredConfig()` /
  `hasStoredConfig()`. Reads delete the `LEGACY_STORAGE_KEY` entry
  if a stale encrypted blob from before the rip is still
  sitting there.
- `src/lib/session.ts` - a tiny sessionStorage helper for the
  last-active-thread pointer.
  `getSessionThreadId` / `setSessionThreadId` /
  `clearSessionThreadId`. No TTL, and no second copy of the
  config here - session liveness is decided by the Supabase
  auth session's own token expiry, not by this helper.
- `src/screens/Setup.svelte` - the first-time config-entry
  screen. Collects the Supabase URL + publishable key and
  calls `activate()`.
- `src/screens/Auth.svelte` - Supabase email/password form,
  rendered inside `Chat.svelte` when Supabase has no
  session.
- `src/App.svelte` - phase routing.
- `src/lib/state.svelte.ts` - `activate()` and
  `resetForSignOut()`.

## Entry points

- **Cold boot** - `App.svelte`'s `onMount` checks
  `hasStoredConfig()`. Hit -> `activate(config)`; miss -> phase
  goes to `setup`.
- **Setup submit** - `Setup.svelte` calls
  `saveConfig(config)` then `activate(config)`.
- **Account password rotation** - Settings -> Security
  pane calls `app.supabase.changeAuthPassword(old, new)`,
  which re-verifies the current password against Supabase
  before applying the update. Does not touch local
  storage.
- **Sign out** - the footer button wires `Chat.svelte`'s
  `signOut()` handler, which calls `clearSessionThreadId()`,
  `resetForSignOut()` (clears the in-memory per-account state:
  profile defaults
  and system prompts), and `app.supabase.signOut()` (clears
  the Supabase session). The localStorage config stays so
  signing back in re-uses it without going through Setup.

## Data model

- **`localStorage['nak:config:v2']`** - plaintext JSON
  `{ supabaseUrl, supabasePublishableKey }`. Validated by
  `coerceConfig` on read; unknown fields are dropped.
- **`localStorage['nak:config:v1']`** - legacy encrypted blob
  from before the master-password removal (the retirement
  described in Role above). `config.ts`
  removes it whenever a read encounters it, so the stale entry
doesn't linger forever.
- **`localStorage['sb-<project>-auth-token']`** - Supabase's
  own auth-token storage (JWT + refresh token). Owned by
  the supabase-js client; Nak (this app) does not read or write
  it
  directly.
- **`sessionStorage`** - the last-active-thread id, written
  by `Chat.svelte` when the user opens a thread. Cleared
  on tab close (sessionStorage semantics) and on sign-out.
- **`localStorage['nak:theme:v1']`** - non-secret; documented
  here only because it's on the same origin. See
  `./settings.md`.
- **Supabase `auth.users`** - managed by Supabase.

The `AppConfig` shape is fixed: `supabaseUrl`,
`supabasePublishableKey`. `coerceConfig` drops any other
fields on read.

## Contracts

- `loadConfig(): AppConfig | null` - null on "no stored
  blob" or "blob present but malformed."
- `saveConfig(config): void` - overwrite of the blob.
  Validates the config shape before writing.
- `clearStoredConfig(): void` - destructive remove. Used
  by the "Forget this device" affordance.
- `activate(config): void` - the only transition into
  `unlocked`. Stores the config, constructs the `SupabaseService`
  and `VeniceClient` (the objects the rest of the app reaches as
  `app.supabase` and `app.venice`), flips phase, seeds the
  settings
  defaults.
- `resetForSignOut(): void` - clears in-memory profile +
  system-prompt state so the previous account's
  preferences don't leak into a subsequent
  sign-in-as-someone-else before `refreshSettings` re-seeds
  from the new account's Supabase settings.

## Interactions with other features

- **Chat** - the chat screen (documented in `chat.md`) mounts
  only after
  `activate()` has produced a live `app.supabase` + `app.venice`,
  plus a Supabase session.
- **Settings** - the Security pane rotates the account
  password via `app.supabase.changeAuthPassword`.

## Gotchas

- **The publishable key is not a secret.** RLS is the
  protection, not key
  secrecy. RLS gates everything by
  `auth.uid() = user_id`, so an attacker with the
  publishable key still has to sign in through Supabase
  auth to read anything. The "encrypted at rest in
  localStorage" ceremony the app used to ship around it
  was reassurance theater, which is why it got removed.
- **The Venice key is never on the wire to the browser.**
  It lives in `app_config` (the project-global settings table
  in the user's Supabase project) and the edge function reads
  it server-side. Even an attacker with full
  localStorage access never gets it; revoking it is a
  server-side operation (rotate the key in Supabase), not a
  per-user one.
- **The legacy `nak:config:v1` entry is reaped on read.**
  Every run of the app that calls `loadConfig` removes the
  stale encrypted blob if one is still sitting in
  localStorage from before the master-password removal. Tests
  that drive
  `loadConfig` need to expect this.
- **No idle-timeout sign-out.** The app used to lock
  itself after 7 days of inactivity; that was a
  master-password-era affordance. Supabase's own
  inactivity timeout still applies to the auth session.

## Where to go next

- `./chat.md` - what mounts after activation lands.
- `./settings.md` - the keys pane + account-password
  rotation pane.
- `./architecture.md` - the phase state machine in
  context.
