# chat-read-aloud

The "read this reply aloud" button on assistant messages and the
voice-selection setting behind it: a speaker toggle in the
assistant action bar that speaks the reply through the browser's
Web Speech API, plus a voice picker in Settings -> AI. Entirely
client-side; no backend surface. Covers the button's visibility
and toggle states, the speaking/cancel cycle, the picker's
graceful degradation, and the setting's persistence.

## Covers

- The read-aloud toggle in AssistantBody's action bar
  ([speech](../../dev/speech.md), `src/lib/ui/speech.ts`,
  `src/components/AssistantBody.svelte`)
- The voice picker in the AI pane
  ([settings](../../dev/settings.md), `src/screens/Settings.svelte`)
- The `speechVoiceUri` settings round trip
  (`src/lib/supabase/types/settings.ts` coercer,
  `persistSpeechVoiceUri` in `src/lib/app-state/settings.ts`)

## Preconditions

- Local stack running via `mise run dev-start`; signed in as
  `dev@nak.local` / `devpass123`.
- A conversation with at least one settled assistant reply
  (any past conversation works; the button never appears on the
  in-progress streaming bubble).
- A browser with OS voices installed (macOS ships voices by
  default). A headless or audio-less browser may report zero
  voices - the picker degrades to hidden; see Expected.

## Steps

1. Open the conversation and hover an assistant reply. Find the
   speaker button in its action row, between the copy button and
   the sources toggle.
2. Click the speaker. Listen.
3. While it is reading, click the same button again.
4. Click the speaker once more and, while it reads, navigate to a
   different conversation.
5. Open **Settings > AI** and scroll to **Read replies aloud**.
   Open the voice dropdown and count the options. Pick a
   non-default voice.
6. Return to the conversation and read another reply. Then pick
   **Browser default** in Settings and read once more.
7. Reload the page, open Settings > AI again, and check the
   picker's selected value.
8. (Degradation arm) If available, open the app in a browser or
   profile with no speechSynthesis API (or with zero OS voices)
   and observe the assistant action row and the AI pane.
9. Check the action row in both light and dark color modes
   (Settings > Appearance), with the reading active.

## Expected

- Step 1: the speaker button renders on every settled assistant
  reply with visible text - including rows streamed by a tool
  round (the tool-group bubble) - and not on user messages. On a
  browser without speechSynthesis it renders nowhere.
- Step 2: the browser speaks the reply's words. Code blocks are
  skipped, links read as their visible text, citation markers are
  silent. The button shows the pressed treatment and its glyph
  changes to a stop square.
- Step 3: the reading stops immediately and the button reverts to
  the speaker glyph.
- Step 4: switching conversations stops the reading (the row
  unmounted). Returning shows the idle speaker glyph on both
  replies.
- Step 5: the dropdown lists "Browser default" plus this device's
  voices (name + language tag). If the device reports no voices,
  the whole "Read replies aloud" section is hidden instead of
  showing a dead control.
- Step 6: the non-default pick reads in the chosen voice; the
  Browser-default pick reads in the system voice.
- Step 7: the picked voice survives the reload (stored on
  `profiles.settings.speechVoiceUri`; check the stored blob in the
  Supabase studio if in doubt). A voice saved on another device
  that this device lacks shows as "Saved voice (not on this
  device)" and reads in the default voice.
- Step 8: no speaker button in the action row, no "Read replies
  aloud" section in Settings - the feature degrades to nothing,
  never to a dead control.
- Step 9: the speaking-state treatment (pressed button) is legible
  in both color modes.

## Cleanup

- None. Reading is ephemeral; the voice pick is a normal settings
  value (clear it by picking **Browser default** if you want the
  account back to untouched).

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-12-19 | local dev-start stack | dcbd1f81 | P P P P P P P - P | Playwright-driven, real engine (headless Chromium bridges to 180 macOS voices). 1: speaker button on all settled assistant replies incl. the tool-group bubble, positioned between Copy and Sources. 2: engine reports speaking=true; utterance captured via a patched speak shows markdown-stripped text and the assigned voice; pressed state + stop glyph applied. 3: cancel reverts button and engine. 4: switching conversations stops the read (unmount-cancel). 5: 181 options (Browser default + 180 voices, "Name (lang)" labels). 6: picked Albert (en-US); captured utterance carries that voice; Browser default resets. 7: pick survives reload; `profiles.settings.speechVoiceUri` confirmed via psql; hydration shows the saved voice selected. 8 (no-API degradation arm) not run - no voiceless browser available here; the gate is unit-covered (tests/speech.test.ts). 9: pressed treatment legible in light and dark (screenshots). Dev account left as found: setting cleared to Browser default, color mode back to system. |
