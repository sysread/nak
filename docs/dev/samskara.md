# Samskara

The chat model's progressively-built predictive model of the
user. Per-round observations (substrate) compound through a
server-side formation pipeline into emergent predictive claims
(samskaras); those samskaras fire by cosine similarity on every
turn and a compound prose summary of the strongest ones rides in
every system prompt as always-on calibration. The intent is the
opposite of "born yesterday" - every conversation carries some
calibrated bias from prior conversations with the same user,
without having to cram the entire history into a context window.

> **Retired 2026-10-25: the tier-2 (compound) layer.** A second
> tier of summary claims minted from co-firing groups of tier-1
> samskaras was removed outright - schema, agent phases, prompts,
> UI, and data (the `tier` column went with it). Most of the
> system's rule growth traced to that layer and its measured
> precision sat below the flat claims', so it was retired rather
> than rescued; the final state was snapshotted before removal
> (`docs/dev/in-progress/samskara-lifecycle-plan.md`, decision 5).
> Everything else here describes the single-tier system that
> remains. The word "compound" survives only in the summary prose
> block and its regen - the always-on paragraph is fed by the top
> claims and was never part of the retired layer.
>
> **Where the chat-time half runs:** the cosine fire + compound-summary
> read run server-side, as part of the priming stage of
> `getStreamingResponse` (`supabase/functions/venice/priming/samskara.ts`,
> orchestrated by `runServerPriming` in `priming.ts`), so they survive a
> browser disconnect mid-turn. `samskara_fire_top_k` and
> `samskara_record_fires` gained a `p_user_id` parameter for the
> service-role caller. The fire's throbber rides the `priming_start/end`
> (op `'samskara'`) events. The **end-of-turn substrate stub write**
> (`recordSubstrateStub`) stays browser-side - it is not priming. The
> formation pipeline + sweeps remain server-side as before.

**Diagnosing the system as a whole:** use the `samskara-audit`
project skill (`.claude/skills/samskara-audit/SKILL.md`). It walks
every stage's inter-stage contract against live data before any
synthesis - the pipeline's failures have historically been contract
gaps between individually-healthy stages, which symptom-first
debugging misses.

## Role in the app

A samskara is a one-line predictive claim ("in situations like
X, this user tends to Y") with an embedding so it can be fired
by cosine similarity to the user's current message. There is no
fixed affect/trait vocab; samskaras are free-form text and their
structure is emergent through clustering, not declared by an
enum.

Per turn the chat loop does two cheap reads: it pulls the cached
compound prose summary and it fires a wide cosine query against
the samskaras table. Both race the shared pregame window
(`PRIME_WINDOW_MS` in `venice/priming.ts`, 12s) alongside
intuition and context recall, so a slow Venice or RPC hiccup can
delay the user's first token by at most the window. The combined block is appended to the system prompt
for that round only; the rest of the loop is unchanged.

Everything else - assimilating substrate into structured fields,
embedding it, labelling pairs, minting samskaras from clusters,
judging fired predictions against settled conversations, reaping
dead samskaras, regenerating the summary prose - runs server-side. The
formation pipeline lives in the venice edge function
(`supabase/functions/venice/agents/samskara.ts`), driven by the
completed-turn tail and an hourly cron sweep; the evaluation
judge and the reaper ride their own pg_cron jobs. Every LLM phase uses the hardcoded
`SAMSKARA_MODEL` (z-ai-glm-5-3-flash). No tab needs to stay open.
Async-friendly: nak chat is SMS-shaped (the user can wander off
for an hour and come back), so formation has time to catch up
between turns without blocking anything.

Mints surface to the user through a minimal UI: a subtle top-
right toast stack shows a single valence-mapped emoji per new
samskara and self-dismisses after a few seconds. No prediction
text leaks to the user (showing the raw claim would collapse the
"absorption over disclaimer" framing the design landed on); the
toast is just a glance cue that the bias model is forming.

## Files

- `supabase/functions/venice/agents/samskara_backfill.ts` - the
  evidence-backfill worker (the warmup pool). Hourly claim-based
  tick: claims up to two quarantined claims, retrieves the
  historical exchanges that would have fired each (centered cosine
  over substrate query embeddings), judges each exchange in its own
  completion (reusing the exported judge machinery from
  `samskara_evaluation.ts`), writes the
  `samskara_backfill_verdicts` ledger, and folds via
  `samskara_apply_backfill` (the activation gate runs atomically
  inside that RPC's claim guard). See "Evidence backfill: the
  warmup pool" under Contracts.
- `supabase/functions/venice/priming/samskara.ts` - the
  turn-entry IO half. Owns `getCompoundSummary` and
  `fireSamskaras`, run by `runServerPriming` as part of the
  priming stage. Every samskara-side failure path is swallowed
  here (returns null, never throws) so a samskara failure never
  blocks a chat turn.
- `supabase/functions/venice/priming/samskara-format.ts` - the pure
  priming-block formatter plus the shared `FireResult` /
  `FiredSamskara` / `PrimingInput` types and the tunable constants
  (`K_BASE`, `PRIMING_CHAR_BUDGET`, `STALE_CEILING_HOURS`,
  `FIRE_SCORE_FLOOR`, `topKForCorpusSize`). `formatPrimingThinks`
  renders the compound summary as one `<think>` body and the fired
  samskaras as bullets in another, token-budget capped via
  `PRIMING_CHAR_BUDGET`. Weakest-but-relevant fires fall back to an
  abbreviated form before being dropped, so the long tail stays
  visible when budget tightens. Self-contained (no relative imports)
  so it stays a pure, trivially-testable module.
- `src/lib/samskara/index.ts` - the surviving browser surface.
  Owns `recordSubstrateStub`, the end-of-turn fire-and-forget
  substrate stub write (not priming - it runs after the terminal
  assistant row persists).
- `src/lib/samskara/events.ts` - main-thread event bridge
  (rune-free). Defines `SAMSKARA_MINT_EVENT`, `valenceToEmoji`,
  `valenceToMoodLabel`, `notifySamskaraMint`, the `MOOD_TABLE`
  lookup that drives the mood pill, and the `cellFor` /
  `bandIndexFor` / `columnFor` coordinate helpers used by the
  mood legend's "you are here" dot. Mint-event detail carries
  `{ valence, confidence }`; the lookup splits each of five
  valence bands into a confident column (confidence >=
  `CONFIDENCE_CUT`, default 0.5) and a tentative column (below
  the cut). Kept rune-free on purpose - plain TS that components
  and non-Svelte modules can both import.
  `SamskaraMoodLegend.svelte` (mounted in the conversation-mood modal,
  `SamskaraMood.svelte`) renders the same `MOOD_TABLE` as a fold-away
  legend so the user-visible documentation can never drift from the live
  mapping.
- `src/lib/samskara/mood.svelte.ts` - shared current-mood state
  (`moodState`), written only by `SamskaraMoodSync.svelte` and
  read by the pill (`DiagnosticPills.svelte`) and
  `SamskaraMoodLegend.svelte`. Two fields: `current` (the raw
  `{ valence, confidence } | null` pair) plots the legend's
  "you are here" dot; `visual` (glyph/label + transition id) is
  what the pill renders. The sync component is the sole writer
  (updates on mint events and on the seed-from-history path;
  clears both on thread switch); the legend and pill are passive
  observers. Lifting this out of the pill keeps the dot aligned
  with the pill the user clicked - no separate fetch, no listener
  race - and lets the pill be rendered twice (desktop + mobile)
  as a pure reader. Lives in its own .svelte.ts module rather
  than `events.ts` because `events.ts` stays rune-free plain TS
  and the shared mood state needs `$state`.
- `src/components/SamskaraMoodSync.svelte` - headless single owner
  of the mood data. Renders nothing; listens for
  `SAMSKARA_MINT_EVENT` on `window`, runs the thread-open
  seed-from-history fetch and the `route.cid` reset effect, and
  publishes to `moodState`. The mood *pill* itself is the
  `samskara` entry in the shared diagnostic-pill column (see
  [diagnostic-pills.md](./diagnostic-pills.md)) - bottom-right of
  the messages pane on desktop, the wharf menu on mobile - and
  shows the latest mint's emoji until the next mint (or a thread
  switch). Present whenever a thread is active (`route.cid` set).
  On thread open the sync owner seeds asynchronously
  from `samskaraGetLatestFireMood(cid)` (the most recent stored
  fire's joined valence + confidence), so reopened
  conversations surface the model's last read instead of waiting
  for a fresh mint. While the seed query is in flight, and on
  threads that have never fired or where the query fails, the
  pill renders U+1F4A4 SLEEPING SYMBOL (💤) as a "nothing to
  report" placeholder. A monotonic generation counter guards the
  seed fetch against thread-switch races. The pill is only
  suppressed on the brand-new-chat screen where `route.cid` is
  null. Click opens the conversation-mood modal (`SamskaraMood.svelte`)
  regardless of state - the mood is per-conversation, so it is a modal,
  not part of the corpus-global tab. Mounted once in `Chat.svelte`. Composition
  only: every mood-shape transition (dedup-on-same-band,
  placeholder factory, seed-vs-mint race resolution) lives in the
  primitives module next door.
- `src/lib/ui/samskara-toasts.ts` - pure UI-behavior primitives
  for the mood pill. `defaultMood()` factory + the `DEFAULT_EMOJI`
  / `DEFAULT_LABEL` constants for the 💤 placeholder;
  `nextMoodFromMint(prev, detail)` returns the next visual shape
  or null to signal the dedup skip (incoming mint lands in the
  same emoji/label as what's showing); `nextMoodFromSeed(prev,
  seed)` returns the upgraded shape or null when a real mint won
  the within-thread race against a slow seed query. Unit-tested
  directly at `tests/samskara-toasts.test.ts` with plain vitest.
- `src/components/CohortPanel.svelte` - the per-cohort diagnostic
  card mounted inline under each user message in the transcript.
  Composition-only: prop wiring, the `raw` and `expandedClusters`
  runes, `$derived` declarations that thread props through the
  primitives, and the markup. Every decision the panel makes is
  delegated to the primitives module next door.
- `src/lib/ui/cohort-panel.ts` - pure UI-behavior primitives for
  the panel. `sortFiresByScore`, `clusterFires` (with the
  negative-fallback-seq rule for unassigned fires that keeps the
  each-block keys distinct), `resolutionLabel` /
  `resolutionStatusClass` for the three-state confirmation flag,
  `assimilationStatus` / `substrateStatusClass` for the substrate
  lifecycle, and the `formatRelative` (injectable `now`) and
  `formatValence` formatters. Unit-tested directly at
  `tests/cohort-panel.test.ts` with plain vitest - no mount, no
  harness.
- `supabase/functions/_shared/embed-input.ts` - the
  `samskara-substrate` entry in `EMBED_SOURCES` registers substrate
  as one of ten sources the server-side embeddings backfill
  drains. The cron-driven backfill claims
  `samskara_substrate where situation_embedding is null and situation
  is not null` (via `samskara_claim_next_substrate_embed`), embeds via
  `localEmbed` (Supabase.ai.Session), and saves under a guard.
  Mirrors the memories source entry.
- `supabase/functions/venice/agents/samskara.ts` - the formation
  pipeline. The four agent prompts (`ASSIMILATOR_PROMPT`,
  `RELATOR_PROMPT`, `MINTER_PROMPT`, `COMPOUND_SUMMARY_PROMPT` - terse on purpose: the fast model pays tokens for inputs, not
  instructions), one non-streaming `toolComplete` call per
  phase, the math helpers (`cosine`, `buildTopicalCluster`,
  `parseVector`) and tuning constants, and the two exported
  drivers: `samskaraOnTurnTail(admin, userId)` for the
  completed-turn tail and `runSamskaraSweepTick(admin)` for the
  hourly cron sweep (see Entry points). Prompts and constants
  are pinned by the Deno suite at
  `supabase/functions/tests/samskara.test.ts` via the `__test`
  namespace export.

  **The candor contract.** Both minter prompts and the summary
  prompt state their audience explicitly: a future assistant,
  privately; the user never sees the output. Without that framing
  the models drift toward user-facing phrasing - flattering
  framings, side-taking in the user's interpersonal disputes, and
  no claims at all about the assistant's own misfires (the 2026-09
  reset corpus measured 72% warm-valence claims and zero
  assistant-failure claims across 54 rows). The minter prompt asks
  for tendencies that work against the user and for the
  assistant's failure modes with this user as first-class claims,
  forbids taking sides or grading, and anchors the confidence
  scale (0.5 coin flip / 0.7 most observations / 0.9 all of them
  across contexts) so confidence stops pinning at 0.95. The
  summary prompt is deliberately softer - honest, friction in
  proportion to the evidence, but "a colleague's briefing, not a
  warning label" - because it opens every conversation and an
  overcorrection there would set a hostile tone on turn one. The
  same contract is why both mint paths feed the minter
  whole observations (`sample_observations` with situation,
  outcome, valence) rather than situations alone: the outcome is
  where corrections, flagged misgivings, and assistant misfires
  are recorded, so a minter that only saw situations could never
  form a friction claim. The chat-side counterpart is the pair of
  `SAMSKARA_*_THINK_MARKER` comments plus the subconscious section
  of the baseline system prompt, which tell the serving model that
  an unflattering profile is information to hold, not something
  to compensate for by being warmer.
- `supabase/schema.sql` (samskara section) - six tables with
  RLS and the RPC surface covering fire, cohort log, evaluation
  apply, substrate record, assimilate claim/save, substrate-embed
  claim/save, the cron-driven reaper, co-firing-based
  dedup collapse,
  `samskara_nearest_by_prediction(embed,
  k)` for the mint dedup guard, the four compound-regen
  coordinators (the should-regen / claim / save trio plus the
  stale-summary catch-up selector), and the diagnostics-only
  `samskara_cluster_thread_fires(thread, threshold)` that
  greedy-clusters a thread's fires by CENTERED cosine similarity on
  their samskaras' prediction embeddings (per-cohort, in score
  order; default threshold 0.3 sits at the labeled
  related/same-topic boundary - "same idea said differently" - with a slider in the modal for live tuning - higher reads as "near-duplicate sentence", lower reads as
  "loosely related"). A private
  `_samskara_merge_pair(winner, loser, user)` helper backs the
  dedup RPC; underscore-prefixed to signal internal-only. The
  formation RPCs all carry a b-strict trailing `p_user_id uuid
  default null` parameter (`coalesce(p_user_id, auth.uid())`) so
  the edge drivers' service-role client can scope them
  explicitly while RLS-scoped callers keep working unchanged.
  Two service_role-only `security definer` functions back the
  sweep: `samskara_claim_next_assimilate_for_sweep` (cross-user
  queue claim returning `user_id`) and `samskara_sweep_users`
  (users with substrate/fire activity inside a lookback window).
  `nak_trigger_samskara_sweep()` + the `nak-samskara-sweep`
  pg_cron job (`23 * * * *`) drive the sweep route, and
  `insertMint` publishes a `samskara-mint` Broadcast event so
  mints reach the browser (the toast signal); `samskaras` is
  intentionally NOT in the `supabase_realtime` publication.
  Follows the project's idempotent-apply conventions (`if not
  exists`, drop-then-create for policies and functions).

## Entry points

- **`runServerPriming` turn-entry** - in
  `supabase/functions/venice/priming.ts`, before the first round's
  messages go to Venice, the priming stage races `getCompoundSummary`
  and `fireSamskaras` (both in `venice/priming/samskara.ts`) in
  parallel against the shared pregame window (`PRIME_WINDOW_MS`),
  alongside the intuition and context-recall pipelines. The user-round index is computed from
  `countUserRounds` so each cohort row carries the user-message index
  it anchors to. The resulting bodies become the samskara `<think>`
  blocks the orchestrator splices ahead of the round (one cohort id
  per user turn, not per round). Underlying Promises keep running on
  timeout; the worst case is a cohort logged whose think-block never
  reached the model - the next-day judge still rules on those fires,
  which typically read as loose topical matches and land not-engaged.
- **`/samskara-backfill-sweep` cron route** - every 10 minutes
  (`nak-samskara-backfill-sweep`, `*/10`), gated by
  `samskara_backfillable_exists()` (a cheap EXISTS on the
  quarantine pool; idle ticks never POST). Claims up to two quarantined claims and drives
  each through retrieve -> judge -> fold -> gate under
  EdgeRuntime.waitUntil. See "Evidence backfill: the warmup pool".
- **Inline `CohortPanel` in `Chat.svelte`** - on thread load,
  `Chat.svelte` calls `samskaraListFiresForThread`,
  `samskaraListSubstrateForThread`, and
  `samskaraClusterThreadFires` once. Fires group by
  `user_round`, substrate joins on `user_message_id`. Each user
  message in the transcript gets a pulse-icon toggle in its
  action row; click it to expand a `CohortPanel` anchored to
  that turn. End-of-turn the loader is invoked again so the
  just-fired cohort appears under its triggering message
  without a manual refresh. Cohort fires + substrate for one
  round are exclusively the inline panel's domain - neither the
  Samskara tab nor the mood modal carries per-message detail.
- **`runChatLoop` end of turn** - after the terminal assistant
  row persists, the loop calls
  `recordSubstrateStub(supabase, threadId, userMessageId,
  assistantMessageId)` as a fire-and-forget write. The
  assimilator phase enriches the stub later; this call does no
  LLM work.
- **`samskaraOnTurnTail(admin, userId)`** - fired from
  `getStreamingResponse`'s `EdgeRuntime.waitUntil` tail on
  completed turns, sequenced curation -> samskara.
  Runs the session-responsive phases: a capped assimilate drain,
  then one pair-relate probe, then one mint probe. (Reaction
  scoring is no longer a tail phase - it moved to the next-day
  evaluation sweep, `samskara_evaluation.ts`.)
- **`runSamskaraSweepTick(admin)`** - the hourly
  `nak-samskara-sweep` pg_cron job (`23 * * * *`) pg_net-POSTs
  `/venice/samskara-sweep` (a `sweepHandler` route, service-role
  gated). Drains the cross-user assimilate queue, then runs the
  per-user maintenance probes (pair-relate, mint, dedup,
  compound-regen) for every user with recent samskara activity,
  then the stale-summary catch-up lane: compound-regen only, for
  users whose summary is past the read side's 24h ceiling with
  conversation activity since it was generated. The catch-up
  driver, and the only driver for the heavy timing-insensitive
  phases.
- **Embeddings backfill** - the server-side backfill's round-robin
  picks up the `samskara-substrate` source automatically. No
  samskara-specific entry point on that side; the `EMBED_SOURCES`
  registry entry shapes the same claim/build/save flow memories and
  the other sources do.
- **Mint relay** - `insertMint` publishes a `samskara-mint`
  Broadcast event (`(valence, confidence)`) on the user's
  private `samskaras:<uuid>` topic via
  `_shared/samskara-mint.ts`. `Chat.svelte` subscribes through
  `SupabaseService.subscribeToSamskaraInserts` and routes the
  payload into `notifySamskaraMint`, which dispatches
  `SAMSKARA_MINT_EVENT` on `window`; the `SamskaraMoodSync`
  component mounted inside `Chat.svelte` listens for it and
  publishes the valence-mapped mood to `moodState`, which the
  diagnostic-pill column renders. INSERT-only by design:
  `insertMint` is the sole insert path, so dedup-reinforce hits
  (which UPDATE an existing row) stay silent. Broadcast rather
  than a postgres_changes echo keeps `samskaras` out of the
  realtime publication - its fire-bookkeeping UPDATE churn had
  made `realtime.list_changes` decode the table's WAL the
  single largest database-time consumer.

## Data model

Six tables. All RLS-scoped to `auth.uid() = user_id`, all
created with `if not exists`, all RLS policies
drop-then-recreated per the project's idempotency convention
(see `supabase/schema.sql`'s header comment).

### `samskara_substrate`

Per-round episodic observations. Written as a thin stub at
chat time; enriched in the background.

- `id uuid primary key default gen_random_uuid()`.
- `user_id uuid` (FK to `auth.users`).
- `thread_id uuid` (FK to `threads` on cascade).
- `user_message_id uuid not null` and `assistant_message_id
  uuid` (nullable when the assistant turn errored or was
  aborted). The anchors the assimilator reads.
- `situation text`, `outcome text`, `valence real` - filled by
  the assimilator agent. Null at chat-loop write-time. Valence
  is a continuous scalar in roughly [-1, 1] capturing emotional
  charge; zero is neutral.
- `situation_embedding vector(2048)` - null until the
  embeddings backfill fills it from the enriched `situation`
  text. Padded from 384-dim gte-small native via
  `padEmbeddingForStorage` (see `src/lib/models/index.ts`).
- Claim columns for each pending phase: `(embedding_claim_holder,
  embedding_claim_expires)` for the substrate-embed source and
  `(assimilate_claim_holder, assimilate_claim_expires)` for the
  assimilator phase. Two phases write to this row at different
  times so they need independent claims.
- `pair_seeded_at timestamptz` - the pair-relate seed cursor.
  Stamped when this row is chosen as a pair-relate seed; the probe
  always seeds the longest-unseeded embedded row, so the seed
  round-robins the corpus. See `samskara_pair_probe_candidates`.
- Partial indexes on `(user_id, created_at) where situation is
  null` and `(user_id, created_at) where situation_embedding is
  null and situation is not null` keep the claim queries cheap
  as the substrate table grows; a third on `(user_id,
  pair_seeded_at nulls first) where situation_embedding is not
  null` orders the pair-relate seed pick.

### `samskara_associations`

Pair-labels between substrate rows, written by the relator
phase.

- `id`, `user_id`, `a_id`, `b_id` (FKs into substrate on
  cascade).
- `articulated_relation text not null` - the relator agent's
  short label.
- `kind text check in ('pattern', 'contrast', 'prerequisite',
  'consequence')` - the relator's taxonomy. The fifth scratch
  category `'orthogonal'` is not an association; orthogonal
  verdicts are recorded in `samskara_pair_declines` so the
  probe never re-asks the pair.
- `reinforcement integer default 1` - bumped by the
  `samskara_associate` RPC's conflict clause when the same
  pair+label is written again. Re-encounters are rare by design
  (the probe skips adjudicated pairs), so in practice this only
  increments when the turn-tail and sweep drivers race the same
  fresh pair.
- `minted_at timestamptz` - consumption stamp for the
  association-mint probe (see Mint phases). NULL until the edge
  has been fed to the mint probes; set on mint, dedup-hit, OR
  decline alike. A stamped edge leaves the candidate pool
  permanently (substrate is immutable, so its evidence can't
  change); fresh corroboration re-opens a pattern as NEW
  unstamped edges. Per-edge, never per-hub.
- `last_reinforced_at`, `created_at` timestamps.

(An old `relation_embedding vector(2048)` column was dropped when
association-mint landed - never populated or read. Noted here only
so a reference to it in the association-mint plan's history doesn't
read as a missing column.)

All accept-writes go through `samskara_associate` (security
definer, service_role-only): PostgREST upserts can only SET
conflict columns to payload values, so the reinforcement
increment has to live in SQL. The consumption stamp is a plain
service-role `UPDATE ... set minted_at` from the probe.

### `samskara_pair_declines`

Permanent ledger of relator "orthogonal" verdicts, keyed
`(user_id, a_id, b_id)` with the pair in canonical order
(`a_id < b_id`, same convention as associations). Substrate
rows are immutable once assimilated, so a verdict is permanent - no TTL, no re-asks. The pair-relate probe unions this table
with `samskara_associations` to build the adjudicated set it
skips during candidate selection; once every pair in the window
is adjudicated, the probe returns without a Venice call.
Select-only RLS for the owner; writes come exclusively from the
service-role client.

### `samskaras`

The unit: a predictive claim minted from substrate clusters and
association edges (see Contracts).

- `id`, `user_id`.
- `prediction text not null` - the minter agent's one-or-two-
  line claim. This is what the chat-time fire query runs
  against, via `prediction_embedding`.
- `prediction_embedding vector(2048) not null`.
- `inner_voice text` - optional silent self-talk fragment;
  rendered in the priming block when present, truncated past
  80 chars.
- `valence real` - aggregated from substrate provenance. Same
  scalar as on substrate.
- `confidence real default 0.5` - the verdict posterior, kept
  equal to `health` (see Health: the verdict posterior).
- `health real default 1.0` - the derived posterior, recomputed
  by `samskara_apply_evaluation`; clamped to [0, 1]. **NO threshold
  filter at fire time** - see Gotchas.
- `fire_count int`; `confirm_count real`, `disconfirm_count
  real` (fractional by design - the per-genuine-test discount and
  the `w_soft` soft-miss weight are sub-unit; an int column would
  truncate them to 0; see Gotchas);
  `last_fired_at`, `created_at`, `updated_at`.
- `activated_at timestamptz nullable` - the evidence-backfill
  warmup state. NULL = QUARANTINED: the claim is invisible to the
  fire RPC (no priming, no fires, no cohorts), to the population
  cap and collapse counts, to the eviction tiers, and to the
  compound-summary + intent context reads. Non-null = ACTIVE,
  identical to pre-backfill semantics. See "Evidence backfill:
  the warmup pool" below.
- `backfill_claim_holder` / `backfill_claim_expires` - the
  worker's claim pair; `backfill_attempts int` - judged exchange
  count.
- Index on `(user_id, health desc, confidence desc)`.

### `samskara_provenance`

Audit trail for what each samskara was minted FROM - its
formation cluster, not its later reinforcement history. Kept
even if the underlying substrate or association is deleted (no
FK on `ref_id`); debugging beats normalisation.

- `samskara_id` (FK on cascade), `user_id`, `kind text check in
  ('substrate', 'association')`, `ref_id uuid`,
  `weight real default 1.0`.
- Primary key `(samskara_id, kind, ref_id)`.
- Claims carry `'substrate'` provenance always, plus
  `'association'` provenance when minted from the association
  graph (the association-mint path - those rows carry BOTH kinds,
  the only mixed-provenance case, `weight` = the edge's
  reinforcement snapshot at consumption time).
- Records the mint-time topical cluster only. Dedup-reinforce
  (`samskara_reinforce_existing`) deliberately does NOT append
  provenance: appending the recency batch on every re-observation
  grew the list without bound (200+ rows, mostly temporally-
  adjacent bystanders) and buried the formation evidence. A
  merge (`_samskara_merge_pair`) still copies the loser's
  provenance to the winner - that's a second samskara's genuine
  formation evidence, not a re-observation.

### `samskara_fires`

One row per samskara fired per turn. Drives reaction
reinforcement and cohort detection.

- `id`, `user_id`, `samskara_id` (FK on cascade), `thread_id`,
  `cohort_id uuid not null`, `user_round integer`, `fired_at`,
  `score real not null`, `was_confirmed boolean`, `verdict text`.
- `cohort_id` is shared across the set of samskaras fired
  together on the same turn, generated client-side when the
  chat loop assembles the fire. Lets the reaction classifier
  and the co-fire dedup merge operate on the
  cohort as a unit.
- `user_round` is the 1-based index of the user message that
  triggered this cohort, counted by `countUserRounds(history)`
  in the chat loop at fire time. The inline `CohortPanel` in
  the chat transcript walks user messages in transcript order
  and joins on this column. Nullable for legacy rows; a
  one-time backfill ranks each (user_id, thread_id) cohort by
  min(fired_at) and assigns sequential integers, which is exact
  when every user message produced a fire and off-by-N for
  threads with cold-start gaps.
- `score` is the ranking score at fire time, kept for
  analytics.
- `verdict` is the authoritative judgment, written by the
  next-day evaluation judge (held / contradicted / not-borne-out
  / not-engaged; NULL = not yet judged). `was_confirmed` is kept
  in sync for legacy readers: held -> true, contradicted and
  not-borne-out -> false, not-engaged stays NULL.
- Partial index on `(user_id, thread_id, fired_at desc) where
  was_confirmed is null` - served the retired reaction-classify
  unresolved poll; now vestigial (an unused-index advisor will
  flag it for a later drop).
- Partial index on `(user_id, thread_id, user_round) where
  user_round is not null` targets the inline CohortPanel
  lookup ("which cohort fired at user-round N in this thread").

### `samskara_control_verdicts`

The judge's control arm (see "Health: the verdict posterior"). One
row per unfired claim the judge ruled on alongside a thread's fired
claims.

- `id`, `user_id`, `thread_id`, `samskara_id` (FK on cascade, same
  lifecycle as a fire row), `verdict text` (the same four values as
  `samskara_fires.verdict`, never NULL - a control is only recorded
  once judged), `judged_at`.
- Insert-only from the evaluation sweep's service-role client;
  self-selectable for the owner. Nothing reads it on a hot path - it is an audit ledger for the fired-vs-unfired engagement
  comparison.

### `samskara_compound_summary`

Cached prose, one row per user. The always-on block that rides
at the top of every system prompt.

- `user_id uuid primary key`, `summary text`,
  `smoothing_rubric text`,
  `samskara_count_at_regen int`, `last_regen_at timestamptz`,
  `regen_claim_holder text`, `regen_claim_expires timestamptz`.
- Per-row claim so multiple devices coordinate regeneration
  instead of duplicating the fast-model call.
- **The B10 second output**: the same regen pass builds a per-user
  smoothing rubric (a second, independent model call over the same
  top-samskaras payload, run in parallel) - the calibration the
  composite stage's smoothing question appends at judge time (see
  `./clarity.md`). The rubric can only SPECIALIZE the fleet
  standard (the fixed anchors always ride); it never replaces it,
  and it never rides a system prompt (the priming-hazard rule - detection-side material only). Failure semantics: a failed rubric
  build coalesces at the save RPC (null keeps the stored rubric); a
  failed SUMMARY build saves nothing at all (the freshness contract
  owns `last_regen_at`), deferring the built rubric one regen pass.

## Contracts

### Turn-entry side (server, synchronous, no LLM)

The IO half (`getCompoundSummary`, `fireSamskaras`) lives in
`venice/priming/samskara.ts`; the pure formatter
(`formatPrimingThinks`) in `venice/priming/samskara-format.ts`. The
service-role admin client has no `auth.uid()`, so the RPCs are called
with an explicit `p_user_id`.

- `getCompoundSummary(admin, userId, log): Promise<string | null>` - reads the cache row. Returns null on cold start (no row yet
  or `summary` is null/empty) and when `last_regen_at` is older
  than `STALE_CEILING_HOURS` (24h). Fetch/RPC errors are
  swallowed and surface as null so a transient blip doesn't
  propagate into the orchestrator's priming path.
- `fireSamskaras({ admin, userId, threadId, userRound,
  userText, signal?, log }): Promise<FireResult | null>` - embeds
  `userText` via `localEmbed`, pads the query, runs `samskara_fire_top_k`,
  drops dead-tail rows below `FIRE_SCORE_FLOOR`, and persists a
  `samskara_fires` row per surviving hit via `samskara_record_fires`.
  `cohort_id` is generated with `crypto.randomUUID`. Returns null
  on empty corpus, empty input, embedding failure, or RPC
  failure; errors are logged at debug so a chat turn is never blocked.
- `queryFiredSamskaras({ admin, userId, apiKey, queryText, signal?,
  log }): Promise<FiredSamskara[] | null>` - the read-only half of a
  fire (embed + top-k + score floor, NO cohort write). `fireSamskaras`
  is this plus the record step. Exists for callers that want advisory
  context without touching fire bookkeeping - today that is the
  second-thoughts refinement probe, which keys a query to the doubt
  note + user text and must not double-count the round's fire (see
  `./second-thoughts.md`). Same swallow contract.
- `recordSubstrateStub(supabase, threadId, userMessageId,
  assistantMessageId | null): Promise<void>` - the surviving
  browser end-of-turn write; one INSERT via
  `samskara_record_substrate`. `situation` / `outcome` /
  `valence` / `situation_embedding` all null; the formation
  pipeline fills them. Errors swallowed; fire-and-forget.
- `formatPrimingThinks({ compoundSummary, fire }): { compound,
  fire }` - pure. Returns the two `<think>`-block bodies (or null
  per field when the signal is absent): the compound paragraph and
  the fire bullets sorted by score descending. The orchestrator
  prepends the `SAMSKARA_*_THINK_MARKER` provenance comments when it
  wraps the bodies in `<think>` tags (markers ride at wrap time so
  this stays a pure projection and the budget math is untouched; see
  prompt-augmentation.md -> "Provenance markers"). Keeps the top three
  fires in full form and abbreviates the rest when total length
  exceeds `PRIMING_CHAR_BUDGET` (2400 chars); drops the weakest
  entries one by one if abbreviation alone doesn't fit.
- `topKForCorpusSize(n, kBase): number` - computes
  `max(1, ceil(kBase * log10(n + 10)))`. The fire call passes
  `topKForCorpusSize(100, K_BASE) = 11` - the rendered set, not a
  generous multiple of it. Fires past what `PRIMING_CHAR_BUDGET`
  renders never reach the model and are pure bookkeeping (judge
  padding, fire_count inflation, co-fire saturation). A score-based
  cutoff was measured and rejected (2026-08): the RPC truncates at k
  BY SCORE, so recorded cohorts are definitionally the closest-scored
  k rows and their within-cohort ratios stay compressed regardless of
  health spread - there is no knee to calibrate against, only this
  structural line. The formatter still does the budget trim.

### Formation side (edge function, fast-model agent calls)

Each phase is a one-row-at-a-time probe that mirrors the
embeddings backfill's claim -> process -> save shape. Two
drivers run the phases, split by timing sensitivity:

- **Turn tail** (`samskaraOnTurnTail`) - an assimilate drain
  capped at `TAIL_ASSIMILATE_CAP` (3) so one tail invocation
  never monopolises the background budget, then one pair-relate
  probe, then one mint probe (the in-session toast
  surface).
- **Hourly sweep** (`runSamskaraSweepTick`) - a cross-user
  assimilate drain capped at `SWEEP_ASSIMILATE_CAP` (10) via
  the definer claim `samskara_claim_next_assimilate_for_sweep`,
  then for every user with recent activity
  (`samskara_sweep_users`, a 2h window of substrate or fires)
  the pair-relate, mint, dedup, and
  compound-regen probes, then the stale-summary catch-up lane:
  compound-regen only for users the rotation skips (stale
  summary past the read side's 24h ceiling + conversation
  activity since it was generated), selected by
  `samskara_stale_compound_regen_users`, oldest first, capped
  at `STALE_REGEN_SWEEP_CAP` (5) per tick.

Dedup and compound-regen are cron-only: dedup
is population maintenance, and the compound summary tolerates a
day of staleness in the priming block. Evaluation is neither a
tail nor a sweep phase - it rides its own day-gated cron
(`nak-samskara-evaluation-sweep`; see the Evaluation contract
below).

There are no per-phase throttles. One trigger runs one rotation,
so the trigger cadence (turn or tick) IS the rate limit - nothing rotates continuously. The one bounded exception:
the association mint probe adjudicates up to `ASSOC_HUBS_PER_TICK` (3) hubs
per rotation - each a minter call - stopping at the first
non-verdict or when headroom runs out; the constant is the spend
ceiling. A Venice rate-limit re-throws out
of any phase and abandons the rest of the rotation (the next
turn or tick retries with fresh budget); any other phase failure
logs and yields to the next phase.

- **Assimilate** - `agentAssimilate(apiKey, userMsg,
  assistantMsg, secondThoughts?) -> {situation, outcome, valence}
  | null`. Reads the raw exchange, returns structured substrate
  fields. When the assistant row carries a second-thoughts DOUBT
  verdict (hedge/reframe/correct - never conviction;
  `doubtForAssimilation` is the gate), it rides the payload as
  `assistant_second_thoughts` so the misgiving colors `outcome`
  and `valence` - the embarrassment-event feed from
  [second thoughts](./second-thoughts.md). Timing is forgiving:
  the reviewer writes seconds after the turn, assimilation runs a
  later tail or the hourly sweep, so the verdict is normally
  present; a missing verdict just degrades to the doubt-free
  payload. Claim RPC `samskara_claim_next_assimilate` (per-user,
  tail) or `samskara_claim_next_assimilate_for_sweep` (cross-user,
  sweep); save RPC `samskara_save_assimilation_if_claimed`. Both
  claim RPCs carry the same junk-data gate as the reflection /
  wiki / evaluation claims: a stub whose thread has fewer than two
  user messages is never claimed. One-shot lookups ("how does
  postgres paging work") say nothing about the user, and letting
  them into substrate polluted mints and the
  summary upstream. The gate defers rather than drops - the
  round-1 stub of a thread that grows becomes claimable as soon as
  the second user message lands, so real conversations lose
  nothing; stubs of threads that stay one-shot wait unclaimed
  forever (the health snapshot's `pending_assimilate` excludes
  them so they don't read as a stuck worker). Cap
  hits are logged, never silently truncated - the next trigger
  continues the drain.
- **Pair-relate** - `agentRelate(apiKey, a, b) -> {kind, label}
  | null`. The phase reads recent embedded substrate, seeds on
  the most recent row, finds its closest embedded neighbour by
  cosine in JS, and calls the relator agent. v1 uses that naive
  "seed = most recent" approach; one pair per probe keeps the
  LLM call rate bounded. Orthogonal verdicts skip the write.
  Associations are upserted via a direct
  `admin.from('samskara_associations').upsert(...)` with
  `onConflict` on the unique key and an explicit `user_id`
  (the column default is `auth.uid()`, NULL under the service
  role), not an RPC. The JS-cosine here depends on the module's
  `parseVector` turning PostgREST's pgvector text form into a
  real array; see the embeddings gotcha below.
- **Mint (recency)** - `agentMint(apiKey, MINTER_PROMPT,
  {sample_labels, sample_observations, reinforcement}) ->
  {prediction, inner_voice, valence, confidence} | null` (null
  covers both parse failure and an explicit `confirm: false`
  refusal). The probe is population-gated via the shared
  cap-or-evict gate: at or above `POPULATION_TRIPWIRE`
  (300, mirroring the collapse RPC's `p_target_count` - see the
  treadmill gotcha) it logs at warn and returns
  before any Venice spend (the transition eviction attempt fires
  first; see the decay section). With headroom, the
  phase fetches the recent embedded substrate window, then
  builds a **topical cluster**: it seeds on the most recent row
  and keeps only the later rows whose situation embedding is
  within `MINT_CLUSTER_COSINE_FLOOR` (0.6) of the seed, capped
  at `MINT_CLUSTER_MAX` (5). It mints only when the coherent
  cluster reaches `MINT_CLUSTER_MIN` (3); a topic-hopping window
  collapses to a sub-threshold cluster and is skipped rather
  than fused into a cross-topic prediction. The same cluster is
  what the minter sees AND what gets recorded as provenance, so
  provenance names the rows that actually share the claim's
  topic. The agent's `confirm: false` path is a weak first-line
  filter (it refuses clusters it thinks are too thin) but it
  can only see the sample, never the existing samskara corpus,
  so on its own it produces near-duplicate twins of older
  claims as the sample drifts. A second dedup guard runs after
  the prediction is embedded: `samskara_nearest_by_prediction`
  returns the closest existing samskara by CENTERED cosine on
  `prediction_embedding` (both vectors have the user's corpus
  mean subtracted first - see "Similarity calibration" below);
  when the similarity exceeds
  `MINT_DEDUP_COSINE` (0.50 centered), the loop calls
  `samskara_reinforce_existing` - nudging health up by
  `MINT_DEDUP_HEALTH_BUMP` (0.02, capped at 1.0), and NOT
  touching provenance - instead of inserting a twin. Only
  genuinely novel predictions fall through to the insert path.
  The minter prompt explicitly invites negative predictions
  ("user tends to NOT do Y") and assistant-behavior
  predictions ("user expects the assistant to ask before
  suggesting code") alongside the standard positive shape.
  The insert goes through the admin client with an explicit
  `user_id` (the column default is `auth.uid()`, NULL under the
  service role). `insertMint` then publishes a `samskara-mint`
  Broadcast event to the user's private topic, which reaches
  `Chat.svelte`'s subscription and re-emits `SAMSKARA_MINT_EVENT`
  for the mood pill. Dedup-reinforcement inserts nothing and so
  emits no mint event - the intended toast semantics - though it
  logs so the Logs drawer shows "dedup-reinforced existing"
  breadcrumbs.

  A third tool - `samskara_collapse_by_cofiring(...)` - handles
  ongoing redundancy consolidation. It's the same RPC the
  sweep's dedup probe runs each tick (see below); it has no
  manual UI trigger - dedup runs autonomically. Idempotent.
- **Mint-from-associations** (`mintFromAssociationsProbe`, SWEEP
  ONLY) - mints from the association graph instead of the recency
  window, so cross-session recurrence that no recency window can
  co-locate still reaches the minter. Adjudicates up to
  `ASSOC_HUBS_PER_TICK` (3) hubs per sweep tick - a verdict stamps
  the fed hub's edges so the next cluster read returns a different
  hub; any other outcome breaks the loop. Each hub carries the same
  the same cap-or-evict gate as the recency mint, checked
  BEFORE the cluster read: a gated skip is a non-verdict, so the
  hub's edges stay unstamped and the evidence waits intact. The
  gate parity matters - see the probe-order note in the eviction
  section - and a declined hub does not fill the slot its eviction
  freed, so one victim can fund several adjudications in a tick.
  With headroom, `samskara_association_cluster`
  picks the hub (the substrate row with the most summed
  reinforcement over its UNCONSUMED edges, >= 2 distinct partners)
  and returns ONE representative (highest-reinforcement) edge per
  the hub's top (`MINT_CLUSTER_MAX - 1`) partners. The RPC collapses
  to one edge per (hub, partner) BEFORE ranking, because
  pair-relate's label-in-the-unique-key means a hot pair accrues
  dozens of near-duplicate-labeled edges - without the collapse
  those flood `sample_labels` and skew hub selection toward the
  most-relabeled pair, not the best-connected observation (QA caught
  one hub with 28 edges across 2 partners). `buildAssociationCluster`
  folds those into the minter payload - hub + distinct-partner
  observations (situation, outcome, valence; the RPC snapshots all
  three per endpoint) as `sample_observations`, the edge labels in
  the otherwise-empty `sample_labels` slot, summed reinforcement as
  the strength hint. Same `agentMint`, embed, and dedup guard as
  the recency mint, then provenance = member substrate rows (`weight`
  1.0) PLUS the consumed edges as `'association'` (`weight` =
  reinforcement). **Self-quenching:** every minter verdict - mint,
  dedup-hit, OR decline - stamps the fed edges `minted_at` so a
  stable graph spends one call then goes quiet; only a non-verdict
  (transport/parse/embed failure or a failed insert) leaves them
  unstamped to retry. `agentMint`'s return splits three ways
  (`MintResult | 'declined' | null`) precisely so this probe can
  stamp a clean decline but never stamp a failure. Absent from the
  turn tail on purpose: cross-session consolidation isn't
  latency-sensitive, and keeping it sweep-only holds per-turn
  Venice spend flat.
- **Evaluation (next-day judge)** - `samskara_evaluation.ts`, the
  `nak-samskara-evaluation-sweep` cron. NOT on the turn tail: it waits
  until a conversation has settled (same next-day + `>= 2`-round gate as
  reflection), then judges every samskara that FIRED in the thread and
  routes the GENUINE-TEST verdicts (held / contradicted / not-borne-out)
  through `samskara_apply_evaluation` - the sole writer of the verdict
  tallies and the derived health posterior. Not-engaged verdicts are
  stamped on the fire rows only; they never reach the RPC (see Health:
  the verdict posterior). The
  fired-prediction list is judged in batches of `EVALUATION_BATCH_SIZE`
  (20), one structured completion per batch with the transcript resent
  each time - long threads fire 40-90+ distinct samskaras, and a single
  completion over the whole list truncates its verdict map at the token
  budget (see the truncation gotcha below). A zero-verdict run (every
  batch truncated or unparseable) does NOT advance the evaluation
  cursor; the thread re-qualifies next tick, bounded by the claim RPC's
  `evaluation_attempt_count < 3` gate. The judge answers a two-step
  decision tree: STEP 1, did the prediction's situation actually arise?
  If not, `not-engaged` (a loose topical fire, no fair test) - the
  skeptical default applies to this question only. STEP 2, for engaged
  predictions only: `held` (a POINTABLE moment where the user did the
  predicted thing - mere consistency is not confirmation, and the
  prompt carries the operational test "would the transcript look any
  different if the prediction were false?"), `contradicted` (did
  the opposite), or `not-borne-out` (situation arose but the tendency
  did not distinctly appear - a soft miss, including the consistent-
  but-undemonstrated case); the prompt forbids falling back to
  `not-engaged` once the situation is deemed to have arisen, and
  carries worked examples of all four verdicts plus the broad-
  prediction trap. The held bar exists because a consistency-is-
  confirmation judge ruled 92.5% of genuine tests `held` in prod
  (2026-07 audit), pinning `p0` at ~0.95. Firing is recall; this
  four-way is precision - splitting the old single `not-engaged` bucket
  is what lets health discriminate (see Health: the verdict posterior).
  Firing is the relevance gate, so an untested prediction is never
  judged. It replaced a live 1-10 minute reaction classifier
  (`agentClassifyReaction` + `samskara_apply_reaction`)
  that resolved only ~4% of fires; `was_confirmed` is now set by the
  judge (`held` -> true, `contradicted` -> false) for the legacy panels
  that still read it.
- **Dedup** - `samskara_collapse_by_cofiring(...)` RPC, no LLM.
  Cron-only.
  Two-pass: a primary co-firing-based pass merges pairs
  that reliably activate in the same cohort (Hebbian
  redundancy), and a population-count safety cap falls through
  to pure embedding-cosine greedy merge when the pool still
  exceeds target. Each pass preserves the older row as winner,
  retargets fires + provenance, folds counters, deletes the
  loser. Per-call capped at 20 merges so one RPC never runs
  unboundedly; repeated ticks drain any backlog.
  See the Dedup formula below for parameters and rationale.
- **Compound-regen** - cron-only; three-step dance. First
  `samskara_should_regen_compound()` returns a decision payload
  (cheap). If `should_regen`, try to claim via
  `samskara_claim_compound_regen(holderId, 180s)`. If claimed,
  read the top `max(8, ceil(5 * log10(N + 10)))` samskaras
  ranked by `(health desc, confidence desc)` (a direct
  admin-client table read - no RPC exists for it), call
  `agentSummarizeCompound`, and save via
  `samskara_save_compound_summary_if_claimed`. The 180s claim
  TTL means a failed regen unblocks the slot within 3 minutes
  rather than parking the next tick for 20.
  Two drivers reach the probe: the sweep rotation (users with
  recent samskara activity) and the stale-summary catch-up lane
  (`samskara_stale_compound_regen_users`), which regens users
  whose summary is past the read side's 24h ceiling AND who
  have chatted since it was generated - without the lane, a
  user who keeps chatting but mints nothing new keeps a stale
  summary until the prompt block disappears.

### Fire ranking formula

`samskara_fire_top_k` ranks by three multiplicands:

```text
relevance = clamp(centered_cosine / 0.30, 0, 1)
score     = relevance
          * sqrt(max(health * confidence, 0))
          * (1 + 0.1 * ln(1 + confirm_count + disconfirm_count))
```

The first term is the CENTERED cosine (both the message embed and
the claim's stored vector have the user's corpus mean subtracted - see "Similarity calibration") ramped linearly to saturation over
[0, 0.30]. Under gte-small the raw cosine between any two of a
user's texts occupies [0.67, 1.0] regardless of meaning, so the
old raw `cos^1.3` factor carried almost no ranking signal while
the sqrt(health x confidence) term - a 0.2-wide range - weighed as
much as relevance, and one claim fired on 100% of post-repair
cohorts. Centering restores the spread, and the linear ramp makes
the intended invariant actually true: claims above the ramp's knee
(all centered cosine >= 0.30) score on health alone - relevance
first, health as tiebreaker among the genuinely relevant - while
claims in the ramp's body are ordered by relevance with health
unable to close a 2x gap. A negative centered cosine (opposite of
the corpus mean) clamps to zero score, so a fully off-topic
message produces near-zero fires instead of a rank-normalized
system always firing a top-1 at full relevance. The old cos^1.3
exponent is retired: it existed to sharpen an absolute-cosine
ordering that no longer exists.

The sqrt term softens both the confidence and health axes so a
strong-but-distant samskara can't crush a weak-but-relevant
one. The ln term is a sample-size bonus: two samskaras with
identical confidence but different sample sizes (4/5 vs 80/100
confirms) rank by sample size when relevance and health are
close. Caps at ~1.46x for N=100; a brand-new samskara at N=0
still ranks normally so it can fire and accumulate signal.

(A "parent wins" rule - a compound standing in for the claims it
was built from - was removed with the compound layer; see the
retirement note at the top. Its slot-saving effect is gone with
it: an idea family stated several ways can again take several of
the k slots. The observability tab's concentration metric is
the instrument that watches for that shape.)

### Similarity calibration: centered cosine + the probe set

Every samskara similarity comparison - fire ranking, mint dedup,
topical clustering, pair-relate, co-fire collapse, and the
diagnostics clustering/search - runs on
**centered cosine**: both vectors have a corpus mean subtracted
before the cosine is taken. This is not a style preference, it
is a correctness requirement of the encoder.

gte-small (like most BERT-family sentence encoders) is
anisotropic: every vector carries a large shared component, so
raw cosine between ANY two of one user's texts lands in a narrow
high band no matter what the texts mean. Measured 2026-09-05 on
the prod corpus: claims [0.764, 0.949], substrate [0.673, 1.0].
The four absolute thresholds inherited from the bge-m3 era
(tuned around a ~0.575 pairwise mean) all fell below that band's
floor, which produced the September 2026 collapse: co-fire
collapse merged every qualifying pair unboundedly (the corpus went
129 -> 39 in two days) and mint dedup absorbed 98% of new claims.

**Two means, one per register.** Claims share a prompt template
("in situations involving X, this user tends to Y") that
observations do not, so each register carries a different shared
component. Centering claims with the SUBSTRATE mean leaves a
large template residual: measured on prod, claim-vs-claim
nearest-neighbor median is 0.648 under the substrate mean vs
0.404 under the claim mean - the dedup bar would read 85% of the
corpus as duplicates on the wrong scale (this exact bug shipped
in the first draft of the recalibration and was caught by
re-scoring the probe set under the implemented scale). The split:

- **claim mean** - claim-vs-claim comparisons: mint dedup
  (`samskara_nearest_by_prediction`), the density admission check
  (`samskara_density_check`), co-fire collapse, and the
  corpus/thread diagnostics clustering and search.
- **substrate mean** - observation-vs-observation comparisons
  (mint topical clustering, pair-relate probes) and the fire
  path's message-vs-claim comparison (the message is in the
  observation register).

Both live in `samskara_centering` (one row per user, computed by
`samskara_refresh_centering` over substrate situation embeddings
and claim prediction embeddings, refreshed by the hourly sweep).
Comparison-time centering (not stored-centered vectors) means a
recomputed mean is immediately consistent with every stored
vector. The transform is scoped to the samskara pipeline on
purpose: memory, wiki, and document retrieval compare raw
vectors and must not change semantics.

**Cold start: similarity work SKIPS below the floors.** Below 32
substrate rows there is no substrate mean; below 8 claims there
is no claim mean. Raw-cosine fallback is NOT the answer here - raw claim-claim similarity never drops below ~0.76, so the 0.50
dedup bar would read every mint as a duplicate and stall a new
user's corpus from its very first claims (mints start from 3
observations). Instead: `samskara_nearest_by_prediction` returns
no rows (the minter proceeds without dedup), and the collapse
RPC returns empty (its similarity work is destructive, and raw
scale makes it meaningless).
The fire path and substrate probes keep a raw fallback because
they are non-destructive and judged downstream. The first sweep
tick after the floors clear turns everything on.

The five bars are calibrated against a hand-labeled probe set,
not against the live distribution - re-tuning against the live
distribution is circular (the thresholds shape the corpus, the
corpus shapes the distribution) and self-calibrating right after
a rotation locks the pathology in. The 2026-09-05 probe set: 80
claim pairs sampled across the centered range and sorted into
duplicate / same-topic / related / unrelated. **The fixture
lives in the repo** (`supabase/functions/tests/fixtures/samskara-probe-set.json`,
pinned by a Deno test) with the labeling method, the scale it
was scored under, and the per-pair labels - on rotation, re-score
it instead of re-labeling from scratch. Measured separability
(rank AUC, claim-mean scale):

| boundary | AUC | centered position |
| --- | --- | --- |
| duplicate+same-topic vs unrelated | 1.00 | - |
| related vs unrelated | 0.91 | ~0.09 |
| dup+same-topic vs related | 0.92 | ~0.35-0.40 |
| duplicate vs same-topic | 0.53 | NOT separable |

The last row is the design driver: the embedding cannot tell a
rewording from a closely-related sibling. It does not have to duplicate-vs-sibling is the BEHAVIORAL layer's job (co-fire
collapse catches twins; the minter's cluster gives the LLM
context). The bars derived from the probe set (all on the scale
their comparison runs at - claim-space bars on the claim mean,
substrate-space bars on the substrate mean):

| bar | value | space | notes |
| --- | --- | --- | --- |
| mint dedup (`MINT_DEDUP_COSINE`) | 0.50 | claim | top of the dup/sibling overlap zone; prefers letting a twin through (collapse reaps it) over absorbing a sibling (irreversible) |
| density admission floor (`DENSITY_FLOOR`) | 0.40 | claim | counts 71% of duplicate/same-topic pairs toward density, zero unrelated; K=3 established neighbors rejects the mint |
| co-fire collapse floor | 0.30 | claim | below dedup on purpose; co-fire criteria are the real evidence |
| overflow-pass cap floor | 0.40 | claim | no behavioral evidence, keeps the same-idea-family boundary |
| mint cluster floor | 0.05 | substrate | no labels in this space; offset-mapped to just above the distribution median |
| pair-relate floor | -0.20 | substrate | deliberately loose; the relator LLM judges |

The fire path's ramp constant (0.30) sits at the top of the
measured message-vs-claim range (~0.19 best match, 0.299 max
observed) and is effectively never reached - cohort ranking is
relevance-dominated throughout, with health as a modifier.

On an embedding-model rotation, re-score the committed probe set
under the new claim mean, re-solve the bars, update the constants
in `supabase/functions/venice/agents/samskara.ts` + the SQL
defaults in `schema.sql` together, and let the sweep's
`samskara_refresh_centering` rebuild the means. The centering row
keys `model_id`, so a rotation's backfill makes the next refresh
stamp the new id; the bars themselves are checked in code
review, not stored per-model - that remains open work (see
`docs/dev/planned-changes.md`).

### Health: the verdict posterior

Health is a *derived statistic*, not an accumulator. It is a
recency-discounted hit rate - of the times a samskara's topic actually
came up (it fired) and the next-day judge tested it, how often did the
prediction hold? `health` and `confidence` are the SAME number now (the
merge): both are this posterior, so the fire score's
`sqrt(health * confidence)` collapses to it.

`samskara_apply_evaluation(user, held[], contradicted[], not_borne_out[])`
updates each GENUINELY-TESTED samskara online, one discount step plus
the verdict:

```text
discount prior evidence (the forgetting):
  confirm_count    *= d        -- d = 0.5 ^ (1/L), L = half-life in genuine tests
  disconfirm_count *= d
fold in this test's verdict:
  held          -> confirm_count    += 1
  contradicted  -> disconfirm_count += 1
  not-borne-out -> disconfirm_count += w_soft   -- soft miss, w_soft = 0.25
recompute the posterior (written to BOTH health and confidence):
  health = confidence = (confirm_count + k*p0) / (confirm_count + disconfirm_count + k)
```

**Evidence applies once per FIRE, not once per judging run.** A
thread is re-judged every time it settles again, and the judge
re-rules on every samskara that ever fired in it - so the caller
narrows the arrays it passes to the samskaras carrying an UNJUDGED
fire row in that thread (captured before the run's verdict stamps
land). Re-reading the same early exchange is not a second test of
the prediction it already tested; without the narrowing, a
conversation the user returns to counts its early fires once per
settling. Measured before the fix (2026-09-03): 76 of 451 threads
spanned 2+ days and carried 49% of all genuine verdicts, accruing
at roughly 2x, which inflated instincts that happen to fire inside
long conversations relative to identical ones firing in one-offs.
Verdict STAMPS still cover every fire row, so the record stays
complete and the judge may still revise an earlier ruling; only the
posterior input is gated. The `evidence applied to N` count on the
judge's log line is the observable.

**Control arm.** Each judged thread also carries a few claims that
did NOT fire in it (`CONTROL_SAMPLE_SIZE`, 3), drawn at random from
the same fire-eligible pool and tagged in the same continuous p-
sequence so the model cannot tell them apart. Their verdicts land
in `samskara_control_verdicts` and nowhere else - no fire row, no
evidence, no health. They exist because fired claims cannot answer
whether retrieval's selection does anything: every fired claim
already passed the ranker, so comparing fired claims with each
other measures ordering inside the top-k (flat, 2026-10-01), never
selection. The comparison the audit makes is the engagement rate
(situation arose) of fired claims against that of controls on the
same threads; fired well above control means the top-k is earning
its place, parity means retrieval is decorative and the
query-rewrite / rerank option in `planned-changes.md` moves up.
The `controls=N/M` count on the judge's log line is the observable
(recorded over sampled).

`not-engaged` fires are NOT passed to the RPC at all - the verdict is
stamped on the fire rows for the diagnostics surfaces, but the
samskara's evidence is untouched. An earlier version passed them for a
discount-only "forgetting" step; live data killed that: ~80% of judged
fires land not-engaged (a wide-K cosine fire is usually just a loose
topical match), so evidence decayed roughly 4x faster than genuine
tests could accrue it - the largest tally in a 184-row corpus was 5.5
confirms and every posterior sat pinned at `p0` (156/184 rows at 0.95,
min 0.77), which made the health axis carry no information. The
half-life `L` is therefore denominated in genuine tests: firing near a
conversation neither earns nor costs a samskara anything.

`not-borne-out` is the verdict that gives health teeth. The situation
arose and the predicted tendency did not appear - real but weaker
evidence against the prediction than an active contradiction, so it
counts as a fractional miss (`w_soft = 0.25`, the one hand-chosen
magnitude; `k`, `L`, and `p0` are data-derived). The value is a gentle
launch setting: a counterfactual over the live corpus showed only the
product `w_soft * not-borne-out-rate` is identifiable (the rate is
unknown until the judge runs), and `0.25` keeps the effective decay in
the healthy band even if that rate is high - recalibrate upward from the
observed rate if health under-discriminates. Because `p0` is itself
computed from these tallies, soft misses also pull the population prior
down off its ceiling, so the *whole* corpus gains a discriminating
baseline rather than every row sitting at a near-1 `p0`. There is no
backfill: already-judged threads keep their verdicts, so the corpus
migrates to the new calibration forward, over roughly `L` evaluation
cycles per samskara, as new conversations are judged - a gradual
re-weighting, not a one-time mass decay.

`p0` is the **population's aggregate hit rate** (`samskara_population_p0`:
`sum(confirm) / sum(confirm + disconfirm)` across the user's corpus, weak
neutral fallback under 20 evidence) and `k` is the prior strength
(pseudo-count, 5). A fresh or evidence-less samskara therefore sits at
`p0` - the user's own baseline - not a guessed constant. That is the
"calibrate from aggregate metrics" prior: every individual health is a
shrinkage estimate toward the population. The posterior is a weighted
average of {0,1} outcomes and `p0` in [0, 1], so it is inherently bounded
to [0, 1] - it cannot run away.

`confirm_count` / `disconfirm_count` stay **`real`** (the discount makes
them fractional). An integer column truncated the earlier classifier's
sub-unit increments to 0 and froze the whole corpus at health 0 - the bug
this column's type prevents. The two knobs (`p0`, `L`) are data-derived,
not eyeballed: `p0` from the population tallies, `L` from the typical
evaluation cadence. The old reaction-tally Laplace `(confirm+2) /
(confirm+disconfirm+3)` is exactly the `k*p0` / `k` prior here, now
population-derived instead of flat.

### Evidence backfill: the warmup pool

A freshly minted claim carries no evidence until the live judge
happens to test it (p90 time-to-first-genuine-test is ~13 days), and
age cannot distinguish a dormant claim from a dead one. The evidence
backfill closes that gap at mint time, modelled on reconsidering
past experience in light of a new pattern:

- **Quarantine.** New claims insert with `activated_at` null. The
  fire RPC excludes them, so they cannot fire, join cohorts, prime
  replies, or enter the always-on summary or intent context until
  activated. Cap counting, collapse, and eviction see ACTIVE rows
  only (quarantined rows hold no live-corpus slots).
- **Retrieval.** Every substrate round also carries a
  `query_embedding` of the round's RAW user message text - the exact
  text the live fire path embeds, so "would have fired" is an exact
  predicate against the judged-fire population (the doubt-note splice
  belongs to the read-only refinement probe, which records no fires).
  Candidates for a claim are the top-8 rounds by centered cosine
  (substrate-mean register - the fire RPC's register) above a LOW
  floor (0.05; the register tops out at 0.299, so selection is rank,
  not a 0.30-style bar), excluding the claim's birthplace threads
  (BOTH provenance paths - association is a two-hop join), rounds
  whose message is deleted, already-judged pairs, single-round
  threads (the junk-data gate), and rounds younger than 48h.
- **Judging.** One completion per (claim, exchange) pair - never
  batched, never with other claims. The judge reuses the live
  judge's two-step verdict machinery (`buildVerdictRequest` /
  `parseVerdicts` exported from samskara_evaluation.ts) with the
  framing sentence replaced and NO disclosure that the claim is new
  or backfilled (a provenance hint risks a leniency or harshness
  anchor). Slice: the target exchange plus one adjacent on each side.
- **Folding.** Verdicts fold via `samskara_apply_backfill` at
  `w_backfill = 0.5` of the live weights (held 0.5, contradicted
  0.5, not-borne-out 0.125; not-engaged counts toward attempts only)
  into the SAME tallies, one discount event per batch. The per-
  verdict audit ledger is `samskara_backfill_verdicts` (unique on
  claim + exchange, cascade) - never a fire row, so fire_count stays
  "live fires" and the co-fire graph stays behavioral.
- **Activation.** When the pool is exhausted (or 8 attempts spent)
  and >= 1 genuine verdict exists, the claim activates
  (`activated_at` set). The gate reads the LEDGER, not tallies - ledger rows are written before the fold commits, so a crash cannot
  strand a genuinely-engaged claim. A brand-new account with no
  eligible history activates immediately. A claim whose history
  never engaged it pins out of the queue (attempts forced to the
  budget) and dies at the existing 45-day probation reaper - no new
  death machinery.
- **Weighting rationale.** Half weight in both directions encodes
  the owner's framing: reconsider past experience in light of the
  new pattern, but never let the new pattern overwrite it. The
  backfill judge also lacks interactive context, and its slice gives
  a not-borne-out verdict one chance per exchange where a thread
  gives many - the slice biases slightly toward not-borne-out /
  not-engaged when the pointable moment sits just outside it.
- **Validity gate.** M5's readout: P(live verdict agrees with
  backfill verdict) for claims with both. If backfill verdicts do
  not predict live verdicts better than chance, the mechanism
  measures the judge's mood, not the claim, and gets retired.
- **Reading the snapshot numbers with quarantine on:** the
  `never_fired` column counts warming-up rows too (normal mints,
  not the "minted that never match anything" pathology it was
  built for), and the corpus total deliberately does not. Similarity
  retrieval also raises the situation-arose base rate versus live
  firing, so the verdict request's STEP 1 skeptical default is the
  main precision control - the M5 agreement readout is what tells
  us whether that held.
  Constants (budget 8, floor 0.05, weight 0.5) carry the plan's
  labeled-probe-set discipline - the floor needs a NEW labeled
  message-vs-claim probe set (the existing probe set is claim-pairs
  under claim-mean centering, a different register).

### Admission: dedup -> density -> mint (the entry gate)

Mint-time admission is a two-stage quality judgment, then the insert.
Both mint probes (recency and association) run the same order, pinned
structurally by the vitest suite:

1. **Hard-twin dedup** (`samskara_nearest_by_prediction`): 1-NN >=
   0.50, claim-mean register - a near-duplicate reinforces the
   existing row (health bump) instead of minting a twin.
2. **Density check** (`samskara_density_check`): the candidate's
   ESTABLISHED neighbors (genuine tally > 0 AND activated) at or
   above DENSITY_FLOOR (0.40, same claim-mean register) - if the
   count reaches DENSITY_K (3), the idea is already represented K
   times over and the mint is rejected: the evidence reinforces the
   nearest ESTABLISHED claim (the RPC returns it; never an unproven
   newcomer) instead. A rejection in the association probe is a
   VERDICT (the edges stamp consumed) or the hub would re-feed every
   sweep. Both checks FAIL OPEN on error or cold start (claim mean
   not ready) - better a possible redundant claim than a dropped
   signal; the reapers are the cleanup lane.
3. **Mint.**

The gate is the ENTRY half of corpus regulation: the warmup pool
tests entry, admission rejects what adds no representational value,
and the release paths (below) handle death. Corpus size is emergent;
there is no hard cap.

Every adjudication outcome logs an
`admission mix` line (`minted` / `dedup-reinforced` / `density-rejected`
/ `declined`, plus the recency probe's terminal losses `embed-failed`
/ `insert-failed`; the association probe's non-verdicts retry, so they
log no mix line, and the recency probe's minter transport/parse
failure logs only a trace - counting it as a decline would skew the
mix with Venice flakes); the M5 readout counts from those logs.

Calibration (the labeled probe set's discipline, not the live
distribution - re-tuning against the live corpus is circular): at
0.40 the floor counts 71% of duplicate/same-topic pairs toward
density while ZERO unrelated pairs do; 0.45 drops that recall to 48
percent; 0.30 adds only 3 same-idea pairs at the same zero unrelated
cost. K=3 is conservative on the live corpus
(64% of established claims have no same-idea neighbor; 5/138 sit
K-dense). The tally gate is the entrenchment mitigation: a
neighborhood of unproven newcomers must not gate a genuinely new
claim, so only claims the judge has actually tested count.

Accepted seam, same mechanism on the activation side: same-idea
claims minted inside one quarantine drain all activate established
without ever gating each other (the dedup bar only catches 0.50+
twins), so a family the gate would have capped can form in the
minutes a drain takes. The warmup pool drains 2 claims per 10
minutes, co-fire collapse merges the survivors behaviorally, and the
M5 readout watches for the pattern; running a density check at
activation is the escalation if it shows up.

### Decay: relevance-gated forgetting (no wall clock)

There is no wall-clock decay pass. Forgetting IS the evidence discount
above: each time a samskara is genuinely tested without earning a fresh
hit, its prior evidence shrinks and its posterior regresses toward `p0`.
A prediction whose topic never genuinely arises - whether it never fires
at all, or fires only as loose not-engaged matches - never decays, and
waits at its last posterior - untested is not wrong. That is the whole
point of the redesign: decay tracks *being tested*, not elapsed time or
fire volume, so a narrow-but-valid claim is not eroded on the days its
topic is absent.

"Dead" therefore means **repeatedly contradicted** - a posterior driven
well below `p0` by real misses, not mere staleness. The reaper
(`samskara_reap_dead`, the `nak-samskara-reap` pure-SQL cron at minute
:13) deletes only rows whose health is below a RATIO of the owner's own
prior (`health < 0.5 * p0`, per user) AND that have not fired in `>= 14`
days, so genuinely-wrong, long-quiet predictions are cleared while an
untested-but-baseline one is spared (still eligible to fire and prove
itself). The floor is a ratio because an absolute floor was unreachable
arithmetic: the posterior is bounded below by `k*p0 / (m_max + k)` (the
decay ceiling `m_max = 1/(1-d) ~= 14.4`), which at the observed
`p0 ~= 0.95` is ~0.25 - above the old 0.15 floor even for a samskara
contradicted on every test forever, so the reaper could never fire. At
the 0.5 ratio a row is reaped once net miss evidence outweighs roughly
`k` genuine tests' worth of prior.

### Release of never-tested claims: probation + the evidence reaper

Relevance-gated decay has a blind spot: a claim whose topic never
*genuinely* arises - the one-off-lookup mints (a burst of questions
about one technology, a single shopping errand) - never accrues
evidence in either direction, sits at `p0` forever, and occupies
space. Two release paths clear that residue. Both key on
`confirm_count = 0 and disconfirm_count = 0`, which identifies
never-genuinely-tested exactly (any genuine verdict, even a soft miss,
writes a nonzero tally, and the discount decays tallies toward but
never to zero), and both spare a row with an unresolved fire (it may
be the first genuine test, and the next-day judge hasn't ruled).

- **Probation** (`samskara_reap_untested`, same :13 cron statement as
  `samskara_reap_dead`): never-tested rows older than 45 days are
  deleted. The window is grounded in live-corpus measurement (2026-07,
  daily-active user): claims that ever get genuinely tested see their
  first test at median < 1 day, p90 ~13 days, worst observed ~65 days - so 45 days of judge coverage without one genuine engagement means the
  situation isn't part of the user's life. The window is wall-clock and
  calibrated to daily use; a long-idle account under-tests its corpus
  and would need it widened.
- **The evidence reaper** (`samskara_reap_evidence`, same :13 cron
  statement as the other reapers, run unconditionally): the three
  eviction passes - named by content, NOT "tiers" (that vocabulary
  belongs to the retired compound layer). History: their only trigger
  was cap pressure (a capped mint searched for a victim before it
  could proceed); with the population cap demoted to
  POPULATION_TRIPWIRE that trigger disappeared, so the evidence
  standards moved to the reaper cron and run on their own schedule - death by evidence, not by capacity (the same principle as the
  dormancy reaper below). The passes: **UNTESTED-JUNK** (judged >= 10
  times, zero genuine engagements, >= 14 days old; the dormancy
  reaper's residual - it needs a 15-fire all-not-engaged streak
  across 5+ threads, this pass catches the 10-14-judged and
  sub-5-thread shapes), **STALE** (weakly established - total tally
  <= 1.0 - whose last genuine engagement is >= 90 days old; NOT covered
  by dormancy, one old held breaks the streak; the clock runs from
  the last LIVE genuine verdict, falling back to activation for
  claims established by the warmup pool's backfill verdicts - those
  write tallies but never fire rows, so without the fallback they
  could never go stale), and
  **UNDERPERFORMER** (health below 85 percent of the user's `p0`;
  NOT covered by reap_dead, whose floor is 50 percent, or dormancy).
  The pending-fire guard applies to the first two; the underperformer
  pass drops it on purpose - a row that far under water cannot be
  exonerated by one more verdict (a single held moves the posterior
  only a few points), and on an active day the guard empties the
  pool (2026-08 measurement: 115 of 150 rows carried a fire awaiting
  next-day judgment). Merely-quiet rows (the median untested row has
  ~2 judged fires) are NOT collectible.

  `samskara_evict_for_mint` keeps its cap-pressure wiring for the
  transition, but the reaper drains its victim pool hourly, so a
  tripwire-armed mint normally halts (evicting only in the window
  before the next reap tick collects a row that just crossed a
  predicate); the function is
  transition wiring expected to be removed once the M5 readouts
  confirm steady state.

The shared cap-or-evict gate (both probes, one gate) predates the
demotion and remains the wiring: when only the recency probe could
evict, sweep order decided who minted, and the association probe
starved behind an ever-growing unconsumed-edge backlog (1,082 edges
at the 2026-08 audit). With admission now density-gated and the
evidence reaper draining the pool hourly, the gate's eviction arm is
not expected to fire; it exists so a tripwire-armed corpus still has
a bounded escape hatch during the transition.

A released claim is cheap to lose: if the pattern is real and recurs,
minting re-creates it from fresh substrate. A design road not taken:
scoring "is this topic recurrent?" by cosine-matching each samskara
against the substrate archive was measured and rejected - at the 0.6
substrate floor the mint-cluster centroid matched 30-70% of the entire
archive, and at 0.7 known one-off junk still spanned 12 distinct weeks;
the judge's per-fire rulings are the reliable archive-grounded signal,
already computed out-of-sample. The tested majority remains bounded by
`samskara_collapse_by_cofiring`, the density admission gate, and the
release paths above - not by a population number.

History: this replaced a wall-clock `samskara_decay_sweep` (a per-pass
health nudge on a 30-minute cron) plus a live 1-10 minute reaction
classifier that resolved only ~4% of fires. Both are retired and dropped.
Design of record + the model's derivation:
[`plans/samskara-decay-relevance-gated-plan.md`](plans/samskara-decay-relevance-gated-plan.md).

### Dormancy: event-time release for never-engaging claims

The reapers above are wall-clock: reap_dead needs health below the
floor (a never-batting claim never earns it - it sits at p0),
reap_untested needs tally zero (a claim with historical evidence is
exempt), and the STALE pass needs 90 quiet days. None of them reaches
the claim that fires constantly and never once engages: `not-engaged`
is a no-op for the posterior by design (a loose match is not a fair
test), so the claim's score freezes at whatever it earned and the
claim occupies its slot forever. Prod, 2026-10-27: four claims
produced ~150 of the week's 595 not-engaged fires this way (streaks
of 68, 49, 34, 30 with zero genuine verdicts among them).

`samskara_reap_dormant()` deletes them, measured in EVENT TIME - the
claim's own verdicted fires, not days (the owner's usage is spotty; a
silent month is the calendar, not a verdict). The standard:

- the claim's **15 most recent verdicted fires are ALL not-engaged**
  (DORMANT_STREAK; verdicted includes the expired stamps
  `samskara_expire_unjudgeable_fires` writes - "the situation never
  arose" is the same claim administratively);
- those 15 fires **span at least 5 distinct threads**
  (DORMANT_COHORT_FLOOR) - fires arrive per turn and a single hot
  afternoon could manufacture a 15-streak inside one thread, so the
  floor counts conversations, not turns;
- **no unresolved fire** (the spare-the-pending-test guard; the reaper
  runs after expire_unjudgeable_fires in the :13 cron statement, so
  freshly expired stamps count and genuinely-stuck pendings are
  already terminal);
- **the claim is activated** (quarantined claims are the warmup
  pool's domain).

The margin is a canyon, not a tuning problem: healthy claims run
roughly half not-engaged (54% on prod that week), so a 15-fire
all-not-engaged run is far outside healthy noise - the observed junk
sat at 30-68. A narrow-but-genuine claim in a busy neighborhood CAN
be collected; that death is defensible because corpus space is
regulated by admission and release quality (a never-engaging claim
occupies space a better claim could use),
N is set generously for exactly that case, and the plan record
(docs/dev/in-progress/samskara-dormancy-plan.md) preserves the
reasoning.

Deliberately NOT this design's earlier mistake: not-engaged never touches the
tallies, health, confidence, or p0. An earlier design discounted
evidence per not-engaged verdict and live data killed it - evidence
decayed ~4x faster than genuine tests could accrue it (see the 4x
incident on `samskara_apply_evaluation`). The reaper READS the
verdict stream and acts on the pattern; the posterior stays pure
genuine tests.

The detail pane's verdict counts carry
`recent_not_engaged_streak` (the current run's true length), and
`releaseStatus` renders a dormant claim as "dormant - never engaged
in its last 15 judged fires; the hourly reaper collects it" - gated
on the full predicate the UI can see (streak, thread span, no
pending fire), because the pane must not promise collection the
worker won't deliver.

### Dedup formula

Two passes per `samskara_collapse_by_cofiring()` call.

**Primary pass: behavioral redundancy.** A pair (A, B)
merges when all three hold:

```text
cofires(A, B) >= p_min_cofires            -- default 3
cofires(A, B) / min(fires_A, fires_B)
                >= p_min_cofire_ratio     -- default 0.5
centered cosine(embed_A, embed_B)
                >= p_cosine_floor         -- default 0.30
```

Co-fires are counted by self-joining `samskara_fires` on
`cohort_id`. The ratio normalization matters: two samskaras that
*always* fire together when either fires are duplicates; two that
often co-fire but also fire independently are adjacent-but-
distinct. The centered-cosine floor sits deliberately BELOW the
mint-dedup bar (0.50): the co-fire criteria are the real
duplicate evidence, so the floor only has to exclude pairs the
embedding calls unrelated - a true twin the mint bar let through
re-fires in lockstep with its original and is reaped here
behaviorally. Pairs
are merged in descending (ratio, cosine) order so the strongest
redundancies consolidate first.

**Safety cap: population overflow.** If the count still
exceeds `p_target_count` (default 300) after the primary pass,
fall through to pure embedding-cosine greedy merge in ascending
cosine-distance order, refusing to merge pairs with centered
cosine below
`p_cap_cosine_floor` (default 0.40). This pass has NO behavioral
evidence behind it, so its floor keeps the conservative
same-idea-family boundary (the labeled probe set's ~0.92-AUC
split - see "Similarity calibration"). It guards against a
diverse-but-overflowing pool where no pair meets the co-firing
bar but the count is still growing without bound. With the mint
probes' `POPULATION_TRIPWIRE` halt in place this pass is a
backstop for races (a mint slipping through while the count query
fails open), not the routine make-room mechanism - see the
treadmill gotcha. With density admission regulating entry it
should never fire in steady state: a firing is either a race
overshoot (population just past the tripwire) or a
miscalibration alarm (population well past it) - record the
population at fire to tell them apart.

**Per-call cap.** `p_max_collapses` (default 20) bounds work per
invocation. The hourly sweep's dedup probe calls the RPC once
per active user per tick; a genuinely over-populated pool drains
across ticks rather than one giant transaction.

**Winner selection.** Always the older row, matching the
mint dedup-reinforce semantics. Fires, provenance, and
counters fold into the winner via the private
`_samskara_merge_pair(winner, loser, user)` helper; the loser is
deleted.

Spirit note: co-firing as the primary signal maps onto Hebbian
binding - habits that reliably co-activate consolidate into one
habit, regardless of how similar their descriptions sound. Text
embedding becomes a sanity floor, not the primary gate.

### Compound-regen trigger

```text
should_regen =
  last_regen_at is null and samskara_count > 0
  or (now() - last_regen_at) > 6 hours
  or (samskara_count - samskara_count_at_regen)
       >= greatest(3, ceil(5 * log10(samskara_count + 10)))
```

Hybrid time + event with log10 dampening on the event-count
side so a chatty user doesn't thrash regeneration as the corpus
grows. The log10 shows up again on the input-cap side when the
summarizer reads samskaras to feed the agent.

That formula governs WHEN the probe regens. WHO the probe
reaches has two drivers: the sweep rotation (users with recent
samskara activity) and the stale-summary catch-up lane, whose
selector (`samskara_stale_compound_regen_users`) picks users
whose `last_regen_at` is past the read side's 24h ceiling
(`STALE_CEILING_HOURS` - the age at which `getCompoundSummary`
starts returning null) AND who have at least one substantive
message (user or assistant role, non-empty content) created
after `last_regen_at`, plus at least one activated samskara to
summarize. Oldest summary first, capped at
`STALE_REGEN_SWEEP_CAP` per tick; a quiet account is never
selected - its summary stays as-is because there is nothing new
to fold in.

## Delineation: rules and samskara

Samskara is one of two learned-preferences systems that can
inject overlapping guidance into one reply - deliberately. The
split is RATIFICATION, and the overlap is accepted
(same-direction redundancy, never contradiction):

- **Samskara** (this doc) owns patterns inferred from behavior:
  substrate -> mints, with no user ratification anywhere in the
  pipeline. Register: inner life - `<think>` blocks (wire rows
  6-7 in [`./prompt-augmentation.md`](./prompt-augmentation.md)).
- **Rules** ([`./rules.md`](./rules.md)) own explicit standing
  instructions: every rule entered the corpus because the user
  said it or ratified it. Register: directive - a system-role
  block (wire row 4).

A mined-and-approved rule and a minted samskara can state the
same behavioral preference. That is accepted, not a bug: both
push the same direction, so the redundancy costs tokens and
nothing else; a contradiction requires the user to rule against
their own observed pattern, which is exactly the yield rule
working (the explicit instruction wins). Do NOT add cross-system
dedup, suppression, or promotion logic - the trust models differ
(rules: human ratification; samskara: judged evidence), and
merging them breaks both.

The delineation is stated in the LLM-facing surfaces as well:
the samskara fire marker says its expectations are learned
hunches, not rules the user stated; the rules framing line,
RULES_BLOCK, and the rules tool description say the rules are
user-ratified and that a merely-inferred pattern is not rule
material.

## Interactions with other features

- **Evaluation** - the :13 reap cron statement now orders
  `samskara_expire_unjudgeable_fires` -> `samskara_reap_dormant` ->
  `samskara_reap_dead` -> `samskara_reap_untested` ->
  `samskara_reap_evidence`; the dormancy
  reaper reads the evaluation sweep's verdict stamps (and the
  expired stamps expire_unjudgeable_fires writes first).

- **Embeddings** - the embeddings worker drains the
  `samskara-substrate-query` source (the backfill retrieval index);
  a source missing from EMBED_SOURCES is the 2026-08 outage's
  failure shape, and the name-list test pins membership.

- **Rules** (see [`./rules.md`](./rules.md)) - the delineation
  above (the two systems' ownership split and the accepted
  overlap). Mechanically, the D3 shared-embed hoist: the
  think-chain stage starts ONE localEmbed call for the user text and
  hands the promise to both `fireSamskaras` and `fireRules`
  (`queryFiredSamskaras` takes the optional precomputed embed; the
  refinement probe shares ITS composite embed the same way). The
  hoist changes the fire pair's signature - the fire-pair unit test
  (samskara-fire.test.ts) pins the embed-reuse semantics. The rules
  fire adds one cheap RPC to the pregame race; the samskara bundle's
  timing, cohort bookkeeping, and splice position are unchanged.
  REVERSE READ (rules' judging worker): the rules judge is the first
  non-samskara reader of `samskara_substrate` - it retrieves
  historical exchanges by centered cosine against rule situations
  (the RULES mean, not the substrate mean) to judge pending rule
  candidates. Read-only; no substrate means no candidates and rows
  stay pending (never activated), so samskara's own write paths are
  unaffected.

- **Chat** - two seams. The compound + fire reads happen
  server-side: `runServerPriming`'s think chain
  (`supabase/functions/venice/priming.ts`) reads them per turn
  under the shared pregame window and splices the `<think>`
  blocks; the browser chat loop writes a substrate stub at
  end-of-turn (the only samskara write it owns).
  Function side, `getStreamingResponse`'s waitUntil tail drives
  `samskaraOnTurnTail` on every completed turn, sequenced
  curation -> samskara. `Chat.svelte` mounts the
  single `<SamskaraMoodSync />` component and owns the
  `subscribeToSamskaraInserts` realtime subscription that turns
  `samskara-mint` Broadcast events into `SAMSKARA_MINT_EVENT`. See
  `./chat.md` and [diagnostic-pills.md](./diagnostic-pills.md).
- **Embeddings** - `samskara-substrate` registers as a source
  in the server-side embed backfill (`_shared/embed-input.ts`)
  alongside memories and threads. Pure embed work; no LLM calls
  on that path. The backfill's round-robin (cron, every 5
  minutes) handles it automatically - mint latency inherits
  this lag, since a substrate row can't cluster until its
  situation embedding lands. See `./embeddings.md`.
- **Memory** - distinct system. Memories are facts the
  user/assistant chose to commit; samskaras are emergent
  predictive bias the model formed on its own. No data flows
  between them. The reflection agent reads thread transcripts
  and writes memories; the samskara assimilator reads
  individual exchanges and writes substrate. Samskara rides the
  waitUntil tail (it carries the fleet's only hard timing
  window); reflection is sweep-only on an hourly cadence.
  See `./memory.md`.
- **Bias profile** - sibling server-side pipeline, no data flow.
  Bias profile aggregates cognitive-bias observations across
  conversations into a per-turn system-prompt section;
  samskara aggregates emergent predictive claims into the
  compound summary `<think>` block. Both ride in every turn
  but in different parts of the prompt - bias at the end of
  the baseline system prompt, samskara as a `<think>` block
  after the user turn - so they don't conflict. Both run in the
  venice function with per-row claims as the mutual exclusion;
  bias is cron-only while samskara is dual-driver. See
  `./bias-profile.md`.
- **Reflection / summaries** - peer fleets in the venice
  function. Samskara assimilation looks at one exchange at a
  time and writes substrate; reflection looks at settled
  threads end-to-end and writes memories; the summary curation
  unit produces thread-level prose. Three different
  granularities, three different stores.
- **Second thoughts** - two seams, one in each direction. OUT:
  a refinement turn (the user acting on a doubt verdict) skips
  the standard priming stage but gets ONE read-only samskara
  probe keyed to the doubt note + the original user text
  (`queryFiredSamskaras`, no cohort recorded), so the
  full-context deliberation can weigh the low-context reviewer's
  twinge against learned cross-thread patterns. The original
  turn's fire stays the round's only samskara bookkeeping - fire_count, co-fire detection, and the evaluation judge are
  unaffected by the probe. IN: the assimilator forwards a doubt
  verdict on the assistant anchor as `assistant_second_thoughts`
  (the embarrassment-event feed; see the Assimilate contract),
  so repeated misgivings can shape substrate and, downstream,
  mint claims about when confident answers miss for this user.
  See `./second-thoughts.md`.
- **Tools** - none. Samskara is intentionally not exposed as a
  tool (no `samskara_search`, no `samskara_invalidate`). It's
  an autonomic system; if the user wants to forget something,
  the recourse is a manual Supabase edit. Keeping it off the
  tool surface keeps the model from reasoning about its own
  bias as a thing it can game.
- **Settings** - no samskara controls in v1 (no enable/disable,
  no thresholds, no vocab knobs). The system is on or it's
  removed; no middle ground.
- **Auth-session** - the chat-scoped half (fire, stub,
  compound read, the diagnostics surfaces) requires a live
  session like any browser feature. The formation pipeline runs
  under the service role and has no session dependency at all - formation continues with every tab closed.
- **Logging** - the formation drivers log through
  `createEdgeLogger(userId, 'samskara')`, which mirrors to the
  function log and broadcasts to the user's `logs:<userId>`
  Realtime topic; the browser's `subscribeToUserLogs` lands the
  entries in the in-app Logs drawer. The `samskara` source tag
  is deliberately shared with the browser chat-loop helpers
  (`src/lib/samskara/`), so both halves group under one drawer
  filter. Deep visibility into what the pipeline is doing lives
  there, not in any UI chrome. See `./logging.md`.

## Gotchas

- **No health threshold at fire time, but a score floor on the
  cohort.** The instinct is to filter out samskaras with
  `health < X` from the fire query; that defeats the design.
  Three near-dead samskaras co-firing is exactly the signal we
  want to surface, because cohort reinforcement can pull them
  back from the brink, and the co-fire dedup pass can later
  merge near-duplicates the cohort reveals. The fire RPC ranks by
  a centered-cosine ramp to saturation over [0, 0.30], times
  `sqrt(health * confidence)`, times the sample-size bonus
  `(1 + 0.1 * ln(1 + N))`, so weak-but-relevant samskaras break
  through (the ramp is a relevance nudge, not a threshold - matches still rank smoothly down toward zero; see "Fire ranking
  formula"). The
  token budget in `formatPriming` is what bounds the long tail,
  not a SQL filter. The one filter that DOES apply is client-side
  in `fireSamskaras`: rows scoring below `FIRE_SCORE_FLOOR`
  (0.01) are dropped before the cohort is logged. That's a floor
  on SCORE, not health - it only removes effectively-retired rows
  whose health decayed to ~0 (score ~0), which contribute nothing
  to priming yet would otherwise bloat cohorts to ~20 members,
  inflate fire_count, pad the next-day judge's per-thread
  prediction list, and poison co-fire dedup
  with spurious Hebbian binding. Live-but-weak matches (the long tail) all sit
  above it.
- **pgvector reads back as a string, not an array.** PostgREST
  has no type mapping for `vector`/`halfvec`, so a selected
  embedding column arrives as its bracketed text literal
  (`"[0.1,...]"`). Any JS-side cosine that treats it as an
  array multiplies characters into NaN. This silently broke
  pair-relate for weeks (zero associations - every similarity was
  NaN, no pair cleared the threshold). `recentEmbeddedSubstrate`
  in the edge module runs every row through `parseVector`; any
  new code path that reads an embedding column for JS-side math
  must do the same. RPCs that do the cosine in SQL (the fire,
  search, nearest, and cluster RPCs) are unaffected - this only
  bites JS-side vector math.
- **Verdict counts are `real`; the prior is load-bearing.**
  `confirm_count`/`disconfirm_count` MUST be `real`: the
  per-genuine-test discount (`* 0.5^(1/L)`) and the earlier classifier's
  sub-unit increments are both fractional, and an integer column
  truncates them to 0, freezing health at the prior - the bug that
  once euthanized the whole corpus to 0. Any RPC RETURNS TABLE that
  re-declares these as `int` (e.g. `samskara_search_by_prediction`)
  re-introduces the truncation on the way out - keep them `real`.
  Health can no longer "collapse across the board" from a runaway
  decay cadence - there is no decay pass, and the posterior is a
  bounded rate. The remaining failure mode is a systematically harsh
  judge dragging the corpus toward `p0` and below; if you see that,
  look at the judge prompt and `p0`, not a cron schedule.
- **Two injection mechanisms, both always-on.** The compound
  prose summary captures stable bias across every turn; the
  per-turn cosine fire surfaces situational bias. Either one
  alone is wrong. Future contributors will be tempted to
  consolidate them; resist.
- **`samskara_fires` is unique on (user, cohort, samskara).**
  The constraint exists because `_samskara_merge_pair` retargets
  loser-fires onto the winner, and if the winner already had a
  fire in the same cohort, a naive UPDATE creates a duplicate
  row with a different score (the original loser's cosine to the
  query). The merge helper drops colliding loser-fires before
  retargeting; the constraint is belt-and-braces. The inline
  cohort panel's clustered-by-theme view assumes one fire per
  (cohort, samskara) - duplicates show up there as
  identical-looking expanded siblings under one cluster. If you
  ever see that symptom return, look at the merge helper, not
  the cluster RPC.
- **Priming is raced, not awaited without a timeout.** The pregame
  orchestrator (`venice/priming.ts`) races the `Promise.all` of
  compound + fire against the shared pregame window
  (`PRIME_WINDOW_MS`, 12s) alongside the intuition and
  context-recall pipelines. The underlying Promises keep running on
  timeout so
  `samskara_record_fires` can still land - but the appendix for
  that round goes empty. A cohort logged but never primed is
  still judged next-day - the judge tests the prediction against
  the user's behavior in the transcript, not whether the
  assistant's prompt carried the block - and those loose fires
  typically land not-engaged. Not an error; intentional.
- **Samskara helpers never fail a chat turn.** All three
  chat-loop entry points (`getCompoundSummary`,
  `fireSamskaras`, `recordSubstrateStub`) wrap their Supabase
  and Venice calls in try-catch and return null/void on
  failure. This is load-bearing: supabase-js re-throws raw
  fetch TypeErrors on network blips rather than returning them
  in the `{ error }` envelope, and without the swallow a
  transient offline moment would paint "Failed to fetch" into
  the error bar.
- **`shape_signature`-style dedup is intentionally absent.**
  Scratch uses a sign-quantized SHA-256 of the embedding to
  dedupe attachments across projects; nak is single-user PWA
  with no cross-project surface, so the gymnastics serve no
  purpose. Dedup is the minter agent's job via its
  `confirm: false` escape hatch.
- **Compound-regen has log10 dampening in two places** - on
  the event-count threshold of the regen trigger, and on the
  samskara-inclusion cap feeding the summary. Both use
  `log10(N + 10)` so a fresh user with N=0 still lands on a
  sensible value.
- **Postgres `log(x)` is base-10, not natural log.** Cross-
  checking `samskara_should_regen_compound` against the edge
  module's `Math.log10` is confusing if you're used to JS/C
  where `log` means natural. Natural log in Postgres is
  `ln(x)`; `log(x)` is `log10(x)`; `log(b, x)` is arbitrary
  base. The inline comment on the threshold formula names this
  explicitly so a reviewer doesn't mis-flag it as inconsistent
  with the TS side.
- **Evaluation is next-day, not in-session.** The judge waits until a
  conversation has settled (next-day + `>= 2`-round gate) and reads the
  whole transcript with hindsight - there is no in-session resolution
  window and no tail-first timing constraint. The tradeoff: a verdict,
  and the health it moves, lands roughly a day after the turn rather
  than minutes after. This replaced a live 1-10 minute reaction
  classifier whose narrow window resolved only ~4% of fires.
- **The `>= 2`-user-message gate is a junk-data filter, not a leak.**
  Single-round threads are excluded from evaluation on purpose: they
  are overwhelmingly "AI as a search engine" one-shots, and judging
  behavioral predictions against a one-question transcript produces
  noise, not evidence. Their fires stay `verdict is null` forever - a permanent, bounded pending population (~19% of threads in the
  2026-07 prod audit), not a backlog to drain. Substrate stubs carry
  the same gate on the capture side: the health snapshot's
  `pending_assimilate` counts only gate-passing stubs, and the audit
  view (the samskara-audit skill) splits the rest into an `aged_out`
  bucket - junk-gated stubs older than 14 days, parked permanently,
  shown separately so they cannot read as queue depth.
- **The judge is batched, and a zero-verdict run must not advance the
  cursor.** Both halves are load-bearing, learned from the same prod
  failure: the judge originally sent every fired prediction in one
  2048-token completion and marked the thread evaluated regardless of
  the result. Long threads (40-90+ distinct fired samskaras) truncated
  the verdict map, `parseVerdicts` returned empty, and the cursor
  advanced anyway - the judged rate collapsed from 83% to ~5% past ~40
  predictions, and 43% of all fires ever recorded sat permanently
  unjudged BEHIND the cursor, concentrated in exactly the
  evidence-richest threads. `EVALUATION_BATCH_SIZE` (20) bounds each
  completion's output; `finish_reason = 'length'` or an empty parse
  fails the batch. Batching alone is not sufficient: on reasoning
  models `max_completion_tokens` covers the thinking pass, whose burn
  scales with TRANSCRIPT length, not verdict-map size - so the judge
  also needs the large `EVALUATION_MAX_TOKENS` (8192) and the 'low'
  reasoning-effort pin, or long-transcript batches still die at
  `length` with zero content. A run where every batch fails returns
  `no-verdicts` without calling `markEvaluated`, so the thread retries
  (bounded by `evaluation_attempt_count < 3`). If you touch this, keep
  "no verdicts" and "judged" distinguishable - collapsing them is the
  original bug.
- **The judge's skeptical default is scoped to the engagement step
  only.** With a single-step prompt, "default to not-engaged when
  unsure" swallowed the soft-miss bucket entirely: zero `not-borne-out`
  verdicts across 19k judged fires, which drove the population prior
  `p0` to ~0.98 and pinned every posterior at the ceiling - health
  could not discriminate, so fire ranking degenerated to pure cosine
  and the reaper had nothing to reap. The two-step prompt (engagement
  gate first, then held / contradicted / not-borne-out with an
  explicit "do not fall back to not-engaged") exists to keep
  `not-borne-out` reachable. The same class of failure exists on the
  OTHER side of the gate: a consistency-is-confirmation reading of
  `held` rubber-stamps broad meta-tendency predictions (92.5% of
  genuine tests ruled `held` at the 2026-07 audit, `p0` pinned at
  ~0.95), which is why the prompt's held bar demands a pointable
  moment and routes consistent-but-undemonstrated to `not-borne-out`.
  Watch the verdict mix on the Overview panel after any prompt edit:
  a zero not-borne-out rate over a meaningful window means one of
  these regressed.
- **Neutral has no boolean state.** `was_confirmed` is
  true/false/NULL, and a judged not-engaged fire stays NULL - indistinguishable on that column from a fire the judge has not
  ruled on yet. `verdict` is the authoritative read: `verdict is
  null` means pending, `verdict = 'not-engaged'` means tested
  with no evidence either way. A query that treats
  `was_confirmed is null` as "not yet judged" is counting the
  not-engaged majority too; filter on `verdict` instead.
- **`samskara_record_fires` thread-ownership guard is silent-
  skip.** The RPC verifies the supplied `thread_id` belongs to
  `auth.uid()` before inserting fire rows (RLS hides reads but
  doesn't constrain the insert once `user_id` is trusted). On
  a mismatch it returns early without raising, matching the
  pattern of `mark_thread_reflected_if_claimed` and
  `save_thread_summary_if_claimed`. A bug calling this with
  the wrong thread_id therefore does nothing, rather than
  surfacing a Postgrest exception through the chat loop.
- **Rate-limit propagates through the agent contract.** The
  agent helpers (via `callOnce`) re-throw `VeniceError` with
  `kind='rate_limit'` rather than swallowing to null, and
  `runPhase` re-throws it past the per-phase catch, so the
  driver abandons the rest of the rotation - the next turn or
  tick retries with fresh budget. Every other Venice failure
  returns null and folds into the phase's no-result path.
  Without this distinction a rate-limited rotation would keep
  hammering Venice phase after phase.
- **The trigger cadence is the only rate limit.** There are no
  per-phase throttles anywhere in the pipeline; one trigger
  (turn or tick) runs one rotation and stops. Adding a phase to
  the tail therefore adds its cost to EVERY completed turn, and
  adding one to the sweep adds it per active user per hour - budget accordingly. The tail/sweep phase split is the design,
  not an accident: the assimilate drain and exploratory probes are
  tail-driven (session-responsive), dedup / compound-regen
  are cron-only
  (heavy or timing-insensitive), and moving a phase across that
  line should be a deliberate decision.
- **Entry is quality-gated; the tripwire is a backstop, not a limit.**
  Both mint probes admit through the quality chain: the dedup bar
  catches hard twins, the density check
  (`samskara_density_check`) rejects spread-redundant candidates
  (K established claims above DENSITY_FLOOR - see "Admission"
  above), and the tripwire (`POPULATION_TRIPWIRE`, 300) halts
  minting only on a pathological condition that should be
  impossible with a calibrated density gate. History: a hard
  `SAMSKARA_POPULATION_CAP` (150) used to meter formation against
  test throughput, and at cap every mint forced the collapse RPC's
  overflow pass to greedy-merge two DISTINCT claims at its 0.40
  centered-cosine floor - the "related but distinct" band - with a
  2026-07 prod audit measuring 49 mints/week churning through that
  treadmill: Venice spend to mint a claim, then a merge that blurs
  two others to make room for it. The demotion removed that
  mechanism: at the tripwire the probes halt and log at warn
  (arming = the density constants are mis-calibrated; the alert is
  the signal), the corpus changes only through the reapers and the
  Hebbian dedup pass, and the transition eviction wiring stays only
  until the M5 readouts confirm steady state. The gate fails OPEN on
  a count error (a transient blip must not silence minting), which
  is why the overflow pass stays: it catches the rare mint that
  slips through armed. `POPULATION_TRIPWIRE` and the RPC's
  `p_target_count` must move together - the Deno suite pins both
  sides and both sites carry mirror comments. Removing the gate is
  not sanctioned; recalibrating the density constants (from the
  labeled probe set, not the live distribution) is.

- **Pair-relate seeds corpus-wide, round-robin, not on the
  recency frontier.** One pair per probe, but the seed is the
  longest-unseeded embedded substrate row (`pair_seeded_at` asc,
  nulls first), stamped on selection so successive probes walk the
  whole corpus instead of re-seeding the newest row. The seed's
  best still-unadjudicated partner (corpus-wide nearest-neighbour by
  `situation_embedding`, above `PAIR_RELATE_COSINE_FLOOR`) is the
  pair the relator rules on. All of this - seed pick, stamp,
  NN, adjudication-exclusion - is one RPC,
  `samskara_pair_probe_candidates`. The earlier version seeded only
  on the newest row and ranked partners within just the 40 newest,
  so associations among older observations went permanently
  unexplored; this fixes that coverage gap. No vector index on the
  scan on purpose (cheap seqscan at corpus scale, hourly not hot - same call as the retired memories HNSW); revisit with an ANN index
  only if the substrate corpus makes the seqscan the bottleneck.
- **A quiet corpus goes silent, not chatty.** Both relator
  verdicts persist (accepts in `samskara_associations`,
  declines in `samskara_pair_declines`), and the candidate RPC
  excludes adjudicated pairs - so once a seed's neighbourhood is
  fully ruled on it yields no partner and the probe logs a trace
  line and spends no Venice call (the seed still advances). A
  flat associations count during a quiet stretch is this, not a
  stall. An agent-null result (transport/parse failure) is NOT
  a verdict and leaves the pair unadjudicated for retry.
- **Association-mint self-quenches the same way - stamp on
  decline or loop forever.** The association mint probe stamps `minted_at`
  on the fed edges for EVERY minter verdict, decline included;
  without stamping declines, a stable graph re-feeds the same hub
  every sweep and burns a minter call per hour re-asking an
  unchanged question (the pair-relate pathology, one level up).
  Decline consumes the *current* evidence; future edges to the
  same hub arrive unstamped and re-qualify it - that's the
  designed re-open, not a loophole. Conversely a non-verdict
  (`agentMint` -> null, embed failure, failed insert) must NEVER
  stamp, or evidence is silently discarded. That is the whole
  reason `agentMint` returns `MintResult | 'declined' | null`
  instead of the recency path's `MintResult | null`.
- **A consumed edge is permanent per edge.** Re-reinforcing an
  already-consumed edge (pair-relate re-encountering the pair)
  bumps `reinforcement` but does NOT re-trigger minting; the
  reinforcement count grows on the edge while the samskara it
  produced is unaffected. This is deliberate: `health` is the
  verdict posterior (does the prediction hold when tested in
  conversation), a different axis from how often the underlying
  pattern recurs, so recurrence is kept out of it.
- **Mixed-pattern hubs yield fewer samskaras.** A hub's edges
  can span genuinely different tendencies (one observation
  relating to a baking pattern AND a family pattern). The probe
  feeds the whole neighbourhood as one cluster and leans on the
  minter's `confirm:false` guard; decline-stamps guarantee no
  loop, but a messy crossroads hub mints one-or-zero samskaras
  rather than splitting into several. Acceptable as-is - the
  guard keeps it honest. If messy hubs ever prove a meaningful
  fraction of real hubs, revisit from scratch.
- **Mixed-kind provenance breaks the first-row heading.**
  Association-minted claims are the only rows with two
  provenance kinds (substrate + association), and the detail RPC
  orders by `weight` desc - an edge with reinforcement > 1
  outranks substrate weight 1.0 - so heading the section off
  `provenance[0].kind` mislabels it. `Samskaras.svelte` groups by
  kind via `groupProvenance` (in `src/lib/ui/samskara-browse.ts`)
  and renders one headed section per kind present. Any future
  provenance kind must extend that grouping, not resurrect the
  first-row heuristic.
- **Writes that bypass the RPC boundary.** The mint inserts +
  provenance upserts and the pair-decline writes use the raw
  admin client rather than an RPC, with `user_id` set
  explicitly on every row (the column defaults are
  `auth.uid()`, which is NULL under the service role).
  Association writes are the exception: they go through the
  `samskara_associate` RPC because the on-conflict
  reinforcement increment can't be expressed in a PostgREST
  upsert. Future policy that wants to encapsulate the remaining
  raw writes (soft-uniqueness, merge jobs) should wrap them in
  RPCs first.
- **`samskara_compound_summary.summary` is NULL on cold start
  and can be NULL after a stale-ceiling trip.** The chat-loop
  reader (`getCompoundSummary`) handles both by returning null,
  and the formatter renders no calibration section when null.
  Don't add a "(no summary yet)" placeholder - that's a tell
  the user would reason about.
- **Eventual consistency is the contract.** The user can send
  a message before the assimilator has caught up, before the
  next-day judge has ruled, before the next regen has
  fired. None of this is an error: the chat loop reads
  whatever's currently in the database and proceeds. If
  formation is hours behind, the model just operates on
  staler bias.
- **The assimilate drain works one turn behind, by
  construction.** The browser records turn N's substrate stub
  at roughly the same moment turn N's tail runs, so the tail
  usually assimilates turn N-1's stub; the sweep catches
  strays. The full in-session path for a new claim is: stub
  (browser, end of turn N) -> assimilate (tail of N+1) ->
   situation embedding (the every-minute embed backfill) -> mint probe
  (tail of N+2). A few minutes and a couple of turns is the
  expected mint latency - a toast that doesn't appear on the
  very turn that earned it is normal, not a bug.
- **The CONVERSATION is opaque; the operator is not.** The
  "almost-opaque to the user" principle protects two things: the
  in-chat experience (no prediction text leaks inline - the only
  chat-surface cue is the bottom-right mood pill, one valence-mapped
  emoji per mint) and the model itself (no samskara tool, so it can't
  reason about or game its own bias). Both targets are about the
  conversation. They do NOT forbid a deliberately-opened, read-only
  operator surface - that's the same category as the Logs drawer. nak
  is single-user; the person who opens such a surface is the operator
  inspecting their own system, not a chat subject being shown their
  bias model mid-conversation. So prediction text appears in the
  cohort dropdown and the Samskara diagnostics tab (below) - both
  operator surfaces - while the chat stays mood-pill-only. When you
  touch this, keep the line crisp: nothing in
  an operator surface may bleed prediction text into the chat
  transcript or hand the model a way to read its own corpus.

## Three-way scope split

The samskara UI is partitioned by what each surface's data is scoped to:

- **Per-conversation -> a modal.** The mood graph (where this
  conversation's latest fire sits on the `(valence x confidence) ->
  emoji` map) is inherently per-conversation, so it lives in the
  `SamskaraMood.svelte` modal opened from the mood pill / footer tile,
  not on the corpus-global tab.
- **Per-round -> the inline cohort dropdown.** The samskaras a single
  user turn triggered (the `CohortPanel` under each user message).
- **Global -> the Samskara tab.** Everything corpus-wide: the corpus
  browse, pipeline health, and the always-on compound summary
  (per-user, one row).

## Observability tab

A first-class drawer tab (sibling to chats/memories/wiki/recipes,
`drawer=samskara`) is the operator's read-only window into the global
pipeline state. It replaced the old `route.modal='samskara'`
diagnostics modal (whose per-conversation mood graph moved to
`SamskaraMood.svelte`). Two surfaces, NO sub-nav. **Overview** is the
GLOBAL (per-user / corpus-wide) read, reached on tab-open and via the
single top-bar button in `Chat.svelte`'s samskara `TopBarActions`
cluster; **Corpus** is the per-samskara detail, reached by selecting a
sidebar row. Overview is the default landing page.

Overview is a merge of two surfaces that used to be separate top-bar
buttons (**Summary** and **Health**). Both were global per-user reads,
so two buttons for "the global view" read as redundant; they were
collapsed into one page - the compound summary on top, pipeline health
below - behind one **Overview** button. (Earlier still, both lived as
sub-nav tabs next to the per-samskara Corpus detail, which wrongly
implied they belonged to the selected instinct; lifting them to the top
row removed the sub-nav entirely. The button-merge is the second step of
that same simplification.)

- **Corpus** - browse/search/sort the samskara corpus, with a
  "hide similar" cosine slider (the corpus analog of
  the cohort dropdown's cluster slider). Selecting a row shows its
  detail + provenance. Backed by `listSamskarasPage`,
  `searchSamskarasByEmbedding` / `searchSamskarasByText`,
  `samskara_cluster_corpus`, `samskara_provenance_detail`, and
  `samskara_verdict_counts` (the per-samskara lifetime verdict tally,
  plus the current not-engaged streak the dormancy reaper keys on).
  Pieces: `src/screens/Samskaras.svelte`,
  `src/components/SamskaraBrowseList.svelte`,
  `src/lib/samskara-browse-store.svelte.ts`,
  `src/lib/ui/samskara-browse.ts`.
- **Overview** - the default landing page, `SamskaraHealthPanel.svelte`.
  Reached on tab-open and via the top-bar **Overview** button (an
  `activity`/pulse icon), which flips the `triggerOverviewView` `$bindable`
  prop; `Samskaras.svelte` watches it, switches `subView` to `overview`,
  and clears `route.samskara_id` so the sidebar deselects. The inverse
  wiring is a `$effect` that flips `subView` to `corpus` whenever
  `route.samskara_id` becomes truthy (sidebar row click or deep link), so
  selecting a samskara always lands on its detail. Two stacked reads,
  loaded by the panel itself and reloaded together by one **Refresh**:
  - **Compound summary** (top, below the refresh row) - the always-on
    prose block (per-user, global) that rides in every system prompt,
    plus a short orientation paragraph on what samskara is. Fetched via
    `samskaraGetCompoundSummary`. The mood legend that used to share this
    surface moved to the conversation-mood modal (see the scope split
    above).
  - **Pipeline health** - silent-failure detection computed live (no
    stored history). The headline severity is the worst of the
    ACTIONABLE signals only: backlog depth (pending assimilate / embed,
    loose `[50, 500]` bars - a snapshot of a few is normal, since the
    tail drains small caps per turn and the sweep is hourly), internal
    inconsistencies (orphan fires, stuck claims - tight bars, should be
    ~0), and the compound-summary regen backlog. That last signal is the
    EVENT arm of `samskara_should_regen_compound` reconstructed
    client-side (samskaras formed since the last regen vs the
    `max(3, ceil(5 * log10(total + 10)))` threshold), NOT the summary's
    age: regen only runs when the hourly sweep visits a user, and the
    sweep only fans out to users active in the last
    `SWEEP_USER_WINDOW_HOURS`, so an idle account's summary drifts past
    the predicate's 6h window with nothing wrong and nothing to do - an
    age-based dot lit amber/red on exactly that benign case. The delta
    only grows while the user is active (which is when the sweep can act),
    so a delta stuck past the bar is a real "not keeping up" signal. The
    age is still shown, as an informational, dot-less row. The windowed
    mint/fire/
    resolution rates and the corpus counters are shown but NOT
    severity-bearing (see the calibration note
    below). Backed by `samskara_health_snapshot`, `samskara_rates`, and
    the severity thresholds in `src/lib/ui/samskara-health.ts` (named
    constants, tune against observed behavior).

**Verdict legibility.** The four judge verdicts (held / contradicted /
not-borne-out / not-engaged) surface on three reads so the soft-miss
bucket is never invisible: the Overview **verdict mix** (windowed,
`samskara_rates` -> `verdictBreakdown`), the Corpus detail's **lifetime
per-samskara tally** (`samskara_verdict_counts` -> `verdictCountList`,
with a trailing `pending` count of fired-but-unjudged), and **per fire**
in the inline `CohortPanel` (each fire badged via `fireVerdictLabel` /
`fireVerdictStatusClass`, since fires in one cohort can carry different
verdicts - the judge rules per samskara). The per-samskara
`confirm`/`disconfirm` stat is the recency-discounted posterior input;
the verdict tally beside it is the raw lifetime count, so not-borne-out
reads as its own bucket instead of folding silently into disconfirm.
These are diagnostic summary reads, not user-facing controls.

**A samskara can only fire if its vector shares a coordinate space
with the query.** Prediction embeddings are written at mint time AND
by the embed backfill (source `samskara-predictions`); every row
records the model that produced its vector in `embedding_model`,
like every sibling embeddable table - the mint write path stamps it
directly from the `EMBEDDING_MODEL` constant the embedder runs
(pinned by a Deno test), and a deploy-time repair block re-stamps
any row the write path missed. Both facts exist because of a
three-week outage in 2026-08: predictions were the ONLY embeddable
table missing from the backfill registry, so when the embedding
model rotated to gte-small the backfill re-embedded everything else
and left 180 prediction vectors behind in the previous model's
1024-dim space. Cosine between those and a 384-dim query is noise,
not similarity, so the only rows that could match were the 8 minted
after the rotation - they fired on ~97% of turns while 96% of the
corpus went dark. Nothing errored anywhere: the fire RPC returned
its top-k as always, and the next-day judge correctly ruled the
irrelevant fires not-borne-out, which read as "the user's instincts
got worse" (corpus-wide held rate 78% -> 34%) rather than as a
retrieval failure.

The diagnostic lesson is worth more than the fix: **check that
vectors are comparable before theorising about ranking quality.**
Three plausible ranking explanations were proposed and disproved
(a harsher judge, health crowding out relevance, small-model
anisotropy - centering was implemented and measured to do nothing)
before anyone measured the vectors' actual shape. The schema's
repair block detects a stale vector by its non-zero tail
dimensions, which is also the fastest manual check.

**"Awaiting judgment" counts only genuinely-pending fires - stuck
fires expire.** A verdict-null fire is not automatically a fire the
judge still owes. Three shapes leave one stuck forever, and the
spare-the-pending-test guards in `samskara_reap_untested` and
`samskara_evict_for_mint` read every one of them as a test in
flight - which is how sediment shields rows from release. Both
audits measured the same damage from different shapes: 132 of 150
rows shielded (2026-08-10), then 65 of 131 (2026-09-01).
`samskara_expire_unjudgeable_fires` (first on the :13 reaper cron,
so the same tick's reapers see cleared guards) stamps them
`not-engaged` - terminal, and carrying no health evidence. The
shapes, each keyed on a state the system itself records rather than
on wall-clock age (an idle account must expire nothing):

- **One-round threads.** The judge's junk-data gate skips
  sub-two-round threads forever. Expiry waits for demonstrated
  abandonment: a user message in a DIFFERENT thread 24h+ after this
  thread's newest message.
- **Fires the cursor passed.** The judge rules per prediction, and
  one dropped from an otherwise-successful answer never gets
  re-asked, because `markEvaluated` advances the cursor regardless
  and only a NEW terminal message re-qualifies the thread. This
  produced the 2026-09-01 residue: 1,319 fires on 34 ordinary,
  already-judged threads, peaking in the week of 07-27 and gone by
  late August.
- **Threads parked at the attempt gate.** After
  `evaluation_attempt_count` hits 3 on one terminal message the
  claim RPC stops offering the thread; the judge has given up, so
  its fires up to that message are terminal too.

With expiry in place, a persistently large or growing
awaiting-judgment count is a real judge problem again, not sediment.

**The associations "awaiting mint" count never reaches zero.** A large
share of unconsumed edges are singletons - pairs whose endpoints have
no other unconsumed connections (336 of 1,083 at the 2026-08 audit).
The hub-picker requires >= 2 distinct partners, so singletons wait for
corroboration BY DESIGN: one lone pair is not a pattern yet, and a new
edge touching either endpoint re-qualifies it. Read the count's TREND,
not its level - sustained growth in the reachable share is the "not
keeping up" signal; a stable floor is the resting state.

**Decay-standing legibility.** The release machinery (probation reap +
the evidence reaper's three passes, see the decay section) surfaces on
both
diagnostics reads. The Overview Corpus card shows a **"Probation due"**
count and an **"Evictable (untested / stale / unhealthy)"** triple
(four `samskara_health_snapshot` columns whose predicates deliberately
mirror `samskara_reap_untested` / `samskara_reap_evidence`'s three
passes - keep them in lockstep). All are informational, not dotted:
probation-due
drains at the next hourly reap tick (a value that never drains means
the reaper cron is stalled), and the evictable pool drains the same
way now that the evidence reaper runs the passes unconditionally - a
persistent nonzero means the reap cron is stalled, not healthy
pressure. The Corpus detail pane
adds an **engagement** stat (genuine/judged, `engagementSummary`) to
the verdict tally and a one-line **release status** under it
(`releaseStatus` - established / weakly-established-gone-stale /
awaiting judgment / probation countdown / evictable), with the SQL
thresholds mirrored as named constants in
`src/lib/ui/samskara-browse.ts`. The stale read rides
`samskara_verdict_counts`' `last_genuine_at` column plus the row's own
discounted evidence tally - the same two numbers the SQL STALE pass
tests.

Read-only by design - no delete/pin/edit. Curation would re-open the
"operator games the bias model" question; if it's ever wanted it's a
deliberate separate decision. The modal's manual "Consolidate" and
"Copy snapshot" buttons were build-time scaffolding from the original
samskara work - never intended as permanent operator features - so they
were intentionally not migrated. Dedup runs automatically in the
hourly sweep regardless.

Search ranks by plain cosine (`samskara_search_by_prediction`), NOT
the `samskara_fire_top_k` formula - browse wants closest-to-query, not
most-likely-to-fire, so health/confidence are deliberately left out of
the ranking.

**Health-metric calibration (a fixed false alarm).** One signal looks
like a failure but isn't, and an early version of the panel turned the
headline permanently red on it: **unresolved fires**. A fire stays
`verdict is null` until its thread settles and the next-day judge
rules, and some stay pending forever by design (single-round threads
never qualify - the junk-data gate above). Of the fires that ARE
judged, the large majority land not-engaged (~88% at the 2026-07 prod
audit) - loose topical firing is recall doing its job, not a defect.
Neither number is surfaced as a severity bar; the windowed resolution
rate is shown with a note that low is normal. A genuinely stuck
pipeline shows up as a deep, persistent backlog, or as threads parked
at the evaluation attempt gate - which ARE actionable signals.
The headline severity therefore considers only backlog,
inconsistencies, and the compound-regen backlog (the event arm of the
regen predicate, not summary age - see the observability section above).

## Where to go next

- `./chat.md` - the seam where samskara plugs into the per-turn
  flow.
- `./embeddings.md` - the server-side backfill the substrate
  source rides.
- `./memory.md` - the closest sibling system; useful for
  understanding why samskara is structured differently
  (emergent vs declared, opaque vs user-facing, autonomic vs
  tool-driven).
- `./logging.md` - how the edge loggers' entries reach the
  in-app Logs drawer.
- `./architecture.md` - the background-fleet model in context.
