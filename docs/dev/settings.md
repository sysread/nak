# Settings

The settings modal plus everything it persists: the panes (About,
Appearance, Memory, Wiki, AI, Model profiles, Custom prompts, Usage,
Security, API keys), the `profiles.settings` JSONB blob they read from
and write to, and the theme system that lives alongside.

## Role in the app

Settings is the user-visible control surface for every
preference the app holds. Each pane targets a different persistence
destination. Panes are ordered in the nav by nearness of subject to
the user - the app itself first, then the user's own presentation
and personal data, then the assistant, then the
account/infrastructure tail furthest from day-to-day use. The modal
opens on the first tab in `GROUPS`, so the nav order and the default
landing tab move together.

- **About** - build fingerprint (commit SHA + build time) and the
  "Check for updates" / "Reload to update" action. Read-only; the
  values come from `$lib/update.svelte.ts` (import alias
  `$lib/update.svelte`) which Vite populates at
  build time via `define`. See `./build-deploy.md` for the
  version-detection pipeline.
- **Appearance** - color mode + accent + UI style (soft vs.
  terminal), plus the default log
  level for the Logs drawer. Theme controls live-apply on click
  (no Save button); they mirror to `profiles.settings` (and
  localStorage for the boot script).
- **Memory** - the memory-librarian toggle (the memory feature's
  librarian - the wiki pane's Librarian toggle below is a
  different subsystem). Enables the autonomous
  agent that consolidates memories, fills in relations between
  them, and soft-deletes
  contradictions in the memory store. Persists to
  `profiles.settings.memoryLibrarianEnabled`. There is no Memories
  browser here - memories live behind the **Memories** drawer tab
  next to Chats / Recipes / Journal, which is its own prominent
  affordance and doesn't need a redundant pointer in Settings.
- **Wiki** - two independent toggles plus a destructive reset.
  **Automatic wiki** gates the autonomous article-writing agent;
  **Librarian** gates the periodic reorganization pass
  (deduplication, fact-checking, boundary tightening). Both persist
  to `profiles.settings` (`wikiAutomaticEnabled` /
  `wikiLibrarianEnabled`). **Reset** is a confirmed-irreversible
  wipe of every wiki article plus the per-thread wiki pipeline
  state.
- **AI** - the assistant's behavior preferences: the "Emphasis
  markdown" opt-in (a bionic-style scan
  aid - when on, chat-loop folds a short formatting blurb into
  the per-turn system-prompt appendix so the model bolds terms
  and italicises phrases), the "Clear writing" opt-in (B8: a
  decision-model clarity judge per reply plus an automatic
  rewrite below any reply that scores poorly; also adds a
  positive clarity block to the chat + wiki prompts and the
  librarian's prose-conformance pass - see
  [clarity](clarity.md)), the "Intuition" opt-out
  (`profiles.settings.intuitionEnabled`, default ON - the
  feature shipped always-on. When off, the browser omits the
  intuition model ids on the send; the server's no-model-id gate
  skips the pregame pipeline + injection, and the brain pill
  leaves the diagnostics column. Per-device until the next
  settings fetch; see [intuition](intuition.md)), the **Rules**
  opt-out (`profiles.settings.rulesEnabled`, default ON -
  gates the priming fire's injection block + the fired-rules
  pill ONLY; capture and the Rules panel work when off; read
  server-side with `!== false` polarity, unlike intents'
  `=== true` - see [rules](rules.md)), reply
  notifications (an opt-in
  completion notification persisted on
  `profiles.settings.notifyOnComplete`; enabling prompts for the
  browser's Notification permission), the **read-aloud voice**
  picker (`profiles.settings.speechVoiceUri` - the OS voice the
  assistant-message speaker button uses; the picker renders only
  where the Web Speech API exists and the voice list is non-empty;
  see [speech](./speech.md)), the **About you** profile
  fields (`userName` / `userLocation`, free-form strings injected
  into the per-turn appendix's "User profile" block - opt-in; if
  both are blank the block is skipped), and the **Working intentions** opt-in
  (`profiles.settings.intentsEnabled`, default OFF - gates the whole
  intents pipeline: the batch-creation sweep ("minting" new
  intent records), efficacy evaluation, and the
  `applyIntentPriming` system-prompt block; see
  [`in-progress/intents.md`](./in-progress/intents.md)). All preferences
  persist to `profiles.settings`. Chat-model configuration lives on
  its own **Model profiles** pane and the system-prompt library on
  **Custom prompts** (both below) - each carries a tall card list
  that would push everything else here below the fold.

  The **Image generation** subsection points the image tool (op=generate) at
  a Venice image model via `ImageModelSelect` - a custom button + popover
  listbox (no fuzzy search, since image models are few) whose rows left-
  align the model name and right-align the per-image price in a pill, with
  beta/retiring tags next to the name. It's custom rather than a native
  `<select>` because an `<option>` can't hold a styled pill. Unlike
  `modelProfiles` it persists a bare model id, not a capability
  snapshot (the full capability record the Model profiles pane
  stores): the
  only consumer is the server-side tool, which reads
  `profiles.settings.imageModel` at generation time and needs nothing but
  the id. Options come from the live Venice **image** catalog
  (`image-models-catalog.svelte.ts`, the `?type=image` twin of the text
  catalog), filtered by the project-global per-image price cap
  (`app_config.max_image_usd`) via `filterImageCatalogByCap`. Picking the
  built-in default (`VENICE_DEFAULT_IMAGE_MODEL`) clears the override so
  "default" reads as absence; any other pick writes the id via
  `persistImageModel`. See
  [image](./tools.md) for the server-side resolution + the
  one-dimension-table size assumption. The pane's shared
  save/status line (`modelInfo`/`modelError` - the "Image generation
  now uses ..." confirmation and its error twin) renders directly
  under the image-model picker blocks (the **Image editing**
  subsection below describes the second picker), adjacent to both,
  with `aria-live="polite"`; those selections are fire-and-forget
  writes whose only feedback is this line.

  The **Image editing** subsection is the edit-tool twin: it points the
  `image` tool (op=edit) at a Venice edit model via the same `ImageModelSelect`
  component, fed from the `?type=inpaint` catalog slice
  (`edit-image-models-catalog.svelte.ts` + `edit-image-catalog.ts`,
  coerced to `EditCatalogModel`). Rows add a **privacy badge** - lock =
  Private (served on Venice infrastructure), mask = Anonymized (the request, prompt body included, is
  proxied to a third party for anonymization) - because this tool ships the
  user's own photos. The shared `max_image_usd` cap filters the list
  (`filterEditCatalogByCap`); picking the built-in default
  (`DEFAULT_EDIT_IMAGE_MODEL`, `firered-image-edit`) clears the override
  via `persistEditImageModel`. the upscale and remove_bg ops
  use fixed models and have no picker. The internals live in
  [image-editing](./image-editing.md).
- **Model profiles** - the user-defined named model configurations
  (`profiles.settings.modelProfiles`, a `ModelProfile[]`). Each card
  is a grip handle + name input + Default radio + delete button, a
  fuzzy-search model combobox (`ModelCombobox`, populated from the
  live Venice catalog via `models-catalog.svelte.ts`), a default-
  thinking dropdown (the `ThinkingLevel` domain, so a profile can
  default thinking Off), a default-verbosity dropdown, and a
  capability/context/price strip. The list autosaves (debounced
  500ms) on add / edit / delete / reorder / default change, pushing
  the whole array through `persistModelProfiles` - same wholesale-
  replace + drag-reorder mechanics as the Custom prompts pane (the
  pure list transforms live in `src/lib/ui/model-profiles.ts`).
  Invariants the UI enforces (and `coerceModelProfiles` re-enforces
  on every read/write): profile names are non-empty and unique (an
  invalid draft parks on an inline error instead of persisting),
  exactly one profile carries `isDefault` (the radio semantic - with
  one profile it is locked on), and the last profile is undeletable.
  Picking a model re-snapshots the profile's capability fields from
  the catalog row so chat resolution stays synchronous - the catalog
  is only needed while the pane is open, fetched lazily on first
  visit with the same staleness/error-guard shape as the Usage pane.
  See [Chat's data model](./chat.md) for the resolution cascade and
  the snapshot rationale.
  The combobox rows and the card strip lead with a **privacy chip**
  (`privacyChip` in `src/lib/ui/model-picker.ts`): E2EE (lock-and-key,
  `capabilities.supportsE2EE`) beats Private (lock,
  `model_spec.privacy: 'private'` - E2EE models are always private, so
  one chip shows the strongest claim), then Anonymized (mask,
  `'anonymized'` - proxied to an upstream provider). Privacy is
  catalog-only - it is NOT snapshotted onto the profile, so an
  off-catalog pick shows no privacy chip rather than a stale one.
  The catalog feeding the combobox is first run through
  `filterCatalogByCaps(catalog, app.priceCaps)` (`src/lib/models/price-caps.ts`),
  which drops models whose live Venice price exceeds the project-global
  ceilings on the `app_config` row (`max_input_usd_per_m` /
  `max_output_usd_per_m`, USD per 1M tokens, `0` = no limit). The caps are
  hydrated into `app.priceCaps` by Chat's `refreshSettings` (a separate
  `getPriceCaps()` read, since the caps live on `app_config`, not
  `profiles.settings`), and a `priceCapHiddenNote` line reports how many
  models the cap hid. This is the UX half of the cap; the venice edge
  function enforces the same ceilings server-side (see
  `supabase/functions/_shared/price-cap.ts`), so the filter is a
  can't-pick-it convenience, not the boundary. The caps are written only by
  `mise run setup` - there is no in-app editor.
  The **verbosity dropdown never disables**. Strict backends that
  reject the knob are recovered server-side, per request, rather
  than persisting a fallback value; [Chat](./chat.md) (Verbosity)
  has the mechanism.
- **Custom prompts** - the named system-prompt library
  (`profiles.settings.systemPrompts`, a `SystemPrompt[]`). Each card is a
  name + "Default" checkbox + delete + body textarea; the list autosaves
  (debounced 500ms) on add / edit / delete / reorder, pushing the whole
  array through `persistSystemPrompts` -> `updateSystemPrompts` (wholesale
  replace, not per-prompt). Cards reorder by **drag** - a grip handle
  carries `draggable=true` - only the grip is draggable, so a drag
  that starts inside the name input or body
  textarea stays a text selection - and the cards are the drop
targets. Two
  reorder paths share the same `dragOverId` target state and the same
  `reorderPrompts` array move: pointer uses native HTML5 DnD
  (`onPromptDragStart/Over/Drop/End`); touch uses a long-press path
  (`onPromptTouchStart/Move/End`) because DnD never fires on touch - a
  1s press on the grip lifts the card (the `.touch-dragging` style + a
  `navigator.vibrate` tick), then finger-slide tracks the card under the
  pointer via `elementFromPoint` (cards carry `data-prompt-id` for the
  lookup) and lift-off drops. If the finger moves farther than a small
  threshold before the press completes, the touch counts as a
  scroll and the press is cancelled. There is no keyboard
  reorder path yet. The pure list transforms (add / update / delete /
  reorder / the resync equality check) live in `src/lib/ui/prompts.ts`.
  The order in the array is significant: it is both the order shown in the
  chat composer's prompt toggles AND the order the enabled prompts are
  injected as system messages on each turn (see `chat.md`), so a reorder
  is a deliberate behavioral change, not just cosmetic.
- **Usage** - two figures over two different scopes, which is the
  whole design of this pane. The headline is trailing-seven-day
  spend for the single API key Nak's model calls use (the
  project-global Venice key); the chart below it is a
  date-ranged per-model breakdown of the WHOLE Venice account.

  The split is forced by Venice, not chosen. Billing is reported
  per account: `/billing/usage-analytics` covers every API key on
  the account plus Venice web-app usage, and no billing endpoint
  takes an API-key filter. The per-request ledger
  (`/billing/usage-history`, successor to the deprecated
  `/billing/usage`) carries no key id on its rows, so per-key
  attribution cannot be reconstructed from it either. **The chart
  therefore cannot be scoped to one key - do not try.**

  Per-key spend comes from a different endpoint entirely:
  `GET /api_keys`, whose rows carry `usage.trailingSevenDays`
  (`{usd, vcu, diem}`, as decimal STRINGS) plus a
  `currentPeriodUsage` that Venice omits for keys with no
  consumption limits set. Its constraints are why it can only be a
  headline and not a replacement for the chart: a **fixed** trailing
  7-day window (no date range) and **no per-model breakdown**.
  Requires an ADMIN-typed key; an INFERENCE key gets 401 and the
  headline degrades to an error while the chart keeps working.

  Identifying our own row is the subtle part. Venice has no whoami
  endpoint - `/api_keys/rate_limits` returns tier and balances but
  not the calling key's id - so `selectKeyUsage` matches on
  `last6Chars` against the tail of the key we hold. It fails closed
  to null on no match AND on multiple matches: six characters is a
  small key space, and picking either of two colliding rows would
  silently attribute another key's spend to nak, which is the exact
  bug this figure exists to fix.

  The `key-usage` edge route is the one Venice proxy that does NOT
  relay the upstream body verbatim. `/api_keys` lists every key on
  the shared account (ids, descriptions, suffixes, limits), and the
  account is shared by every project member; the route selects our
  row server-side and returns only its spend.

  Read-only: the chart calls Venice's beta
  `/billing/usage-analytics` endpoint, which returns the per-model
  spend + token roll-up pre-aggregated in one cached response;
  the pane fans that into per-(model, currency) rows client-side
  (`aggregateUsage` in `src/lib/ui/usage.ts`). One request replaces
  the multi-page walk over
  the per-request `/billing/usage` ledger this pane used to do.
  The default rolling-7-day window is cached in
  `usage-store.svelte.ts` and fetched lazily the first time the
  user lands on this pane in the session; a pane open within
  `USAGE_STALE_MS` of the last fetch reuses the cache, a later
  open re-fetches.
  Custom date ranges bypass the cache and fetch on-demand. Nothing
  persists to disk - the cache is in-memory only and gets wiped on
  sign-out (`resetForSignOut`). The analytics endpoint reports
  spend in USD and DIEM only (the per-request ledger's legacy `VCU`
  and `BUNDLED_CREDITS` denominations have no field in the analytics
  shape), so the pane reports those two currencies and nothing else.
  The totals strip pairs each currency's total spend pill with an
  avg-per-day pill that divides the total by the inclusive day count
  of the picked range. Each chart row carries two independent color
  channels off `relativeHue` (`src/lib/ui/usage.ts`): the bar hue
  from the row's token count, the spend-pill border hue from its
  dollar amount - so volume and cost read separately.
- **Security** - rotates the Supabase account (login) password. It
  re-verifies the current password by re-signing in, then calls
  Supabase `updateUser` to set the new one. There is no master
  password any more - the local config is plaintext - so this is
  the only password the pane touches.
- **API keys** - the Supabase URL + publishable key the browser
  uses to reach the project. Saving rewrites the plaintext
  `nak:config:v2` localStorage entry and re-activates the in-memory
  services with the new values. The Venice key is not here - it
  lives server-side in `app_config`, read by the edge function. An
  **Export** subsection downloads those two values as a plaintext
  JSON file for re-import on another browser - read-only, no
  persistence change.

Theme is tightly coupled to Settings (the Appearance pane drives
every update) so it's covered here rather than in its own file.

## Files

- `src/screens/Settings.svelte` - the modal; the pane nav +
  backdrop dismiss + Escape handling. `GROUPS` defines the tab
  order; the leading comment documents the ordering principle.
- `src/lib/update.svelte.ts` - reactive build fingerprint +
  service-worker update registration. Backs the About pane and the
  top-right `UpdateBanner`. Reads the Vite-`define`'d globals
  `__APP_COMMIT__` / `__APP_BUILD_TIME__` (see `./build-deploy.md`).
- `src/components/UpdateBanner.svelte` - fixed top-right "new
  version available" pill, driven by `updateState.available`.
  Mounted once in `App.svelte` so it appears across every phase
  (a phase is the app's top-level state-machine stage; see
  `./architecture.md`).
- `src/lib/state.svelte.ts` - setters that Settings calls
  (`persistModelProfiles`, `setEmphasisMarkdown`,
  `setSystemPrompts`, `setTheme`).
- `src/lib/models/catalog.ts` - `CatalogModel` type + `coerceCatalog`,
  the defensive flatten of Venice's `GET /models` response. Pure,
  unit-tested offline.
- `src/lib/models-catalog.svelte.ts` - reactive cache for the live
  model catalog backing the Model-profiles pane's comboboxes. Same shape as
  `usage-store.svelte.ts` (lazy-on-open, 15-min staleness, cache
  wiped on lock/sign-out);
  exposes `catalog`, `refreshCatalog`, `resetCatalog`,
  `shouldAutoRefreshCatalog`, `isCatalogStale`, `CATALOG_STALE_MS`.
- `src/lib/models/image-catalog.ts` - `ImageCatalogModel` type +
  `coerceImageCatalog`, the defensive flatten of Venice's
  `GET /models?type=image` response (per-image pricing + beta/deprecation,
  no context/reasoning). Pure, unit-tested offline.
- `src/lib/models/edit-image-catalog.ts` - `EditCatalogModel` type +
  `coerceEditCatalog`, the defensive flatten of the `?type=inpaint`
  slice (per-edit pricing + the privacy tier). Pure, unit-tested
  offline.
- `src/lib/edit-image-models-catalog.svelte.ts` - reactive cache for the
  live edit-model catalog backing the AI pane's Image editing dropdown.
  Mirror of `image-models-catalog.svelte.ts`; exposes
  `editImageCatalog`, `refreshEditImageCatalog`, `resetEditImageCatalog`,
  `shouldAutoRefreshEditImageCatalog`, `isEditImageCatalogStale`, and
  `EDIT_IMAGE_CATALOG_STALE_MS`.
- `src/lib/ui/image-model-picker.ts` - pure UI primitives for the Image
  generation picker: `buildImageModelOptions` (structured
  `ImageModelOption` rows - name, price-pill label, badges),
  `imageModelOption`, `formatImagePrice`, `imageModelLabel` (display
  name w/ bare-id fallback), and `imageModelOverrideFor` (the
  default-id-to-absence persistence rule). Unit-tested in
  `tests/image-model-picker.test.ts`.
- `src/lib/ui/edit-image-picker.ts` - the edit-picker twin:
  `buildEditModelOptions`, `editModelOption` (privacy badge glyphs from
  the text pickers' `privacyChip`: lock = private, mask = anonymized),
  `formatEditPrice`, `editImageModelLabel`, and
  `editImageModelOverrideFor`. Unit-tested in
  `tests/edit-image-picker.test.ts`.
- `src/components/ImageModelSelect.svelte` - the custom button + popover
  listbox the Image generation subsection renders (name-left / price-pill-
  right rows). See `./components.md`.
- `src/lib/ui/prompts.ts` - pure list transforms for the Custom prompts
  pane: `createPrompt`, `addPrompt`, `updatePrompt`, `deletePrompt`,
  `reorderPrompts` (the drag-reorder array move), and `promptsMatch` (the
  by-value equality that backs the resync-from-Supabase guard). Unit-tested
  in `tests/prompts.test.ts`.
- `src/lib/ui/usage.ts` - pure display primitives for the Usage pane:
  `aggregateUsage` (the per-(model, currency) bucket fan-out) and
  `aggregateTotalsByCurrency`, the token/spend formatters
  (`formatTokens`, `formatAmount`, `formatAmountPerDay`), the pill
  helpers (`isCreditCurrency`, `spendPillTitle`, `perDayTitle`,
  `currencyTitle`), the chart scaling (`usageBarPercent`,
  `relativeHue` - the median-anchored log-scale blue->green->red
  mapping, driven twice per row: bar hue from token count, spend-pill
  border hue from dollar amount), and the date-picker helpers
  (`todayYmd`, `ymdDaysAgo`, `daysInPickedRange`), plus the per-key
  headline's `keyUsageSpendParts` (non-zero denominations, USD first,
  falling back to a single zero-USD row so a quiet key renders `$0.00`
  rather than blank) and `keyUsageTitle`. Unit-tested in
  `tests/usage-hue.test.ts` and `tests/key-usage.test.ts`.
- `src/lib/ui/settings.ts` - screen-scoped primitives for the modal
  itself: the Security pane's `authPasswordError` validation + copy,
  the auto-apply toggles' confirmation copy (`toggleNotice`,
  `notifyOnCompleteNotice`), the notification-permission
  reconciliation (`notifyPermissionNudgeVisible`,
  `notifyPermissionRequestNotice`), the About-you field notices
  (`userFieldNotice`), the config-export filename
  (`exportConfigFilename`), and the About pane's `formatBuildTime` +
  `aboutActionLabel`. Unit-tested in `tests/settings.test.ts`.
- `src/lib/ui/model-picker.ts` - catalog-generic picker primitives:
  `buildModelOptions`, `capabilityChips`, `formatContextWindow`,
  `formatPricing`, plus the combobox's `fuzzyMatch` /
  `filterModelOptions`.
- `src/lib/ui/model-profiles.ts` - pure list transforms + view-model
  for the Model-profiles pane: `createProfile` / `addProfile` /
  `updateProfile` / `deleteProfile` (last-profile guard + default
  promotion) / `setDefaultProfile` / `reorderProfiles`,
  `profileWithCatalogModel` (the capability re-snapshot on a model
  pick), `profileNamesError` (the non-empty + unique validation the
  autosave gates on), `profilesMatch` (the resync equality guard), and
  `profileRowView`. Unit-tested in `tests/model-profiles.test.ts`.
- `src/components/ModelCombobox.svelte` - the fuzzy-search model picker
  (subgrid-aligned rows; combobox/listbox a11y). See `./components.md`.
- `src/lib/models/index.ts` - `ModelProfile`, `coerceModelProfiles`
  (drops malformed entries, dedupes ids, normalizes the exactly-one-
  default invariant), `seedModelProfiles` (the starter "Default"
  profile), and the send-path resolution helpers
  (`resolveModelProfile`, `defaultModelProfile`,
  `thinkingWireForProfile`, `profileModelSpec`).
- `src/lib/models/price-caps.ts` - the browser half of the project-global
  model price caps: `coercePriceCaps` (reads the `app_config` cap columns,
  `0`/null/negative -> no cap), `isModelOverCap`, and `filterCatalogByCaps`
  (drops over-cap models from the picker). Mirrors the edge enforcement in
  `supabase/functions/_shared/price-cap.ts` across the Deno-island boundary;
  unit-tested in `tests/price-caps.test.ts`.
- `src/lib/supabase.ts` - `getSettings`, `updateSettings`,
  `updateSystemPrompts`. `updateSettings` validates the patch
  then writes atomically via the `merge_profile_settings` RPC
  (`supabase/schema.sql`); `getSettings` reads the
  `profiles.settings` JSONB column.
- `src/lib/usage.ts` - `coerceUsageAnalytics` + the
  `UsageModelBucket` / `UsageCurrency` types. Backs the Usage pane:
  defensively reads the `byModel` slice of the
  `/billing/usage-analytics` response into per-model buckets (scaling
  `totalUnits` from millions-of-tokens to a raw count, dropping
  malformed entries). The one round trip lives on
  `SupabaseService.fetchUsage` (`supabase.ts`), which invokes the
  `venice/usage-analytics` edge route and hands the JSON here. Also
  holds `coerceKeyUsage` + the `KeyUsage` type for the per-key
  headline, whose round trip is `SupabaseService.fetchKeyUsage` ->
  the `venice/key-usage` edge route. That coercer is a shape
  assertion rather than a fan-out (the edge function has already
  selected and narrowed the row), and **null is a routine answer**,
  meaning "could not identify which key is ours" - not a failure.
- `src/lib/usage-store.svelte.ts` - two reactive caches, deliberately
  separate. `usage` holds the chart's default rolling-7-day window;
  `keyUsage` holds the per-key headline. They are split because they
  answer to different inputs: the chart is date-ranged and refetches
  when the pickers move, while the headline's window is fixed by
  Venice, so a range change must not invalidate it. In `keyUsage`,
  a stamped `lastFetchedAt` with null `data` is what distinguishes
  "asked, key unidentifiable" from "not loaded yet" - the pane
  renders different copy for each. Nothing runs at boot; the Settings
  pane drives the first fetch. Both are wiped by
  `state.svelte.ts::resetForSignOut()` via `resetUsage` so rows tied
  to the prior Venice key don't leak into the next sign-in. Exposes
  `usage` and `keyUsage` (the `$state` runes), `refreshUsage`,
  `refreshKeyUsage`, `resetUsage`, `isUsageStale`,
  `shouldAutoRefreshUsage`, `shouldAutoRefreshKeyUsage`, plus the
  `USAGE_STALE_MS` constant.
- `src/lib/config.ts` - `saveConfig` (keys pane). The Security
  pane's password rotation lives in `supabase.ts`
  (`changeAuthPassword`), not here.
- `src/lib/theme.ts` - `ColorMode`, `Accent`, `UiStyle`,
  `applyTheme`, `cacheTheme`, `readCachedTheme`, `effectiveMode`.
- `index.html` - the inline boot script that applies cached
  theme attributes before first paint.

## Entry points

- **Gear button in `Chat.svelte`** - flips `showSettings` to
  true. `Chat.svelte` renders `<Settings onClose={() =>
  navigate({ modal: null })} />` as a mutually-exclusive phase
  branch.
- **Backdrop click / Escape** - both dismiss. Backdrop
  discriminates by `e.target === e.currentTarget` so clicks
  inside the shell don't trigger close.
- **AI pane saves** - auto-apply, no form submission: each
  control calls its own Supabase writer via
  `app.supabase.updateSettings` the moment it changes (see
  Conventions).
- **Appearance live-apply** - `onPickMode` / `onPickAccent` /
  `onPickStyle` call `setTheme(mode, accent, style)` from the state
  store, which updates DOM attributes + cache + reactive
  state synchronously, then fires
  `app.supabase.updateSettings` fire-and-forget for server
  persistence.
- **Usage pane on-open fetch** - nothing runs at boot. An
  `$effect` in `Settings.svelte` watches `group`: when the user
  lands on the Usage tab AND the cached data is null OR older
  than `USAGE_STALE_MS` (15 minutes), it calls `refreshUsage`
  from `$lib/usage-store.svelte`. The pane reads from the
  reactive `usage` store, so a re-open within the staleness
  window shows the cached numbers without a loading flash; an
  open after the window re-fetches automatically. User-picked
  custom date ranges bypass the store entirely - a second
  `usageSource = 'custom'` branch fetches into component-local
  state so a non-default fetch doesn't evict the cached default
  view. The Refresh button routes through whichever source
  matches the current date pickers. The cache is in-memory only
  and is wiped on sign-out (`resetForSignOut`) so rows billed
  against the previous Venice key don't leak into the next
  sign-in.

  A second `$effect` on the same tab drives the per-key headline
  via `refreshKeyUsage`. It is deliberately NOT gated on
  `usageSource`: the headline's window is fixed by Venice, so a
  user sitting on a custom date range still wants the figure - it
  simply doesn't answer to their pickers. The Refresh button fires
  it alongside the chart without awaiting it (independent loading
  state, and it must not hold up the chart); that is also the retry
  path after a failed auto-load, since `refreshKeyUsage` clears the
  error that `shouldAutoRefreshKeyUsage`'s guard trips on.
- **Security pane submit** - `changeAuthPassword(current, new)` in
  supabase.ts (rotates the Supabase login). Settings catches errors
  and displays them inline.

## Data model

- **`profiles.settings`** - JSONB column. No per-field schema.
  Known keys today:
  - `modelProfiles`: `ModelProfile[]` - the user's named model
    configurations, in display order. Each profile is `{id, name,
    modelId, thinking, verbosity, isDefault}` plus a capability
    snapshot (`contextWindow`, `supportsReasoning`, `supportsVision`,
    `supportsResponseFormat`, `modelLabel`) so the chat send path
    resolves a profile without the async catalog. Validated by
    `coerceModelProfiles` on read (drops malformed entries and
    duplicate ids, re-establishes the exactly-one-default flag);
    absence means "never edited" and the app substitutes
    `seedModelProfiles()` in memory without writing it back. Writing
    this key also clears the legacy pre-profile keys (`defaultModel`,
    `tierModels`, `defaultReasoningEffort`, `defaultVerbosity`) from
    the blob.
  - `imageModel`: `string` - Venice text-to-image model id for the
    `image` tool. A bare id, not a snapshot: the only consumer is
    the server-side tool, which reads it at generation time. Absent means
    fall back to `VENICE_DEFAULT_IMAGE_MODEL`. A non-empty string survives
    `coerceSettings`; empty/non-string drops to absence.
  - `colorMode`: `ColorMode`
  - `accent`: `Accent`
  - `intuitionEnabled`: `boolean` - default on (absent = on; the
    feature shipped always-on). Gates the browser-side intuition
    model ids; see [intuition](./intuition.md).
  - `rulesEnabled`: `boolean` - default on (absent = on). Gates
    the rules fire's injection block + the pill; the rules tool
    and panel work when off; see [rules](./rules.md).
  - `systemPrompts`: `SystemPrompt[]` with `{id, name, body,
    enabledByDefault}`
  - `userName`: free-form string (1..200 chars). Absent / empty =
    "not set" - chat-loop omits the User profile block, and the
    journal agent's "About the user" block is suppressed too.
  - `speechVoiceUri`: string - the SpeechSynthesisVoice.voiceURI of
    the OS voice the read-aloud button uses. Absent = browser
    default; a value the current device can't resolve also reads as
    default at speak time. Validated by `coerceSettings` (non-empty,
    capped by `SPEECH_VOICE_URI_MAX`); the voice list itself is
    per-device. See [speech](./speech.md).
  - `userLocation`: free-form string (1..200 chars). Same opt-in
    semantics as `userName`. Both fields are passed verbatim into
    the per-turn appendix; the 200-char ceiling lives in
    `USER_PROFILE_FIELD_MAX` in `supabase.ts`. The journaling
    worker also receives them through its StartMessage and a
    `setProfile()` live-update path so background entries refer to
    the user by name rather than as the generic "User".

  Removed 2026-04: `webSearchEnabled` and `webCitationsEnabled`
  moved to the `web_search` tool (see `./tools.md`). The main
  chat loop no longer sets `venice_parameters.enable_web_search`
  on any request, so a per-user toggle has nothing to gate. The
  `threads.web_citations_enabled` column dropped at the same
  time (see `supabase/schema.sql`).

  `coerceSettings` in `supabase.ts` validates on read, dropping
  unknown / mistyped fields.
- **`localStorage['nak:theme:v1']`** - `<mode>|<accent>|<style>`
  (pre-style caches carry two fields; the reader defaults the third).
  Non-secret cache used by the inline boot script in
  `index.html` to avoid flash-of-wrong-theme on first paint.
- **`localStorage['nak:config:v2']`** - plaintext JSON holding the
  Supabase URL + publishable key (neither is a secret). The Keys
  pane overwrites it on save. See `./auth-session.md`.
- **Reactive state** - `app.modelProfiles`,
  `app.colorMode`, `app.accent`, `app.systemPrompts`. Seeded
  to defaults on `activate()` (`modelProfiles` to
  `seedModelProfiles()`); overwritten from
  `profiles.settings` by Chat's `refreshSettings` right after
  the Supabase session lands.

## Contracts

- `getSettings(): Promise<UserSettings>` - reads the JSONB blob
  and coerces. Missing row returns an empty object; unknown
  keys are dropped.
- `updateSettings(patch: Partial<UserSettings>):
  Promise<UserSettings>` - scrubs unknown keys and validates each
  known field, then applies the patch atomically via the
  `merge_profile_settings` RPC (one server-side UPDATE, no
  read-then-write). A `patch[field] === undefined` (or an empty `userName` /
  `userLocation` string) deletes that field; a present-but-invalid value
  is ignored so it neither writes garbage nor clears the existing
  value. Returns the coerced post-merge blob.
- `updateActiveSessions(mutate): Promise<UserSettings>` - the ONLY
  way to write the `activeSessions` map (shopping trip, cooking
  sessions): fresh `getSettings` read, caller's mutator folds in its
  change, `updateSettings` write. The fresh read is load-bearing - the whole map is one settings key and the merge RPC is shallow
  (top-level keys only), so writing a map read earlier would clobber
  a session another surface wrote in between.
- `updateSystemPrompts(prompts: SystemPrompt[]): Promise<void>`
  - replaces the `systemPrompts` array wholesale (system-prompt
  editing is a full-form save, not per-prompt). Array order is
  significant - it is the order the Custom prompts pane and the chat
  composer's prompt toggles render in, so a drag-reorder is just another
  wholesale write of the reordered array.
- `setTheme(mode, accent, style)` - applies to DOM, caches locally,
  writes reactive state. Does NOT persist to Supabase; callers
  that want server persistence must also call
  `updateSettings`.
- `changeAuthPassword(current, new)` (supabase.ts) - re-verifies
  the current password by re-signing in, then rotates the Supabase
  login via `updateUser`. This is the only password rotation left;
  the local config has none.
- `applyTheme(mode, accent, style)` - writes three data attributes
  (`data-theme`, `data-accent`, `data-style`) to `<html>`. CSS
  reacts via attribute selectors. The terminal style's CSS lives in
  two `styles.css` sections: token overrides ("Terminal style") and
  a small set of scoped rules ("Terminal style: component deltas").
- `effectiveMode(mode)` - collapses `'system'` to `'light'` or
  `'dark'` via `matchMedia('(prefers-color-scheme: dark)')`.

## Theme lifecycle

1. **Pre-paint boot** - the inline script in `index.html` reads
   `nak:theme:v1`, parses it, and writes `data-theme` +
   `data-accent` + `data-style` to `<html>` before any CSS loads. This
   prevents flash-of-wrong-theme on refresh.
2. **Reactive seed** - `state.svelte.ts` reads the same cache
   via `readCachedTheme()` into `app.colorMode` / `app.accent`.
3. **Supabase override** - `Chat.svelte`'s `refreshSettings`
   pulls the server version after session lands and calls
   `setTheme(settings.colorMode, settings.accent)` if
   different. If the user changed theme on another device,
   this is where the update propagates in.
4. **User picks a new mode/accent** - `setTheme` updates DOM +
   cache + reactive state synchronously; Settings also fires
   `updateSettings` for server persistence.
5. **System-mode listener** - if `colorMode === 'system'`, an
   `App.svelte` `matchMedia` listener re-applies the theme
   when the OS preference flips (without changing the stored
   `colorMode` value, which stays `'system'`).

## Interactions with other features

- **Auth-session** - the API-keys pane overwrites the plaintext
  config via `saveConfig` (local only); the Security pane rotates
  the Supabase login via `changeAuthPassword` (Supabase only). See
  `./auth-session.md`.
- **Chat** - chat reads the model profiles and every AI-pane
  setting (`modelProfiles`, `systemPrompts`, the About-you fields)
  from the state store. Settings writes those values. See
  `./chat.md`.
- **Architecture** - the reactive state store
  (`state.svelte.ts`) is the bridge: Settings writes setters,
  other features read the corresponding `app.*` field. See
  `./architecture.md`.
- **Grocery list** (`./grocery-list.md`) - the shopping trip lives
  on the settings blob but is written by the Groceries panel, not
  the Settings screen: a "trip is underway" marker whose midnight
  expiry is computed client-side. It shares the `activeSessions`
  map with the Cookbook's cooking sessions (`./cookbook.md`);
  see `src/lib/ui/active-sessions.ts` for the expiry policy and
  `updateActiveSessions` in `supabase/settings.ts` for the
  read-modify-write every session-map writer must use. Rides the
  same coercer + merge-RPC contract as every other field.
- **Feedback reports** (`./feedback.md`) - the Feedback drawer's
  desk-liveness indicator reads the desk's heartbeat through the
  settings slice's `getFeedbackDeskLastSeen`
  (`app_config.feedback_desk_last_seen`, the same advisory
  app_config read pattern as the price caps and the admin
  allowlist). A settings-slice change that touches the app_config
  reads must keep the stamp column decoupled from
  `venice_api_key`'s secrecy contract.
- **Speech** (`./speech.md`) - the AI pane's "Read replies aloud"
  subsection writes `speechVoiceUri` through the standard auto-apply
  contract (`persistSpeechVoiceUri`); the assistant-message speaker
  button reads it back off `app.speechVoiceUri`. The picker gates on
  the Web Speech API and the OS voice list (async-populated via
  `voiceschanged`).
- **Build & deploy** - the About pane surfaces the commit SHA +
  build time that `vite.config.ts` inlines via `define`, and
  drives the same `applyUpdate()` that UpdateBanner calls. See
  `./build-deploy.md` for how the SW update-prompt pipeline is
  wired.

## Conventions

- **Auto-apply, no Save buttons.** AI and Appearance
  pane controls write through the moment the user touches them.
  Each handler does an optimistic in-memory flip via a
  `state.svelte.ts` setter, then `app.supabase.updateSettings({
  ... })`, then rolls the in-memory state back on throw. Radios
  and selects fire on `change`; checkboxes on `change`; free-form
  text inputs on the input's `change` event (blur or Enter, only
  when the value differs) so a half-typed value doesn't fire a
  roundtrip per keystroke. The convention exists because it's
  what the user expects from a settings surface where every
  control is one decision wide; a Save button between the click
  and the effect just adds a step the user always wants to
  complete anyway. If you're tempted to add a Save button to a
  preference, the answer is almost always auto-apply with
  rollback. The known exceptions:
  - **API keys** and **Security** panes need an explicit Save - the
    API-keys pane re-activates the in-memory services against a new
    endpoint and the Security pane rotates the Supabase login, so a
    typo auto-applied on either could lock the user out. These are
    the only two Save buttons in the modal.
  - **AI -> About you -> Timezone** autosaves on `change` like the
    other free-form text inputs, but validates the IANA zone in
    `normalizeTimezone()` on commit (blur/Enter), not on `input` - so a partially-formed zone like `America/` surfaces one error
    when committed rather than mid-typing. It is also the one text
    field seeded with a value it has not persisted (the
    browser-detected zone), so it renders an amber "no timezone set
    - using UTC" notice until a zone is committed; the suggestion in
    the box is never mistaken for a stored value.

## Gotchas

- **Settings writes are atomic, not read-then-write.**
  `updateSettings` validates the patch client-side, then hands a
  `set`/`remove` pair to the `merge_profile_settings` RPC
  (`supabase/schema.sql`), which merges into the live row in one
  UPDATE. This is deliberate: the old read-then-write shape (fetch
  blob, merge in JS, write back) dropped a field whenever two
  writes overlapped - both read the pre-write blob and the second
  clobbered the first. That bit single-tab too (two adjacent
  toggles flipped in quick succession, or a fire-and-forget theme
  write racing a toggle), surfacing as a setting that reverted
  intermittently with no repeatable pattern. The merge is a
  top-level shallow merge done by the Postgres `||` operator on
  the jsonb settings value (not a JavaScript `||`), so nested
  values (`modelProfiles`,
  `systemPrompts`) replace wholesale - correct, since the app
  treats them as atomic snapshots. Don't reintroduce a
  client-side blob read before the write.
- **`setTheme` does not persist.** It writes local state +
  DOM + cache; server persistence is the caller's job. This
  is on purpose - the Appearance pane calls both; any
  future consumer that wants only the live-apply part (e.g.
  a theme preview that reverts on cancel) can use `setTheme`
  without dragging in a server round-trip.
- **Empty `profiles.settings`.** A brand-new account has
  `settings = '{}'`. `coerceSettings` returns every field
  undefined; the state store falls back to its seed values
  (`seedModelProfiles()`, cached theme, empty prompt list). Any
  pane that assumes a particular field exists has a bug. The seed
  profile is never written back - it materializes in the blob only
  when the user first edits profiles.
- **Inline boot script in `index.html` is ES5.** Vite doesn't
  transform inline scripts. Keep the theme-cache read logic
  there simple; use `var`, avoid template literals and arrow
  functions, don't import anything.
- **Account-password rotation re-signs the current tab in.**
  `changeAuthPassword` re-signs in with the current password to
  verify it (Supabase `updateUser` doesn't ask for the old one),
  which issues a fresh session for the same user, then sets the new
  password. The tab that did the rotation stays signed in on the
  fresh session rather than being kicked to the Auth screen - the
  right behavior, but it surprises people reviewing the flow.

## Where to go next

- `./auth-session.md` - the local-config and session side of
  the Keys and Security panes.
- `./chat.md` - the consumer of every AI-pane setting.
- `./architecture.md` - where the reactive state store sits
  in the boot flow.
