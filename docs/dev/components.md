# Components

Reusable Svelte 5 components under `src/components/`. Every one uses
runes (`$props`, `$state`, `$effect`) rather than Svelte 4 stores.
Screens (`src/screens/*.svelte`) compose these; no component here
imports from another screen.

Components are the *composition* layer: they wire pure UI-behavior
primitives from `src/lib/ui/` to framework-native reactivity, bind
to DOM events, and render markup. The decision logic those
primitives encode (option lists, selection mutators, display-label
transforms, domain sentinels) does not live in the `.svelte` file - see [`./frontend-organization.md`](./frontend-organization.md) for
the criteria and a worked example.

## `<Markdown>`

File: `src/components/Markdown.svelte`.

Renders sanitized markdown into HTML via
`src/lib/markdown.ts`'s `renderMarkdown`. The pipeline is `marked` ->
custom renderer (code fences, image stubs) -> `DOMPurify` with an
element/attribute allowlist. KaTeX is wired as a marked extension,
so `$inline$` / `$$block$$` math renders inline.

```ts
interface Props { content: string; }
```

- Re-renders on every `content` change and on every late-arriving
  highlight.js grammar, via an `$effect` that subscribes to
  `onLanguageLoaded`. A code fence that lacked its grammar on the
  first pass gets real token spans once the dynamic import
  resolves.
- Emits fenced code blocks wrapped in a `<div class="code-block">`
  with a `<button class="copy-code-btn">`. A delegated click handler
  inside the component owns clipboard interaction and the
  copy-then-check-flash UX. DOMPurify's allowlist excludes SVG, so
  the copy/check icons are injected client-side from static
  strings after each render (safe because they're not model-
  influenced).
- DOMPurify adds `target="_blank" rel="noopener noreferrer
  nofollow"` to every `<a>` via an `afterSanitizeAttributes` hook.
  Consumers that want to intercept certain clicks (see
  `./help.md`) do so with `preventDefault` in a wrapping click
  handler.

Consumers: `Chat.svelte` (user + assistant messages), `Help.svelte`
(rendered docs), `ActivityCard.svelte` (the collapsed tool-activity
card - its tool-call detail panel uses the generic
JSON-as-markdown formatter from `src/lib/ui/tool-format.ts`,
with per-tool overrides as optional `formatArgs` / `formatResult`
schema fields on `ToolDef`).

## `<Scanner>`

File: `src/components/Scanner.svelte`.

K.I.T.T.-style five-dot left-to-right-and-back pulse. Used anywhere
the app is waiting and has no meaningful progress signal yet - the
composer's pre-first-token gap, the conversation-search round-trip,
the Help modal's inter-doc transition.

```ts
interface Props {
  label?: string;    // aria-label (default: 'Loading')
  size?: number;     // em multiplier (default: 1)
}
```

CSS animations are defined in `src/styles.css`. The `--scanner-scale`
custom property makes the scale prop work without inline keyframes.

Consumers: `Chat.svelte` (several spots), `Help.svelte` (doc
transitions), archive loading sentinel in the drawer.

## `<AsciiSpinner>`

File: `src/components/AsciiSpinner.svelte`.

Classic terminal bar spinner - cycles `- \ | /` on a 100ms
`setInterval`. Takes no props. Frame sequence, cadence, and the
reduced-motion fallback glyph live in `src/lib/ui/ascii-spinner.ts`;
the component is the timer plus a `$state` counter.

Two alternatives were rejected for specific surfaces:

- Over `<Scanner>` where the surface is a single character cell in
  a text row rather than a standalone waiting affordance.
- Over the `transform: rotate()` treatment the chat tool rows
  apply to their
  U+21BB glyph (`.tool-status.status-pending` in `styles.css`):
  a rotating glyph that small reads as a shimmer, while swapping
  the glyph outright changes the shape, which the eye catches at
  any size.

Two contracts callers must honor:

- **Keep it inside an `aria-hidden` container.** Every call site is in
  an `aria-live="polite"` region; an unhidden spinner would announce its
  frame sequence ten times a second. (`<SleepSpinner>` needs no such
  wrapper - CSS keyframes mutate no DOM. Do not generalise from it.)
- **Give it a fixed-width cell** if a label sits beside it. The
  component pins `--font-mono` and `width: 1ch` so the frames hold
  their column, but a caller that lets the cell size to content will
  still shift on frames with different side bearings if the
  monospace font falls back to something other than Lekton (the
  app's terminal font).

Under `prefers-reduced-motion: reduce` (sampled once at mount) it
renders a static ellipsis instead of starting the timer.

Consumers: `Wiki.svelte`, in three places: the pending row of the
librarian run's step list ("librarian" = the wiki feature's
reorganization agent; see `./wiki.md`), the trailing "Working" tail row
(`src/lib/ui/librarian-run-tail.ts` decides when that shows), and the
"running in the background" notice displayed when the in-flight lease
is held by a run this strip didn't start. See
[`./wiki.md`](./wiki.md). `Memories.svelte` mirrors those three sites
with `<SleepSpinner>` - see [`./memory.md`](./memory.md).

`showsRunTail` guarantees the two spinners inside a step list are
mutually exclusive - the tail appears only when the bottom row
isn't already pending. Worth preserving for BOTH spinner species:
two of the same kind, stacked, mount at different times, so they
run out of
phase and the pair reads as a rendering bug.

Deliberately NOT applied to the chat tool-call rows
(`.tool-status.status-pending`), which keep their rotating glyph. That
indicator appears on every tool call in every conversation, so
changing it is a change to the app's overall texture rather than a
fix to one strip - it wants its own decision.

## `<SleepSpinner>`

File: `src/components/SleepSpinner.svelte`.

Three **Z's climbing a staircase** with a **brightness wave travelling
up** them - the memory librarian's in-flight cue. Takes no props.
On
the nose for a subsystem whose two passes are named after sleep
stages (`deep-sleep` named for slow-wave sleep, `rem` for REM
sleep); the wiki librarian shares the
strip layout but not the conceit and keeps `<AsciiSpinner>`. That
contrast is load-bearing - the glyph is how you tell at a glance which
librarian a strip belongs to.

This design replaced the strip's old **pulsing ellipsis**, and the
distinction is worth keeping straight: the ellipsis modulated one
glyph's opacity uniformly, so nothing moved and the eye read it as
static. Here the bright spot changes **position**, which reads as
motion the way marquee bulbs do - even though no glyph ever changes
shape. The new spinner still fades, so "fading was the problem" is
not the right way to describe the change; uniform fading was.

**CSS keyframes, not the JS interval `<AsciiSpinner>` runs on.** A
three-phase chase is what staggered `animation-delay` is for, and it
buys two things a timer cannot:

- **No DOM mutation**, so the surrounding `aria-live="polite"` region
  has nothing to announce. The failure mode that forces every
  `<AsciiSpinner>` call site into an `aria-hidden` wrapper cannot arise
  here. The component still marks itself `aria-hidden` - decorative
  noise beside the row's own label - so callers need no wrapper at all.
- **Reduced motion is a live media query** rather than a value sampled
  once at mount.

Three things in the stylesheet that look arbitrary and are not:

- **`transform: translateY()` for the staircase, never sub/sup
  markup.** `<sub>`/`<sup>` shrink the font (~0.83em) and use
  `vertical-align`, which changes glyph advance width and grows the line
  box - breaking the `ch` grid and making the step rows taller.
  Transforms do not participate in layout, so the glyphs keep their
  `1ch` advance and the row keeps its height.
- **Negative `animation-delay`s, in an order that looks wrong.** Peak
  brightness must travel upward, so peaks land at 0, D/3, 2D/3. An
  For an element that joins the animation `x` seconds after the
  cycle started, the next brightness peak comes at `duration - x`,
  so the offsets are 0, **-2D/3**, **-D/3** - which is why the
  middle glyph's delay looks like the top glyph's. They are negative because a positive delay
  parks the element at its base opacity until it elapses, showing as a
  visible settling-in on the first cycle.
- **Opacity against the inherited color, never literal greys.** On
  a pending row the spinner inherits the row's full-strength text
color; the
  same cascade tints settled rows with the accent or danger color.
  Hardcoded greys would ignore the active theme and flatten dark mode.

Uniform `font-size` across the three glyphs is also deliberate: sizing
them into a growing ramp would make each `1ch` a different width (`ch`
resolves against the element's own font-size) and the trio would no
longer total the 3ch the parent column reserves.

The base opacities double as the **reduced-motion state** - brightest
at the bottom, fading as it rises, which reads as dissipating smoke
while standing still.

Consumers: `Memories.svelte`, in three places mirroring the
`<AsciiSpinner>` call sites in `Wiki.svelte` - the pending row of the
step list, the trailing "Working" tail row, and the "running in the
background" notice. `.librarian-step-icon` is sized to `3ch` for this;
see [`./memory.md`](./memory.md).

## `<ModelCombobox>`

File: `src/components/ModelCombobox.svelte`.

Search-and-select combobox for the per-profile model picker in
Settings -> Model profiles, replacing the native `<select>` (which
can't render the per-row capability badges, context-window pill, and
input/output price pill, nor type-to-filter). Each row aligns the
model name left, capability badges centered, and the context + price
pills right; CSS **subgrid** keeps those columns aligned across every
row. A fuzzy search box filters the list as the user types.

```ts
interface Props {
  options: ModelOption[];   // from profileRowView.options
  value: string;            // selected model id
  disabled?: boolean;
  ariaLabel: string;        // e.g. "Model for Everyday"
  onSelect: (id: string) => void;
}
```

- ARIA is the "combobox with external listbox" pattern: the search
  `<input role="combobox">` owns `aria-activedescendant`, the `<ul
  role="listbox">` holds `role="option"` rows. Arrow keys move the
  highlight, Enter selects it, Escape closes; the rows are pointer
  targets (hover sets the highlight). Open-from-trigger highlights the
  current selection so Enter-on-open re-picks it.
- Conventions mirror `TopicsFilter.svelte`: `open` state, button +
  popover binds, a document-level click-outside listener, and
  component-scoped styles (the combobox family is the documented
  exception to the global-styles convention - see the end of this
doc). The popover widens past the trigger
  (`width: max-content`, capped) to fit its four columns (model
  name, capability badges, context pill, price pill).
- Decision logic - the fuzzy matcher (`fuzzyMatch`), the filter/rank
  (`filterModelOptions`), and the per-row data (`capabilityChips`,
  `formatContextWindow`, `formatPricing`) - lives in
  `src/lib/ui/model-picker.ts` and is unit-tested in
  `tests/model-picker.test.ts`. The `.svelte` file owns only the
  keyboard interaction logic, the open/close glue, and the markup.
- An off-catalog "current" option (a model no longer in the live
  catalog) renders name-only - no badges or pills, since the
  profile's stored snapshot of that model
  doesn't carry catalog capability/pricing data.

Consumer: `Settings.svelte` (one per card in the Model profiles pane).

## `<ImageModelSelect>`

File: `src/components/ImageModelSelect.svelte`.

Custom button + popover listbox for the **Image generation** picker in
Settings -> AI, replacing a native `<select>` (which can't render the
per-row price pill). Each row left-aligns the model name with any
beta/retiring tags and right-aligns the per-image price in a pill; CSS
**subgrid** keeps the pills sharing one right edge across rows. The
trigger shows the selected model's name + price the same way.

```ts
interface Props {
  options: ImageModelOption[];  // from buildImageModelOptions
  value: string;               // selected model id
  disabled?: boolean;
  ariaLabel: string;
  onSelect: (id: string) => void;
}
```

- Stripped-down sibling of `<ModelCombobox>`: **no** fuzzy-search
  input
  (image models are few), so the keyboard interaction logic lives on
  the focusable
  `<ul role="listbox" tabindex="-1">` itself rather than a search
  `<input>`. Arrow/Home/End move the highlight (mirrored to
  `aria-activedescendant`), Enter/Space selects, Escape closes (and
  `stopPropagation` so it doesn't bubble to Settings' modal-close
  handler); rows are pointer targets that set the highlight on hover.
- Decision logic - the structured option rows (`buildImageModelOptions`,
  `imageModelOption`) and the price label (`formatImagePrice`) - lives in
  `src/lib/ui/image-model-picker.ts`, unit-tested in
  `tests/image-model-picker.test.ts`. The `.svelte` file owns only
  the keyboard interaction logic, open/close glue, and markup.
- The synthetic off-catalog "current" option renders name + a `current`
  badge, pill collapsed (no catalog price to show).

Consumer: `Settings.svelte` (Image generation subsection).

## `<ContextRing>`

File: `src/components/ContextRing.svelte`.

Per-message context-window indicator. A 14px SVG ring that fills
proportional to `totalTokens / contextWindow`, with a hue ramp from
green (0%) through yellow (50%) to red (100%). Clicking the ring
slides a detail row open beneath the message's action bar showing a
summary of context-window usage and the wall-clock time the row was
received; clicking again (or Escape) slides it closed. Desktop hover
also exposes the same summary as a native `title` tooltip.

```ts
interface Props {
  totalTokens: number;
  contextWindow: number;
  createdAt?: string | null;
}
```

- Renders nothing when either token prop is missing. `totalTokens`
  comes from the `messages.usage` JSONB column (sourced from the
  final stream chunk the Venice provider appends its token-usage
  totals to; absent on turns where usage wasn't
  reported). `contextWindow` is the thread's CURRENT profile's
  window, passed in by `AssistantBody` from the resolved
  `ModelProfile` - not
  a lookup on the row's historical `messages.model`. So an old row is
  measured against the model the user is on now (the window they have
  to manage); a turn larger than today's window fills the ring and the
  detail shows raw counts over the window. There is no retired-model
  registry.
- `createdAt` is the assistant row's `messages.created_at`. Formatted
  via `Intl.DateTimeFormat` with `dateStyle: 'medium'` + `timeStyle:
  'short'` and the user's `app.journalTimezone` (seeded from
  `detectTimezone()` so it always has a value, then overwritten from
  `profiles.settings.journalTimezone` on unlock). Rendered as a muted
  "Received <timestamp>" line beneath the usage headline, and folded
  into the hover/aria summary so the timestamp is also reachable
  without expanding. A bad zone string falls back to the browser
  default rather than blanking the line.
- The reveal mechanism is a Svelte `{#if open}` block with a
  `slide` transition from `svelte/transition`. Parent message-card
  layout uses `flex-wrap: wrap` and the detail row is
  `flex-basis: 100%`, so the row drops to its own line inside the
  bubble rather than floating on top.
- Decision logic (the clamp + hue ramp + color string, the usage
  summary, the timezone-aware timestamp formatter with bad-zone
  fallback, the bullet-joined tooltip) lives in
  `src/lib/ui/context-ring.ts` and is unit-tested directly in
  `tests/context-ring.test.ts` alongside the component-mount
  cases. The `.svelte` file owns the SVG geometry, the `open`
  rune, and the Escape `$effect`.

Consumers: message action bar in `Chat.svelte`.

## `<ReasoningPicker>`

File: `src/components/ReasoningPicker.svelte`.

Composer-bar twin of the model-profile picker. Renders a trigger
button + a popover menu of `THINKING_LEVELS` (off / low / medium /
high) from `src/lib/models/index.ts`. `off` maps to
`venice_parameters.disable_thinking` rather than a `reasoning_effort`
value; the other three map to `reasoning_effort`. Controlled - the
parent owns open/closed state so it can coordinate with sibling
popovers (model picker, prompt picker) and enforce "only one menu
open at a time."

`value` is a `ThinkingLevel` (may be `off`); `defaultLevel` is the
active model profile's default level shown with the `default` badge - also a `ThinkingLevel`, so the badge can land on the Off row when the
profile ships with thinking disabled.

```ts
interface Props {
  value: ThinkingLevel;
  defaultLevel: ThinkingLevel;
  open: boolean;
  onToggle: () => void;
  onSelect: (level: ThinkingLevel) => void;
}
```

The emitted DOM uses `.model-picker-btn` on the trigger and
`.composer-menu .menu-item-btn` on the rows, matching the existing
composer CSS so the picker slots in next to the model picker
without a style pass.

Consumers: composer row in `Chat.svelte`.

## `<AssistantBody>`

File: `src/components/AssistantBody.svelte`.

Assistant message body - everything inside an `.msg.assistant`
bubble EXCEPT the in-progress streaming branch (which lives in
`Chat.svelte` because it wires live state). Renders the
markdown content, the reasoning panel above and the citations
panel below, and the action bar (copy, read-aloud toggle,
citations toggle, context ring, regenerate).

The action bar renders when there is content OR a regenerate
target (`showMessageActions`): a turn aborted mid-tool-call
persists an assistant row with `tool_calls` but an empty body,
and that row still needs its regenerate escape hatch.
Content-dependent controls (copy, citations, read-aloud) gate
on content individually, and the read-aloud toggle additionally
gates on the Web Speech API existing (`isSpeechSupported()` in
`src/lib/ui/speech.ts` - the mechanism module for the whole
feature; see [speech](./speech.md)).

Decision logic (the `^N^` citation-ref detector, the
orphan-refs `citationsUnavailable` predicate, the
controls-visibility gate, the action-bar gate, the `#cite-N`
href parser, the
flash delay matching the slide-down) lives in
`src/lib/ui/assistant-body.ts` and is unit-tested at
`tests/assistant-body.test.ts`. The `.svelte` file owns
`citationsOpen` / `flashCite` runes, the body-click delegation,
and the markup.

Consumers: assistant turns in `Chat.svelte` (both the plain
content branch and the tool-group branch that slots
`<ActivityCard>` between body and actions via the `children`
snippet).

## `<ActivityCard>`

File: `src/components/ActivityCard.svelte`.

The collapsed wrapper for one tool card's machinery - a single
completion round, or the consecutive rounds of one user turn merged
into one card (the merge lives in `src/lib/ui/message-blocks.ts`;
this component takes the concatenated call list and a round count) -
rendered inside the tool-group bubble via AssistantBody's `children`
snippet. Collapsed by default to ONE summary line: a count phrase (a
leading `thought` entry when the
card's rounds thought - the same repeat-count rule as the tools, so
a single trace elides the count - then tool names with
repeat counts, or the total past three distinct names; the
thought entry survives that fallback) and a total duration
pill (first tool start to last tool end across the merged rounds).
The collapsed row is the tool summary ALONE - no status glyph (the
card-level status is redundant with the per-call rows' glyphs
inside the expanded body, and the glyph's fixed width budget
wrapped borderline enumerations on phones - measured at 390px: a
40-char summary fits one line only without it) and no bookkeeping
counts (the "N rounds" suffix and the "N failed" note left the row;
they render at the top of the expanded body instead). While the
card's calls are dispatching the summary stays live: the first
still-pending call's activity sentence, advancing as calls
complete (the live sentence never lists the thought entry - it
is a "happening now" sentence, not an inventory) - and the running
duration leaves the tail to tick on its OWN full-width line beneath
the summary (flex-basis 100% forces the wrap, so the ticking number
can never compete with the phrase for line width - the liveness cue
the status glyph used to carry). Once nothing is pending the timer
line vanishes and the pill returns to the tail: a settled card's
collapsed row is summary + pill + chevron, as shipped.

Expanding (tap the summary) reveals a quiet top line with the
bookkeeping counts - the merged-round count (only when the card
spans more than one round) and the "N failed" note (danger color,
only when something failed) - then a collapsed-by-default
"Reasoning" disclosure row (the card's
per-call-row idiom: tap it to slide the reasoning block-quote
open, tap the block-quote to collapse it back - the disclosure is
self-collapsing, so a click inside it never also collapses the
card), then one row per
call: status glyph (the per-call status the summary row no longer
carries), tool name, duration or live-ticker pill.
Clicking a row expands
into a detail panel with the arguments and result. Clicking
anywhere on the expanded body outside the reasoning disclosure
collapses the CARD again - guarded by `clickShouldCollapseCard`
(`src/lib/ui/collapse-click.ts`, the card variant of
`clickShouldCollapse` with the disclosure exemption)
so the per-row toggles, links, the view-mode toggle, and text
drag-selections keep their own behavior. The summary button
stays the accessible keyboard toggle; the body click is
pointer-only convenience.

The collapsed state and phrase shapes are the pure builder
`src/lib/ui/activity-summary.ts` (unit tests at
`tests/activity-summary.test.ts`), pinned by the state matrix
in `docs/dev/plans/activity-card-plan.md`.

The detail panel renders in one of two views, per-call:

- **markdown** (default) - the readable shape produced by
  `src/lib/ui/tool-format.ts`'s generic JSON-as-markdown
  formatter, or by a per-tool override declared on the tool's
  schema (see `formatArgs` / `formatResult` on `ToolDef`).
  Long fields wrap, identifiers render as inline code, URLs
  linkify, and nested objects/array elements get bracket-path
  section headers. The `recipes` tool's save op ships an override
  that
  surfaces the cooklang source as a labelled fenced block
  below the metadata; new tools can opt in the same way when
  the generic shape doesn't read well for their payload.
- **json** - the raw pretty-printed wire shape inside a `json`
  fence (the historical look). Reachable via the "view: json"
  toggle at the top right of the detail panel. The override
  is ignored in this view; what you see is exactly what the
  model sent or received.

The toggle is per-call - one row's detail panel can sit in JSON
while another sits in markdown.

```ts
interface Props {
  calls: OpenAIToolCall[];
  resultsByCallId: Record<string, Message>;  // role='tool' rows keyed by tool_call_id
  timings: Record<string, CallTiming>;       // in-memory, per-session
  nowMs: number;                             // monotonic now, rAF-driven while tools run
  sending: boolean;                          // distinguishes in-flight from orphaned calls
  reasoning?: string | null;                 // the round's reasoning trace (expanded body)
}
```

Status sources:

- **In-session calls** have a `timings` entry (startedAt, endedAt,
  error flag). That's where the live duration ticker comes from.
- **Replayed history** (opened a prior conversation) has no timings;
  rows are read-only. Success/failure falls back to parsing the
  result content - a JSON payload with an `error` key renders as
  failure; invalid/non-JSON payloads are treated as success.

Timings are not persisted (in-memory, owned by `Chat.svelte`).
Reopening a conversation shows completed rows with status glyph
only, no duration pill - historical latency wasn't worth the
storage cost.

Decision logic (the four-branch status tree - live success, live
failure, replayed-success, replayed-failure; the live-vs-final
duration pill, the args/result renderers that resolve view
mode + per-tool formatter overrides, the activity-narration
extractor that tolerates partial streaming JSON) lives in
`src/lib/ui/tool-calls.ts` and is unit-tested at
`tests/tool-calls.test.ts`. The generic JSON-as-markdown
formatter that powers the default "markdown" view lives in
`src/lib/ui/tool-format.ts` (unit tests at
`tests/tool-format.test.ts`). The `.svelte` file owns the
card-level `open` rune, the per-call `expanded` and `viewMode`
runes, and the markup.

Consumers: the tool-group bubble in `Chat.svelte` (via
AssistantBody's `children` snippet).

## `<GeneratedImageCard>`

File: `src/components/GeneratedImageCard.svelte`.

The dedicated card for an `image` tool call's output, rendered as
its own `.msg.assistant` bubble directly below the tool-group card
that produced it (`Chat.svelte`'s `generated-image` message block).

```ts
interface Props {
  threadId: string | null;  // thread to resolve the image within
  filename: string;         // the streaming orchestrator's minted
                            // filename (resolution key)
  aspectRatio: string;      // CSS aspect-ratio for the placeholder box
}
```

- Resolves the image itself, by filename, via
  `findImageByFilenameInThread` in an effect, then delegates the render
  to `<MessageAttachments>` so the preview / download-anchor /
  expired-chip treatment matches every other attachment. While the
  attachment is unresolved it shows a `<Scanner>` placeholder sized to
  `aspectRatio` so the card holds its space and doesn't reflow when the
  bytes land.
- Why by-filename instead of reading the assistant row's `attachments`:
  the image tool attaches its output server-side, per round, AFTER the
  assistant row was inserted and echoed over realtime, and the
  `message_attachments` insert fires no `messages` event. The in-memory
  row never re-hydrates, so before this card the image only appeared
  after a full reload. See [`./attachments.md`](./attachments.md).
- A short bounded retry (`RETRY_DELAYS_MS`) covers the rare case where
  the card mounts before the server-side attach has committed; a
  replayed thread resolves on the first attempt and never retries.
- Decision logic (which calls get a card, the descriptor parse, the
  aspect-ratio string) lives in `src/lib/ui/generated-image.ts`,
  unit-tested at `tests/generated-image.test.ts`. The `.svelte` file
  owns only the resolution effect and the placeholder markup.

Consumer: `generated-image` block in `Chat.svelte`.

## `<CopyButton>`

File: `src/components/CopyButton.svelte`.

Tiny copy-to-clipboard affordance used for assistant-message copies
and anywhere a Svelte-side string needs a one-click "put this on
the clipboard" control. Label flips to "Copied!" and the button
gets a `.copied` modifier for ~1.5s.

```ts
interface Props {
  text: string;
  label?: string;     // default: 'Copy'
  ariaLabel?: string;
  disabled?: boolean; // regenerate-from-here locks the action bar
  class?: string;     // extra classes, e.g. `secondary icon-btn`
  size?: number;      // glyph px; default 14 (bubble scale), bars pass 16
}
```

The `class` + `size` pair exists for top-bar placements: the bare
`.copy-btn` base is sized for the message-bubble action row (14px
glyph, tight padding) and reads undersized between 30px
`secondary icon-btn` neighbors. Bar consumers pass
`class="secondary icon-btn"` (those rules win on specificity, so
the box matches) and `size={16}` (so the content height matches).

Clipboard failures (permission denied, insecure context) are
swallowed silently - the absence of the "Copied!" flash is itself
the signal.

Not used for code-fence copies inside rendered markdown: those go
through a delegated DOM handler in `<Markdown>` because Svelte
doesn't mount child components inside `{@html}` output. The two
paths are intentionally parallel; see the comments in
`src/components/Markdown.svelte` and `src/lib/markdown.ts`'s
`renderer.code` for why.

Consumers: assistant message action bar in `Chat.svelte`, and the
top-bar copy-ID buttons (conversation / recipe / wiki article),
also in `Chat.svelte`.

## `<SecretInput>`

File: `src/components/SecretInput.svelte`.

Password-style input with an eye-icon reveal toggle. Used for the
Supabase publishable key in Setup / the Keys pane and for the
account-password fields on the Auth screen and Security pane.
Bindable value; toggle flips input type between
`password` and `text`.

```ts
interface Props {
  id: string;
  value: string;           // bindable
  required?: boolean;
  minlength?: number;
  placeholder?: string;
  autocomplete?: AutoFill; // default: 'off'
}
```

Autocomplete defaults to `'off'` so browsers don't try to autofill
the Supabase publishable key into a credit-card form somewhere.
Account-password callers override with `'current-password'` /
`'new-password'` so password managers and Chrome devtools see the
hint and stop warning about a missing attribute.

Consumers: `Setup.svelte` (publishable key) and `Settings.svelte`
(keys pane publishable key, security pane account-password fields).

## `<UpdateBanner>`

File: `src/components/UpdateBanner.svelte`.

Top-right "new version available - Reload" pill. Renders only when
`updateState.available` from `$lib/update.svelte` is true, so the
banner has zero visual footprint until the service worker reports
a waiting build.

No props. Mounted once in `App.svelte` outside the phase switch so
the banner appears across every phase (setup / locked / unlocked /
edit-config). The Reload button calls `applyUpdate()`, which posts
`SKIP_WAITING` to the waiting SW and reloads.

See `./build-deploy.md` for the update-detection pipeline and
`./settings.md` for the matching About pane.

Consumers: `App.svelte`.

## `<MessageAttachments>`

File: `src/components/MessageAttachments.svelte`.

Renders per-message file attachment previews: image thumbnails,
file-type icons, download anchors, and expired-state chips.
Delegates rendering to pure helpers in `src/lib/ui/attachments.ts`.

Consumers: `Chat.svelte` (user + assistant message bubbles),
`GeneratedImageCard.svelte`.

## `<CitationsPanel>`

File: `src/components/CitationsPanel.svelte`.

Slide-down panel inside an assistant bubble showing web-search or
context-recall citations with `^N^` anchor links. Clicking a
citation opens the source. Decision logic lives in
`src/lib/ui/citations.ts`.

Consumers: `AssistantBody.svelte`.

## `<ReasoningPanel>`

File: `src/components/ReasoningPanel.svelte`.

Collapsible per-message reasoning/thinking panel rendered above the
assistant body. Shows elapsed-ms and char-count pills during
streaming; freezes when the streamed message is replaced by the
persisted message row (the "hand-off"). Auto-collapse
logic lives in `src/lib/ui/reasoning-panel.ts`. When open, a click
anywhere on the block-quote body collapses the panel (and fires
`onToggle` so the streaming parent latches manual control) - guarded by `clickShouldCollapse` (`src/lib/ui/collapse-click.ts`)
so text drag-selections don't collapse it. The header button stays
the accessible keyboard toggle.

Consumers: `Chat.svelte` (streaming + persisted assistant bubbles).

## `<VerbosityPicker>`

File: `src/components/VerbosityPicker.svelte`.

Composer-bar twin of the reasoning picker. Renders a trigger
button + a popover menu of verbosity levels from
`src/lib/ui/verbosity.ts`. Unlike ReasoningPicker (hidden outright
for non-reasoning models) it is always shown and always enabled:
when a strict backend rejects the `text.verbosity` knob, the
server recovers that request (see [Chat](./chat.md), Verbosity).

Consumers: composer row in `Chat.svelte`.

## `<AskUserCard>`

File: `src/components/AskUserCard.svelte`.

In-chat question card surfaced when a tool-calling round on the
edge function
suspends on an `ask_user` tool call. Renders the question,
available options, and sends the answer payload (the message
envelope carrying the chosen option) on selection.

Consumers: `Chat.svelte` (in the message list while a question is
pending).

## `<SecondThoughtsPanel>`

File: `src/components/SecondThoughtsPanel.svelte`.

Slide-down panel under an assistant message showing the model's
self-review and any refinement iterations. Gated on
`SecondThoughtsSlot` state.

Consumers: `AssistantBody.svelte`.

## `<ArtifactsList>`

File: `src/components/ArtifactsList.svelte`.

List of code artifacts generated by the model, rendered in a
structured card below the assistant body.

Consumers: `Chat.svelte`.

## `<OfflineBanner>`

File: `src/components/OfflineBanner.svelte`.

Persistent top-of-screen banner indicating the app is offline
and serving cached content. Renders only when the offline-cache
store reports disconnected state.

Consumers: `App.svelte`.

## `<BucketHeader>`

File: `src/components/BucketHeader.svelte`.

Header row for a grouped bucket of items in a drawer tab list
(e.g. "Favorites", "Upcoming").

Consumers: drawer tab lists in `Chat.svelte`.

## `<TopBarActions>`

File: `src/components/TopBarActions.svelte`.

Per-section action cluster in the top bar (new conversation +
the daily-digest report on Chats; the changelog panel, the
librarian run, and the maintenance sweeps on the other
tabs - see `./wiki.md` and `./memory.md`). Renders a merged icon-button group on desktop and
collapses into a single overflow ("...") menu at the 720px
mobile breakpoint. An action marked `pinned: true` stays out
of the mobile collapse as its own always-visible button
(used for the chats tab's new-conversation action).

Consumers: `Chat.svelte`.

## `<TopicsFilter>`

File: `src/components/TopicsFilter.svelte`.

Search-and-select filter dropdown for the drawer's topic
vocabulary. Allows filtering thread/memory/recipe lists by one
or more topics.

Consumers: drawer header in `Chat.svelte`.

## `<DiagnosticPills>`

File: `src/components/DiagnosticPills.svelte`.

Bottom-right glance column (and mobile drop-up twin) of
diagnostic status pills: recall (see `./context-recall.md`),
intuition, bias, samskara mood (see `./samskara.md`),
intents. One registry (`src/lib/ui/diagnostic-pills.ts`)
drives both surfaces.

Consumers: `Chat.svelte`.

## `<RecallEntry>`

File: `src/components/RecallEntry.svelte`.

Single recall entry in the Recall diagnostics modal. Renders
the injected note with clickable `^N^` citation links.

Consumers: `Recall.svelte` screen.

## `<ExtractedTextDrawer>`

File: `src/components/ExtractedTextDrawer.svelte`.

Right-edge slide-out drawer showing the parsed text content of
a chat attachment, for long documents the model references.

Consumers: `Chat.svelte`.

## `<LogsDrawer>`

File: `src/components/LogsDrawer.svelte`.

Right-edge slide-out drawer of diagnostic breadcrumb logs,
fed by the relay that forwards edge-function logs to the
browser (see `./logging.md`, "Edge-to-main relay"). Renders
entries from
`app.logs`.

Consumers: `Chat.svelte`.

## `<IngredientsDrawer>`

File: `src/components/IngredientsDrawer.svelte`.

The cooking-aid drawer: the open recipe's ingredients as a
"map legend" (single column). In normal mode it is static,
display-only, nothing tappable, with the single "where was I"
highlight on the long-pressed ingredient's row. While a cooking
session is active (`cooking` prop) each row grows a used-checkbox
that mirrors the same used-state the recipe render's checkboxes
drive - the drawer is a second control over one truth and routes
toggles back through Cookbook's shared used-mark tap path.
Reads the `cookingDrawer` rune
(`src/lib/cooking-drawer.svelte.ts`) for open/selection and
renders the row descriptors Cookbook passes via the `rows`
prop (built by `ingredientDrawerRows` in
`src/lib/ui/cooking-drawer.ts` from the same scaled recipe the
detail pane shows). Mobile-only feature; geometry mirrors the
log drawer's mobile position. See `./cookbook.md`,
"Ingredients drawer".

Consumers: `Cookbook.svelte`.

## `<LibraryList>`

File: `src/components/LibraryList.svelte`.

Library drawer tab: lists uploaded documents with search,
status chips, and per-document actions.

Consumers: drawer tabs in `Chat.svelte`.

## `<MemoryList>`

File: `src/components/MemoryList.svelte`.

Memories drawer tab: lists memory rows with search, topic
filter, and per-memory actions.

Consumers: drawer tabs in `Chat.svelte`.

## `<MemoryChangelogPanel>`

File: `src/components/MemoryChangelogPanel.svelte`.

Slide-down panel for a memory row showing its revision history
and changelog entries.

Consumers: `MemoryList.svelte`.

## `<RulesChangelogPanel>`

File: `src/components/RulesChangelogPanel.svelte`.

The Rules tab's inline history surface: the user's rules_changelog
newest-first with cursor paging, the five kind chips (added /
edited / deleted / confirmed / disconfirmed), the statement size-delta
chip, and click-through to the underlying rule. The memory/wiki
changelog panels' component-language twin; mounted by `Rules.svelte`
as the no-selection surface reached from the top bar's Changelog
action (a screen, so it gets the same treatment as `Skills.svelte`;
the DEFAULT no-selection surface is `RulesHealthPanel`).

Consumers: `Rules.svelte`.

## `<RulesHealthPanel>`

File: `src/components/RulesHealthPanel.svelte`.

The Rules diagnostics page - the Rules drawer tab's DEFAULT landing
(the samskara Health panel's twin): severity-dot headline + Refresh,
then grouped health cards for the corpus population, the pending
drain (six mutually exclusive buckets), the judging ledger, worker
health (sweep stamp, stuck claims, the reaper's take), and fires.
One `rules_health_snapshot` RPC backs the whole page; composition
only - every row assembly, threshold, and label lives in
`src/lib/ui/rules-health.ts`. The page self-refreshes while
mounted: a 30s interval plus a refetch when the document becomes
visible again, both wired by the pure module's
`startRulesHealthAutoRefresh` (the mount fetch and the Refresh
button keep the loading state; background ticks refetch silently
and keep the prior cards on a failed read).

Consumers: `Rules.svelte`.

## `<WikiList>`

File: `src/components/WikiList.svelte`.

Wiki drawer tab: lists wiki articles with search, status chips,
and per-article actions.

Consumers: drawer tabs in `Chat.svelte`.

## `<WikiRecords>`

File: `src/components/WikiRecords.svelte`.

Records section at the bottom of a wiki article view: the dated
record list with its filters, cross-article search, expand/collapse,
files, cross-links, and the inline compose/edit form.

Consumers: `Wiki.svelte`.

## `<WikiChangelogPanel>`

File: `src/components/WikiChangelogPanel.svelte`.

Slide-down panel for a wiki article showing its revision history
and changelog entries.

Consumers: `Wiki.svelte`.

## `<WikiSkippedPanel>`

File: `src/components/WikiSkippedPanel.svelte`.

Panel showing wiki articles that were skipped during the
autonomous wiki agent's sweep, with the reason for each.

Consumers: `WikiList.svelte`.

## `<SkillList>`

File: `src/components/SkillList.svelte`.

Skills drawer tab sidebar: the search box plus the name +
description-snippet rows for the user's saved skills, with the
infinite-scroll sentinel for the paged browse list (name asc, 50
per page, the wiki-list shape). Clicking a row navigates
`?skill=<id>` so the main panel renders that skill's detail; the
panel is `Skills.svelte` - a screen like `Memories.svelte`, so it
gets no section here - and both surfaces share `skillsStore`,
refreshing off the `skill-events` bus rather than their own
fetches.

Decision logic lives in `src/lib/ui/skills-list.ts` (the 200ms
search debounce, the row snippet, the sidebar empty-state copy),
unit-tested at `tests/skills-list.test.ts`. The `.svelte` file
owns the debounce timer wiring and the markup. The search input
carries the `sidebar-search-input` class - load-bearing, not
cosmetic: `src/lib/ui/sidebar-search-focus.ts` duck-types that
class name to collapse the mobile drawer nav (see the
mobile-keyboard Gotcha in [`./chat.md`](./chat.md)).

Consumers: drawer tabs in `Chat.svelte`.

## `<RecipeList>`

File: `src/components/RecipeList.svelte`.

Cookbook drawer tab: lists recipes with search, filter, and
per-recipe actions.

Consumers: drawer tabs in `Chat.svelte`.

## `<RecipeRating>`

File: `src/components/RecipeRating.svelte`.

Interactive star-rating control for recipes. Click a star to
set the rating; rendered inline in recipe detail cards.

Consumers: `Cookbook.svelte`.

## `<RecipeRecords>`

File: `src/components/RecipeRecords.svelte`.

Records section at the bottom of the Cookbook detail pane, below
History: the recipe's dated cooking log with an add/edit form,
date/tag/outcome filters, cross-recipe semantic search whose hit
clicks navigate the detail pane (with scroll-highlight), single and
zip export, and offline behavior that varies by how long each
recipe retains data (the per-recipe retention map).

Consumers: `Cookbook.svelte`.

## `<SamskaraBrowseList>`

File: `src/components/SamskaraBrowseList.svelte`.

Browse list of samskara records - the user's predictive model,
ordered by the sort control, with per-samskara detail.

Consumers: Samskara diagnostics modal.

## `<SamskaraHealthPanel>`

File: `src/components/SamskaraHealthPanel.svelte`.

Stats panel for the samskara system: counts by confidence band,
formation rate, decay rate, association graph metrics.

Consumers: Samskara diagnostics modal.

## `<SamskaraMoodLegend>`

File: `src/components/SamskaraMoodLegend.svelte`.

Color legend mapping samskara mood bands to their visual palette.

Consumers: `SamskaraHealthPanel.svelte`.

## `<SamskaraMoodSync>`

File: `src/components/SamskaraMoodSync.svelte`.

Bottom-right mood pill that syncs with the samskara mood band,
showing a subtle color and label for the current detected state.

Consumers: `DiagnosticPills.svelte`.

## `<FeedbackDeskWatch>`

File: `src/components/FeedbackDeskWatch.svelte`.

Headless (renders nothing) single poller of the feedback desk's
heartbeat. Mounted once in Chat.svelte's signed-in branch, outside
the chats/artifacts gate, so the 30s poll survives drawer tab
switches; gated on `app.supabase && app.isAdmin` (the liveness is
admin-only info). Writes the shared `deskLivenessWatch` rune store
(`src/lib/desk-liveness.svelte.ts`); a failed read records null -
the honest gray.

Consumers of the store: `DiagnosticPills.svelte` (the registry's
desk dot, both surfaces), `Feedback.svelte` (the panel's top pill).

## `<CohortPanel>`

File: `src/components/CohortPanel.svelte`.

Panel showing samskara fire cohorts: which samskaras fired on a
given turn, with their scores and the raw per-turn observation
text (the substrate) each matched
against.

Consumers: `DiagnosticPills.svelte` (via the samskara pill's
detail view).

## `<ScreenShell>`

The shared drawer-panel chrome: a flex-column root that fills the
tab column plus a padded scroll body (`1rem 1.25rem 2rem` - the
one house inset). Every drawer-tab panel renders through it, so
the padding exists in one file instead of nine hand-rolled copies;
the guard test (`tests/panel-shell.test.ts`) fails CI when a panel
bypasses the shell. This is the failure-response component: new
nav sections kept shipping without padding (Feedback, then Rules,
each fixed post-hoc) until the shape became constructive.

Props: `label` (the panel's accessible name, for the screens that
rendered a labelled `<section>`), `width` (`'full'` default /
`'narrow'` 40rem groceries / `'reading'` 52rem library - the cap
rides the scroll body, so the scrollbar sits at the column edge),
`tall` (root also claims `height: 100%` - groceries, memories,
samskara), and `surface` (paint the shell with `var(--surface)` -
cookbook's recipe-paper treatment).

Gotchas:

- **A `{#snippet}` declared as a direct child of the shell becomes
  a prop of the shell.** Groceries' `itemRow` snippet is rendered
  deep inside the panel but must be declared OUTSIDE
  `</ScreenShell>` (top-level snippets are visible everywhere in
  the component). Inside, svelte-check fails with
  `'itemRow' does not exist in type 'Props'`.
- **Sticky bars pin to the shell body's scrollport.** Groceries'
  pinned add bar is `position: sticky; top: 0` - pre-shell it
  pinned against the panel root; now the body is the scroll
  container and nothing may sit overflow between the bar and the
  body. Panels adding sticky headers pin against the body the same
  way.
- **Panels keep their own stack rhythm.** The shell body is a
  plain block; rules/feedback keep a `.rules-body` /
  `.feedback-body` inner wrapper carrying their flex-column +
  gap layout inside the scroll body.

## Component-level conventions

- **Runes everywhere.** `$props()` destructures at the top; bindable
  props use `$bindable()` with a default value.
- **Controlled popovers.** Anything that opens a menu (picker, ring
  reveal) takes its open/closed state as a prop so the parent can
  ensure only one is open.
- **SVG inline, not separate icon system.** Each icon is an inline
  `<svg>` matched to the surrounding stroke/size conventions. No
  icon library.
- **Styles global, with one documented exception.** Most
  components do not ship `<style>` blocks; CSS
  lives in `src/styles.css` under feature-scoped selector prefixes
  (`.md`, `.scanner`, `.context-ring`, `.reasoning-picker`,
  `.tool-calls`, etc.). Keeps the tree small and makes theme
  tokens (`var(--accent)`, etc.) consistently available. The
  combobox family (`ModelCombobox`, `ImageModelSelect`,
  `TopicsFilter`) ships component-scoped styles instead - its
  row-grid layout is local to those three files.
