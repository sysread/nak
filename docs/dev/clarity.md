# Clarity + the smoothing check

(Build labels: B8 = the clarity loop, B9 = the smoothing check
added on top of it, B10 = the per-user calibration layer. The
labels persist in code and test names.)

A settings-gated quality loop for Nak's own prose: the model writes to
the clear-writing standard from the start, and a reply that still
scores poorly on either of its two checks (clarity and
smoothing, described below) gets an automatic rewrite posted
below the original.

## The three layers

- **The baseline block** - a short, positive-phrased writing standard
  in the chat's system prompt (next to the persona/voice section)
and in the wiki agents' prompts. Every rule names the trigger the model
  sees in the moment ("your first sentence carries the answer"); no
  rule names an anti-behavior - telling a model what NOT to do
  teaches it to do it (the priming hazard this block is written
  to avoid). The B9 addition is the
  reality-check rule (correct a wrong premise plainly; the exception
  is a joke), derived from the Accuracy system prompt's anti-smoothing
  contract (the Accuracy prompt is the library prompt that
  demands straight talk) and shipped to every agent on the decision that
  honesty is a fleet property, not a personal style. The 2026-12-16
  **aggregate upgrade** grew the block from eight to fourteen
  rules, folding in the thatch clear-writing skill's remaining
  rule families (actor naming, literal phrasing over compressed
  idiom, confidence matched to evidence, no process narration, a
  requested-register exception, and a clarity-wins-conflicts meta
  rule). The block is defined once, in
  `supabase/functions/_shared/clarity.ts` (aliased into the
  browser's import path via `$shared`, the same mechanism
  `venice-stream.ts` uses). The wiki librarian carries the block
  in both of its prompt variants, plus a prose-conformance
  workflow step that brings existing articles into conformance
  (see [./wiki.md](./wiki.md)); the judge's `FAULT_CATALOG` grew
  the two detection classes the upgrade added ("announced not
  stated", "overstated confidence") so the gate scores the full
  standard.
- **The judge** - after the final streamed response commits, one
  batched
  decision call (`clef-api`) asks three questions: is the response
  primarily prose (`noul`), how clean is its writing (`clarity`
  score), and how free of sycophantic smoothing is its substance
  (`smoothing` score - the two scores are 0-indexed rubrics,
verified against the provider API's actual score fields). A deterministic mechanical scan (dashes, smart quotes,
  sycophancy openers, hedge words - code-block exempt) runs
  alongside; its findings are appended to the rewrite prompt
  when one fires, but they never trigger a rewrite alone. The BOUNDARY between the two scored checks:
  opener-level validation (a "great question" opener, a hedge word)
  is the clarity check's job; the smoothing check scores
  distortion of substance only (validating an unsupported claim,
  softening a failure, agreeing without checking). Obvious
  mutual joking is exempt from smoothing - both sides are
  playing, nothing is being smoothed.
  **The B10 dynamic layer**: the smoothing question's instructions
  gain a per-user calibration built by the samskara feature's
  summary-rebuild pass (samskara is Nak's instinct-forming
  feature; see [./samskara.md](./samskara.md)) - concrete tells
  for what smoothing looks like for THIS user. The fixed criteria are
  always included; the calibration only sharpens them, never
  weakens them (it must not validate a harmful premise just
  because this user likes it). Fail-open: no calibration yet
  (cold start), a stale one, or a failed rebuild runs the fixed
  rubric alone. See
  `./dynamic-smoothing-rubric-plan.md` and the samskara doc's
  `samskara_compound_summary` section.
- **The rewrite** - on a prose response, if a check's parsed
  score lands at or below its threshold (1.5 for clarity, 1.3
  for smoothing - on the 0-3 scale, that is between "multiple
  violations" and "minor"; smoothing's threshold is lower
  because its rewrite is the more disruptive intervention and
  it was firing too often), ONE streamed rewrite fires: a NEW assistant message below the original, assembled from
  exactly the failed checks' corrective instructions (clarity:
  the same facts plainer; smoothing: the facts as they are, with
  corrections stated directly; both: both instruction sets). The original is never hidden - the user
  reads both, and the rewrite's quality is visible against it. The original keeps a `clarity` JSON column
  (v2 shape: `{checks, failed, notice, rewrite_id}`) that carries
  the assistant-voiced notice (delivered to the browser via the
  row's update event, so it survives reloads) and the failed set that the next turn's prompt assembles its
  opening instructions from. Fail-open
  per check: a drifted or missing score means that check passed -
  a malformed API payload (wire drift) degrades the feature to
  clarity-only: a drifted check can never add its instructions
  to a rewrite. A v1-shape value maps forward on read with
  its stored notice preserved.

## Where it runs

Inside the streaming orchestrator's finalization, after the
original message's final commit and before the cleanup pass that
removes empty rows - the only slot where the rewrite's commit
can land before the stream's END event while the original's
commit stays untouched. Failure paths (timeout, cancel,
conflict, empty rewrite) delete the rewrite, clear the stored
`clarity` column, and end the turn
on the original: fail-open, byte-for-byte the pre-B8 behavior. The stage skips turns that replaced earlier messages (edits and
regenerations) and turns whose wall-clock budget is nearly
spent.

## Settings

`clearWritingEnabled` (AI pane, off by default) gates all three
layers - the single toggle covers both scored checks.

The second-thoughts reviewer (the feature that double-checks
replies) targets the rewrite automatically when one exists (it
reviews the turn's final row) - no sequencing code; with the
setting off, second-thoughts behaves exactly as before.

If a group
of users ever needs finer control, the recorded
escape hatch is a per-check toggle inside `clearWritingEnabled` -
not a per-user derived rubric (which could bless the user's
own bias).

## QA

[`chat-clarity`](../qa/use-cases/chat-clarity.md) - the clean, sloppy,
code, off, and failure arms, plus the B9 composite arms
(smoothing-only, both-fail, the per-check fail-open, the backfill
echo-drop arm, and the wiki embed arm).
[`wiki-clarity-self-heal`](../qa/use-cases/wiki-clarity-self-heal.md) -
the librarian conformance pass: the heal, the facts-survive arm,
the locked-article arm, and the toggle notices.

## Interactions

- **Wiki** (`docs/dev/wiki.md`) - the baseline block rides the
  autonomous wiki agent, the manual per-article agent, the
  record-extraction agent, and the librarian (all gated per user
  by `claritySettingOn`); the librarian's standard body adds the
  prose-conformance step, so background sweeps heal existing
  articles into conformance. Every heal save fires
  `clear_wiki_embedding_on_change` and the embedding backfill
  re-embeds the article.
- **Second thoughts** (`docs/dev/second-thoughts.md`) - the
  reviewer targets the rewrite automatically when one exists (the
  turn's final row); no sequencing code, and this feature's changes
  do not touch it.
- **Settings** (`docs/dev/settings.md`) - the single
  `clearWritingEnabled` toggle gates all three layers plus the
  librarian's conformance step; the toggle's notices name both
  the reply and wiki surfaces.
