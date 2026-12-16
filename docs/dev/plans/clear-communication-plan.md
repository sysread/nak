# The clear-communication aggregate block + wiki self-heal

Status: IMPLEMENTED on this branch (2026-12-16 - M1 263c8922, M2
c3b3b318, M3 dc99f4e3 + the QA-rows commit; QA executed and logged
in docs/qa/use-cases/wiki-clarity-self-heal.md, chat-clarity.md,
and wiki-fleet.md). The permanent feature doc is
docs/dev/clarity.md; this file stays for the design rationale.

## SYNOPSIS

Upgrade nak's existing clarity baseline block - the positive
writing standard injected into the chat system prompt and the wiki
agents' prompts - into an aggregate variant of the thatch
clear-writing rule set. Extend the block to the wiki librarian (the
one wiki agent that does not carry it), and give the librarian an
explicit conformance step so existing wiki articles self-heal to
the standard through the background processes that already manage
the wiki.

One feature, not two: there is no cold-read editorial-reviewer
analog here. The prompt section (what thatch's clear-writing skill
teaches) plus the existing B8/B9 judge is the whole feature.

## BACKGROUND

All citations verified 2026-12-16 against main's tip (121f32a7);
the plan branch carries no code, so every citation below refers to
main's tree. An evidence audit (2026-12-16) re-checked each one.

- **The block exists and is single-sourced.**
  `CLARITY_BLOCK` (`supabase/functions/_shared/clarity.ts:32-41`)
  is eight positive-phrased rules. The module comment
  (`clarity.ts:11-31`) records the phrasing discipline: every rule
  names the trigger the model sees in the moment; the instructions
  never name a fault, because telling a model what NOT to do
  teaches it to do it (the rationale prose lives in
  docs/dev/clarity.md). The block ships to the chat prompt and the
  wiki-family prompts from this one definition.
- **Chat injection.** `src/lib/chat/system-prompt.ts:27` imports
  the block; `clarityBaselineBlock()` (`system-prompt.ts:34`)
  wraps it; the section list includes it only when `clarityEnabled`
  is on (`system-prompt.ts:518-521`).
- **Wiki-family injection, gated per user.** The autonomous wiki
  agent (`agents/wiki.ts:509,1107`), the records-extraction agent
  (`agents/wiki_records.ts:430-431`), and the per-article manual
  agent (`agents/wiki_manual.ts:278,485`) each append the block
  when `claritySettingOn` (`clarity.ts:155-172`) reads the user's
  `clearWritingEnabled` setting as true.
- **The gap: the librarian carries no block.** A grep across
  `supabase/functions` for `CLARITY_BLOCK|claritySettingOn` shows
  no import in `agents/wiki_librarian.ts` - the librarian is the
  only article-MUTATING wiki agent without it. (The read-only
  wiki-recall sub-agent lacks the block too; its output is
  chat-side priming prose, out of scope - see D1.) The librarian
  is the one agent that reads the wiki AS A WHOLE (docs/dev/wiki.md,
  "the wiki librarian") - exactly the vantage a self-heal pass
  needs.
- **The librarian's review body.** One prompt builder
  (`buildWikiLibrarianPrompt`, `wiki_librarian.ts:1129`) with two
  variants: the standard numbered-step sweep body and the
  custom-instructions variant (user instructions swap the
  workflow; the chat-dispatched librarian is always the custom
  variant - docs/dev/wiki.md, "Librarian chat dispatch"). The
  standard body's steps run per-article local work (duplicate
  detection, misattribution, stale facts, subject boundaries)
  before the global from-scratch reorganisation step
  (`wiki_librarian.ts:825-830`).
- **Guards the heal must respect.** Favorite-locked articles are
  skipped by the librarian (docs/dev/wiki.md, the favorite-lock
  guard; the prompt instructs the skip). Self-report verification
  counts `wiki_changelog` rows before/after every librarian run
  and annotates unverified edit claims (docs/dev/wiki.md, "Self-report
  verification"). The changelog's `chars_before`/`chars_after`
  columns surface deletions.
- **The phrasing test.** `clarity.test.ts:30-53` bans the tokens
  `don't`, `do not`, `never`, `avoid` (and kin) from the block and
  pins the standard's spine (`first sentence`, `One idea per
  sentence`, `say so plainly`). Any new rule must pass this scan.
- **What the block lacks from thatch's rule set.** The thatch
  clear-writing standard carries rule families the block's eight
  rules do not: fewer-claims-never-denser; character-as-subject
  and action-as-verb (passive voice erases the actor); literal
  phrasing over compressed idiom; calibrated verdicts (state only
  the confidence the evidence supports); no process narration
  (state the thing, not the plan to say it); and a
  clarity-wins-conflicts meta rule. Four of the six have a
  detection-side twin in `FAULT_CATALOG` (`clarity.ts:46-107`:
  hidden actor, compressed idiom, buzzword, unhuman phrasing) -
  the judge can name those faults, but the instructions never
  teach the wanted behavior. The other two (calibrated verdicts,
  process narration) have no detection class at all.

## DECISIONS

- **D1 - One feature.** The deliverable is the prompt standard plus
  self-heal. No cold-read reviewer agent, no new judge, no new
  scored check. The existing B8/B9 judge keeps its own scope.
- **D2 - Upgrade `CLARITY_BLOCK` in place; keep the single
  source.** `supabase/functions/_shared/clarity.ts` stays the one
  definition. Chat and wiki imports do not change. The rules are
  merged, not stacked: two of the six new rule families fold into
  existing rules, landing the block at 14 one-sentence rules
  (8 -> 14; measured today at 191 words, so ~350 after). It rides
  every chat turn and every gated agent run; its size is a
  per-turn token budget.
- **D3 - The librarian gains the block plus one conformance
  step.** The block rides both prompt variants (a standing
  standard, like the anti-name-fabrication rules). The conformance
  sweep step rides the STANDARD body only: a new numbered step
  before the from-scratch reorganisation step, slotting with the
  per-article local passes. The custom-instructions variant keeps
  the user's instructions as the run's whole agenda - a standing
  conformance sweep there would hijack a directed run.
- **D4 - The heal is prose-shape-only.** The conformance step
  rewrites sentences that fail the standard and leaves everything
  else byte-identical. Facts, date markers, the encyclopedic
  third-person register, and the "preserve facts unless explicitly
  contradicted" discipline all dominate the standard: the block
  governs sentence shape, never content. A fully conformant
  article is a no-op. Locked articles stay skipped. Wiki RECORDS
  (the dated one-liners) are out of scope - the heal targets
  article bodies.
- **D5 - No new background surface.** No new cron job, route,
  claim column, or sweep. The librarian's existing cadence (12h
  per user, `wikiLibrarianEnabled`) IS the healing driver, and
  healing is gradual and PARTIAL by design (the per-run scope is
  D8): faults visible in an article's list excerpt heal first,
  as do all articles the pass opens for any other step; deeper
  mid-article prose heals when a later pass opens the article.
  A quiet corpus converges over days of sweeps; a large muddy one
  converges on a weeks scale (each run reads only what its
  20-round cap allows). The autonomous
  agent and the chat model's direct wiki writes conform
  transitively (the block is in their prompts) but do not heal
  untouched articles.
- **D6 - The second-guess gate covers the full standard: the
  judge's catalog grows by the two missing classes (revised
  2026-12-16 after Jeff's question).** The clarity judge (B8)
  already exists - the batched decision call after each reply
  scores clarity and smoothing, and a failing score fires the
  rewrite. It detects four of the six new rule families through
  existing catalog entries (hidden actor, compressed idiom,
  buzzword, unhuman phrasing). The two blind spots gain catalog
  entries: "announced not stated" - the reply narrates what it is
  about to explain instead of stating it - and "overstated
  confidence" - a flat claim where the evidence supports only
  "should" or "likely". The judge's criteria reference the
  catalog by name, so the entries ride without wiring changes;
  the rubric levels and thresholds stay.
- **D7 - Gating: ride the existing `clearWritingEnabled` toggle
  (CONFIRMED by Jeff, 2026-12-16).** The toggle keeps gating all
  three layers it gates today; the upgraded block and the
  librarian's conformance step ride the same gate everywhere. The
  alternative - decoupling the block to always-on while the judge
  stays gated - was considered and rejected: it touches the
  shipped settings contract (docs/dev/clarity.md: "gates all three
  layers"), the Settings copy, and three agents' gating code, for
  no functional gain in a single-user app where the user wants the
  standard on. Flipping the toggle once achieves the same state.
- **D8 - The heal's per-run scope is bounded and rides data the
  librarian already fetches.** A librarian run is capped at 20
  tool rounds and cannot read 500 full article bodies, so the
  conformance step triages: (a) any article the pass opens for
  another step gets its prose checked while it is open; (b) the
  article LIST's 400-char excerpts (already fetched every run)
  are the triage signal - the excerpt shows an article's opening,
  where answer-first and lead-paragraph faults live - and an
  excerpt that shows a standard violation earns the article a
  full read and a heal; (c) at most two further conformance-only
  opens per run. Faults deeper than any excerpt shows and no
  other step surfaces wait for a future pass; that is the
  accepted bound of D5's convergence claim.

## THE CHANGE

### The aggregate block (M1)

Extend `CLARITY_BLOCK` with the missing thatch rule families,
re-phrased to the block's discipline (positive, trigger-naming,
one sentence each). Draft prose, for review:

- Keep the actor in the sentence: name who did what.
- Prefer the literal sentence over the compressed shorthand:
  "works on both Linux and macOS", not "cross-platform capable".
- Match the claim's strength to the evidence: flat statements for
  what you verified; "should" or "likely" for what you infer.
- Give the content itself; a brief signpost may open ("two options
  below"), and the tour of what you are about to say stays out.
- When the user asks for a particular style (a joke, a poem, a
  formal tone), write in that style and keep the meaning findable
  in one pass.
- When two instructions about how to write conflict, the one that
  keeps the reader moving wins.

Folded into existing rules:

- "Match length to the idea" gains: shorten by cutting whole
  sentences the reader can spare, and keep every surviving
  sentence's full grammar.
- "Common words over impressive ones" gains: use names the reader
  can find again - words from the code, the docs, or standard
  usage.

The judge's side, same milestone: `FAULT_CATALOG`
(`clarity.ts:46-107`) gains the two classes the block newly
teaches - "announced not stated" and "overstated confidence" -
one test string each, so the second-guess gate scores the full
upgraded standard (D6).

### The librarian (M2)

- `agents/wiki_librarian.ts`: import the block; append it in
  `buildWikiLibrarianPrompt` for both variants (mirroring
  `wiki_manual.ts:278`). The sweep tick and manual run read the
  user's setting via `claritySettingOn` and pass it through (the
  chat-dispatched path passes the chat user's setting the same
  way).
- The standard body gains a conformance step (draft prose):
  while reviewing, bring prose that fails the writing standard
  (appended below) into conformance. Scope, per D8: check the
  prose of every article you open for another step; open any
  article whose list excerpt shows a violation of the standard;
  at most two further conformance-only opens this run. Heal =
  rewrite the prose that fails and leave everything else
  byte-identical. The standard governs prose shape - sentences,
  paragraphs, and what leads - and never the facts, date markers,
  or record references; section titles and article scope stay
  with the from-scratch step. The encyclopedic third-person voice
  stays. A conformant article gets no edit. Locked articles are
  already skipped upstream. ("Standard body" throughout this plan
  means the sweep prompt variant, not the writing standard.)
- The new step slots after the subject-boundaries step and before
  the from-scratch step, renumbering the later steps. Four
  step-number cross-references move with it: the two "step 7b"
  mentions in the discipline block and the stale-facts step
  (`wiki_librarian.ts:624,816`), "not step 6" (`:939-940`), and
  "(step 7)" (`:960`). The fifth cross-reference, "same as step 5"
  (`:917`), stays correct - the new step comes after step 5 - and
  needs verifying at implementation, not editing.
- The "five-step" naming in `wiki_librarian.ts:19,459,1133`,
  docs/dev/wiki.md (`:233,620,711`), and
  `wiki_librarian.test.ts:11,79` updates to match the grown body.

### Docs and QA (M3)

- `docs/dev/clarity.md`: the baseline-block section gains the
  aggregate source (the thatch clear-writing rule set), the
  librarian coverage, and the self-heal contract; the judge's
  fault catalog gains the two new classes; the doc also
  gains an Interactions section pointing at wiki.md (it has none
  today - the ledger convention is both sides).
- `docs/dev/wiki.md`: the librarian's prompt/contracts sections
  gain the block and the conformance step; the Interactions ledger
  points at clarity.md and names the embeddings coupling a heal
  carries: every heal save fires `clear_wiki_embedding_on_change`
  and the backfill re-embeds the article.
- `docs/user/clear-writing.md`: the user-facing description gains
  the wiki story - the standard governs article prose too, the
  librarian's background passes bring existing articles into
  conformance (including prose you wrote yourself), and favoriting
  an article is the opt-out: a locked article is never
  agent-edited, heal included.
- The Clear-writing toggle's copy (`TOGGLE_NOTICES.clearWriting`,
  `src/lib/ui/settings.ts:70-73`) describes only reply scoring and
  rewrites, on BOTH lines - and with D7 the off state now also
  stops article conformance. Both notices gain the wiki story:
  on = the standard shapes replies and article prose, and the
  librarian's passes heal existing articles; off = scoring stops,
  nothing is rewritten, articles stop being conformed.
- The dev-tree index stays honest: `docs/dev/settings.md:52`
  (the Clear-writing opt-in description) and the clarity line in
  docs/dev/README.md gain the wiki scope in one clause each.
- New QA use case `docs/qa/use-cases/wiki-clarity-self-heal.md`:
  seed a deliberately muddy article (local SQL), run the librarian
  from the Wiki panel's sparkles button with no instructions,
  verify the body conforms, the facts and date markers survive,
  the changelog row lands, and a locked article stays untouched;
  a step verifies both toggle notices render the new story (there
  is no settings QA use case today - this use case owns the
  toggle-copy check). Results row per run (date, environment,
  commit, P/F per step). The block's content change also re-runs
  the chat-clarity use case's arms, and the wiki-fleet use case
  gains a fresh results row (the same librarian surfaces are
  touched).

## TESTS

Written with each milestone, before the code that satisfies them
where the shape allows:

- `supabase/functions/tests/clarity.test.ts`: the wanted-spine
  list gains one phrase per new rule; the catalog pins gain the
  two new class names; the banned-token scan stays green (the
  draft prose above is written to pass it).
- `supabase/functions/tests/wiki_librarian.test.ts`: the block is
  present in both variants when the setting is on and absent when
  off; the conformance step is present in the standard body and
  absent from the custom-instructions variant; the fact-immutability
  and no-op pins; and a stubbed-client pin on the run-level
  wiring (the sweep tick reads the user's setting and passes it
  into the builder - the wiki fleet has no such pin today).
- `tests/system-prompt.test.ts` and the wiki/wiki_manual/wiki_records
  suites: re-verify any exact-text pins against the new block
  (grep at implementation time; the wanted-spine phrases above are
  chosen to survive).

## RISKS

- **Per-turn prompt budget.** The block roughly doubles. Accepted:
  it is the feature's point, and the merge-not-stack discipline
  keeps it near ~350 words. The block's size is watched in the
  clarity doc if it grows again.
- **Healing churn.** The librarian could rewrite articles that are
  already fine (changelog noise, wasted sweep time). The step's
  no-op clause and the "sentences that fail" scope are the
  mitigation; the changelog's size-delta chips make overreach
  visible.
- **Fact loss in a heal.** A clarity rewrite that drops a fact is
  the worst failure this feature can cause. The guards: the
  fact-immutability clause (prompt-level), the self-report
  verification (count-level), and the chars_before/chars_after
  chips - a weak third, since a fact-for-fact swap is
  delta-invisible; the chips catch gross overreach only.
- **Embedding churn.** Every heal save fires
  `clear_wiki_embedding_on_change` and the backfill re-embeds the
  article, so a heal-heavy early sweep drops and rebuilds
  embeddings for every article it touches. Bounded by the
  backfill's claim-RPC drain; named here so the cost is a known
  one.
- **Rewrite over-fire from the wider catalog.** The clarity judge
  can flag two fault classes it was blind to, so rewrites may fire
  more often; ordinary unpolished replies already score near the
  1.5 threshold (a 2026-11-20 offline scoring of a real prod
  thread found 1.28-1.44). Watch the chip score distribution after
  landing and walk `REWRITE_SCORE_THRESHOLD` if it over-fires;
  the B9 smoothing retune (1.5 -> 1.3) is the precedent.
- **Register collision.** The block's chat-directed phrasing
  ("your first sentence") rides encyclopedic prompts today;
  the conformance step's register clause (third-person stays)
  handles the heal direction. Re-phrasing the block itself for
  register-neutrality is out of scope.

## OPEN QUESTIONS

None open. D7 (gating) was the one fork and Jeff confirmed riding
the existing `clearWritingEnabled` toggle on 2026-12-16.
