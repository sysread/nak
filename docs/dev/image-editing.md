# Image editing

This doc covers three ops of the `image` chat tool. The three ops
**change pictures the conversation already holds** (any image
attached earlier in the thread, user upload or model output):
`op=edit`, `op=upscale`, and
`op=remove_bg`. They call Venice's image-edit endpoints (Venice
is the AI provider). They reuse
the generate op's result contract end to end, so a new image op
costs one switch arm plus one wire helper; everything about
lookup,
size-guarding, attaching, and rendering is shared. (The image
tool's FOURTH op, generate, is documented in `./tools.md` and
`./attachments.md`. The four ops used to be separate one-verb
tools; they were merged into one combination tool, an envelope
change that did not alter any op's body or contract.)

The user-facing surface is described in
[`../user/image-editing.md`](../user/image-editing.md); the tool
catalog entries are in [`./tools.md`](./tools.md); the design and
refinement record (kept for rationale) is
[`./plans/image-editing-plan.md`](./plans/image-editing-plan.md).

## Files

- `supabase/functions/_shared/venice/image.ts` - the wire helpers
  `veniceEditImage` / `veniceUpscaleImage` / `veniceRemoveBackground`:
  camel-to-snake translation, binary response parsing (the edit
  family returns raw bytes with the format in `Content-Type`, unlike
  `/image/generate`'s JSON envelope), 422 content-policy mapping,
  defensive `x-venice-is-content-violation` check on 200s, and a 180s
  per-attempt wall bound (`imageOpSignal`) composed with the turn's
  abort signal.
- `supabase/functions/venice/tools/_image_ops.ts` - the shared
  machinery (below).
- `supabase/functions/venice/tools/image.ts`
  - the combination tool (one op-switch def over generate / edit /
  upscale / remove_bg), registered through the `tools/index.ts`
  barrel module (importing it registers every tool as an import
  side effect), like every other tool.
- `supabase/functions/_shared/price-cap.ts` - the per-op cap checks.
- `src/lib/tools/image.schema.ts`
  - wire schema; the browser ToolDef is schema-only (server dispatch).
- `src/lib/models/edit-image-catalog.ts` +
  `src/lib/edit-image-models-catalog.svelte.ts` - the `?type=inpaint`
  catalog response coerced into the picker's typed shape, plus its
  reactive store - twins of the generation-side pair in
  `models.ts` + `models-catalog.svelte.ts`).
- `src/lib/ui/edit-image-picker.ts` + `src/screens/Settings.svelte` - the picker primitives and the Settings -> AI pane section.
- `src/lib/ui/generated-image.ts` - the dedicated image card's
  `IMAGE_TOOL_NAMES` set covering the combination tool.

## The three ops

| Op | Endpoint | Model | Output | Input encoding |
|---|---|---|---|---|
| `edit` | `/image/edit` | user-configurable | webp (requested) | data URI |
| `upscale` | `/image/upscale` | fixed `upscaler` | PNG | **raw base64 only** |
| `remove_bg` | `/image/background-remove` | fixed `bria-bg-remover` | PNG + alpha | data URI |

Every op returns the same envelope the generate op does: a compact
model-visible descriptor (filename, format, note) plus the heavy
payload under `GENERATED_IMAGE_RESULT_KEY`. The streaming
orchestrator scans each tool result for that key and uploads the
bytes to the assistant message row of the round that produced
them. That
is the whole reason the tools are cheap to add - the attach pipeline
is name-agnostic. Filenames are minted with a timestamp plus a random
suffix (`edited-<ts>-<4 chars>.webp`), because two parallel calls in
the same millisecond would otherwise collide on the
most-recent-by-created_at lookups.

## Shared machinery (`_image_ops.ts`)

- **`findImageAttachmentByFilename(ctx, filename, toolName)`** - the
  thread-scoped `image/%` lookup extracted from `analyze_image`
  (the function can only reach attachments of a thread whose id
was already validated). Miss diagnostics are
  parameterized by calling surface, so the not-an-image error can
  point the model at the right alternative tool - the image tool
  passes `image (op=edit)`-style
  names; `analyze_image`'s renderings stay byte-identical (pinned by
  `supabase/functions/tests/attachment-vision-tools.test.ts`). The
  expired-`storage_path` check lives in the same helper as the
  lookup: manual
  deletion nulls the path, and the error must not suggest a retry,
  because the file is gone for good.
- **`attachmentObjectAsBase64`** - one download from the attachments
  bucket returning raw base64; the data-URI form is derived by
  concatenation (upscale rejects data URIs, the other two accept
  them). Same inlining rationale as `_vision.ts`'s data-URL helper:
  Venice cannot fetch our signed URLs.
- **`decodeImageDimensions`** - PNG IHDR / JPEG SOF / WebP VP8X-VP8L
  header reads, no decode step. Feeds the upscale pre-flight.
- **Size guard, two layers.** The upscaler's output is unbounded by
  the request (a 4x of a 2048px upload is a 30-80MB PNG) while the
  attachments bucket rejects over-50MiB files, and
  `attachGeneratedImages` swallows upload failures. Without a
  guard, a "successful" upscale could report a filename whose
  file was never stored. The pre-flight refuses
  a scale whose output must exceed a ~30MP budget (45MiB at a 1.5
  bytes/px floor) BEFORE Venice is paid. Its guidance never
  advises a retry that will fail again (a 4x failure says "retry
  with scale 2"; a 2x failure says the source is too large,
  with no retry). The post-hoc byte check
  backstops formats the decoder cannot read (HEIC/AVIF).

## Model selection and caps

The edit op resolves `profiles.settings.editImageModel`
server-side; the Settings picker writes only the model id there,
and the server is its only reader. It falls back to
`firered-image-edit`. The default is mirrored in
`src/lib/models/index.ts` as `DEFAULT_EDIT_IMAGE_MODEL`; the two
copies exist because the edge bundle cannot import from src/lib.
Change the two copies in the same commit - the mirror pattern's
one historical failure was a comment pointing at a constant that
did not exist. Upscale and
background-remove use fixed models; no settings.

One flat `maxImageUsd` cap (app_config) covers all four image ops - "max USD per image op". The edit check prices from
`?type=inpaint`'s `pricing.inpaint.usd`; the upscale check is
tier-aware (a scale of 2 or less is charged the 2x price, a
larger scale the 4x price). `bria-bg-remover`
is not catalog-listed, so its cap check fails open like every
unpriced model. The Settings picker hides over-cap models
(`filterEditCatalogByCap`) and shows the stale-pick note (the
warning shown when the stored pick is no longer in the filtered
list); the tool-side 403 is the real enforcement.

## Generate sizing: per-model constraints

The generate op's wire shape comes from the model's live catalog
constraints (`_shared/image-model-constraints.ts`, read through the same
TTL-cached raw `/models?type=image` fetch the price cap uses - one
catalog fetch per isolate per 15 minutes). The discriminator is
`constraints.aspectRatios`: a non-empty list marks a **ratio-based**
model (qwen-image class), which receives `aspect_ratio` and NO
dimensions - those models reject fixed width/height outright with a
deterministic 400. A **pixel** model (its constraints carry only
`widthHeightDivisor`) gets the hardcoded dimension table (tuned to
venice-sd35's 1280px cap; the table lives in
`_shared/image-model-constraints.ts`) rounded to
the divisor. No constraints / unreachable catalog / unlisted id
all fall back to that table, exactly as v1 did. A 400 that still names
width/height triggers one strip-and-retry with the resolved ratio, and
a second failure surfaces the honest remedy (switch models in Settings
-> AI -> Image generation) - the failure is deterministic, never "retry
later". Ratio-mode results decode the OUTPUT dimensions for the
descriptor (the request carried none); the card's square-placeholder
path covers an undecodable result.

## Provenance split in `<thread_attachments>`

The block's "directly visible to you" phrasing was false for
assistant-minted images: only user-row attachments are inlined into
the turn (`toVeniceMessage`), while generate/edit outputs hang on
assistant rows. A vision model told it could see pixels would fabricate
edits from the filename instead of calling `analyze_image`. The block
now splits by **message role** (`messages.role` projected through
`listAttachmentSummariesForThread` into `ThreadAttachmentSummary.posted_by`):
user uploads keep the "directly visible" wording, assistant-minted
images get their own line - attached to an earlier reply, not visible
inline, analyze first. Role, not filename prefix: a user upload named
`edited-sunset.png` is a user image.

## Gotchas

- **Edit before upscaling.** An upscaled output can exceed the edit
  endpoints' input caps (pixels and bytes). The tool schema
  descriptions tell the model to edit first, and the QA use case
  exercises the failure modes.
- **`firered-image-edit` latency is volatile** (observed 15s to
  170s+ under provider load). The 180s bound turns a hang into a
  clean tool error the model can retry once. The per-attempt bound
  is 180s; the turn-level wall deadline is 380s, so a turn with
  two slow
  edits can still hit it. Degradation is clean
  at every step; if slow turns become common, the fix is a
  smaller bound (fail fast instead of holding the turn to the
  wall deadline), not a larger one.
- **The response conversion must never block the event loop.** The
  2026-11-03 turn deaths ("live stream disconnected mid-turn" at
  ~60s, no attachment) were NOT provider latency alone: the old
  per-character base64 expansion of a multi-MB response blocked the
  edge isolate's event loop for minutes (a 64MB pass exceeded 230s),
  starving the 15s liveness heartbeat (the orchestrator's
  `stream_heartbeat_at` stamp, refreshed every 15s - see
  `./chat.md`). The server's 60s-staleness probe then judged the
  still-running turn dead, and the cron sweep's cleanup nulled
  the heartbeat column mid-op. Because the beat write only ever
  writes while the column is still set, that null permanently
  silenced the heartbeat.
  `base64FromBytesChunked` yields between slices, keeping the
  heartbeat serviced through any conversion. Full diagnosis:
  `./plans/upscaler-liveness-image-models-plan.md` (M2 findings).
- **Local dev stack + uploaded images.** Chat inlines user images as
  signed URLs pointing at `127.0.0.1:54321`, which Venice cannot
  fetch - any turn carrying an upload 400s locally (fine in prod).
  To exercise the image tools locally, generate first and edit the
  generated image; the tools themselves are unaffected (service-role
  download, base64 to Venice).
- **422 is a content-policy rejection**; the helper's message tells
  the model to rephrase or relay. Venice may also flag a violation
  via header on a 200 - checked defensively since the check is free.

## Tests

- `supabase/functions/tests/venice-image-edit.test.ts` - wire shapes,
  binary parsing, 422/429 mapping, raw-base64 discipline.
- `supabase/functions/tests/image-op-tools.test.ts` - tool behavior
  against a fake admin client and stubbed fetch: model resolution,
  cap backstop, miss/expired diagnostics, pre-flight refusal, wire
  encodings, envelope shape.
- `supabase/functions/tests/price-cap.test.ts` - the inpaint and
  upscale cap checks (403 / within / unpriced / inert / fail-open).
- `tests/edit-image-catalog.test.ts`, `tests/edit-image-picker.test.ts`,
  `tests/edit-image-models-catalog.test.ts`, `tests/price-caps.test.ts`,
  `tests/user-settings.test.ts` - the browser half.
- `docs/qa/use-cases/image-editing.md` - the manual pass, with the
  environmental limits.
