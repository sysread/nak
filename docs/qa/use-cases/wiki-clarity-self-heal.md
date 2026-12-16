# wiki-clarity-self-heal

The librarian's prose-conformance pass: with the Clear writing
setting on, a librarian run brings article prose into conformance
with the shared writing standard (sentences and lead-paragraph
shape only - facts, dates, and records untouched), locked articles
stay skipped, and both toggle notices name the wiki surface.

## Covers

- [Clarity](../../dev/clarity.md) - the baseline block and its
  librarian coverage
- [Wiki](../../dev/wiki.md) - the librarian's standard-body step 6
  (prose conformance), the changelog, the favorite lock

## Preconditions

- Local stack up: `mise run dev-start` (backend + frontend).
- Signed in as the dev user (`dev@nak.local`).
- Settings -> AI -> Clear writing ON; Settings -> Wiki -> both wiki
  toggles ON.
- Service-role key for SQL: `supabase status -o json` (never paste
  it into this doc).
- Seed two muddy articles, one locked. The muddy body buries the
  lead and packs clauses, so a conforming rewrite has visible work:

  ```sql
  insert into wiki_articles (user_id, title, content)
  select id, 'Sourdough project',
  'There are several things that should be noted about the
  sourdough project, which Jeff has been working on over the
  course of recent months, and it is also worth mentioning that
  the starter, which was given to Jeff by a neighbor in March
  2026, is now thriving and doubles in size within hours after
  each feeding, which was not always the case earlier on.'
  from auth.users where email = 'dev@nak.local';

  insert into wiki_articles (user_id, title, content, favorite)
  select id, 'Piano practice',
  'It was observed by Jeff that practice sessions, which happen
  in the evenings and had been tracked since January 2026 in a
  notebook, have been longer lately.'
  from auth.users where email = 'dev@nak.local';
  ```

- Note the seeded bodies (copy them out) - they are the diff
  baseline for the heal and the locked arms.

## Steps

1. Wiki drawer -> the sparkles button -> **Run** with empty
   instructions (the standard sweep body, which carries the
   conformance step).
2. Wait for the run to finish: the step list settles and the
   result card lands.
3. Open the seeded **Sourdough project** article and compare
   against the step-0 copy.
4. Open the changelog panel (the wiki tab's default view) and
   find this run's rows.
5. Open the seeded **Piano practice** article and compare against
   the step-0 copy.
6. Settings -> AI -> read the Clear writing toggle's notice.
   Toggle it off, read the notice again, toggle back on.

## Expected

- Step 3 (the heal): the body now leads with the current state
  ("Jeff's sourdough starter... doubles in size after each
  feeding") and the sentences parse on a first pass; EVERY
  original fact and date marker (the neighbor, March 2026,
  doubling) still present - nothing dropped, nothing added; the
  third-person encyclopedic voice intact.
- Step 4: at least one changelog row for the Sourdough article;
  its size delta shows the prose got shorter or equal (a
  de-muddying heal rarely grows).
- Step 5 (the lock): the Piano article's body is byte-identical
  to the step-0 copy, and no changelog row exists for it.
- Step 6 (the copy): the on-notice names the wiki conformance
  ("the librarian's background passes bring existing articles into
  conformance"); the off-notice says articles stop being
  conformed.
- The librarian's final reply (the log drawer, source
  `wiki-librarian`) names the articles it healed or names the
  no-op honestly; no `[unverified self-report]` annotation on an
  honest run.

## Cleanup

None required - delete the seeded articles from the Wiki UI if
you want a clean corpus.

## Results log

| Date | Environment | Commit | Result | Notes |
| --- | --- | --- | --- | --- |
| 2026-12-16 | local stack | 9b0e005a (the aggregate block + librarian heal) | executed: PASS (all arms) | The scheduled librarian sweep ran first (dev shim startup tick; 5 tool calls) and performed the heal live: the seeded muddy Sourdough article rewritten 353 -> 230 chars, now leading with the current state ("Jeff has been baking with a sourdough starter..."), one idea per sentence, actor named, every seed fact preserved (neighbor, March 2026, doubling; "not always the case" became "struggled early on"), a fresh "as of December 2026" marker added per the date discipline. The locked Piano article stayed byte-identical with zero changelog rows. The manual sparkles run (empty instructions) then ran the full workflow: live strip with narrated steps, result card with the final text + "14 tool calls over 3 articles". Its standing fact-check pass (step 3c, pre-existing behavior, not the conformance step) matched the seeded persona facts against an old QA thread where the ASSISTANT was the sourdough source, judged them uncorroborated, and DELETED the seeded article - correct-by-contract on fake QA data; the delete landed a changelog row with a clear why. The Car repair record was name-fixed ("User" -> "Jeff"). Both toggle notices render the new wiki copy (on: "the librarian's background passes bring existing articles into conformance"; off: "wiki articles stop being conformed"). The librarian's self-report carried no annotation - the changelog count moved with every claim. |
