# Wiki article markdown export: copy-as-markdown and download-as-markdown

## Covers

The article header's two export buttons (Copy as Markdown, Download
as Markdown), added alongside Edit / Ask agent to update / Delete in
the article action bar
([dev: wiki](../../dev/wiki.md) - the `wiki-export.ts` Files entry;
[user: wiki](../../user/wiki.md) - Taking an article out as
Markdown). Both consume the same `buildArticleMarkdown` projection
the Records ZIP's `article.md` entry uses: H1 title (when the body
does not open with one), a `## Contents` outline when the body has
two or more headings, then the body.

## Preconditions

- Local stack up (`mise run dev-start`), signed in with the dev
  login.
- A wiki article with two or more headings, at least one nested
  (`##` under `##` is enough; `###` under `##` exercises nesting),
  and duplicate heading text to exercise the slug uniquifier. If the
  wiki has none, seed one:

  ```sql
  insert into wiki_articles (id, user_id, title, content)
  values (gen_random_uuid(),
          (select id from auth.users limit 1),
          'QA Markdown export probe',
          E'Intro prose.\n\n## Setup\n\nsteps\n\n### Water\n\nml\n\n## Baking\n\ntime\n\n## Intro dup\n\na\n\n## Intro dup\n\nb')
  returning id;
  ```

- A heading-less article (or one with a single heading) to check the
  no-Contents arm of the gate.
- Clipboard verification needs a real (non-headless-permission-less)
  browser context with clipboard permissions granted.

## Steps

1. Open the article. In the action bar (the row with Edit / Ask
   agent to update / Delete), find the two new icon buttons: the
   two-pages copy glyph and the floppy-disk save glyph.
2. Click the copy button, then read the clipboard
   (`navigator.clipboard.readText()`).
3. Click the download button and capture the browser download.
4. Compare the clipboard text and the downloaded file byte for byte;
   check the shape: title H1, `## Contents` with one
   `[heading](#slug)` link per heading (children indented two
   spaces), duplicate headings getting `-2` suffixed slugs, body
   after the outline.
5. Open the downloaded file in a GitHub-style markdown renderer and
   confirm the Contents links jump to their headings.
6. Open the heading-less article and repeat step 2: the payload
   should have no `## Contents` block.
7. Click the Records header's **Export all** (ZIP) button and check
   `article.md` inside the ZIP carries the same Contents projection.
8. Repeat steps 1-3 across the four theme arms
   (light/dark x soft/terminal): both glyphs legible, aligned with
   the bar's other icon buttons.

## Expected

- (2) The clipboard holds the full document: `# <title>`, blank
  line, `## Contents`, blank, the nested link list, blank, the body.
  Heading text is stripped of inline markdown characters.
- (3) The download is a single `<article-slug>.md` file.
- (4) The two payloads are identical.
- (5) The links resolve on renderers that auto-generate heading
  anchors (GitHub, GitLab); elsewhere they degrade to plain text.
- (6) Fewer than two headings means no `## Contents` block - title
  then body only (the same two-heading gate the article view's ToC
  applies).
- (7) The ZIP's `article.md` is the same projection the buttons emit
  (one builder, no second copy of the composition).
- (8) No theme arm clips, hides, or misaligns either button.

## Cleanup

- Delete the seeded article and its records:
  `delete from wiki_articles where title = 'QA Markdown export probe';`
  (records cascade; verify if unsure).
- Remove downloaded artifacts (they live outside the repo).

## Results log

| Date | Env | Commit | (2) | (3) | (4) | (5) | (6) | (7) | (8) | Notes |
|------|-----|--------|-----|-----|-----|-----|-----|-----|-----|-------|
| 2026-12-30 | local stack (wiki-copy-md wt) | 98dba4cd+ | P | P | P | - | P | P | P | First run = the baseline (new surface, no prior shape). Clipboard read back the full title + Contents + body payload with the `#intro-dup-2` collision suffix; download landed `qa-markdown-export-probe.md` byte-identical to the clipboard; ZIP's `article.md` carries the same projection. (5) not rendered on a GitHub-style renderer - the anchor convention is asserted from the slugger's documented GitHub parity (`src/lib/markdown.ts` slugify comment), not verified in situ. Theme arms applied via the same three data-attribute writes `applyTheme` performs (settings-persistence path not exercised). Playwright context with clipboard-read/write permissions granted. |
