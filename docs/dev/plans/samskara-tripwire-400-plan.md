# Samskara Tripwire 400 Plan (M5 delegated action)

Status: PLANNED 2026-12-26. Branch `tripwire-400`, worktree
`tripwire-400`. Coordinator lands; no push from this session.

## SYNOPSIS

Bump `POPULATION_TRIPWIRE` in the samskara edge module from 300 to
400 and the collapse RPC's `p_target_count` default from 300 to 400
in lockstep, per the M5 delegated-action contract: the samskara
population read 300 active on BOTH consecutive M5 checks
(2026-12-23 and 2026-12-26, p0 0.8845-0.8852). No other behavior
changes. Structural QA only: the parity pins are the proof.

## BACKGROUND

The tripwire is NOT a capacity limit. With density admission
(`samskara_density_check`) regulating entry, the active-corpus size
is emergent; the constant exists to catch a pathological condition
(density admission failed to bound the corpus) and its arming warn
log is the calibration alarm. Reading 300 active twice in a row
with p0 flat near 0.885 says the corpus reached the tripwire's
value without the arm state (the readout's population count sits at
the constant, so the next mint probe arms against it). Per the
standing delegation, the response is a lockstep bump to 400 - the
same discipline the wiki-limits constants follow: every mirror and
number-bearing mention moves together, and the parity tests pin the
new value on both sides.

## THE TWO CONSTANTS (homes + mirrors)

1. `supabase/functions/venice/agents/samskara.ts:190`
   `const POPULATION_TRIPWIRE = 300;` -> 400. Its docstring (lines
   175-189) carries the mirror comment naming `p_target_count`;
   no number in the docstring, so it moves untouched.
2. `supabase/schema.sql:11331`
   `p_target_count int default 300,` on
   `samskara_collapse_by_cofiring` -> 400. The RPC is called only
   with `p_user_id` (samskara.ts:1893-1895), so the default is the
   live value; no caller passes the parameter.

Both sites carry the mutual mirror comments (samskara.ts:184-188
and schema.sql:11296-11300). The comments have no numbers in them;
the mirror discipline itself is unchanged.

## GREP-SWEPT INVENTORY (every copy of the number)

Sweep patterns: `POPULATION_TRIPWIRE`, `p_target_count`,
`\b300\b` across `src/`, `supabase/`, `tests/`, `docs/`. Results:

Code, comments, tests, living docs (UPDATE):

- `supabase/functions/venice/agents/samskara.ts:190` - the
  constant.
- `supabase/functions/venice/agents/samskara.ts:1901` - "a firing
  at ~300 is a race overshoot" in the M5 readout comment; a live
  diagnostic threshold tied to the constant. Update to ~400.
- `supabase/schema.sql:10325` - "(300, arms only on a pathological
  condition)" in the evidence-reaper block comment. Update.
- `supabase/schema.sql:10549` - "(300, pathological-only)" in the
  cap-pressure-eviction block comment. Update.
- `supabase/schema.sql:11150` - "the tripwire arms at 300" in the
  density-check "no index" comment. Update.
- `supabase/schema.sql:11291` - "the pool above `p_target_count`"
  - name only, no number. Unchanged.
- `supabase/schema.sql:11296` - the MUST-stay-in-sync mirror
  comment - name only, no number. Unchanged.
- `tests/samskara-density-admission.test.ts:139-146` - the parity
  describe block: pins the edge-module constant, the schema
  default, the Deno-side assertEquals, and the negative pins
  (`not.toContain('default 150')`). All move to 400; the 150
  negative pin stays (still the value that must never return);
  add a 300 negative pin so the old value cannot silently return.
  Test title "all say 300" -> "all say 400".
- `supabase/functions/tests/samskara.test.ts:239-245` -
  `assertEquals(POPULATION_TRIPWIRE, 300)` -> 400, plus its
  pin-comment (names the mirror, no number in the comment body
  beyond prose). Update the assertion only.

Living docs (UPDATE):

- `docs/dev/samskara.md:733` - "(300, mirroring the collapse RPC's
  `p_target_count`...)". Update.
- `docs/dev/samskara.md:1482` - "exceeds `p_target_count` (default
  300)". Update.
- `docs/dev/samskara.md:1899` - "the tripwire
  (`POPULATION_TRIPWIRE`, 300) halts". Update.
- `docs/qa/use-cases/samskara-cap-eviction.md:12` and `:71` -
  "POPULATION_TRIPWIRE (300)" in the use-case Covers text and step
  4. Update both.

History (DO NOT REWRITE - recorded as a scope decision):

- `docs/qa/use-cases/samskara-cap-eviction.md:108` - the 2026-10-28
  results-log row. Append-only by QA discipline; numbers there are
  point-in-time record, not current state.
- `docs/dev/in-progress/samskara-density-admission-plan.md` (lines
  31, 119, 122, 199-200, 242, 246) - the density-admission design
  narrative, kept for design rationale ("the 150 cap demotes to a
  tripwire (300)"). It records the decision as made; rewriting a
  shipped plan's numbers falsifies the record. The grep hit list
  above is the living-source-of-truth inventory.

Browser (NO MIRROR - verified empty):

- `src/` grep for `tripwire|p_target_count|POPULATION_TRIPWIRE`:
  zero matches. The tripwire never crossed the runtime boundary.
  `src/` `\b300\b` hits are unrelated constants (skill/doc
  description ceilings, signed-URL expiry default, CSS zinc-300)
  and stay untouched.

Diagnostics and mood-pill copy (NO TARGET-NAMING COPY - verified
empty): the samskara health panel and the mood pill surface
mints/health counts, never the tripwire constant or the target
count; no `300` in any component copy refers to them.

## TEST IMPLICATIONS

- `tests/samskara-density-admission.test.ts` - the parity describe
  block pins all three sites (edge constant, schema default, Deno
  assertEquals) as string containment on the exact value; all three
  assertions move to 400 together, which is itself the drift
  detector for this change. Add `not.toContain('int default 300,')`
  and `not.toContain('assertEquals(POPULATION_TRIPWIRE, 300);')`
  alongside the existing 150 negatives so the old value is pinned
  OUT, matching the established negative-pin pattern.
- `supabase/functions/tests/samskara.test.ts` - the Deno-side pin
  moves to 400.
- No new behavior to cover; no new tests beyond the negative pins.
- Gate: `mise run check` (unpiped exit code) plus the Deno island
  (`mise run functions-test`, included in check) covers both.

## PARITY / MIRROR DISCIPLINE

The house rule (schema.sql:11296 and samskara.ts:184-188, pinned by
both test suites): the two constants move together in ONE commit.
Drift in either direction re-opens a failure mode - the RPC's
evidence-free overflow merge starts collapsing DISTINCT claims if
the RPC target sits higher than the tripwire, or the halt never
arms if it sits lower. This plan and the change commit preserve
that: single commit, both sides, all mirrors, all number-bearing
comments.

## EXECUTION ORDER

1. This plan doc, committed first on `tripwire-400`.
2. Rebase onto `origin/main` (currently 5cb9f7ac; re-fetch and
   confirm before the final commit per the delegated contract).
3. The change commit: every UPDATE row above in one commit.
4. Gate: `mise run check` unpiped, exit 0; Deno island green.
5. Report: copies updated, plan path, gate exit, branch + final
   SHA. No push, no merge.
