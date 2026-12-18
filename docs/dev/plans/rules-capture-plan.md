# Rules Capture Plan: prompt emphasis + idle-extraction worker

Status: IMPLEMENTED + QA'd live (revision 3 - both review rounds
folded, consensus reached). Branch rules-capture, base 0b0a774c;
not yet landed to main. Live QA on the local dev stack: see the
2026-12-18 results row in `docs/qa/use-cases/rules.md` (worker,
review flow, promote, and fire exclusion verified end to end; one
fire-RPC declined-row leak found + fixed mid-QA; two pre-existing
unrelated bugs logged, not fixed here).

Feedback report: 401c6821 (kind idea, filed via the `feedback` tool).
Two asks: (1) filing a rule when the user states a standing
preference or corrects Nak should be a first-class default action in
the prompt, matching the skill-capture emphasis model; (2) a
background worker that mines conversations idle 24h+ into CANDIDATE
rules - normalized written rules, landing pending/reviewable, never
auto-confirmed.

## SYNOPSIS

Two independent fixes for the same gap, shipped together because they
share one new concept: a rule STATUS. Today a rule's only gates are
`enabled` and `embedding is not null`; there is no pending state
(the `rules` DDL, `supabase/schema.sql:18413-18433`). The plan adds
`rules.status` (`'active' | 'pending' | 'declined'`, default
`'active'`), makes
the capture instruction in the system prompt and the tool catalog
first-class (D1), and adds a cron-driven extraction worker that
claims settled threads and writes pending candidate rules through
the existing dedup (D2, D3). Pending rules never fire; the user
approves or rejects them from the Rules drawer (D4).

## BACKGROUND - verified premises

- The capture emphasis ALREADY exists as static framing:
  `RULES_BLOCK` (`src/lib/chat/system-prompt.ts:296-300`) has a
  proactive-capture paragraph ("Maintain rules proactively... ESPECIALLY
  when the user corrects how Nak just behaved"), and the block is
  unconditionally included in `buildSystemPrompt`
  (`system-prompt.ts:546-547`). The report's "mentioned in passing"
  reading is wrong on the letter but right on the effect: capture
  still never fires.
- The skills block explains why its own capture DOES fire
  (`system-prompt.ts:244-252` comment): the skills INDEX is a
  per-turn trigger that "is what triggers skill-thinking". Rules
  have no per-turn trigger surface - only static prose. The proven
  lever (skills) is: name the trigger the model actually sees, tie
  it to op=save, and put a trigger line in the toolbox description
  the model reads at tool-pick time
  (`src/lib/tools/index.ts:490-492`).
- The fire RPC `rules_fire_top_k` filters on `user_id`, `enabled`,
  and `embedding is not null` ONLY (`supabase/schema.sql`, scored CTE
  where-clause at the `rules_fire_top_k` body). A pending state
  without a filter there would prime. Callers: the priming fire
  (`venice/priming/rules.ts:57`) and the browser search's vector leg
  (`src/lib/supabase/rules.ts:326`, wrapped by `searchRulesSemantic`,
  `src/lib/rules.ts:79-138`).
- The dedup RPC `rules_nearest_by_statement` matches ALL embedded
  rules for the user - no enabled/status filter - and returns no rows
  when centering is not ready (cold-start SKIP). Callers: the tool's
  save-create (`venice/tools/rules.ts:267`, no-op bar cosine >= 0.5)
  and the panel create-form advisory (`src/lib/supabase/rules.ts:237`;
  bar constant `RULES_NEAR_DUP_COSINE = 0.5`, `src/lib/rules.ts:49`).
- The per-thread extraction-worker template is the wiki-records
  sweep, NOT the samskara per-user sweeps: `claim_next_thread_for_wiki_records`
  (`supabase/schema.sql:13389-13465`) carries the settings gate
  (`is distinct from 'false'`, `:13437`), the hidden-thread skip
  (`:13438`), the free claim pair (`:13439-13440`), a >= 2 user-message
  floor (`:13445-13450`), a terminal-message CURSOR
  (`term.msg_id is distinct from t.last_wiki_record_processed_msg_id`,
  `:13451`), a wall-clock settle gate on the newest message
  (`:13426-13436`), oldest-first ordering, and
  `for update skip locked`. The tick loop claims up to N threads per
  pass and breaks on an empty queue
  (`supabase/functions/venice/agents/wiki_records.ts:582-609`).
- Cron minutes in use (verified from every `cron.schedule` in
  `supabase/schema.sql`): 0 (daily mcp-catalog), 3, 7, 13, 17 (x2),
  23, 27, 33, 37 (x3), 43 (x2 daily), 47, 49 (every 6th hour), 53,
  57, plus the ten-minute and every-minute jobs. Minute 21 is free
  hourly.
- Sweep routes register via `sweepHandler` (detached drain;
  `supabase/functions/venice/index.ts:634`, handler list `:832-842`).
- The worker's LLM call shape is pinned by the digest contract:
  one `completeJsonObjectWithMeta`, explicit `maxTokens` with
  headroom, `reasoningEffort: 'low'`, fail-closed on
  `finish_reason === 'length'` (`docs/dev/conversation-digest.md:107-116`).
- Panel writes are direct RLS writes with browser-inserted changelog
  rows (D11; `docs/dev/rules.md` "The browser write paths"), so
  approve/reject need no new RPC.
- The backfill embeds every null-embedding rules row regardless of
  state (partial index `rules_pending_embed_idx ... where embedding
  is null`, `supabase/schema.sql:18439-18442`), so pending candidates
  get embeddings and stay dedup-visible.
- The changelog kind check admits exactly
  ('create','update','delete','confirm','disconfirm')
  (`supabase/schema.sql:18845`); `last_author` admits
  ('user','assistant') (`:18429-18430`).
- QA use case for the surface exists: `docs/qa/use-cases/rules.md`.

## DECISIONS

### D1 - the prompt-emphasis change

- WHERE: rewrite the capture paragraph of `RULES_BLOCK`
  (`system-prompt.ts:298`), mirror in `rulesToolbox.description`
  (`index.ts:507-514`), and align the tool schema's trigger line
  (`rules.schema.ts:69-71`). One idea per surface, same trigger
  taxonomy in all three.
- HOW HARD: match the skills emphasis model exactly - a dedicated
  proactive-maintenance paragraph naming the trigger the model
  actually sees, tied to op=save, plus the toolbox trigger line.
  Not heavier: over-weighted capture produces rule spam the drawer
  drowns in, and the worker (D2) is the belt-and-suspenders. The
  static block is baseline (prompt-prefix cache), so added bytes are
  cache-stable - the 800-char budget concern applies to the INJECTED
  rules block (`priming/rules-format.ts`), not this one.
- TRIGGER TAXONOMY (what counts): (a) the user states a standing
  preference for how Nak should treat them; (b) the user corrects
  how Nak just behaved - file the general case, not an apology for
  the exchange; (c) the user steers the same way twice in one
  conversation even without naming a preference. The block instructs:
  filing the rule is part of handling the message (call op=save in
  the same turn), not a follow-up task.
- ANTI-SPAM CONTRACT: capture generalized conduct only - a one-off
  stylistic ask ("make this one shorter") is not a rule. The
  density gate is server-side and already exists: the save-create
  dedup returns the existing rule on a cosine hit >= 0.5
  (`venice/tools/rules.ts:279-299`). The block NAMES this ("a
  duplicate save returns the existing rule - say it already exists
  instead of re-filing") so the model is neither afraid of retries
  nor spamming them. No client-side dedup logic is added.
- TESTS: the pinned beats in `tests/system-prompt.test.ts:483-513`
  gain the new beats (taxonomy, same-turn filing, dedup line).

### D2 - the extraction worker

- CRON SLOT: `nak-rules-capture-sweep` at `21 * * * *` (minute 21
  free; verified against every `cron.schedule` in schema.sql - the
  architecture doc's ladder summary is not authoritative and is not
  trusted here). The trigger function + schedule follow the
  existing guarded do-block pattern, above the Data API grant block.
- ROUTE + AGENT: `/rules-capture-sweep` via `sweepHandler`
  (`venice/index.ts`), new agent module
  `supabase/functions/venice/agents/rules_capture.ts` (the
  `wiki_records.ts` twin). Per tick: claim up to 2 threads
  (the digest's DEFAULT_SWEEP_MAX_USERS scale), extract, mark or
  release, break on empty queue.
- ELIGIBILITY (claim RPC `claim_next_thread_for_rules_capture`,
  the wiki-records clone, service-role-only):
  `profiles.settings->>'rulesCaptureEnabled' is distinct from 'false'`
  (default-on, honored-if-set, no Settings UI yet - the digest
  precedent, `docs/dev/conversation-digest.md:88-92`); `not hidden`;
  claim pair free/expired; >= 2 user messages; newest message
  wall-clock older than 24 HOURS (`newest.created_at < now() -
  interval '24 hours'` - wall-clock on purpose, same rationale as
  the wiki-records lateral; recovery rows count as activity);
  terminal-msg cursor not yet processed. Oldest first,
  `for update skip locked`. NOT-MINED CURSOR: new per-thread columns
  `last_rules_capture_msg_id uuid references messages(id) on delete
  set null` + the claim pair `rules_capture_claim_holder` /
  `rules_capture_claim_expires_at` on `threads` (the wiki-records
  column shape, `schema.sql:13369-13371`). A thread re-mines only
  when NEW messages landed after the cursor.
- EXTRACTION PASS: fetch the thread transcript, window it to a
  token budget with COMPLETE-TURN trim - the curation units'
  pattern: `condenseForCuration` /
  `trimToCompleteTurn`
  (`supabase/functions/venice/agents/_curation_helpers.ts:458/:48`),
  driven through `completeOverThreadSlice`
  (`_curation_helpers.ts:498`), which halves the budget reactively
  on a context-length error down to `MIN_INPUT_TOKEN_BUDGET`
  (Venice 400s on overflow; it does not truncate for us). The trim
  never cuts mid-turn, so the extractor never sees a dangling tool
  result. Then one `completeJsonObjectWithMeta`
  call, `reasoningEffort: 'low'`,
  explicit `maxTokens` with headroom, fail-closed on
  `finish_reason === 'length'`. Output: a JSON array of candidates
  `{statement, situation, rationale}`, MAX 3 per pass, empty array
  when nothing qualifies (an empty run still advances the cursor -
  the wiki-records empty-slice pattern).
- NORMALIZATION INSTRUCTION (the extractor's prompt): output is
  WRITTEN rules, not quotes. Correct spelling, capitalization, and
  punctuation throughout; never inherit the user's typos or
  transcription artifacts. Statement: imperative, behavior-shaped,
  one line. Situation: phrased as the user would re-state it (the
  match surface the fire embeds). Rationale: names the specific
  exchange that earned the candidate. A candidate not grounded in a
  specific exchange is dropped, not invented around.
- CANDIDATE PATH: insert into `rules` with `status='pending'`,
  `confidence` at the default 0.5 (the posterior's p0 - the status
  IS the trust gate; confidence starts where chat-filed rules
  start), `last_author='assistant'` (the worker is the assistant
  side; the changelog message says it was mined), and a changelog
  row kind='create' with message
  'Mined from conversation: "<title>" - pending review' (the title
  sliced so the assembled message fits the changelog's
  `char_length between 1 and 200` check, `schema.sql:18847`). Then
  advance the cursor via the claim-guarded save RPC. CHAT PATH
  UNCHANGED: saveOp inserts with the column DEFAULT ('active'), so
  chat capture and panel writes keep today's trust model with zero
  behavior change.
- FAILURE POLICY (skip-at-cap, the wiki-records shape): the thread
  carries `rules_capture_failure_count int not null default 0` plus
  `rules_capture_last_skip_at` / `rules_capture_last_skip_reason`
  (the `wiki_record_failure_count` column shape,
  `supabase/schema.sql:13372-13374`). A failed pass reports through
  `record_rules_capture_failure_or_skip` (the
  `record_wiki_record_failure_or_skip` clone,
  `schema.sql:13515-13541`): BELOW the cap (3, the wiki-records
  caller's `MAX_FAILURES_PER_THREAD`,
  `agents/wiki_records.ts:64`) it increments the counter and
  releases the claim for a fast retry; AT the cap it advances the
  cursor, resets the counter, and stamps the skip marker, so a
  persistently-failing conversation can neither pin the queue nor
  hot-loop.
- PARTIAL-PASS RULE: good candidates insert IMMEDIATELY, even when
  a sibling candidate fails in the same pass - a good candidate is
  never thrown away because its neighbor failed. The retry is
  idempotent because the dedup no-ops candidates that already
  inserted; only the failed one is re-attempted. The cursor
  advances on a successful pass (including an empty extraction); it
  advances on a FAILED pass only through the skip-at-cap policy.
  Worked shape: candidates A (inserts) and B (embed fails) ->
  failure 1, retry -> A dedup-hits (no twin), B fails again ->
  failure 2 -> at failure 3 the cursor advances past the pass and B
  is abandoned with a skip marker. A persistently-unembeddable
  candidate never hot-loops the thread.

### D3 - dedup and quality gate for mined candidates

- The worker shares the EXISTING dedup, not a new mechanism: embed
  the candidate's situation VERBATIM (same text the backfill will
  embed), call `rules_nearest_by_statement`, skip the candidate on a
  cosine hit >= 0.5 (same bar as chat save; `RULES_NEAR_DUP_COSINE`).
  Verified: the RPC matches ALL embedded rules for the user - so
  candidates dedup against active rules, other pending candidates,
  AND declined rows. The declined match is load-bearing: it is what
  suppresses future candidates from any thread once the user has
  rejected the preference once (see the reject path in D4).
- EMBED/INSERT FAILURE is a thread FAILURE, not a silent candidate
  skip: the pass reports through the failure RPC (increment +
  release below the cap, cursor-advance at the cap - the failure
  policy in D2). Round-0 of this plan said "skip the candidate on
  embed failure"; the coordinator's call adopts the wiki-records
  pattern instead, because a silent skip either loses the candidate
  forever (cursor advanced) or hot-loops the thread (cursor held).
  The retry-with-cap does neither: the dedup keeps the retry
  idempotent, and the cap abandons the unembeddable candidate with
  a skip marker.
- PROMOTE ON CHAT-SAVE DEDUP HIT (coordinator's call): when the
  chat tool's save-create dedup hits a PENDING row, the save
  PROMOTES it - `status -> 'active'` - and returns the row flagged
  as promoted; the changelog records the promotion (kind='update',
  message 'Promoted pending candidate - captured live in chat').
  A live user statement is stronger evidence than mining; this
  matches the samskara dedup-reinforce trust semantics (thatch's
  reinforce-on-dedup, deliberately not ported for ACTIVE rules,
  arrives here for the one case where a human's live words confirm
  a mined candidate). A dedup hit on an ACTIVE row stays the no-op
  it is today; a hit on a DECLINED row stays a no-op and NEVER
  promotes - a declined verdict is permanent (the pair-declines
  precedent). Promotion changes STATUS only: confidence still moves
  only through explicit signals (the posterior contract is
  untouched).
- QUALITY GATE, in order: the extraction prompt's grounding bar
  (no candidate without a specific earning exchange), the
  3-candidate cap, the dedup skip, and pending status (human
  review). NO second judge-model pass in v1.
- THE RACE WINDOW (named, accepted): the dedup is
  check-then-insert, so a chat save landing between the worker's
  dedup check and its insert produces a twin (and vice versa).
  Rare - it needs a live capture and a mine of the same preference
  inside one second-scale window. Accepted, same class as the
  embed-null twin window the rules gotcha already documents (a
  twin mints until the backfill lands); the drawer's reject
  absorbs it when the user sees the pair. No lock is added in v1.

### D4 - surfaces and the trust model

- SCHEMA: `alter table rules add column if not exists status text
  not null default 'active' check (status in ('active','pending',
  'declined'))`, added to BOTH the alter and the CREATE TABLE body
  (the nak migration-flow rule: a create-only edit never reaches
  existing databases).
- FIRE PATH (the trust model's load-bearing filter):
  `rules_fire_top_k`'s WHERE gains `and r.status = 'active'`.
  VERIFIED there is no status filter today because there is no
  column - without this, pending rows would prime, violating
  Jeff's trust model. Declined rows are excluded by the same
  filter while STAYING embedded, which is what keeps them visible
  to the dedup (D3's suppression mechanism). Both fire callers
  inherit the filter with zero code change (the standard fire and
  the second-thoughts refinement use the same RPC).
  `rules_stamp_fires` is untouched. The RPC's RETURN TABLE also
  gains `status` (the `centered` column's precedent: carried on
  every row, consumed by the caller that needs it) - without it,
  the search leg's pending rows would arrive statusless and the
  browser coercer's 'active' default would LIE about them.
  `RuleFireRow` in `priming/rules-format.ts:49` picks the field
  up; the fire path itself ignores it (every fire row is active
  by the filter).
- SEARCH: `rules_fire_top_k` gains `p_include_pending boolean
  default false` (default false keeps every existing caller on
  fire semantics); `searchRulesSemantic` passes true so the drawer
  search finds embedded pending rows (the ILIKE probe only covers
  unembedded ones). The param admits PENDING only - declined rows
  are hidden from search and from the default browse in v1; the
  changelog history (the drawer's default surface) keeps the
  decline entry, so nothing disappears without a trace. HIDING IS
  A MECHANISM, not a wish: the browse paths (`listRulesPage`,
  `searchRules`) AND the unembedded ILIKE probe
  (`searchUnembeddedRulesByText`) all gain
  `.neq('status', 'declined')`. The probe needs it for the
  edited-declined corner: a situation edit nulls the embedding,
  dropping the declined row into the ILIKE leg's complement, where
  an unfiltered probe would surface it despite the hide. The
  "sidebar shows what will fire" doc note (`src/lib/rules.ts:74-77`)
  is updated: what will fire, PLUS pending candidates - the honest
  list for a browser that owns approvals.
- PROJECTIONS (round-1 finding): `RULE_PROJECTION`
  (`src/lib/supabase/rules.ts:39`) gains `status` alongside
  `RULE_FULL_SELECT` (the edge tool's projection,
  `venice/tools/rules.ts:62-65`), and a defensive
  `coerceRuleStatus` defaults a missing or UNKNOWN status to
  `'active'` (the twin of `coerceRuleLastAuthor`,
  `src/lib/supabase/types/rules.ts`) - a pre-migration read
  (projection committed before the column, or any payload without
  the field) decodes as active, which is exactly what every
  pre-status row is, and a future status value cannot crash a
  stale client. No reader can crash on the mixed-version window.
- DRAWER: the `Rule` type and coercers gain `status`; sidebar rows
  show a "candidate" badge on pending; the detail panel shows
  Approve / Reject on pending rows. Approve = RLS update
  `status -> 'active'` + browser changelog row (kind='update',
  message 'Approved pending candidate'). Reject = RLS update
  `status -> 'declined'` (NOT delete - the row stays embedded and
  keeps suppressing twins) + changelog row (kind='update',
  message 'Declined pending candidate'). No new changelog kind, no
  new RPC - the D11 browser write paths cover both. Approve and
  reject change STATUS only: they touch no content field and never
  stamp `last_author` (the signal-ops contract, N-8). Editing a
  pending candidate - from the panel or a chat save-update - keeps
  it pending; only approval, rejection, or promotion (D3) changes
  status. The enable toggle and confidence chip
  behave as today (candidates are enabled=true by default but
  cannot fire until approved).
- CENTERING INTERACTION (round-1 nit, decided): pending rows COUNT
  toward `_rules_center_min()` (3) and contribute to
  `_rules_centering_mean` - they are embedded rows, and the mean's
  existing query already averages over enabled AND disabled rows
  (`docs/dev/rules.md` "Centering"). Approval flips nothing
  structural: the row was already counted; only its fire
  eligibility changes. The floor note: a corpus of 2 active + 1
  pending rules crosses the centering floor and turns the
  conditional score floor ON - intended, since the third embedded
  row makes the mean meaningful regardless of review state.
- DISCOVERY (round-1 nit, stated): candidate discovery is
  drawer-visit-driven in v1 - the user finds candidates in the
  Rules drawer (badge + the changelog's create entries). No pill,
  no badge nudge elsewhere, no notification; a proactive
  candidate-waiting surface is a named follow-up, not v1 scope.
- CHAT MODEL VISIBILITY: `RULE_FULL_SELECT` gains `status`; the
  tool schema description names pending and declined candidates,
  states the model cannot approve or decline one (that is the
  user's drawer action), and names the ONE status change a chat
  save can make: the promote-on-dedup-hit (D3), which the model
  announces ("activated a pending candidate"). `RULES_BLOCK` gains
  a clause so the model understands dedup hits on pending rows
  ("found a pending candidate and activated it" rather than
  claiming it filed a rule).

### D5 - tests, QA, docs (the completion-sweep surfaces)

- TESTS FIRST (per house rules, before any code change):
  `tests/system-prompt.test.ts` (new D1 beats + the pending/declined
  clause); Deno `rules_tool.test.ts` (status exposure; chat save
  unaffected by the column; dedup PROMOTES a pending hit, no-ops a
  declined hit, no-ops an active hit; the promoted flag + promotion
  changelog row); a new Deno
  `rules_capture.test.ts` (eligibility, candidate cap, cursor
  advance, dedup skip, the failure-or-skip pair - retry below the
  cap, cursor-advance + skip marker at it, partial-pass idempotence
  via dedup, pending insert shape); the RULE_PROJECTION coercer
  default (missing status reads 'active'); the schema pin tests
  (new column + new RPC bodies against
  schema.sql, the `schema-dml-columns` pattern); the priming
  orchestration test gains a pending-excluded and
  declined-excluded assertion; the
  rules-limits parity pair if any constant is shared (candidate
  cap, idle hours, failure cap).
- QA USE CASE: `docs/qa/use-cases/rules.md` gains a
  pending-candidate section (seed a settled thread, drive the
  sweep tick, verify the pending row exists AND does not fire,
  approve in the drawer, verify it fires; reject path). Results
  rows appended per run - a baseline row before the change, an
  after row following it.
- DOCS: `docs/dev/rules.md` (worker section, the status model,
  gotchas: dedup-vs-pending interactions, the race window, the
  mean-count note) - and it EXPLICITLY AMENDS the two contract
  sentences the promote path changes: the D5 dedup sentence (a
  hit is a no-op for active AND declined rows, but a chat-save
  hit on a PENDING row promotes it) and the op-to-changelog
  mapping (save-create -> 'create' gains the promotion 'update'
  row). Both sentences are quoted in the contracts section today
  and would silently lie after M2. `docs/dev/tools.md` (toolbox
  description note); `docs/user/rules.md` (candidates, what
  "pending" means, the approve/reject flow, AND the mining worker
  itself: what runs, that it is default-on, and the opt-out -
  `rulesCaptureEnabled` in settings - until a toggle row ships);
  `docs/dev/architecture.md` cron ladder
  line (schema stays authoritative); `docs/dev/prompt-augmentation.md`
  untouched (no wire-order change).

### D6 - v1 boundary (what the worker deliberately does NOT do)

- The WORKER never auto-confirms, auto-activates, or auto-deletes
  anything. (The chat tool's promote-on-dedup-hit is not the
  worker acting - it is the user's live statement landing while a
  mined candidate waits.)
- Never edits or reconciles existing rules - a near-dup candidate
  is skipped, not merged.
- Never mines hidden threads, threads with < 2 user messages, or
  threads idle less than 24h.
- No backfill burst: oldest-first drain across hourly ticks at the
  claim cap, like every sibling sweep.
- No proactive candidate-discovery nudge (pill, badge, or
  notification) - discovery is drawer-visit-driven in v1.
- Declined rows ACCUMULATE: a verdict is permanent, so declined
  rows persist indefinitely. The volume is cap-bounded (max 3
  candidates per settled thread pass, hourly), they count toward
  the centering mean (D4), and they are hidden from browse and
  search. A prune/review surface for declined rows is a named
  follow-up if volume ever shows; v1 does nothing.
- No new chat tool op, no Settings UI (the settings key is
  honored-if-set; a toggle row is a follow-up if Jeff wants one).
- No second-model quality judge; the prompt's grounding bar plus
  human review is the gate.

## REVIEWER FLAGS (known sharps edges to check first)

Round-1 flag on the centering mean is RESOLVED into D4's
"centering interaction" bullet (pending rows count toward the floor
and the mean; the coordinator adopted it). The remaining edges:

1. `p_include_pending` changes an RPC signature the browser search,
   the fire, and refinement share. Default-false keeps every
   existing caller correct; only `searchRulesSemantic` opts in.
   Milestone 1 requires the drop-before-create lines. Check no
   other SQL-level caller exists.
2. Promote-on-dedup-hit (D3) gives the chat tool its FIRST
   status-writing path: save-create can now flip a pending row to
   active. saveOp's hit return shape gains a promoted flag, and
   RULES_BLOCK must make the model ANNOUNCE the promotion ("found
   a pending candidate and activated it") rather than claim a
   fresh capture. Live-QA this copy.
3. A chat-filed save hitting a DECLINED row no-ops silently - and
   must never promote or re-capture (a declined verdict is
   permanent). The tool description should tell the model a
   declined preference is settled; worth a live-QA look.
4. `last_author='assistant'` on mined rows means the drawer shows
   the assistant authored candidates. Deliberate (the worker IS the
   assistant side), but the changelog message is what tells the
   user it was mined - check the drawer renders that clearly.
5. Mixed-version window: the status column + fire-RPC filter land
   in one schema apply; RULE_PROJECTION's coercer default
   ('active') covers readers whose projection predates the column;
   a pre-deploy frontend writing rules rows gets the column
   default, which is correct. The reverse window (schema live, old
   fire SQL cached) cannot exist - the RPC is server-side.
6. The worker inserts changelog rows service-side (bypasses the
   insert-only RLS like every sweep write). Consistent with the
   digest/wiki-records posture; no policy change needed.
7. Failure-cap blast radius: the skip-at-cap caps a broken thread
   at 3 failed ticks, but a SYSTEMATICALLY broken dependency (the
   ONNX embed down, say) burns the cap on every claimed thread in
   sequence - each thread costs 3 hourly ticks before it is
   abandoned. Acceptable at the claim cap of 2 threads/tick; a
   global circuit breaker is a named follow-up if that ever shows
   in cron.job_run_details.

## MILESTONES

1. Schema: the status column (alter + create body), the threads
   cursor + claim pair + failure columns, the claim/save RPCs, the
   failure-or-skip RPC, the fire-RPC filter + include-pending
   param + `status` in the RETURN TABLE, the cron job. The fire
   RPC's signature change requires
   `drop function if exists public.rules_fire_top_k(vector, int,
   uuid)` before the create - adding a parameter without the drop
   creates an overload, not a replacement (the file's own
   convention, `schema.sql:18692-18693` where
   `rules_nearest_by_statement` drops both its old signatures for
   the same reason). Tests for the RPC surfaces.
2. Worker: `agents/rules_capture.ts` + the `/rules-capture-sweep`
   route + shared constants (parity pair). Deno tests. The EDGE-SIDE
   promote path also lands here (it is tool code, not UI):
   saveOp's dedup-hit branch flips a pending hit to active, sets
   the promoted flag on the return, and writes the promotion
   changelog row; declined hits stay no-ops.
3. Prompt: RULES_BLOCK rewrite, toolbox description, tool schema
   description. system-prompt test beats.
4. Surfaces: type + coercers (including `coerceRuleStatus`), drawer
   badge + approve/reject, search include-pending, the
   declined-hiding `.neq` filters on the browse paths + ILIKE
   probe. UI tests.
5. Completion sweep: docs (dev + user), QA use-case execution +
   results rows, `mise run check` green.
