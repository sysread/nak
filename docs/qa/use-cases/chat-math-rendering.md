# Chat math rendering: KaTeX renders inline and block math in messages

## Covers

The chat message markdown pipeline's math path: `marked-katex-extension`
renders `$...$` inline and `$$...$$` block math through KaTeX
(`src/lib/markdown.ts`), the generated HTML survives the DOMPurify
allowlist (`class` + `style` attributes), and the rendered math is
readable across all four theme arms (light/dark x soft/terminal) at
mobile (390px) and desktop widths. Dev notes:
[architecture](../../dev/architecture.md).

## Preconditions

- A dev stack serving the code under test. KaTeX renders entirely
  browser-side, so the stack only needs to serve the Vite bundle and
  sign-in; a stack from any checkout works for THIS case as long as
  the screenshots' commit matches the code being proven (record the
  Vite cwd / served bundle in the results row).
- Signed in as the dev user (`dev@nak.local`).
- A thread containing (or a composer prompt that produces) math in
  both forms. Direct DB insert of an assistant message is the
  reliable path - the model does not reliably produce math unprompted.

## Steps

1. Seed (or send) a message containing:
   - inline math: `$E = mc^2$` inside a sentence;
   - block math: `$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$`;
   - malformed math: `$\\frac{1}{$` (must inline-render an error
     glyph, not break the message);
   - a dollar amount: `the cost was $5` (must render as plain text,
     not math).
2. Open the thread at 390px viewport in each theme arm: light/soft,
   dark/soft, light/terminal, dark/terminal.
3. Repeat at desktop viewport (1280px), light/soft.
4. Screenshot each arm; compare the AFTER set against the BEFORE
   baseline when the KaTeX version changed.

## Expected

1. Inline math renders as a KaTeX span (wrapper
   `<span class="katex">`), typeset - not literal `$E = mc^2$`.
2. Block math renders as a centered display equation
   (`katex-display`), horizontally scrollable if wider than the
   bubble.
3. Malformed math shows KaTeX's error rendering (the source text in
   red), and the rest of the message survives.
4. `$5` stays plain text.
5. No arm shows clipped, overflowing, or invisible math; font-size
   bump (1.05em) applies.

## Cleanup

Delete any thread created for the run (id prefix `ZZQA` recommended).

## Results log

| Date | Environment | Commit | Results | Notes |
|------|-------------|--------|---------|-------|
| 2026-12-31 | local :5173, main checkout (katex 0.16.45 baseline) | 4e7e5d69 | Steps 1-4: 4/4 PASS | BEFORE baseline for campaign W4 (katex 0.19.6 upgrade). Seeded assistant message (DB insert) with inline `$E=mc^2$`, block integral, malformed `$\frac{1}{$`, plain `$5`. DOM: 3 `.katex` spans, 1 `.katex-display`, 1 `.katex-error`, `$5` plain. All 5 arms (4 themes @390px + desktop 1280) typeset correctly, no clipping. Screenshots: `scratch/qa-artifacts/upgrade-w4/before-*.png`. |
| 2026-12-31 | local :5174, worktree upgrade-w4-katex (katex 0.19.6) | e65688ba | Steps 1-4: 4/4 PASS | AFTER for campaign W4. DOM identical to baseline (3/1/1, `$5` plain). katex glyph classes still `mord` (0.18's `katex-` prefixing hit the layout-class list only); 53 styled descendants survive the DOMPurify allowlist; lazy-load on first `$` re-render cycle intact. Rendering pixel-equivalent to baseline across all 5 arms; console 0 errors 0 warnings (strict-mode `symbolNotInFont` warnings absent for our content). Screenshots: `scratch/qa-artifacts/upgrade-w4/after-*.png`. |
