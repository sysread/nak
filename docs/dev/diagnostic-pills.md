# Diagnostic pills

## Role

The diagnostic pills are the small glance cues that open each
background feature's diagnostics window (the features that run
subconsciously, outside the visible conversation): **recall**,
**intuition**, **bias**, **samskara mood**, **rules**, and
**intents** - plus, for the administrator account, the **desk
liveness** dot (the feedback intake desk's heartbeat, which is an
operational status rather than a per-turn diagnostic).
They appear in a fixed top-to-bottom order on two surfaces:

- **Desktop** - a vertical column floating at the bottom-right
  of the messages pane, above the scroll-to-bottom arrow.
- **Mobile** (`<= 720px`) - a drop-up menu (called a "wharf" in
  the code - the slide-up panel attached to a trigger button)
  hanging off
  a three-dot trigger in the composer bar, because the desktop
  column would collide with the response text on a narrow
  viewport.

This feature owns only the *pills* (presence, order, glyph,
labels, click-to-open-modal). The modals themselves and the
data behind each pill belong to the respective features
(Recall, Intuition, Bias profile, Samskara, Intents).

## Why one registry + one component

Historically each pill was its own Svelte component with its
own absolute-`bottom` CSS, the mobile wharf was a hand-
duplicated set of buttons, and a media-query hide-list in
`styles.css` had to name every desktop pill or it "leaked"
onto mobile. Three places had to agree, kept in sync by hand:
reordering or adding a pill meant editing the desktop column,
the mobile wharf, and the hide-list - and an edit to one
surface silently desynced the other.

Now a single ordered registry is the source of truth and a
single component renders both surfaces from it, so the two
**cannot drift apart by construction**.

## Files

- `src/lib/ui/diagnostic-pills.ts` - the registry. The ordered
  `DIAGNOSTIC_PILLS` descriptor array (the one place order
  lives), the `DiagnosticPillContext` shape, and
  `visibleDiagnosticPills(ctx)` which filters to the present
  pills and annotates each with its desktop `bottom`. Pure and
  rune-free, per the frontend-organization rule that decision
  logic lives in `src/lib/ui` (see
  [frontend-organization.md](./frontend-organization.md));
  unit-tested in `tests/diagnostic-pills.test.ts`.
- `src/components/DiagnosticPills.svelte` - renders both
  surfaces. Takes `variant: 'desktop' | 'mobile'`, loops the
  registry, and carries the scoped CSS for the column AND the
  mobile wharf (responsive show/hide included). A pure reader.
- `src/components/SamskaraMoodSync.svelte` - headless single
  owner of the samskara mood data (see Gotchas).
- `src/lib/samskara/mood.svelte.ts` - the shared mood store.
  `current` (valence/confidence/tier) feeds the mood dot shown
  inside the samskara diagnostics modal; `visual`
  (glyph/label + transition id) feeds the pill.
- `src/lib/desk-liveness.svelte.ts` - the shared desk-liveness
  store (the same pill-and-modal rune pattern). Holds the watch's
  active flag, the last heartbeat stamp, and the read clock;
  `verdict` applies `deskLiveness()` (from `src/lib/ui/feedback.ts`)
  over them. Written only by the watch component below.
- `src/components/FeedbackDeskWatch.svelte` - headless single
  poller of the desk heartbeat (`app_config.
  feedback_desk_last_seen`), mounted once in Chat.svelte's
  signed-in branch. Every 30 seconds it records whatever the read
  returned - including null on a failed read, which degrades both
  renders to the gray "No desk watching" state rather than a stale
  stamp.

## Entry points

`Chat.svelte` mounts the component **twice** - once per surface:

- `<DiagnosticPills variant="desktop" .../>` inside
  `.messages-wrap` (so the absolutely-positioned column anchors
  to the same box as the scroll-to-bottom arrow and stays
  aligned regardless of composer height).
- `<DiagnosticPills variant="mobile" ... open onToggle onClose/>`
  inside `.composer-bar` (the wharf trigger has to live next to
  the model-picker wharf trigger).

Two mounts, not one instance, because the surfaces need
different DOM parents - a single Svelte instance renders into
one place in the tree. Each mount carries a comment pointing at
the other. `SamskaraMoodSync` is mounted once next to the
desktop pills. `FeedbackDeskWatch` is mounted ONCE in
Chat.svelte's signed-in branch, OUTSIDE the chats/artifacts gate
that scopes the pill surfaces - so its poll survives drawer tab
switches while the pills themselves only render on the
chats/artifacts tabs (see Gotchas).

## Layout model

The desktop column is bottom-anchored above the scroll arrow.
`visibleDiagnosticPills` assigns each present pill a `bottom`
of `3.6rem + i*2.5rem`, counting `i` from the **bottom** of the
visible set (lowest pill at `3.6rem`, `2.1rem` pill height +
`0.4rem` gap = `2.5rem` step). Because the offset is computed
from the *present* pills rather than a fixed per-pill value, an
absent pill (samskara on
the brand-new-chat screen - no mood yet)
simply collapses its slot - no gap opens, and there is no
`--diag-base`-style toggle to keep in sync.

Mobile order is plain DOM order from the same registry loop.

## Contracts

- **Order is `DIAGNOSTIC_PILLS` order.** Changing the array
  reorders both surfaces. A test pins it.
- **Presence**: recall / bias / intents are always present
  (recall merely renders *disabled* when its payload is missing -
  the slot is held). Intuition is present only when the
  `intuitionEnabled` settings toggle is on (off = the whole feature
  is off; a dropped slot beats a permanently faded pill promising
  data that never arrives). Samskara is
  present only on an active thread (`moodVisual !== null`). The
  intents pill is present regardless of the `intentsEnabled`
  toggle - it stopped being gated when its
  modal grew the follow-ups section (every account has
  follow-ups); the toggle now only switches the pill's copy and
  which sections the modal render. The desk pill is present only
  while the liveness watch runs (a signed-in admin; `deskVerdict
  !== null`) and then shows in ALL three states - green is the
  reassurance, so it is never gated away; gray is honest absence.
- **Each pill opens `navigate(target)`** with its registry
  `target`: a modal patch for the six diagnostics pills, the
  `{ drawer: 'feedback' }` patch for the desk pill (its
  diagnostics live in the Feedback drawer tab).

## Interactions

- **Recall** ([context-recall.md](./context-recall.md)) - consumes
  the cached `context_recall_payload`; the pill is
  disabled
  until that payload carries a non-empty note (the recall text).
- **Intuition** ([intuition.md](./intuition.md)) - consumes the
  cached `intuition_payload`; the pill is disabled while no
  payload is saved, and absent entirely when the
  `intuitionEnabled` settings toggle is off (the pill's
  `present` predicate reads the toggle via the context).
- **Bias profile** ([bias-profile.md](./bias-profile.md)) -
  always-enabled pill; the modal itself renders its own
  empty-state content ("cold-start chrome") when no profile
  exists yet.
- **Samskara** ([samskara.md](./samskara.md)) - the mood pill
  reads `moodState.visual`, written only by `SamskaraMoodSync`
  from two inputs: the `SAMSKARA_MINT_EVENT` realtime event
  (forwarded each time the samskara pipeline mints - creates -
  a mood record) and the `samskaraGetLatestFireMood` fetch
  that seeds the mood when a thread opens.
- **Rules** ([rules.md](./rules.md)) - the per-turn payload pill:
  present on an active thread, present-but-disabled until the
  turn's `rules_fired` event arrives or the turn ends without one
  (no cache - every exchange start clears the prior turn's payload
  via `rulesFiredState.clearTurn`, so "no event" means nothing
  fired THIS turn, never last turn's set, and never faked by a
  drifted payload, which the decode coercer drops). The
  `rulesEnabled: false` state reads
  "turned off in Settings" in the tooltip. The single data owner
  is the `rulesFiredState` rune; this is a pure reader like the
  mood above. The pill's modal is per-turn only - the full
  diagnostics PAGE (corpus + pipeline health) is the Rules drawer
  tab's default surface.
- **Intents / follow-ups** ([in-progress/intents.md](./in-progress/intents.md),
  [followups.md](./followups.md)) - always-present pill, glyph a
  seedling (the working-intentions entry);
  the shared modal shows follow-ups for everyone and adds the
  working-intentions section when `app.intentsEnabled`.
- **Feedback** ([feedback.md](./feedback.md)) - the desk pill reads
  the shared `deskLivenessWatch` store (single writer: the headless
  `FeedbackDeskWatch` poller, 30s cadence, admin-gated) and applies
  the SAME `deskLiveness()` verdict the Feedback panel's top pill
  renders - one verdict source, three renders. Tapping opens the
  Feedback drawer tab.
- **Chat** ([chat.md](./chat.md)) - owns the two mount sites,
  the payload `$derived`s passed in, and the mobile
  `composerDiagWharfOpen` state + `closeMenus` coordination.

## Gotchas

- **Both mounts are in the DOM at once** (CSS hides the wrong
  one per viewport). So any per-thread side effect must have a
  single owner or it runs twice. That is why the samskara
  pipeline (the mint listener, the thread-open seed fetch, the
  `route.cid` reset effect) lives in the headless
  `SamskaraMoodSync.svelte`, mounted once, writing to
  `moodState`; the pills are pure readers. Do not move that
  logic back into `DiagnosticPills`.
- **`SamskaraMoodSync` writes two store fields together.**
  `set` (the modal dot's valence/confidence/tier triple) writes
  on every mint (every mood record the samskara pipeline
  creates); `setVisual` (the pill) honors the dedup in
  `nextMoodFromMint`, so a mint that does not change the mood
  does not replay the pill's fly-in transition. `clear()` clears both on thread switch.
- **`src/lib/ui/samskara-toasts.ts` is a misnomer.** It no
  longer drives toasts (the auto-dismissing stack was removed
  long ago); it is the mood-shape transition primitives
  (`nextMoodFromMint` / `nextMoodFromSeed` / `defaultMood` /
  `MoodVisual`). Left named as-is to avoid churn; don't go
  looking for toast UI behind it.
- **The mobile wharf shares the `composer-wharf-slide`
   keyframe** with the model picker's wharf menu (the slide-up
  panel under the model button), which is why that
  one keyframe stays global in `styles.css` while the rest of
  the wharf styling is scoped inside `DiagnosticPills.svelte`.
- **The desk pill's poller is NOT here.** `FeedbackDeskWatch` is
  mounted once in Chat.svelte's signed-in branch (outside the
  chats/artifacts gate); putting the poll in this component would
  run it twice (both mounts) and die on tab switches. The pill
  surfaces themselves render only on the chats/artifacts tabs -
  on other drawer tabs neither surface exists and the watch keeps
  polling in the background, so the Feedback tab's arrival always
  shows a fresh verdict.
- **The desk pill's dot is attribute-only.** The desktop column is
  an `aria-live` region, but the dot carries no text and only its
  `data-state`/`title` attributes change - nothing for the live
  region to announce each tick, matching the Feedback pill's
  no-`role="status"` ruling.
