# Rules Autonomous Promotion Plan: the pending pile triages itself

Status: IMPLEMENTED (revision 3). Jeff green-lit implementation
2026-12-21: the four judgment knobs confirmed as written, the
~a-week drain pace confirmed, decline-on-active confirmed. He added
one knob of his own: MIN_AGE_HOURS - a pending rule must be at
least 48h old before it becomes a judging candidate (the claim-pool
filter), defaulting to 48 to match the samskara donor's <48h
"unsettled conversation" exclusion (schema.sql:9813-9815) - the
same rationale: fresher than that, the human still gets first crack
and the evidence is unsettled. Revision history: revision 1 drafted;
one fresh-context refinement round run and folded (see REVIEW round
notes); revision 2 was the reviewed text; revision 3 adds
MIN_AGE_HOURS.

Origin: Jeff's directive, 2026-12-21. "The rules system should triage
its own pending candidates ON ITS OWN, the way samskara's lifecycle
is self-managing." He declines to hand-review the backlog. The
analysis that framed the problem is
`scratch/rules-locutus-comparison-2026-12-21/findings.md`
(gitignored, preserved as a session artifact).

## SYNOPSIS

The capture worker (rules-capture-plan) mints pending candidates and
relies entirely on the human drawer review to activate them. The
human never reviews: the pile is 211 pending rows against 3 active
and 0 declined (live count, Jeff's account, 2026-12-21), all mined
Dec 18-21 - roughly 55 candidates/day, every one of them waiting on
a review that is not coming. Left alone the pile grows forever, and
because the centering mean averages ALL embedded rules regardless of
status (`supabase/schema.sql:18639-18643`), the unapproved mining
register now dominates the match statistics that decide which of the
3 active rules fire.

This plan gives rules the samskara lifecycle shape: a pending
candidate is quarantined (it already is - pending never fires), a
judging worker tests it against the historical exchanges that would
have fired it, and the evidence verdict autonomously promotes or
kills it. Human verdicts (drawer approve/decline) remain and become
the OVERRIDE: they win over autonomy, they are permanent where the
machine's verdicts are retractable, and every autonomous transition
lands in the changelog the drawer already renders.

## BACKGROUND - verified premises

- **The status lifecycle today.** `rules.status` is
  `active | pending | declined`, default `active`
  (`supabase/schema.sql:18505-18506`, alter `:18516-18518`). Active
  fires and browses normally; pending "waits for the user's drawer
  approval and never fires"; declined "is a permanent reject verdict
  - never fires, stays embedded so the dedup keeps suppressing future
  twins" (`:18499-18504`).
- **The fire excludes pending.** `rules_fire_top_k` filters
  `r.status = 'active'`, with `p_include_pending` (default false)
  admitting pending rows for the drawer SEARCH leg only
  (`supabase/schema.sql:18753-18754`, param `:18675-18690`). The
  quarantine half of the samskara lifecycle already exists.
- **The dedup matches every status.** `rules_nearest_by_statement`
  has no status filter - candidates dedup against active, pending,
  AND declined rows (`supabase/schema.sql:18809-18815`).
- **The posterior never moves on its own.** `confidence` is the
  k=5, p0=0.5 confirm/disconfirm posterior
  (`supabase/schema.sql:18468-18474`, the RPC at `:18828-18869`), and
  it moves ONLY through explicit signals (the chat tool's
  confirm/disconfirm ops and the panel buttons). The 3 active rules
  sit at confidence 0.5 with zero signals (findings.md appendix,
  `:298-300`) - there is NO autonomous evidence source in the rules
  system today. This is the one structural thing samskara has that
  rules lacks: samskara's judge applies verdicts automatically
  (evaluation sweep), while rules' signals require the human to act.
- **The capture worker never activates.** Mined candidates insert
  `status='pending'`, `last_author='assistant'`
  (`supabase/functions/venice/agents/rules_capture.ts:332-344`), at
  most 3 per pass (`:85`), from threads idle 24h+, 2 threads per
  hourly tick (`:66`), gated by the shared dedup
  (`:321-330`). "The worker NEVER activates a rule" is the module's
  own contract (`:17-23`).
- **The existing autonomous promotion.** The chat tool's save-create
  dedup hit on a PENDING row promotes it (`status -> 'active'`) and
  logs "Promoted pending candidate - captured live in chat"
  (`supabase/functions/venice/tools/rules.ts:340-371`); hits on
  active and declined rows are no-ops (`:373-383`). The worker's own
  dedup hit on a pending row, by contrast, SKIPS the candidate
  (`rules_capture.ts:327-330`) - a second independent earning of the
  same preference is discarded as a duplicate.
- **The human surfaces today.** The drawer's approve/decline writes
  status only and lands a changelog row
  (`src/screens/Rules.svelte:501-528`, via `setRuleStatus`);
  decline is documented permanent - the row stays embedded to
  suppress future mined twins (`Rules.svelte:505-508`); the messages
  come from `candidateReviewMessage`
  (`src/lib/ui/rules.ts:400-404`). The decline button is offered on
  pending rows only. What breaks if the human vanishes: nothing
  crashes. Pending rows accumulate without bound, the centering mean
  skews toward the mining register (next bullet), twin suppression
  keeps working. The pile itself IS the failure.
- **The centering-mean side effect.** `_rules_centering_mean`
  averages every embedded rule with no status filter
  (`supabase/schema.sql:18639-18643`), floor 3 (`:18627-18631`).
  docs/dev/rules.md documents this as deliberate ("Status is
  deliberately NOT a filter here", `docs/dev/rules.md:268-272`) -
  written when pending meant a handful of review-queue rows, not a
  211-vs-3 pile (findings.md `:232-236`).
- **The backlog numbers** (live probe, Management-API runSql, Jeff's
  account 5bf53a84, 2026-12-21): 211 pending / 3 active / 0
  declined; every pending row created Dec 18-21 (~55/day). The
  morning analysis measured 208 (`scratch/.../findings.md:152-155`)
  - the pile grew 3 rows during the day, consistent with the
  ~55/day rate.
- **Samskara's self-managing lifecycle, the design donor:**
  - Quarantine: new claims land `activated_at null` and the fire RPC
    excludes them (`supabase/schema.sql:8178-8191`, filter at
    `:8883-8890`).
  - The evidence gate: the warmup-pool worker retrieves "the
    historical exchanges that would have fired it" - centered cosine
    over substrate query embeddings, "the same register and query
    text the live fire path uses, so 'would have fired' is an exact
    predicate" - and judges each exchange in its own completion
    (`supabase/functions/venice/agents/samskara_backfill.ts:1-24`).
    At pool exhaustion, "a claim with >= 1 genuine ledger verdict
    activates (activated_at set); one with none is PINNED ... and
    the 45-day reaper collects it"
    (`supabase/schema.sql:9998-10008`, gate at `:10093-10110`).
  - The retrieval RPC excludes birthplace threads, deleted-message
    rounds, already-judged pairs, single-message threads, and rounds
    younger than 48h (`supabase/schema.sql:9800-9815`).
  - Tunables: ATTEMPT_BUDGET 8 exchanges/claim, CLAIMS_PER_TICK 2,
    CANDIDATE_FLOOR 0.05 as a noise gate - "selection is top-k by
    rank above a LOW floor, not a 0.30-style bar"
    (`samskara_backfill.ts:39,44,50-55`, RPC default
    `schema.sql:9822`).
  - Death: the hourly reap cron runs floors - untested-junk
    (judged 10+, no evidence, 14+ days), stale (tally <= 1.0,
    quiet 90+ days), underperformer (health < 0.85 * p0)
    (`supabase/schema.sql:10346-10413`), and the cron statement
    packs five functions in one job (`:16748-16751`).
  - NOT transplanted: the one-shot grandfather block
    (`schema.sql:8193-8211`) activates every live row at deploy. We
    deliberately refuse that pattern - mass-activating 211 candidates
    in one statement is exactly the outcome this plan exists to
    avoid.
- **Samskara's centering precedent on pending rows.**
  `samskara_refresh_centering` averages ALL claims with a prediction
  embedding - NO `activated_at` filter - so quarantined claims count
  in samskara's own claim mean
  (`supabase/schema.sql:8768-8772`). The quarantine pool is small
  (79 of 376, findings.md `:154-155`), so the question never got
  sharp there.
- **The judging substrate exists for rules.** The fire's own match
  register is turn-user-message vs situation, and
  `samskara_substrate.query_embedding` stores exactly that - the
  raw user-message embedding per round, added for the samskara
  evidence backfill. The corpus is large (4,966 assimilated rows for
  Jeff, memory-verified 2026-12-17).
- **The judge's calibrated-machinery rule.** The backfill judge
  shares the live judge's verdict machinery so verdicts stay
  comparable (`samskara_backfill.ts:20-24`). Rules' judge asks a
  DIFFERENT question (grounding of a conduct rule, not whether a
  prediction held), so it defines its own verdict scale and shares
  only the structural helpers.
- **The exchange-slice cost shape.** One completion per judged
  exchange, never batched (`samskara_backfill.ts:10-11` owner
  decision), explicit maxTokens with reasoning headroom
  (`:57-62`).
- **The fire's blast-radius caps already exist.** K_RULES = 4,
  RULES_CHAR_BUDGET = 800, score floor 0.15 applied only when
  centered (`supabase/functions/venice/priming/rules-format.ts:34,42,47,68-74`).
- **The route is where the worker rides.** `/rules-capture-sweep`
  routes to `sweepHandler(runRulesCaptureSweepTick)`
  (`supabase/functions/venice/index.ts:1329-1331`, handler
  `:883`); the cron fires it hourly at minute 21
  (`supabase/schema.sql:15935-15939`). The reap cron's packed
  statement (`:16748-16751`) is the precedent for one schedule
  driving two work units.

## DECISIONS

### D1 - the lifecycle model: machine verdicts are retractable, human verdicts are permanent

The trust model in one line: the HUMAN's verdict (drawer approve or
decline) is authoritative and permanent; the MACHINE's verdict
(judge, reaper) is evidence-weighted and retractable. Concretely:

- Pending stays the quarantine state - it never fires (existing
  filter, `schema.sql:18753-18754`).
- Autonomy may move a row pending -> active (promotion) or pending
  -> deleted (killed). It NEVER touches active or declined rows,
  and never re-pends anything.
- Human decline keeps today's semantics: `status='declined'`,
  stays embedded, suppresses future twins forever
  (`Rules.svelte:505-508`). The worker's claim RPC filters
  `status='pending'`, so declined and active rows are invisible to
  every autonomous pass by construction.
- Autonomous deaths are HARD DELETE (with a changelog row), not
  `declined`: a machine's "this preference is wrong" is weaker
  evidence than a human's, and a declined row permanently poisons
  the dedup - a later legitimate capture of a nearby preference
  would be suppressed forever. A deleted row leaves the dedup
  corpus; if the preference re-surfaces and re-mines, it re-judges.
  The churn is bounded by the mining cap (3/pass). The rules tool's
  own delete op already establishes that "a wrong rule is not
  evidence to preserve" in the model's hands
  (`venice/tools/rules.ts:58-60`).

### D2 - the judging worker (the samskara backfill twin)

New module `supabase/functions/venice/agents/rules_judgment.ts`,
driven by the SAME hourly route after the capture tick (one cron
entry, two work units - the reap cron's packed-statement precedent,
`schema.sql:16748-16751`).

- **Claim:** new RPC `rules_claim_next_pending_judgment(
  p_holder_id text, p_ttl_seconds int, p_budget int default 8)` -
  security definer, service-role only (the `claim_next_pending_rule`
  revoke/grant shape, `schema.sql:18877-18929`). Selects the OLDEST
  pending row with a free/expired judgment claim, `last_author =
  'assistant'`, `judged_attempts < 8` (the pin), `embedding is not
  null` (both capture writers ship pending rows with a NULL embedding
  - the backfill owns every null->vector transition, and retrieval
  cannot run against a vector that is not there yet; such a row
  simply is not claimable until the backfill lands, self-resolving
  within minutes - the backfill drains every minute), and
  `created_at < now() - interval '48 hours'` - MIN_AGE_HOURS, the
  judging entry age (Jeff's knob, 2026-12-21): a candidate younger
  than 48h stays out of the judging pool entirely, leaving the human
  drawer a two-day first-crack window before the machine disposes
  it. 48 matches the samskara donor's <48h unsettled-conversation
  exclusion (`schema.sql:9813-9815`) - fresher than that, judging
  produces noise, not evidence. The constant lives alongside
  MIN_GROUNDED in the worker (agents/rules_judgment.ts) and is
  parity-pinned against the schema's interval the way ATTEMPT_BUDGET
  is. `for update skip locked`, stamps the claim pair, returns id +
  statement + situation + rationale + user_id + judged_attempts.
- **Retrieval:** new RPC `rules_judgment_candidates(
  p_rule_id uuid, p_k int, p_user_id uuid, p_floor real default
  0.05)` - the `samskara_backfill_candidates` shape
  (`schema.sql:9818-9859`) pointed at rules: matches the rule's
  situation embedding against `samskara_substrate.query_embedding`,
  BOTH sides centered by `_rules_centering_mean` (the rules fire's
  own space, so "would have fired" is the live fire's exact
  predicate). Returns thread_id / user_message_id /
  assistant_message_id / cosine, top-k by rank above the 0.05
  noise floor. Exclusions carried over: rounds younger than 48h,
  single-user-message threads, rounds whose user message is gone
  (the join drops them). Exclusion NOT carried over: the birthplace
  exclusion - rules carry no thread provenance, so the exchange
  that earned the candidate may appear in the pool. That is
  harmless and documented: the judge's verdict question reads a
  user correction as GROUNDED (enforcement evidence), so the
  earning exchange can only ever help.
- **The judge:** one completion per exchange (the backfill's
  never-batch rule). The verdict question is NOT samskara's
  "did the prediction hold" - it is: does this exchange show the
  user expressing, enforcing, or relying on this preference?
  Verdicts: `grounded` / `contradicted` / `not-engaged`.
  `contradicted` means the exchange shows the user explicitly
  steering OPPOSITE to the rule. Skeptical frame like the
  backfill's: an exchange that does not clearly test the rule is
  `not-engaged`, never a guess. Own prompt, own verdict parser,
  `reasoningEffort: 'low'`, explicit maxTokens with reasoning
  headroom, fail-closed on `finish_reason === 'length'`.
- **The evidence counters.** Three new columns on `rules`:
  `judged_attempts int not null default 0`,
  `grounded_count int not null default 0`,
  `contradicted_count int not null default 0`. Deliberately SEPARATE
  from confirm_count/disconfirm_count: those are the human's
  explicit-signal counts and the confidence tooltip's contract says
  confidence moves only through them
  (`src/lib/ui/rules.ts:432-435`, `docs/dev/rules.md:257-262`).
  Judge evidence must not silently rewrite what the UI presents as
  human signals.
- **The fold + gate:** new RPC `rules_apply_judgment(
  p_rule_id uuid, p_holder_id text, p_grounded int,
  p_contradicted int, p_not_engaged int,
  p_pool_exhausted boolean default false)` - security definer,
  service-role only, returning the gate's outcome as text
  ('folded' | 'activated' | 'deleted' | 'pinned' | 'void') so the
  worker counts without re-deriving the gate in a second
  implementation. One claim-guarded UPDATE releasing the claim
  and adding the counts (the `samskara_apply_backfill` claim-save
  shape, `schema.sql:10038-10054`), guarded ALSO on
  `status = 'pending'` AND `last_author = 'assistant'` - the
  status guard makes a human verdict landing mid-judgment
  (approve/decline between claim and fold) void the machine's
  fold; the last_author guard makes a panel EDIT landing
  mid-judgment void it too (the reviewer's hole: an edit flips
  last_author to 'user' while status stays pending, and without
  this guard the machine could promote or delete a row the human
  just re-wrote). A voided fold sends the row to permanent
  human-review exile - it can only ever leave pending through the
  drawer, which is the trust model. Then the gate, when
  `p_pool_exhausted` OR attempts >= 8 (the budget):
  - grounded >= 2 AND contradicted = 0 -> ACTIVATE
    (`status='active'`) + changelog row (kind='update',
    message 'Auto-promoted: grounded in N judged exchanges',
    chars stamped both sides - the promotion stamp contract,
    `schema.sql:19174-19178`).
  - contradicted >= 2 AND grounded = 0 -> DELETE + changelog row
    (kind='delete', rule_id null, statement snapshotted - the
    deleteOp changelog shape, `venice/tools/rules.ts:482-492`).
  - anything else (mixed or thin evidence) -> PIN: force
    `judged_attempts = 8` so the row leaves the claim queue
    (the samskara pin, `schema.sql:10105-10108`), no verdict.
  The changelog row is written INSIDE the RPC, atomic with the
  fold (the donor's gate lives in its apply RPC for the same
  reason, `schema.sql:9998`) - a separate worker-side insert would
  lose the audit row to a crash between gate and insert.
- **The empty-fetch protocol** (the reviewer's BLOCKER, folded):
  the donor survives three empty-candidate states via its
  pool-state discriminator + `p_pool_exhausted`
  (`samskara_backfill.ts:165-214`). Rules transplants the SHAPE
  but not the donor's empty-corpus ACTIVATION - empty history
  cannot be promotion evidence, so nothing here may auto-activate.
  New pool-state RPC `rules_judgment_pool_state(p_user_id)` (no
  rule id: rules has no birthplace exclusion, so the pool is
  user-scoped) returns (rounds_total, rounds_embedded); unlike the
  donor, rounds_total KEEPS the 48h age gate (the donor drops it so
  young rounds read as "wait - history is coming"; rules reads
  all-young as exhaustion, which is the same state as rounds_total
  = 0 there). The three states:
  - rounds exist of judging age, none embedded yet (embedding lag)
    -> WAIT: release the claim without advancing attempts.
    Self-resolving: the every-minute embed backfill drains within
    minutes, so a re-claim loop here is bounded (the donor's
    identical wait state, `samskara_backfill.ts:195-210`).
  - no qualifying rounds at all (rounds_total = 0, which with the
    age gate kept covers both an empty substrate and one whose
    rounds are all younger than 48h or message-deleted) -> TRUE
    EXHAUSTION: fold with `p_pool_exhausted = true`, which pins
    (no verdict, no activation). The never-evidenced reaper below
    collects the row at the 30-day mark. Without this, a
    zero-candidate row advances attempts by 0, never reaches the
    gate, and is re-claimed every tick forever - oldest-first
    claiming would then let it hog the queue front and starve the
    drain (the exact starvation the donor's pin comment exists to
    prevent, `schema.sql:10003-10005`).
  - rounds embedded but none qualified (all below the 0.05 floor)
    -> same TRUE EXHAUSTION fold.
- **The never-evidenced reaper:** part of the same tick, one
  service-role pass after the claim loop: DELETE pending rows with
  `judged_attempts >= 8` (pinned), a free claim pair, and
  `created_at < now() - interval '30 days'` - ALL pinned pending
  rows, not only the zero-grounded ones (the reviewer's orphan
  pool: a pin with 1 grounded / 1 contradicted is unclaimable,
  unpromotable, and would otherwise sit pending forever, counting
  in the centering mean and filling the drawer). The delete ALSO
  filters `last_author = 'assistant'` - a panel edit voids the
  fold into human-review exile, and exile means the MACHINE never
  disposes the row, reaper included; the drawer's approve/decline
  is the only way out. Each delete lands
  a 'never evidenced' changelog row (kind='delete', rule_id null,
  statement snapshotted). This is the 45-day-probation reaper
  analog at rules' stakes. The 30-day grace exists for exactly one
  thing: time for a human to approve the row from the drawer if
  they ever look - a human approve on a pinned row still works
  (the drawer writes status directly, `Rules.svelte:513`), and the
  reaper's free-claim-pair + status filters mean it can never
  collect a row mid-judgment or a row the human already moved.
- **No verdict ledger.** Samskara's backfill ledger solves two
  problems rules does not have: its activation gate reads "genuine
  from the LEDGER" across the warmup/live-judge boundary
  (`schema.sql:10006-10008`), and it dedupes already-judged pairs
  across crash retries (`:9809-9810`). Rules' gate reads only its
  own counters, and the fold is one atomic claim-guarded RPC: a
  crash before the fold loses that pass's verdicts and the retry
  re-judges (a few wasted completions, only after a crash, no
  double-count possible - the fold either lands once or never).
- **Failure posture:** the capture worker's failure-or-skip shape
  is reused per claimed rule (release below the cap; the pin IS the
  cap for judgment - a row that burns its attempts through judge
  failures lands in the pin bucket and the never-evidenced reaper
  collects it at 30 days). Log lines carry the verdict tallies like
  the samskara judge's ("judged rule <id>: grounded=X
  contradicted=Y not-engaged=Z").

### D3 - the re-mint promote: the worker's dedup hit on a pending row promotes

Today the capture worker's dedup hit on any existing row skips the
candidate (`rules_capture.ts:327-330`). Under the new model a dedup
hit on a PENDING row is a second independent earning - two settled
conversations each passed the mining grounding bar for the same
preference - so the branch becomes: read the matched row; promote it
only when it is pending AND the judge has not already ruled on it:
`judged_attempts < 8` (unpinned) AND `contradicted_count = 0`. The
machine's miner must not override the machine's judge - the judge's
gate requires zero contradictions to promote, and a re-mint arriving
after a pin or a contradicted fold carries no new exculpatory
evidence. A promoted row flips `status='active'` + changelog row
(kind='update', message 'Auto-promoted: re-mined from "<title>"'
with the title sliced to 150 chars exactly as the capture worker
slices its own changelog titles, `rules_capture.ts:229-233` - the
changelog's message check is char_length 1..200,
`schema.sql:19142`, and thread titles carry no length cap), and a
new `promoted` counter increments on `RulesCaptureSweepSummary`;
anything else (active, declined, pinned, contradicted) skips
exactly as today (the shared bar RULES_NEAR_DUP_COSINE is
unchanged, `supabase/functions/_shared/rules-limits.ts`). This
mirrors the chat-save promote's trust semantics
(`venice/tools/rules.ts:340-371`) with mining replacing the live
statement as the corroborating evidence. The promotion is still
evidence-gated: one mining pass alone never activates anything.

### D4 - the backlog: no special pass

The 211-row pile IS the claim queue. The judge claims oldest-first,
so the drain works through December's pile before touching new
candidates. No grandfather block, no one-shot activation, no grace-
window auto-promotion (time is not evidence), no backlog-only code
path - a mechanism with a backlog-only special case is two
mechanisms. Capacity math: CLAIMS_PER_TICK = 4 hourly = up to 96
judgments/day against a ~55/day mining rate; the claimable pile
clears in roughly a week and steady state holds. The residual
class - rows that pin (mixed or thin evidence) or wait on embed
lag - leaves the queue after at most one claimed tick (pin) and
dies at the 30-day reaper, so no row hogs the queue front (the
empty-fetch protocol in D2 exists precisely to guarantee that). At
8 completions per claim the tick's worst case is 32 completions/
hour - in line with the samskara backfill's per-tick shape.

### D5 - the centering mean: pending stays in, the drain is the fix

Leave `_rules_centering_mean` averaging all embedded rows. Reasons:
(1) the donor does the same - samskara's claim mean has no
`activated_at` filter (`schema.sql:8768-8772`); (2) the mean's
statistics serve the fire, and a candidate's situation is the same
register whether it is pending or active - the mining prompt writes
situations "as the user would re-state it"
(`rules_capture.ts:155`) precisely so pending and active rows share
one space; (3) excluding pending from the mean while keeping it in
the dedup corpus would shift pending-vs-pending centered cosines
off the scale the 0.5 bar was solved on - the same class of error
as centering claims by the substrate mean (the register note,
`schema.sql:8610-8623`); (4) the skew is a backlog artifact, and
the backlog drain (D4) dissolves it: the mean is computed inline
per fire, so composition self-heals as rows promote or delete. The
gotcha that remains: a future pile-up re-skews the mean for as long
as it lasts, and the judge capacity (96/day) bounds that duration
to roughly the pile-up size divided by the spare capacity. Recorded
in the gotchas list, not patched in code.

### D6 - the human's residual role: override, veto, audit

- **Override:** drawer approve/decline on pending rows stays
  exactly as today and wins over autonomy (D2's status-guarded
  fold). A human-approved row is active before the judge reaches
  it; a human-declined row is invisible to the claim.
- **Veto extended:** the drawer's DECLINE action becomes available
  on ACTIVE rows (the write path exists - `setRuleStatus` takes
  any row, `Rules.svelte:509-513`; the review banner rendering the
  buttons is gated pending-only, `{#if r.status === 'pending'}`,
  `Rules.svelte:928-953` - that condition is the change). This is
  the teeth behind "the human keeps a veto": declining an
  auto-promoted rule is a permanent human verdict - the row stays
  embedded and its preference stops being mined forever. Same for
  a hand-captured rule the user is tired of. Approve stays
  pending-only (it is a no-op on active).
- **Audit:** every autonomous transition lands a changelog row
  naming the mechanism (D2/D3 messages). The drawer's changelog is
  already the default history surface (`docs/dev/rules.md:42-43`) -
  zero new UI for the audit trail. The changelog kind check
  (`create | update | delete | confirm | disconfirm`,
  `schema.sql:19140`) needs no new kinds.
- **Feedback loop into the mining prompt:** a decline-rate-aware
  strictness line in MINING_INSTRUCTION is a NAMED FOLLOW-UP, not
  in scope. Nothing today adapts the miner; if the judged pile
  shows the miner minting junk, the cheap lever is editing the
  prompt constant by hand first.

### D7 - rate limits and the safety story

- **Rate:** the judged-per-tick cap (4) bounds total disposition
  throughput; the activation gate's evidence floor bounds what
  fraction of judged rows flip. Worst-case day-one activation rate
  is bounded by judged throughput and the pile's grounded share -
  during the backlog drain that can mean a few dozen activations
  per day. This is accepted and stated: the drain is the point,
  the per-turn blast radius is capped (next bullet), and every
  activation is vetoable in one click (D6).
- **Per-turn blast radius:** the fire renders at most K_RULES = 4
  rules in an 800-char block (`rules-format.ts:42,47`) - even a
  store of 200 active rules cannot flood a turn, and the yield
  rule already subordinates rules to the user's explicit current
  request (`docs/dev/rules.md:279-286`).
- **Evidence floor:** MIN_GROUNDED = 2 with zero contradicted is
  deliberately stricter than samskara's activation floor (>= 1
  genuine verdict, `schema.sql:10002`) because rules are directive
  (system-role, binding) while samskaras are hedged inner voice -
  a wrong rule is a stronger live behavior change than a wrong
  hunch.
- **The knob set** (Jeff-confirmed 2026-12-21, values as written
  plus his addition): MIN_GROUNDED = 2, the contradicted delete
  floor = 2, ATTEMPT_BUDGET = 8, the reaper's grace = 30 days,
  MIN_AGE_HOURS = 48 (his knob - a pending rule younger than 48h
  never enters the judging pool; matches the donor's <48h
  unsettled-conversation precedent, `schema.sql:9813-9815`), and
  CLAIMS_PER_TICK = 4 (the drain pace, confirmed).
- **Failure degradation is fail-safe:** no substrate corpus, no
  embeddings, a down judge - every such failure leaves rows
  pending, which is the quarantined state. Autonomy can only be
  too SLOW, never too eager.
- **The mid-judgment human race:** the fold's
  `status = 'pending'` AND `last_author = 'assistant'` guards (D2)
  mean a human verdict or panel edit landing between claim and
  fold silently discards the machine's verdict and exiles the row
  to the drawer. The reverse window (autonomy folding before the
  human's write lands) is resolved by the fold's atomicity plus
  the drawer's decline working on active rows (D6): whichever
  lands second still expresses the human's will.

### D8 - prompts, surfaces, tests, docs

- **Prompt copy:** RULES_BLOCK's capture paragraph
  (`src/lib/chat/system-prompt.ts`, the block teaching capture and
  the closed write surfaces) and the tool schema description
  (`src/lib/tools/rules.schema.ts`) gain one clause: mined
  candidates activate on their own when judged evidence supports
  them; the model cannot approve, decline, or force one; the
  model's save-create dedup-hit promote (existing) keeps its
  announce copy.
- **Surfaces:** the decline button on active rows (D6); the pending
  badge unchanged; no new components. The summary counters gain
  `promoted` for the capture worker and equivalents on the judge's
  summary type.
- **TESTS FIRST** (house rule):
  - Schema pin tests: the new columns and the three RPC bodies
    against schema.sql (the `schema-dml-columns` pattern).
  - Deno `rules_judgment.test.ts`: claim eligibility (pending only,
    assistant-authored, unpinned, claim-free, embedded), retrieval
    floor and rank selection (injected RPC seams), verdict parsing
    (fail-closed shapes), fold + gates (activate / delete / pin at
    the budget; the status AND last_author guard no-ops when the
    row left pending or was human-edited mid-flight; the
    `p_pool_exhausted` pin path), the empty-fetch dispositions
    (wait-release on embed lag, pin on true exhaustion), the
    never-evidenced reaper's filters (all pinned pending, free
    claim, 30 days), changelog rows per transition.
  - Deno `rules_capture.test.ts`: the dedup-hit promote branch
    (pending + unpinned + uncontradicted -> promote + changelog;
    active/declined/pinned/contradicted -> skip).
  - Prompt beats in `tests/system-prompt.test.ts`.
  - UI: decline-on-active affordance (`tests/rules.test.ts`).
  - Parity: any new shared constant joins `rules-limits.ts` and
    its parity test.
- **QA use case:** `docs/qa/use-cases/rules.md` gains an
  autonomous-triage section - forge pending candidates plus
  substrate rows on the local stack, drive the sweep route, verify
  promote / delete / pin outcomes and the changelog trail; results
  rows appended per run (baseline before, after after).
- **Docs:** `docs/dev/rules.md` - the status-model contract
  sentence ("only the user's drawer approves or declines",
  `docs/dev/rules.md:298-302`) is amended to name the autonomous
  paths; new columns in Data model; the judge in Files + Entry
  points; the Samskara Interactions entry gains the reverse read
  (the rules judge reads `samskara_substrate`); gotchas: the
  centering skew note (D5), the chat-edited-candidate limitation
  (below), the no-ledger crash cost. `docs/dev/samskara.md`
  Interactions: the substrate's second reader. `docs/user/rules.md`:
  candidates activate on their own, what the changelog shows, the
  decline veto. Architecture cron ladder: minute 21's entry gains
  the judgment tick note (schema stays authoritative).

### D9 - v1 boundary (what this deliberately does NOT do)

- No judge for ACTIVE rules: autonomy only ever disposes PENDING
  rows. Active-rule quality stays the explicit-signal + human
  edit/veto loop. (A contradicted-active reaper is a named
  follow-up if the judged corpus ever justifies one.)
- No decay, no re-embedding, no merging, no editing of rule text
  by the machine - the capture worker's D6 boundary
  (rules-capture-plan `:414-437`) carries over except for the two
  new transitions this plan adds (promote, delete-pending).
- No provenance column on rules (the birthplace exclusion is
  dropped, D2) - the earning exchange rides the pool harmlessly.
- No verdict ledger table (D2).
- No decline-rate prompt feedback (D6 follow-up).
- No new cron entry, no new changelog kind, no Settings UI (the
  existing `rulesCaptureEnabled` gate governs the capture tick;
  the judgment tick inherits the route - if capture is disabled
  the judge still drains, because the judgment queue exists
  independent of new mining).

## REVIEWER FLAGS (known sharp edges to check first)

1. **The chat-edited pending candidate.** A pending row the user
   edited VIA CHAT (the model's save-update stamps
   `last_author='assistant'`, capture-plan D4) is indistinguishable
   from an untouched candidate, so the judge will dispose it.
   Panel-edited candidates (`last_author='user'`) are exempt via
   the claim filter. Named limitation: the drawer's approve/decline
   still wins (D2 status guard), and decline-on-active (D6) covers
   the aftermath - but if Jeff wants chat edits to also exempt a
   candidate, that needs a `human_touched` marker column, which
   this plan does not add.
2. **The 0.5 promote bar in the mining register.** D3 promotes on a
   RULES_NEAR_DUP_COSINE hit between two MINED situations. Mined
   situations share one prompt and one style, so near-dup hits may
   be more common than live-statement hits - the promote path may
   fire on "same family, not same rule". Accepted: both passes
   cleared the grounding bar, the evidence is two independent
   groundings, and the veto exists. Watch the promoted counter.
3. **Backlog drain pace.** ~55/day inflow vs 96/day judged
   capacity means about a week to clear 211. If the pile should
   clear faster, CLAIMS_PER_TICK is the only knob - do not add a
   backlog special case (D4).
4. **The earning exchange in the pool** (D2) slightly deflates
   MIN_GROUNDED's meaning: one of the two grounded verdicts can be
   the exchange that minted the candidate. Deliberate - a user
   correction IS enforcement evidence - but it means "2 grounded"
   can read as "the earning exchange + 1 independent".
5. **Cross-feature read.** The rules judge is the first non-samskara
   reader of `samskara_substrate`. The coupling is read-only and
   fail-safe (no substrate -> no evidence -> rows stay pending),
   but both Interactions ledgers need the entry (D8) or the next
   session hunting samskara's readers will miss it.

## REVIEW ROUND (fresh-context, revision 1 -> 2)

One read-only subagent reviewed revision 1 with no prior context:
a full citation audit (~50 citations - all verified exact; one
path imprecision fixed) plus a gap hunt. Findings and their
disposition:

- **BLOCKER - empty-pool starvation (folded into D2).** Revision
  1's fold had no `p_pool_exhausted` signal and its gate fired only
  at attempts >= 8, so a rule whose candidate pool comes back empty
  (no substrate, substrate not yet embedded, all rounds too young
  or below the floor) would advance attempts by 0, never gate, and
  re-claim every tick forever - hogging the oldest-first queue
  front. Revision 2 transplants the donor's empty-fetch protocol
  (pool-state discrimination, wait-release on embed lag, pin on
  true exhaustion) and adds `embedding is not null` to the claim
  filter; the donor's empty-corpus ACTIVATION is deliberately NOT
  transplanted (empty history is not promotion evidence).
- **SHOULD-FIX - the in-flight panel edit (folded into D2).** The
  fold's guard was claim + status only; a panel edit landing
  between claim and fold flips `last_author` to 'user' while
  status stays pending, and the machine would promote or delete a
  row the human just re-wrote. The fold now also guards
  `last_author = 'assistant'`; a voided fold is permanent
  human-review exile.
- **SHOULD-FIX - the judge-orphan pool (folded into D2).** The
  reaper collected only `grounded_count = 0` pins, leaving thin
  (1/0) and mixed (1/1) pins pending forever - the pile's failure
  recurring in miniature. The reaper now collects ALL pinned
  pending rows past the 30-day grace.
- **SHOULD-FIX - D3 vs the judge's pin (folded into D3).** A
  re-mint would have promoted a PINNED or contradicted row on a
  bare dedup hit - the miner overriding the judge. The promote
  branch now requires unpinned + `contradicted_count = 0`.
- **SHOULD-FIX - D3's changelog message (folded into D3).** Thread
  titles have no length cap and the changelog message check is
  char_length 1..200; the title is now sliced to 150 (the capture
  worker's own precedent). The changelog write also moved INSIDE
  the apply RPC, atomic with the fold.
- **NITS (folded):** the `rules-limits.ts` citation now carries
  its full path; a mid-sentence self-correction in revision 1's
  reaper paragraph is gone.
- **Verified sound by the round (no change):** the
  judge-vs-chat-promote interplay (no race, no double-fire; the
  vanished-twin fall-through in the chat tool already handles the
  reverse order); the retrieval design (all embeddings are
  vector(2048); centering both sides by `_rules_centering_mean`
  reproduces the fire's exact predicate, so judging in that space
  is consistent with firing in it); the reaper's safety against
  mid-judgment and human-moved rows; and the char-by-char
  changelog-row conformance for the promote/delete/reaper rows.
- The round also confirmed the drawer's review banner is
  pending-only (`Rules.svelte:928-953`), which is the surface D6's
  decline-on-active extends.

## OPEN QUESTIONS FOR JEFF (ANSWERED 2026-12-21)

1. **MIN_GROUNDED = 2, contradicted floor = 2, budget = 8, 30-day
   grace** - CONFIRMED as written.
2. **Drain pace:** ~a week to clear 211 at 4 claims/tick -
   CONFIRMED fine.
3. **Decline-on-active** (D6) - CONFIRMED wanted.
4. **Samskara overlap:** the findings doc shows the same guidance
   riding rules AND samskara in one turn (findings.md `:218-230`).
   This plan fixes the trust model but not the redundancy - the
   three-register collision is a separate question, untouched here.
   (Unchanged - noted as a follow-up, not a blocker.)

Plus one Jeff-ADDED knob folding into D2/D7: **MIN_AGE_HOURS = 48**.
A pending rule must be at least 48 hours old before the judging
worker may claim it (the claim-pool filter). Donor precedent: the
retrieval RPC's <48h unsettled-conversation exclusion
(`schema.sql:9813-9815`).

## MILESTONES

1. Schema: the three counter columns + the judgment claim pair
   (alter + create body both - the nak migration-flow rule); the
   claim RPC (with the pin + embedding + min-age filters), the
   retrieval RPC, the pool-state RPC, the apply RPC (with
   `p_pool_exhausted` and the in-RPC changelog write; revoke/grant
   service-role each), the never-evidenced reaper function. Schema
   pin tests.
2. Judge module: `agents/rules_judgment.ts` (claim loop,
   retrieval, per-exchange judging, fold + gates, the
   never-evidenced reaper) + the `/rules-capture-sweep` route gains
   the judgment tick after the capture tick. Deno tests.
3. Capture worker: the dedup-hit promote branch (D3) + summary
   counter. Deno tests.
4. Prompt + surfaces: RULES_BLOCK clause, tool schema description,
   decline-on-active. Test beats.
5. Completion sweep: QA use case executed + results rows; docs
   (dev + user) per D8; `mise run check` green.
