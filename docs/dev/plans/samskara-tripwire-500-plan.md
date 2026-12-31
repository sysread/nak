# Samskara Tripwire 500 Plan

Status: PLANNED 2026-12-31. Branch `tripwire-500`, worktree
`tripwire-500`. PRE-APPROVED: Jeff's ruling on report 23a9a341's
follow-up - "Go ahead and bump the samskara policy. That can go to
origin before the other t3 changes merge." Coordinator lands; no
push from this session.

## SYNOPSIS

Bump `POPULATION_TRIPWIRE` in the samskara edge module from 400 to
500 and the collapse RPC's `p_target_count` default from 400 to 500
in lockstep. Same mechanical surface as the 400 bump (b6de207f):
9 sites across 6 files. No behavior changes. Structural QA only:
the parity pins are the proof.

## BACKGROUND

The tripwire is not a capacity limit. Density admission
(`samskara_density_check`) regulates entry, so the active-corpus
size is emergent; the constant exists to catch a pathological
condition (density admission failed to bound the corpus) and its
arming warn log is the calibration alarm. The bump follows the
same wiki-limits discipline as the 400 bump: every mirror and
number-bearing mention moves together, the parity tests pin the
new value on both sides, and history stays as history.

## GREP-SWEPT INVENTORY (every copy of the number)

Sweep patterns: `POPULATION_TRIPWIRE`, `p_target_count`, `\b400\b`
across `src/`, `supabase/`, `tests/`, `docs/`, minus the history
set below.

Code, tests, living docs (UPDATE):

- `supabase/functions/venice/agents/samskara.ts:190` - the
  constant. Docstring (175-189) names `p_target_count`, no number;
  moves untouched.
- `supabase/functions/venice/agents/samskara.ts:1901` - "a firing
  at ~400 is a race overshoot" in the M5 readout comment. To ~500.
- `supabase/schema.sql:10342` - "(400, arms only on a pathological
  condition)" in the evidence-reaper block comment.
- `supabase/schema.sql:10566` - "(400, pathological-only)" in the
  cap-pressure-eviction block comment.
- `supabase/schema.sql:11167` - "the tripwire arms at 400" in the
  density-check "no index" comment.
- `supabase/schema.sql:11348` - `p_target_count int default 400,`.
- `tests/samskara-density-admission.test.ts:139-147` - the parity
  block: positives move to 500; the 300/150 negative holds stay;
  add 400 negative holds (`p_target_count int default 400,` and
  `assertEquals(POPULATION_TRIPWIRE, 400);`) so the old value
  cannot silently return. Test title "all say 400" -> "all say
  500".
- `supabase/functions/tests/samskara.test.ts:245` -
  `assertEquals(POPULATION_TRIPWIRE, 400)` -> 500.

Living docs (UPDATE):

- `docs/dev/samskara.md:733` - "(400, mirroring the collapse RPC's
  `p_target_count`...)".
- `docs/dev/samskara.md:1482` - "exceeds `p_target_count` (default
  400)".
- `docs/dev/samskara.md:1899` - "the tripwire
  (`POPULATION_TRIPWIRE`, 400) halts".
- `docs/qa/use-cases/samskara-cap-eviction.md:12` and `:71` -
  "POPULATION_TRIPWIRE (400)" in the Covers text and step 4.

History (DO NOT REWRITE - recorded as a scope decision):

- `docs/qa/use-cases/samskara-cap-eviction.md` results-log rows
  (append-only QA discipline; the 400-era rows are point-in-time
  record).
- `docs/dev/plans/samskara-tripwire-400-plan.md` - the shipped 400
  plan's narrative; rewriting a shipped plan falsifies the record.
- `docs/dev/in-progress/samskara-density-admission-plan.md` - the
  density design narrative (300-era numbers are design history).

All other `\b400\b` hits in the sweep are unrelated constants
(rules char limits, HTTP 400 status codes, font weights, test
fixtures, librarian excerpt caps) and stay untouched.

## TEST IMPLICATIONS

- `tests/samskara-density-admission.test.ts` - the parity block is
  the drift detector: the three positive pins move to 500 and the
  400 negatives are added per the established negative-pin pattern.
- `supabase/functions/tests/samskara.test.ts` - the Deno pin moves
  to 500.
- No new behavior to cover; no new tests beyond the negative pins.
- Gate: `mise run check` (unpiped exit code) covers the Deno
  island; both must exit 0.

## EXECUTION ORDER

1. This plan doc, committed first on `tripwire-500`.
2. The change commit: every UPDATE row above in one commit.
3. Self-review: slop-grep over added lines, straggler scan (no
   living 400s left), comment audit.
4. Gate: `mise run check` unpiped, exit 0.
5. Report: copies updated, self-review findings, gate exit, branch
   and SHA. No push, no merge.
