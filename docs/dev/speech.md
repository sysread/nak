# Read aloud (speech)

The "read this reply aloud" button on assistant messages and the
voice-selection setting behind it: the user can have any settled
assistant reply spoken out loud through their device's own voice.

## Role in the app

Text-first MVP, entirely CLIENT-SIDE. Venice exposes no TTS surface
(its model catalog is text/image/inpaint only), so everything rides
the Web Speech API (`window.speechSynthesis`): zero backend, no
edge-function change, no schema change. Nothing about message
storage or the chat UI shape changes - the button is the only
trigger, and the feature never speaks unprompted (no auto-read of
arriving replies).

Two surfaces:

- **The read-aloud toggle** in an assistant message's action bar
  (next to Copy). Click to speak, click again to stop. The glyph
  swaps between speaker and stop while reading.
- **The voice picker** in Settings -> AI ("Read replies aloud"): a
  plain select over the OS voice list, with a "Browser default"
  entry. Auto-applies like every AI-pane control.

## Files

- `src/lib/ui/speech.ts` - all the TTS mechanics as pure
  UI-behavior primitives: the support gate (`isSpeechSupported`),
  the OS voice list (`listVoices`, `subscribeVoicesChanged`), the
  saved-voice resolution (`pickVoice`,
  `pickerOptionsWithFallback`), the speak/stop pair (`speakText`,
  `cancelSpeech`), the interruption signal (`onSpeechInterrupted`),
  and the markdown-to-speech reducer (`speakableText`). Unit-tested
  in `tests/speech.test.ts` (node environment; the tests stub the
  `speechSynthesis` global - no jsdom registration needed).
- `src/components/AssistantBody.svelte` - the toggle button in the
  action bar, plus the per-row `speaking` rune, the click handler,
  and the two lifecycle effects (unmount-cancel, interrupted-reset).
  The button reads the account's voice choice straight off
  `app.speechVoiceUri`.
- `src/lib/ui/assistant-body.ts` - `readAloudTitle`, the
  toggle-state label transform (same file as the other action-bar
  label helpers).
- `src/screens/Settings.svelte` - the "Read replies aloud"
  subsection in the AI pane: support gate, the voiceschanged
  subscription that refreshes the option list, and the
  auto-apply pick handler (shared `modelError` line).
- Settings plumbing, following the standard field pattern:
  `speechVoiceUri` in `UserSettings` + `coerceSettings`
  (`src/lib/supabase/types/settings.ts`), the patch arm in
  `updateSettings` (`src/lib/supabase/settings.ts`), and the
  app-state field + `persistSpeechVoiceUri` + hydration
  (`src/lib/app-state/*`, re-exported by `src/lib/state.svelte.ts`).

## Data model

One optional settings key: `profiles.settings.speechVoiceUri` - the
`SpeechSynthesisVoice.voiceURI` of the OS voice to use. Absent (or a
value that doesn't resolve on the current device) means "browser
default" at speak time. The voice LIST is per-device even though the
choice follows the account; the picker surfaces a stale saved value
with a "Saved voice (not on this device)" placeholder option rather
than silently reading as default. No schema change - the settings
JSONB absorbs it via the standard coercer + merge RPC.

## Contracts

- `isSpeechSupported()` - the feature gate, same posture as the
  other optional browser surfaces (`'speechSynthesis' in window`).
  Every surface renders nothing when this is false.
- `speakText(text, voiceUri, handlers)` - cancels any running read
  first (the engine is page-global and one-utterance-at-a-time; a
  second speak would otherwise queue instead of replace), strips the
  markdown via `speakableText`, and refuses (returns false) when
  there's no engine or nothing left to speak. Handlers fire from the
  utterance's own end/error events.
- `onSpeechInterrupted(cb)` - fired when active speech is canceled
  or preempted by a newer read. The spec fires no end event for a
  canceled utterance, so without this signal a preempted button
  would stick on "stop".
- `speakableText(markdown)` - display-side only; message storage is
  untouched. Drops fenced code blocks, citation superscripts, and
  syntax markers; keeps link labels and image alt text.

## Interactions with other features

- **Chat** - the button lives in AssistantBody's action bar; the
  component reads `app.speechVoiceUri` (set by Settings) at click
  time. No chat-loop or streaming involvement - only settled
  assistant rows offer the button (the streaming bubble is a
  different render path that doesn't include it). See `./chat.md`.
- **Settings** - the AI pane owns the voice picker and persists the
  choice through the standard auto-apply + rollback contract. See
  `./settings.md`.

## Gotchas

- **The voice list populates asynchronously.** Chromium and Safari
  return `[]` from an immediate `getVoices()` and fire
  `voiceschanged` when the real list arrives (Safari only starts
  that population after a first `getVoices()` call). The Settings
  picker subscribes and re-reads on the event; the section stays
  hidden until the list is non-empty, so a browser with zero voices
  ever gets nothing rather than a dead control.
- **Long utterances may truncate.** Some engines cut a single
  utterance at a length or time ceiling (Chromium has historically
  truncated multi-minute reads). Chunking long text into sequential
  utterances is deliberately NOT in the MVP - the user presses stop
  and reads the rest.
- **A canceled utterance fires no end event.** The interrupted
  signal exists for this; both the stop click and a newer read go
  through it. Don't rely on `onend` alone to reset toggle state.
- **The read stops when the row unmounts.** Thread switches and
  regenerate replacements tear the utterance down with the card -
  a voice left speaking with no visible stop control is a trap.

## Where to go next

- `./chat.md` - the screen that renders AssistantBody and the
  action bar's other controls.
- `./settings.md` - the persistence contract the voice choice rides.
