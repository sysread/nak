# Samskara formation: the six-phase background rotation

## Covers

The samskara formation loop's six phases - assimilate (claim a
substrate stub, extract situation/outcome/valence), pair-relate
(label a relation between the two closest recent substrate rows),
mint (crystallize a topical substrate cluster into a
predictive claim), dedup (collapse redundant claims by co-firing), and
compound-regen (re-synthesize the per-user summary prose) - plus the
mint toast surface (the mood pill). Health/decay and reaction scoring
are NOT covered here: health has its own use-case
([samskara-decay](./samskara-decay.md)), and reaction scoring moved
out of formation to the next-day evaluation sweep covered there.
([dev: samskara](../../dev/samskara.md))

Where the rotation runs depends on the commit under test: rows
logged before the C3 port exercise the browser Web Worker
(`src/lib/agents/samskara/`, drawer source `samskara-worker`);
rows after it exercise the venice edge function (turn tail +
`nak-samskara-sweep` cron, drawer source `samskara`). The
observable contract - claims, writes, toasts - is the same.

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev
  user, Logs drawer open at `Trace+`.
- A corpus with history: >= 8 fired samskaras (enough for the dedup
  phase to have co-fire candidates), >= 10 embedded substrate rows,
  and an
  existing `samskara_compound_summary` row. The long-lived dev
  corpus qualifies; check with:

  ```sql
  select (select count(*) from samskaras where fire_count > 0) as fired,
         (select count(*) from samskara_substrate where situation_embedding is not null) as embedded,
         (select count(*) from samskara_compound_summary) as summaries;
  ```

- Browser-worker era only: the worker runs in the open tab under
  the `nak:samskara-worker` Web Lock with a 300s lease TTL. A page
  reload kills the worker WITHOUT releasing the lease - the fresh
  tab polls until the TTL expires, so keep one tab open and avoid
  reloads, or budget ~6 minutes after one. Idle nap is 300s and
  the exploratory phases throttle (pair-relate/mint 60s),
  so a forged work item can legitimately wait
  several minutes for pickup.
- Substrate embedding is the embed backfill's job, not this
  loop's. Locally that means the dev cron shim must be ticking
  `/backfill` (or curl it manually) before a freshly assimilated
  row becomes visible to pair-relate/mint.

## Steps

1. Forge an assimilate work item by cloning the newest substrate
   row's message anchors (a duplicate stub is fine - the
   assimilator processes it independently):

   ```sql
   insert into samskara_substrate
          (user_id, thread_id, user_message_id, assistant_message_id)
   select user_id, thread_id, user_message_id, assistant_message_id
     from samskara_substrate order by created_at desc limit 1
   returning id;
   ```

2. Watch the drawer for the assimilate chain on that id: claim
   line, agent-returned debug line, saved line. Verify the writes:

   ```sql
   select situation is not null as has_situation, outcome, valence
     from samskara_substrate where id = '<forged-id>';
   ```

   (Doubt variant) To exercise the second-thoughts feed, pick or
   forge a stub whose assistant message carries a doubt verdict -
   easiest is to hand-write one onto the anchor before the claim:

   ```sql
   update messages
      set second_thoughts = '{"v":1,"disposition":"correct",
        "note":"I may have mixed up the two dates.",
        "model":"manual-qa","computed_at":0}'::jsonb
    where id = (select assistant_message_id from samskara_substrate
                where id = '<forged-id>');
   ```

3. Watch one pair-relate probe. Three valid outcomes: `selected
   pair ...` at Info followed by `associated` (with its
   reinforcement count) or `agent declined`, or the trace line
   `no unadjudicated pair for the seeded observation` with no
   Venice call. The probe seeds the longest-unseeded embedded row
   (round-robin via `samskara_pair_probe_candidates`), not the
   newest, and relates its closest still-unadjudicated partner.
   Record which branch ran and both ledgers before/after:

   ```sql
   select (select count(*) from samskara_associations) as accepted,
          (select count(*) from samskara_pair_declines) as declined;
   ```

4. Watch one mint probe. Three valid outcomes, record which:
   `minted samskara` (a genuinely new claim - the mood pill toast
   must appear), `dedup-reinforced existing` (near-duplicate of an
   existing samskara - no toast), or `agent declined` / `no
   coherent cluster` (trace). A minted claim now lands QUARANTINED
   (evidence backfill: `activated_at` null) - it appears in the
   corpus as "warming up" and must NOT appear in fire results until
   the hourly backfill sweep activates it (that path has its own
   use case, samskara-backfill).
5. Watch one dedup pass: `dedup: nothing to collapse` (trace) or
   `dedup: collapsed samskaras` (debug). Both are valid; record
   the count.
6. Force a compound regen and watch the chain
   (`compound-regen: synthesizing ...` then `saved summary`):

   ```sql
   update samskara_compound_summary
      set last_regen_at = now() - interval '7 hours';
   ```

   ```sql
   select samskara_count_at_regen, last_regen_at,
          length(summary) from samskara_compound_summary;
   ```

   The catch-up lane has its own trigger: with no new samskara
   activity, backdate past the read side's 24h ceiling instead
   (`set last_regen_at = now() - interval '25 hours'`) and make
   sure at least one message exists after that timestamp (a
   chat message from the last day qualifies); the next hourly
   sweep's stale-summary lane picks the user up even though the
   rotation itself skips them. Confirm via the same
   `compound-regen:` log lines and the query above.

7. Mint toast relay, deterministically: with the app open on a
   thread, publish a `samskara-mint` Broadcast event on the user's
   private topic - the same event `insertMint` sends on a real mint.
   The toast rides Broadcast, not a postgres_changes echo on
   `samskaras` (the table is intentionally out of the realtime
   publication), so no row insert is involved:

   ```sql
   select realtime.send(
     jsonb_build_object('valence', 0.8, 'confidence', 0.9),
     'samskara-mint',
     'samskaras:' || (select id::text from auth.users
                       where email = 'dev@nak.local'),
     true
   );
   ```

   Watch the mood pill. Nothing to clean up - a Broadcast event is
   ephemeral and persists no row.

## Expected

- (1-2) The forged stub is claimed within one active rotation
  (worst case ~5 min idle nap + 60s throttle), `situation` /
  `outcome` / `valence` all land, and the save happens under the
  claim guard (a second worker's save would be rejected).
- (2, doubt variant) The drawer's `samskara` source logs
  `assimilate: doubt verdict attached` (debug, with disposition +
  acted) before the agent call, the saved `outcome` names the
  misgiving (the assimilator receives the doubt as
  `assistant_second_thoughts`), and `valence` reads lower than an
  equivalent clean round would. A `conviction` verdict on the
  anchor changes nothing - no breadcrumb, no payload field; only
  hedge/reframe/correct are forwarded.
- (3) Pair-relate seeds the longest-unseeded embedded row,
  selects that seed's closest pair the relator has not already
  ruled on, and persists the verdict either way: an association
  row (accepted count increments) or a `samskara_pair_declines`
  row (declined count increments). Because the seed round-robins,
  successive probes on an unchanged corpus advance through
  different seeds and keep finding unadjudicated pairs until
  EVERY seed's neighbourhood is exhausted; only then does the
  quench trace branch (`no unadjudicated pair for the seeded
  observation`) run every tick. Re-selecting a pair that already
  sits in either ledger is a regression (the RPC excludes them).
  Flat counts on a fully-adjudicated corpus are the designed
  silence, not a stall.
- (4) Exactly one of mint / dedup-reinforce / decline. On a true
  mint: a `samskaras` row, provenance rows
  pointing at the cluster's substrate ids, and the mood pill
  toast renders in-session.
- (5) Dedup returns a collapse count >= 0; zero is the steady
  state on a healthy corpus.
- (6) The summary regenerates: `last_regen_at` bumps to now,
  `samskara_count_at_regen` matches the current corpus count,
  and the prose changes only if the corpus did.
- (8) The mood pill updates within a few seconds of the broadcast
  (valence 0.8 / confidence 0.9 maps to the warm + confident cell).
  Mood state is sticky by design, so the pill holds after the toast.
- **[hosted]** post-port only: the `nak-samskara-sweep` cron tick
  fires at :23 (check `cron.job_run_details` after a deploy).

## Cleanup

Delete the forged substrate stub if it was not minted from
(`delete from samskara_substrate where id = '<forged-id>'`);
leave it if a mint's provenance points at it. The regenerated
compound summary is real feature output and stays.

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-06-11 | local | 87105f2 | pass (8/8; 5 = expected FAIL) | browser-worker baseline. Assimilate: forged stub b155acfa claimed and saved in ~1.2s (retained per cleanup rule - a mint's provenance points at it). Pair-relate: wrote the corpus's FIRST association rows (0 -> 2); the weeks-at-zero count is explained - the probe has no memory of declined pairs, so a static corpus re-selects the same closest pair every 60s and the agent declines it every time (one wasted Venice call/min); fresh substrate immediately produced accepted pairs. Also: re-accepting an existing pair bumps last_reinforced_at but `reinforcement` stays 1 (the upsert overwrites it with the literal 1). Mint-tier1: minted 9490bd4e (3 provenance rows) plus 4 dedup-reinforces; mood pill rendered post-mint but was already visible at pageload, so causality unproven. Mint-tier2: the documented every-cycle 21000 failure, direct RPC repro identical; tier-2 corpus still 0. Reaction-classify: cohort fd0458ea applied ~2 min after fire; 2/4 rows confirmed, 2 left NULL - initially flagged as a classifier gap, but NULL-with-backdated-fired_at is exactly how samskara_apply_reaction marks NEUTRAL verdicts (there is no neutral boolean state; the backdate ages them out of the unresolved window), so this is the designed shape. Dedup: 0 collapses, steady state. Compound-regen: forced via 7h backdate; count_at_regen 12 -> 14, prose updated |
| 2026-06-11 | local | a5eb802 | FAIL (1-2, 6; rest pass) | post-port run. Blocking regression: both messages-table reads filtered on a nonexistent `messages.user_id` column (ownership routes through threads.user_id) - every assimilate and reaction-classify threw `column messages.user_id does not exist`; the substrate queue only grew, the sweep drain aborted at assimilated=0, and cohorts could not resolve (cohort 4c275558 left 5 rows NULL with un-backdated fired_at - genuine failure, not the neutral shape). Claim/scheduling machinery and runPhase isolation worked (a failing phase never took down the rotation). PASSING: pair-relate (associations 6 -> 7; reinforcement-stuck-at-1 quirk persists), mint-tier1 (3x dedup-reinforce), mint-tier2 POST-FIX CONFIRMED (direct RPC returns a result set, no 21000; the corpus minted its first-ever local tier-2), dedup (first nonzero collapse, tier-1 14 -> 13), compound-regen (7h backdate -> fresh 1175-char summary, count 14), step 9 toast relay (pill content -> cheerful within ~5s of the SQL insert), drawer relay under the `samskara` source tag, tail phase ordering as designed |
| 2026-06-11 | local | c618678 | pass (1-2, 6 re-run; rest pass per prior row) | fix verification: the messages reads scope by thread_id. Assimilate: a sweep tick drained all three stuck stubs claim -> agent -> save (`assimilated=3`, pending queue 0) after their stale failed-attempt claims were released manually. Reaction-classify, live two-turn run: cohort 202a1cc5 (5 fires) resolved by the second turn's tail ~30s after the reply - 2 rows confirmed true (fired_at intact), 3 NEUTRAL (was_confirmed NULL, fired_at backdated ~13 min - the designed shape); zero `failed` / `message read failed` lines across the window. The feedback loop is closed end to end on the ported pipeline |
| 2026-06-12 | local | a040984 | pass (1-3 re-run; partial scope) | pair-relate adjudication change only (declines ledger + adjudicated-skip + samskara_associate RPC). Baseline for the old behavior is the 87105f2 row (static corpus re-selected the same pair every probe, reinforcement stuck at 1). Post-change: forged stub 275636cb assimilated + embedded, then three sweep ticks on a static corpus selected three DISTINCT pairs (tick 3 kept the same seed but skipped its adjudicated top candidate 38e3cdc7 and related next-closest 9eb79527) - the amnesia loop is gone. Associations 11 -> 14. Direct re-call of samskara_associate on an existing pair+label returned reinforcement 2 with last_reinforced_at bumped - the conflict clause increments. Declined branch not organically reachable this run (the relator accepted every probe; clone-derived pairs are genuinely related) - the decline write shares the upsert shape and the adjudicated-read union with the proven accept side; rankPairCandidates floor/ordering pinned by the Deno suite. Decline-branch live confirmation rides the next orthogonal verdict in normal operation |
| 2026-07-05 | - | claude/samskara-second-thoughts-lnuuge | not executed | step 2 gained the doubt variant (second-thoughts doubt verdicts now ride the assimilator payload as assistant_second_thoughts and colour outcome/valence); cloud session has no browser or local stack - needs a manual run for the doubt-variant baseline |
| 2026-09-06 | local (SQL + Deno only) | samskara-mint-model-stamp WIP | partial (unit-level; no live mint) | Write-path stamp check: `insertMint` now writes `embedding_model` from the `EMBEDDING_MODEL` constant, pinned by a new Deno test (fake admin client records the insert row; asserts the stamp). Prod state at time of fix: all 22 post-reset rows already carried `embedding_model = 'gte-small'` with zero nulls - stamped by the deploy-time repair block (schema.sql), which masks the write-path gap between deploys. The un-stamped window between deploys is what this fix closes; no prod backfill needed. NOT covered: a live mint against the local stack (needs a sweep tick + Venice call) - the stamp assertion runs at the unit seam. |
| 2026-10-25 | local (Playwright + dev-sql) | samskara/retire-tier-2 @ 3220c43b | pass (fire/seed/relay/UI surfaces; steps 4-5 mint+dedup not live-observed) | Retirement QA after the tier-2 compound layer was removed. Sign-in, two full streamed chat turns (real Venice calls, tools, reasoning). Cold start: 0 fires on turn 1 (empty corpus - correct); 6 claims seeded with REAL local gte-small embeddings via the /embed route (scratch/vet-samskara-2026-10-23/seed_claims.mjs), turn 2 fired all 6 (score 0.85 each, user_round 2, 1 cohort) - fire_top_k works without the tier column and without parent-wins. CohortPanel under the message renders verdict pill + score + valence/confidence/health chips with NO tier chip; "1 theme from 6 predictions" cluster fold intact. Mood pill: placeholder then seed-from-history (content, from the latest fire's valence 0.30/conf 0.85, NO tier in the seed) then the deterministic toast relay (realtime.send WITHOUT tier: valence -0.9/conf 0.3 -> pill flipped to rueful within 5s) - both mood paths work tier-free. Samskaras debug page: corpus sidebar renders all 6 rows with NO tier badges and NO tier filter control; Overview reads "Samskaras 6" with NO T1/T2 split and "Evictable (untested / stale / unhealthy)" with NO graduated arm and NO tier-2 candidate row; detail view renders stats + verdict tally + release status with NO tier badge; hide-similar engages the cluster RPC (Showing 1 of 6, +5 folded). Mood modal renders the full 5x2 table with the tier line gone from the current-read paragraph. samskara-sweep dispatched and completed with zero errors; console errors limited to the two benign stale-refresh-auth lines from initial load. NOT covered: a live LLM mint and a live dedup collapse (need sweep cadence to accumulate substrate; the sweep itself ran clean - the runtime-only breakage class this QA existed to catch). |
| 2026-10-25 | local (routes + SQL forging) | samskara/retire-tier-2 @ 3220c43b | pass (extended battery: live mint, live dedup merge, live judge, all release doors) | Extended the same-day retirement QA with forged state + direct route triggers (service-role JWT POSTs to /samskara-sweep and /samskara-evaluation-sweep; zero code changes - the forging scripts and ledger live in scratch/vet-samskara-2026-10-23/). LIVE MINT: 30 forged assimilated+embedded substrate rows pushed past the 32-row cold-start gate; three real minter calls produced three claims ('measurement/verification tasks -> raw quantitative data first' etc.) with substrate provenance, one dedup-reinforce, correct sweep summaries. Mint toast: pill adopted a live mint's valence/confidence (one broadcast of four observed deliveries missed - page had been idle 30+ min, three other same-channel deliveries passed; not a retirement effect). Dedup merge: a forged near-duplicate pair with 12 shared cohorts collapsed in the sweep's dedup phase - winner kept 16 fires (loser's 12 shared-cohort fires deleted by the collision rule, zero duplicate (cohort, claim) rows), counters folded 28/4. Judge: thread backdated past the day-gate, one evaluation-sweep POST judged 6/6 predictions (1 held, 5 not-engaged - appropriately skeptical against the transcript), evidence applied, held claim's posterior = (1 + 5*0.66)/6 = 0.7167 exactly (cold-start p0 fallback), control arm 2/2 blind-judged. Release doors: all five fired with the correct victim in tier order (reap_dead, reap_untested, evict untested->stale->underperformer), cascades verified (victim fires gone, zero orphans), and the no-victim evictor call returned null (the caller's truthiness gate contract). End corpus: 10 claims, reconciles exactly with the forged arithmetic. |
| 2026-10-25 | local (routes + SQL forging) | samskara/retire-tier-2 @ 376adee1 | pass (life-cycle gap closure: every remaining stage) | Closed the two positive-path gaps the battery left plus the account door. ASSOCIATION-MINT: forged an unconsumed hub (3 accepted pattern edges), the sweep's association probe minted a real claim with MIXED provenance (4 substrate + 3 association rows) and stamped the edges consumed; bonus verification - the sweeps' pair-relate relator had been live-adjudicating the forged substrate all along (8 accepted associations accumulated). VERDICT VARIANTS: seeded a contradicted-prone claim (wants prose before data - the transcript shows the opposite) and a not-borne-out-prone one (asks about protein content - situation arose, tendency never showed), reset the thread's evaluation cursor, re-judged: 9/9 with contradicted=1 AND not-borne-out=1, both ruled on the correct claims; posterior math exact per-run (run 2 snapshotted the < 20-evidence p0 fallback 0.66: contradicted 3.3/6 = 0.5500, not-borne-out 3.3/5.25 = 0.6286; the run-1 held claim's 0.7167 stands, its re-judge correctly applied no new evidence - the once-per-fire gate). ACCOUNT DELETION: throwaway user + claim + fire + thread, admin-API delete -> all rows cascaded to zero. Every stage of the remaining (single-tier) life cycle is now live-verified: birth (recency + association + dedup-reinforce), fire, judge (all four verdicts), evidence apply (hit, soft miss, full miss), merge, all five release doors, the always-on paragraph regen, and account deletion. |
| 2026-12-21 | local dev stack (rules-samskara-docs worktree) | 1e937a0c (impl) + docs commit | pass (live smoke: fire + cohort render; marker wording structural) | Delineation-pass companion row (docs/LLM-spec text only, no mechanism changes): SAMSKARA_FIRE_THINK_MARKER now states the expectations are "patterns you have learned about this user on your own - hunches, not verified facts, and not standing rules the user stated" - the rules/samskara delineation made explicit in the block itself. New pin in priming-samskara-format.test.ts asserts both delineation phrases; priming-orchestration's presence-only marker assertions are unaffected. LIVE: seeded one activated claim (prediction_embedding copied from an active rule's situation vector - same gte-small encoder + padding), then a code-ask turn fired it (score 0.094, cohort row + substrate stub logged); the pulse panel under the triggering message renders the fire (screenshot scratch/qa-artifacts/qa-delineation-samskara-cohort.png). The marker text rides only the server-side <think> wrap (never persisted, not in any wire dump), so its exact wording is proven by the pins; the live evidence is that the fire path renders end to end with the new constant in the served function. Cleanup: seeded claim + QA thread left in the LOCAL stack (disposable). |
