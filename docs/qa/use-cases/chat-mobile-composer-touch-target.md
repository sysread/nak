# Chat: mobile composer taps near the send button don't send

## Covers

- The expanded mobile composer's bottom dead zone: extra
  `padding-bottom` on `.composer-textarea` inside the
  `max-width: 720px` media query in `src/styles.css`, which keeps
  cursor-move taps aimed at the last line of a draft from landing
  on the send button below it.

## Preconditions

- A real phone (touch + fingertip drift is the point of this case;
  desktop emulation can verify the layout half but not the
  mis-tap behavior).
- Signed in, with a conversation open.

## Steps

1. Tap the composer so it expands, and type a draft long enough
   that the last line sits near the bottom of the box.
2. Aim at the last line of text and tap slightly below it, as if
   moving the cursor to the end of the draft.
3. Repeat the tap, drifting lower each time, approaching the send
   button.
4. Tap the send button deliberately (draft should send).
5. Blur the composer (tap elsewhere) and observe the collapsed
   bar.

## Expected

- (2-3) The caret moves to the end of the draft and the message
  does not send - the taps land in the textarea's bottom padding,
  not on the send button.
- (4) A deliberate tap on the send button still sends normally.
- (5) The composer collapses to a single line with no stranded
  dead space.

## Cleanup

None - the case mutates no data beyond a sent draft (delete the
test thread if you like).

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-12-15 | desktop emulation (Playwright, 390px viewport) | composer-touch-target worktree (pre-push) | P (layout half) | Expanded composer computes ~35px bottom padding (2.25rem), collapsed ~8px; synthetic taps 10px and 3px above the textarea's bottom edge landed in the textarea with the caret at the end of the draft and zero send-button clicks; a deliberate send click still fired. Real-device touch verification pending - authored alongside the fix, no phone attached. |
