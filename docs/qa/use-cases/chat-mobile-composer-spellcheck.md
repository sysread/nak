# Chat: mobile composer taps inside misspelled words place the cursor

## Covers

- The mobile composer textarea's spell-check opt-out
  (`spellcheck={composerIsMobile ? false : undefined}` in
  Chat.svelte). Chrome anchors a correction popup to red-underlined
  words - including half-typed ones - and that popup eats the next
  tap, so cursor-placement taps landed on suggestion buttons (or
  accepted a correction) instead of moving the caret. Without the
  spell-check underline the popup never exists and taps always
  reposition the cursor.

## Preconditions

- A real phone (the popup is browser chrome; desktop emulation
  verifies the attribute binding but cannot reproduce the popup).
- Signed in, with a conversation open.
- Chrome on Android (the reported environment; worth one iOS pass
  since the attribute is set on both).

## Steps

1. Type a draft containing a misspelled word (e.g. "burocrat") and
   an unfinished trailing word (e.g. "the quick brown fo").
2. Tap inside the misspelled word to place the cursor there.
3. Correct the word by retyping.
4. Open the same thread on desktop and confirm spell-check markers
   still appear there.

## Expected

- (2) No correction popup appears; the caret lands inside the word
  on the first tap.
- (3) The correction types cleanly; no suggestion is applied by
  accident.
- (4) Desktop keeps its spell-check underline and right-click
  corrections - the opt-out is mobile-only.

## Cleanup

None - the case mutates no data beyond a sent or discarded draft.

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-12-15 | local gate only (svelte-check; stack down, no device) | pre-push worktree | not run (device) | Authored alongside the fix. Attribute binding validated by svelte-check + Svelte attribute semantics; the popup-suppression behavior itself needs a real phone - no device attached in the authoring session. |
