# Desk-liveness registry pill plan (report fae3a7a4)

Status: PLAN (commit first; fresh-context review before code).
Branch `liveness-live` off origin/main 1652b21a; commit-only, the
coordinator lands; no push.

## SYNOPSIS

Feedback report fae3a7a4 ("desk watch status doesn't auto update")
diagnosed by the desk into two candidates:

- (a) **Stale bundle** - the pill shipped yesterday (1652b21a) and
  Jeff's device may not have refreshed. VERIFIED: the code is on
  origin/main (the branch point IS 1652b21a). If the report was
  filed against a pre-pill bundle, (a) is the explanation; the desk
  reply will cover it.
- (b) **Mounted-only lifecycle** - CONFIRMED as a real gap: the
  read loop lives in `Feedback.svelte` and dies on every drawer
  tab switch. The fix gives the liveness verdict a persistent
  store + a persistent home in the diagnostic-pills registry.

Two work items:

1. **Verify the mounted interval; bump the cadence.** The interval
   itself is correct (mount re-read + `setInterval` + cancelled-flag
   cleanup, `src/screens/Feedback.svelte:132-149`) - no defect.
   `DESK_REFRESH_MS` goes 60s -> 30s (Jeff's number).
2. **The registry pill.** A desk-liveness pill in
   `DIAGNOSTIC_PILLS` (dot + the same verdict wording, tappable to
   the Feedback tab), driven by the same `deskLiveness()` verdict -
   ONE verdict source, three renders (Feedback-top pill stays).

## VERIFIED PREMISES

1. **The pill code is on origin/main.** The worktree's base commit
   is 1652b21a "Feedback: the desk-liveness pill - green, quiet, or
   gone", which IS origin/main's tip (verified via git log).
2. **The mounted interval is defect-free.** `Feedback.svelte:129-149`:
   `deskLastSeen`/`deskNow` state, `deskVerdict = $derived(deskLiveness(...))`,
   an effect that reads on mount and every `DESK_REFRESH_MS`, with a
   `cancelled` flag and `clearInterval` in the cleanup. The label
   re-derives even when the stamp has not moved (deskNow advances).
3. **The lifecycle gap is real.** The drawer tab's `{:else if}`
   chain unmounts the panel on tab switch, clearing the interval
   (`docs/dev/feedback.md:373-378` documents this as designed).
   The pill's liveness is invisible from every other tab.
4. **The registry + component shape.** `src/lib/ui/diagnostic-pills.ts`
   holds the ordered `DIAGNOSTIC_PILLS` descriptors (id, modal,
   present/enabled/emoji/title/ariaLabel over a pure
   `DiagnosticPillContext`) and `visibleDiagnosticPills(ctx)`;
   `src/components/DiagnosticPills.svelte` renders BOTH surfaces
   (desktop column, mobile wharf) from it. Adding a pill = one
   registry entry + a render branch in the component.
5. **Pill surfaces are chats/artifacts-tab-scoped.** The desktop
   column lives in `.messages-wrap`, gated on
   `drawerTab === 'chats' || drawerTab === 'artifacts'`
   (`Chat.svelte:8819-8833`); the composer bar (mobile wharf) sits
   inside the same block. So the registry pill is visible on the
   chats + artifacts tabs, the Feedback-top pill covers the
   feedback tab, and other drawer tabs render neither - a residual
   blind spot, noted below, out of scope.
6. **The single-writer precedent.** `SamskaraMoodSync.svelte` is the
   headless single owner of the mood data, mounted ONCE
   (`Chat.svelte:9532`); both DiagnosticPills mounts are pure
   readers of `moodState`. The gotcha is explicit: per-surface side
   effects must have a single owner or they run twice
   (`docs/dev/diagnostic-pills.md` Gotchas).
7. **Rune stores are unit-testable.** `tests/rules-fired.test.ts`
   imports `rules-fired.svelte` and runs in the node vitest env.
8. **Admin gating exists app-wide.** `app.isAdmin` is a reactive
   flag (`src/lib/app-state/root.svelte.ts:113`, set by
   `setIsAdmin`); the Feedback tab renders for admins only
   (`Chat.svelte:8104`). The read path
   (`getFeedbackDeskLastSeen`, `src/lib/supabase/settings.ts`) is
   built and tested (`tests/feedback-desk-liveness.test.ts`).
9. **Navigation to a drawer tab is a plain route patch.**
   `navigate({ drawer: 'feedback' })` - `route.drawer` is a first
   class routed key (`src/lib/routing.svelte.ts:64-84,246`).
10. **Sign-out teardown point.** `resetForSignOut()`
    (`src/lib/app-state/lifecycle.ts:210`) is the one
    tear-everything-down affordance; the store reset belongs there
    (and in the watch effect's ineligible branch).

## DECISIONS (resolved scope; Jeff may veto any)

- **ALWAYS-show.** The registry pill is present for every signed-in
  admin in ALL three states (green/yellow/gray) - Jeff watches the
  green as reassurance; gating it to "interesting" states would
  hide exactly the signal he wants. Cost: a permanently present
  pill for admins. Flagged for veto. Scope note: ALWAYS-show is
  desktop-only in practice - the mobile wharf renders only while
  open (the three-dot menu), so mobile reassurance means "visible
  when Jeff looks", not "continuously displayed".
- **Column position: last (bottom).** It is an operational status,
  not a per-turn conversation diagnostic; the bottom slot (nearest
  the scroll arrow) keeps the per-turn cluster together. Flagged
  for veto.
- **Dot glyph via a render branch, not an emoji.** The descriptor
  gains an optional `dot(ctx)` returning the verdict state; the
  component renders a `<span class="diag-dot" data-state=...>` with
  theme-aware colors (`var(--ok)` / `var(--warn)` / `var(--muted)`)
  mirroring the Feedback pill's dot. Emoji circles (U+1F7E2 etc.)
  would be theme-blind - the four-theme-arm contrast Jeff QA'd on
  the Feedback pill is worth keeping.
- **Registry target widened.** `DiagnosticPillDescriptor.modal:
  Modal` becomes `target: { modal: Modal } | { drawer: DrawerTab }`;
  the six existing pills migrate unchanged in meaning, the desk
  pill targets `{ drawer: 'feedback' }`. The component navigates
  `d.target` directly.
- **One poller, one store.** New rune store
  `src/lib/desk-liveness.svelte.ts` (active/lastSeen/now +
  `verdict` getter via `deskLiveness()`) written ONLY by a new
  headless `FeedbackDeskWatch.svelte` mounted ONCE in Chat.svelte's
  SIGNED-IN branch - inside the `{:else}` of the
  sessionLoaded/session chain (the template's top-level structure),
  OUTSIDE the chats/artifacts `:8819` gate, beside the other
  always-on headless mounts near the template end. NOT in the
  `!sessionLoaded` arm: a mount there unmounts the moment the
  session loads and polls never - a silent failure shaped exactly
  like the bug being fixed. `Feedback.svelte` drops its own effect
  and local state, reading the store instead. Gated on
  `app.supabase && app.isAdmin` - non-admins never poll (the pill
  is admin-only info; the Feedback tab is D5-gated).
- **Naming: three roles, three names.** The pure verdict function
  stays `deskLiveness()` (`src/lib/ui/feedback.ts`); the rune store
  export is `deskLivenessWatch`; the registry context field is
  `deskVerdict`. No identifier carries two meanings.
- **30s cadence.** `DESK_REFRESH_MS = 30_000`; comments and docs
  updated ("about every half minute"). The label clock still ticks
  only on the refresh cadence.
- **Reset paths.** The watch effect resets the store when its guard
  goes false; `resetForSignOut()` also resets it (Chat unmounts on
  sign-out, but the store is module state - it must not leak a
  stale green across accounts).

## SURFACES

1. `src/lib/ui/feedback.ts` - DESK_REFRESH_MS 60_000 -> 30_000
   (+ comment).
2. `src/lib/desk-liveness.svelte.ts` - NEW rune store: active /
   lastSeen / now, `record(stamp)`, `reset()`, `verdict` getter.
   `record(null)` is a first-class state (a failed or missing read
   passes null straight through): lastSeen nulls and both surfaces
   degrade to the gray "No desk watching" shape - the store never
   hides a failed read behind a stale stamp.
3. `src/components/FeedbackDeskWatch.svelte` - NEW headless single
   poller (mount read + interval, cancelled-flag cleanup), mounted
   once at the Chat root.
4. `src/lib/ui/diagnostic-pills.ts` - target union (six migrations),
   the desk descriptor (dot + labels), context gains `deskVerdict`;
   the in-code order comment ("intents at the bottom, directly
   above the scroll-to-bottom arrow") is updated - desk-last
   displaces intents from the documented slot.
5. `src/components/DiagnosticPills.svelte` - ctx gains the store's
   verdict; dot render branch (desktop pill + wharf tile) + scoped
   dot CSS; onclick navigates `d.target`.
6. `src/screens/Feedback.svelte` - reads the store, drops the
   private effect/state/imports.
7. `src/lib/app-state/lifecycle.ts` - `resetForSignOut()` resets
   the store.
8. `src/screens/Chat.svelte` - mount FeedbackDeskWatch once, in the
   signed-in branch, outside the chats/artifacts gate (see
   DECISIONS).

## TESTS (written before code)

- `tests/diagnostic-pills.test.ts` - order becomes the seven-pill
  sequence (desk last); targets distinct; desk present only when
  `ctx.deskVerdict !== null`; dot maps to the verdict state;
  title/ariaLabel carry the verdict label and name the Feedback
  tab. NOTE: the positioning pins (exact `[id, bottom]` pairs)
  shift for every desktop pill - desk-last pushes each pill's
  `bottom` up one 2.5rem step; the pins are rewritten, not patched
  piecemeal.
- `tests/desk-liveness.test.ts` (NEW) - store semantics: verdict
  null before start; gray verdict after start-before-first-record;
  record(stamp) advances now (label re-derives); record(null)
  degrades to the gray verdict; reset clears.
- `tests/feedback-ui.test.ts` - wiring pin updated: Feedback
  .svelte reads `deskLivenessWatch`, renders
  `{deskLivenessWatch.verdict.label}`, and runs NO interval of its
  own; the `getFeedbackDeskLastSeen()` + `DESK_REFRESH_MS` source
  assertions move to the WATCH component's source (they stop being
  true of Feedback.svelte); Chat.svelte mounts FeedbackDeskWatch
  once; DESK_REFRESH_MS is 30_000.
- No DOM-env tests (no component mounts); no vite.config change.

## DOCS

- `docs/dev/diagnostic-pills.md` - the desk pill (Files, Entry
  points, Contracts presence + target, Interactions -> feedback.md,
  Gotchas: single writer, admin-gated poll, chats/artifacts
  visibility).
- `docs/dev/feedback.md` - the liveness section: cross-surface
  registry pill, 30s cadence, the shared store; the Interactions
  ledger gains the reverse entry (diagnostic-pills reads the shared
  store - a ledger that points only one way is the coupling rot the
  ledgers exist to prevent).
- `docs/dev/components.md` - FeedbackDeskWatch section.
- `docs/user/feedback-reports.md` - cadence wording + "also lives
  in the bottom-right pill column / mobile diagnostics menu (admin)".

## QA

Extend `docs/qa/use-cases/feedback-reports.md`: backdate the stamp,
watch BOTH surfaces flip WITHOUT a reload from the chats tab
(desktop dot, mobile wharf), the Feedback-top pill, four theme
arms, 390px. The live run is the committed path: the local stack
is up (verified: REST 200 on :54321), so QA executes for real
before the completion report - a structural-only fallback would
violate the repo's results-row rule; if the stack dies mid-run
that is a BLOCKED report to the coordinator, not a silent skip.

## GOTCHAS / RISKS

- The two DiagnosticPills mounts must stay pure readers - the watch
  is the only writer (SamskaraMoodSync gotcha).
- The desk pill opens a DRAWER TAB, not a modal - the component's
  click handler must branch on the target union (or navigate the
  patch directly).
- `emoji` becomes optional in the descriptor type; the dot branch
  takes precedence.
- Knip: Feedback.svelte's removed imports (DESK_REFRESH_MS) must
  actually be removed.
- Reviewed-and-closed (round 1): the desktop column's aria-live
  region does not announce the desk verdict (attribute-only
  changes, text-free dot - verified); with all seven pills present
  the desktop column tops out at 18.6rem and the mobile wharf at
  ~18rem - pre-existing scaling properties, now one step taller,
  cosmetic only.
