# Rules

The per-user rules engine: one-line standing instructions for how
Nak should behave with this user ("when I ask for code, lead with
the diff"), each bound to a situation. The priming stage matches
rules against every turn's message by embedding similarity and
splices the matches into the turn as a system-role block; the chat
model captures and refines rules through a combination tool; a
background worker mines settled conversations into PENDING
candidate rules for the user's drawer approval; the user browses,
edits, and pauses them from a drawer tab with a full history.
Adapted from thatch's locutus engine (the drafting-voice rules
model) with the deltas ledgered in `docs/dev/plans/rules-plan.md`;
the capture worker is `docs/dev/plans/rules-capture-plan.md`.

## Role in the app

Rules are the conduct layer between memories (facts about the
user), skills (how a task is executed), and custom prompts
(always-on persona): a rule is how Nak TREATS the user. The
semantic core is thatch's: a rule's situation text is the match
surface, confidence is a confirm/disconfirm posterior moved only
by explicit signals, and dedup happens at creation.

From the user's perspective this is the Rules feature documented
in `docs/user/rules.md`. The dev side has six moving parts:

1. **The store** - `rules` + `rules_changelog` tables, RLS-scoped,
   pgvector `embedding` on the situation text populated by the
   shared backfill.
2. **The capture tool** - the `rules` combination tool (the second
   combo tool; the skills pattern), the chat model's capture and
   maintenance surface.
3. **The capture worker** - the cron-driven mining agent: claims
   threads idle 24h+ and lands normalized standing preferences as
   `status='pending'` candidates. Never auto-activates; the user's
   drawer approval is the trust gate.
4. **The fire** - `fireRules` in the priming stage: await the
   shared user-text embed, top-k by centered cosine, conditional
   score floor, render, stamp, splice. Active rules only.
5. **The browser** - the Rules drawer tab (sidebar search +
   detail/edit panel + the diagnostics page as the DEFAULT landing +
   the changelog as the top-bar history surface + the candidate
   approve/decline flow) and the fired-rules pill + modal.
6. **The toggle** - `rulesEnabled`, default ON, gating the fire
   injection and the pill only.

## Files

- `supabase/schema.sql` (rules section, immediately before the
  Data API grant block) - both tables, indexes, the two triggers
  (touch updated_at; clear the embedding on a situation change),
  four RLS policies, the changelog's `chars_before` / `chars_after`
  size-delta columns + their anchor backfill, realtime publication
  membership + the
  `(id, user_id)` replica-identity index, and the RPC surface:
  `rules_fire_top_k` (the samskara fire shape minus the health
  term, plus a `centered` readiness flag, a `status` filter +
  return column, and the search-side `p_include_pending` opt-in),
  `rules_stamp_fires`,
  `rules_nearest_by_statement` (the dedup lookup, cold-start SKIP),
  `rules_adjust_confidence` (the k=5 posterior, one atomic UPDATE),
  the embed-claim pair `claim_next_pending_rule` /
  `save_rule_embedding_if_claimed` (the service-role definer
  pattern), the capture worker's per-thread trio
  `claim_next_thread_for_rules_capture` /
  `mark_thread_rules_capture_processed_if_claimed` /
  `record_rules_capture_failure_or_skip` (the wiki-records shapes
  with a 24h wall-clock gate), and the judgment worker's five
  surfaces: `rules_claim_next_pending_judgment` (the oldest-first
  claim with the trust-model filters),
  `rules_judgment_candidates` (the substrate retrieval, centered by
  the rules mean), `rules_judgment_pool_state` (the empty-fetch
  discriminator), `rules_apply_judgment` (the claim-guarded fold +
  the activate/delete/pin gate + the in-RPC changelog rows), and
  `rules_reap_never_evidenced` (the 30-day reaper), the
  `rules_health_snapshot` diagnostics RPC (security invoker; see
  the Diagnostics section), and the app_config singleton's
  `rules_last_sweep_tick_at` / `rules_last_sweep_summary` stamp
  columns + the `nak-rules-capture-sweep` cron job (minute 21).
- `supabase/functions/venice/agents/rules_capture.ts` - the
  mining agent: one JSON completion over the complete-turn-trimmed
  transcript (`completeOverThreadSlice`), candidates insert
  `status='pending'` + `last_author='assistant'` through the
  shared dedup, failures route through the skip-at-cap RPC. The
  dedup hit on a pending row PROMOTES it (the D3 re-mint branch:
  unpinned + uncontradicted only).
- `supabase/functions/venice/agents/rules_judgment.ts` - the
  judging worker (the samskara evidence-backfill's twin): claims
  the oldest eligible pending rule, retrieves the historical
  exchanges that would have fired it, judges each in its own
  completion (own prompt + verdict scale: grounded / contradicted /
  not-engaged), folds through `rules_apply_judgment`, then runs
  the never-evidenced reaper. Constants (ATTEMPT_BUDGET 8,
  MIN_GROUNDED 2, MIN_AGE_HOURS 48, CLAIMS_PER_TICK 4,
  CANDIDATE_FLOOR 0.05) are parity-pinned against the schema
  literals by tests/rules-judgment-schema.test.ts; the worker
  flow is pinned by supabase/functions/tests/rules_judgment.test.ts.
- `supabase/functions/venice/priming/rules.ts` - `fireRules`: the
  fire's IO half. Awaits the shared embed promise (never embeds
  itself - the D3 hoist owns the one embed per turn), runs the
  top-k RPC, applies the score floor CONDITIONALLY (only when the
  RPC's `centered` flag is true), renders, stamps the rendered
  set, and returns the block body + the rendered id/statement
  pairs. Swallow-everything contract like every priming pipeline.
- `supabase/functions/venice/priming/rules-format.ts` - the pure
  formatter (self-contained, no relative imports): `oneLine`
  (inlined flatten - the skills-index injection defense),
  `RULES_CHAR_BUDGET` (800), `K_RULES` (4), `RULES_FIRE_SCORE_FLOOR`
  (0.15), `applyRulesScoreFloor`, `formatRulesBlock` (provenance
  comment + framing line + one flattened line per rule;
  weakest-drop overflow; null body when nothing survives).
- `supabase/functions/venice/priming.ts` - the wiring. The think-
  chain stage starts ONE `localEmbed` for the user text (the D3
  hoist) and hands the promise to both fires; the rules arm is
  settings-gated (`readRulesEnabled`, DEFAULT-ON `!== false`
  polarity - deliberately not the intents comparator's `=== true`)
  and raced against the shared pregame window; the block splices
  FIRST at the metadata row's index so the `<think>` chain's splice
  lands after it (the contracted wire order [..., user, RULES,
  thinks..., metadata]); the `rules_fired` event carries the
  rendered pairs to the browser. The refinement path (second
  thoughts) fires rules on the probe's composite-query embed and
  splices next to the doubt think - a PARTIAL skip; the quick-send
  path skips rules entirely (parity with samskara).
- `src/lib/tools/rules.schema.ts` - the browser wire schema: the
  op enum (list / get / search / save / confirm / disconfirm /
  delete), flat per-op params with the canonical maxLengths, the
  detail-panel `formatArgs`.
- `supabase/functions/venice/tools/rules.ts` - the edge
  implementation, self-registering. B-strict throughout. Save-create
  embeds the situation VERBATIM (the dedup check and the backfill
  must share one space) and runs the D5 dedup: a centered-cosine
  hit >= 0.5 is a NO-OP returning the existing rule (a duplicate
  save is not evidence - the explicit confirm op is). Embed failure
  saves without the check (accepted twin risk). Content writes
  stamp `last_author='assistant'`; signals + the enable toggle
  change no content. Every MUTATING op lands exactly one changelog
  row (best-effort); reads log nothing.
- `src/lib/rules.ts` - the canonical char limits (statement 400 /
  situation 400 / rationale 1000 / changelog message 200 /
  search cap 20) + `searchRulesSemantic` (the memories twin:
  embed via the facade proxy, `rules_fire_top_k` vector leg merged
  with the unembedded-ILIKE probe).
- `supabase/functions/_shared/rules-limits.ts` - the Deno-island
  mirror of the constants; `tests/rules-limits-parity.test.ts`
  pins the pair.
- `src/lib/supabase/types/rules.ts` - `Rule`, `RuleChangelogEntry`,
  the kind union, the `RulesHealthSnapshot` diagnostics shape, and
  the defensive coercers (changelog kind,
  `last_author`).
- `src/lib/supabase/rules.ts` - the data-layer slice: ILIKE search,
  offset-page browse, by-id fetch, create / update / enable /
  delete, the adjust-RPC wrapper, the nearest lookup, the changelog
  append + paged listing, the embedding-search /
  unembedded-ILIKE pair, and the `rulesHealthSnapshot` diagnostics
  wrapper.
- `src/lib/supabase.ts` - the facade delegates (one-for-one, same
  names) + the `subscribeToRuleChanges` delegate.
- `src/lib/supabase/realtime.ts` - `subscribeToRuleChanges`, the
  `subscribeToMemoryChanges` twin (postgres_changes on the user's
  rows, coarse no-payload relay).
- `src/lib/rule-events.ts` - the window-level event bus
  (memory-events twin; payload-free by design).
- `src/lib/rules-store.svelte.ts` - the shared rune store: browse
  regime (offset pages grown by infinite scroll) + search regime
  (capped semantic search, `hasMore` forced false), supersede
  token, AbortController, and the row-patch helpers the panel's
  realtime handling uses.
- `src/lib/rules-fired.svelte.ts` - the fired-rules rune: THIS
  turn's rendered rules, keyed to its thread. Single owner; the
  pill + modal are pure readers; cleared at exchange start (a
  zero-fire turn publishes no event, so waiting for one would
  leave the prior turn's set stale) and on thread switch.
- `src/lib/ui/rules.ts` - pure panel primitives: the surface state
  machine (diagnostics DEFAULT / history / create / detail / edit;
  delete reachable from detail AND edit), form validation, the D5
  near-duplicate advisory (`RULES_NEAR_DUP_COSINE` 0.5, advisory
  only - saving past it IS the save), the enable-toggle copy,
  confidence chip + tooltip, last-fired line.
- `src/lib/ui/rules-health.ts` + `src/components/RulesHealthPanel.svelte`
  - the diagnostics page (the tab's DEFAULT landing, the samskara
    Health panel's twin): the pending-drain buckets, the judging
    ledger, worker health, and fires, all severity-classified. The
    component is glue; every row assembly, threshold, and label
    lives in the pure module, as does the background refresh loop
    (`startRulesHealthAutoRefresh`: 30s interval + a
    visibilitychange refetch; the component wires the browser
    handles). The class vocabulary deliberately matches
    SamskaraHealthPanel's so styles.css' terminal-style overrides
    apply unmodified.
- `src/lib/ui/rules-list.ts` - sidebar primitives (the 200ms
  debounce declared locally by convention, row snippet, empty
  messages).
- `src/lib/ui/rules-changelog-panel.ts` + `src/components/RulesChangelogPanel.svelte`
  - the history panel: newest-first cursor paging, the five kind
    labels, the statement size-delta chip (`rulesSizeDelta`, the
    memory twin's floor and significance threshold), clickable
    entries. Reached from the top bar; the diagnostics page is the
    default no-selection surface.
- `src/components/RulesList.svelte` - the sidebar: search input
  (the load-bearing `sidebar-search-input` class), statement +
  confidence rows, infinite scroll.
- `src/screens/Rules.svelte` - the panel: the state machine over
  `route.rule`, the D11 direct-RLS write paths (browser-inserted
  changelog rows, `last_author='user'` on content writes), the
  realtime precedence (DELETE of the open rule wins -> history +
  removed-elsewhere notice; local edit beats a realtime UPDATE;
  search filters the sidebar only).
- `src/screens/RulesFired.svelte` - the fired-rules modal (this
  turn's rendered pairs + an empty state).
- `src/lib/routing.svelte.ts` - the `rules` drawer value, the
  `rules` modal value, and the `rule` param (deep-link contract:
  `?drawer=rules&rule=<id>`, never a bare `?rule=`).
- `src/lib/chat/system-prompt.ts` - `RULES_BLOCK` (the injected-
  block framing, the rules-vs-samskara delineation, the yield
  rule, the capture teaching with the
  routing tie-breaker and the closed write surfaces, the
  announce-writes rule) + the SKILLS_BLOCK routing split (the two
  blocks ship together: without the skills-side edit the model
  receives contradictory routing from the same prompt).
- `src/lib/ui/diagnostic-pills.ts` + `src/components/DiagnosticPills.svelte`
  - the rules pill (present on an active thread; present-but-
    disabled until this turn's `rules_fired` event - or the turn's
    end without one, the zero-fire clear; the
    `rulesEnabled: false` state reads "turned off in Settings").
- `src/screens/Chat.svelte` - thin wiring: the drawer tab (union +
  nav + lazy loads + top-bar branch: Diagnostics (the pulse glyph,
  the samskara Overview twin) / Changelog / New rule, all routed
  into the panel through `$bindable` triggers), the realtime relay
  effect, the `onRulesFired` handler (thread-guarded,
  replace-not-accumulate), the exchange-start clear, the
  thread-switch reset.
- Settings plumbing: `settings` type + validated-patch allowlist,
  app-state default (`true`) + reset + apply-on-unlock, the
  Settings row, the pill-context field.
- Tests: `tests/rules-slice.test.ts` (the slice against a stubbed
  client), `tests/rules.test.ts` + `tests/rules-list.test.ts` +
  `tests/rules-store.test.ts` (the UI primitives + store),
  `tests/rules-health.test.ts` (the diagnostics primitives +
  wrapper + schema parity pins),
  `tests/rules-limits-parity.test.ts` (the island lockstep),
  `tests/system-prompt.test.ts` (the RULES_BLOCK beats + the
  skills routing split), `tests/routing.test.ts`,
  `tests/diagnostic-pills.test.ts`, `tests/tools.test.ts` (the
  toolbox list), and the Deno suites `rules-format.test.ts`,
  `rules_tool.test.ts`, `samskara-fire.test.ts` (the fire pair the
  hoist touched), `priming-orchestration.test.ts` (the splice
  arrangement + the toggle gate), `embed-input.test.ts`
  (registry membership), `skills_barrel.test.ts` (the tool
  registration net).

## Entry points

- **`runServerPriming` think-chain stage** - the standard fire:
  hoist the embed, race the rules arm against the shared window,
  splice first, publish `rules_fired`. Gated on `rulesEnabled`.
- **`runRefinementPriming`** - the partial skip: rules fire on the
  probe's composite embed, spliced next to the doubt think.
- **Quick send** - the full skip: no block, no event, no pill.
- **`rules` tool call** - the chat model's op dispatch (see
  Contracts).
- **The Rules drawer tab** - tab pick navigates `?drawer=rules`,
  lazy-loads the panel + sidebar, kicks the first listing load;
  the default surface is the diagnostics page.
- **Panel writes** - direct RLS writes (D11): the browser stamps
  `last_author='user'` on content writes and inserts its own
  changelog rows under the insert-only policy.
- **Realtime relay** - the Chat.svelte effect subscribes
  `subscribeToRuleChanges`, feeding the rule event bus every
  surface listens on.
- **Embeddings backfill** - the `rules` EMBED_SOURCES entry; the
  claim/save pair is the only schema the drain needs.
- **The rules sweep tick** - pg_cron minute 21 POSTs
  `/rules-capture-sweep`; the route runs the capture tick then the
  judgment tick (one cron entry, two work units - the reap cron's
  packed-statement precedent). Both halves detach under
  `EdgeRuntime.waitUntil` via the sweepHandler shape. After both
  ticks the route stamps the app_config singleton
  (`rules_last_sweep_tick_at` + `rules_last_sweep_summary`) - the
  diagnostics page's "did the :21 cron run" row. Best-effort: the
  stamp never fails the sweep it reports on.

## Data model

- **`rules` table**: `id`, `user_id`, `statement` (400), `situation`
  (400, the embedded match surface), `rationale` (1000, nullable),
  `enabled` (bool, default true), `status` (`active`/`pending`/
  `declined`, default `active` - the review state; see Contracts),
  `confidence` (real, default 0.5),
  `confirm_count` / `disconfirm_count` (REAL - the posterior's
  pseudo-counts are fractional), `fire_count` (int),
  `last_fired_at`, `embedding vector(2048)`, `embedding_model`,
  the embed claim pair, `judged_attempts` / `grounded_count` /
  `contradicted_count` (int, default 0 - the JUDGING worker's
  evidence counters, deliberately separate from the human-signal
  counts: confidence moves only through confirm/disconfirm, and
  judge evidence must not silently rewrite what the UI presents as
  human signals), `judgment_claim_holder` / `judgment_claim_expires`
  (the judging worker's claim pair), `last_author` (check
  user/assistant, default
  user), timestamps. Indexes: `(user_id, created_at desc)` for
  browse/paging, partial `(user_id) where embedding is null` for
  the backfill claim, unique `(id, user_id)` as the REPLICA
  IDENTITY (the DELETE-realtime requirement).
- **Triggers**: `touch_rule_updated_at` (the single source of
  truth for `updated_at` - two untrusted writers);
  `clear_rules_embedding_on_change` (a SITUATION change nulls the
  embedding + claim pair; statement/rationale edits keep the
  vector - the embed input is the situation verbatim).
- **RLS**: all four policies `auth.uid() = user_id`. The changelog
  table is select + insert ONLY (no update/delete policy).
- **Realtime**: `rules` is in the `supabase_realtime` publication
  (guarded do-block); the replica-identity alter backs DELETE
  delivery.
- **The posterior**: `confidence = (confirm + k*p0) /
  (confirm + disconfirm + k)`, k=5, p0=0.5, computed atomically in
  `rules_adjust_confidence` from PRE-update counts. No soft term
  in v1 (a parameter no input can reach is dead config; re-adding
  is additive). No decay, no staleness, no judge - confidence
  moves only through explicit signals.
- **Centering**: `_rules_centering_mean` computes the mean INLINE
  (avg over ALL embedded rules - enabled and disabled - so
  toggling never shifts the match statistics) with
  `_rules_center_min()` = 3: below the floor the mean is the zero
  vector (raw cosine) and the dedup lookup returns no rows (SKIP).
  Status is deliberately NOT a filter here: pending candidates are
  embedded rows and count toward the floor and the mean (a corpus
  of 2 active + 1 pending rules crosses the floor - intended,
  since the third embedded row makes the mean meaningful regardless
  of review state). Approval flips nothing structural. No
  materialized table, unlike `samskara_centering` - rules has
  no background maintenance in v1, and the corpus is small by
  design.

## Contracts

- **The wire order**: the rules block is a SYSTEM-role message
  spliced after the history and BEFORE the `<think>` chain (see
  `./prompt-augmentation.md` row 4). Register is directive, not
  inner-life: rules are user-issued instructions. The
  `RULES_MARKER` provenance comment opens the block; RULES_BLOCK
  in the system prompt vouches for it and states the yield rule
  (a rule conflicting with the user's explicit current request
  loses).
- **The conditional floor**: `RULES_FIRE_SCORE_FLOOR` applies ONLY
  when the corpus is at/above the center floor (`centered` true
  from the RPC). Below it, raw cosine saturates the ramp and
  firing every embedded enabled rule up to k is the honest
  answer. The small corpus is PERMANENT (the design assumption),
  not a cold-start phase.
- **The status model and the trust split**: `active` fires;
  `pending` never fires; `declined` never fires and never returns.
  The fire RPC filters `status = 'active'` (the
  `p_include_pending` opt-in admits pending for the SEARCH leg
  only); the browse paths and the ILIKE probe filter declined
  rows out everywhere outside the changelog. Chat capture and
  panel writes default to `active` - pending rows come from the
  capture worker, and TWO autonomous paths may dispose them (the
  trust split, plan rules-autonomous-promotion-plan.md D1): the
  MACHINE's verdicts (the judging worker's activate/delete/pin;
  the re-mint promote) are evidence-weighted and RETRACTABLE, the
  HUMAN's (drawer approve/decline) are authoritative and
  PERMANENT. Concretely: the judging worker claims only rows that
  are pending + assistant-authored + unpinned + embedded + 48h
  old; every fold is claim-guarded AND re-guarded on
  `status='pending' AND last_author='assistant'`, so a drawer
  verdict or panel edit landing mid-judgment voids the machine's
  fold (a panel-edited row sits in permanent human-review exile -
  only the drawer disposes it); autonomous deaths are HARD
  DELETE (a machine's reject must not poison the dedup corpus the
  way a permanent decline does), while the human's decline is
  the permanent veto - and since the veto works on ACTIVE rows
  too, whichever lands second still expresses the human's will.
- **The D5 dedup**: nearest by centered cosine on the situation
  embedding; the bar is RULES_NEAR_DUP_COSINE (0.5), shared by
  every writer. The hit's meaning depends on the matched row's
  STATUS: an `active` row is a NO-OP (return the existing rule,
  move nothing, log nothing - a duplicate save is not evidence);
  a `pending` row PROMOTES (the user's live statement is stronger
  evidence than mining - status flips to `active`, one `update`
  changelog row lands, confidence does not move; the samskara
  dedup-reinforce semantics, scoped to this one case); a
  `declined` row is a permanent NO-OP (a reject verdict is
  settled - never promotes, never re-captures). Embed failure on
  the CHAT path: save without the check, warn, null embedding
  ships (the backfill re-embeds). Embed failure on the WORKER
  path: a thread failure (the failure RPC) - the worker never
  inserts an unchecked candidate, and the cap abandons a
  persistently-unembeddable one.
- **The capture worker's contract**: hourly at minute 21, claim
  threads with NO message in 24h (wall-clock), >= 2 user rounds,
  and an unmined terminal-message cursor;
  `rulesCaptureEnabled` (settings, honored-if-set, default on)
  gates the claim. One JSON completion over the complete-turn-
  trimmed transcript; at most 3 candidates per pass; normalized
  written rules (correct spelling/capitalization, never the
  user's typos), each grounded in a specific exchange. Candidates
  insert `status='pending'`, `last_author='assistant'`, one
  `create` changelog row naming the conversation. The worker
  NEVER activates, edits, or deletes anything.
- **The op-to-changelog mapping**: save-create -> `create`
  (plus a promotion `update` row when the create dedup-hit a
  pending candidate); save-update -> `update`; confirm/disconfirm
  -> their kinds; delete -> `delete` (rule_id null, statement
  snapshotted); the enable toggle -> `update` ("enabled"/
  "disabled"); the candidate approve/decline -> `update`
  ("Approved/Declined pending candidate"); the dedup-hit no-op
  (active/declined) and the read ops log NOTHING. Content writes
  stamp `last_author` (assistant on the tool path, user on the
  panel); signals, the toggle, and every status-only write never
  do.
- **The changelog size stamps** (the memory/wiki twin's contract):
  content-affecting rows also carry `chars_before` / `chars_after`
  measuring the STATEMENT (the rule content replayed into the
  priming fire block - situation and rationale are matching/audit
  metadata, not prompt payload). Create stamps 0/N, edit reads the
  prior length before the update, delete stamps N/0, and a
  PROMOTION (the chat dedup promote or the drawer's approve) stamps
  the candidate's length on both sides - known size, zero delta.
  Signals, the enable toggle, and a decline leave the columns null
  ("unknown", which the panel renders as no chip, never as an empty
  statement). The chip itself is `rulesSizeDelta` in
  `src/lib/ui/rules-changelog-panel.ts`: same 120-char noise floor
  and 4x significance threshold as the memory panel.
- **The toggle**: `rulesEnabled` gates the FIRE INJECTION and the
  PILL only - the tool and the panel work when off (the intents
  toggle's shape, opposite polarity). Server-side read with
  `!== false` (default-on); a failed read fires.
- **The browser write paths** (D11): panel writes are direct RLS
  writes; the browser inserts its own changelog rows (insert-only
  policy) and stamps `last_author='user'`; the create form's
  near-duplicate check embeds via the facade proxy (the FIRST
  browser write-path embed - marked at the call site) and shows
  the advisory; saving past the advisory IS the save.

## Diagnostics (the tab's default page)

The Rules drawer tab's DEFAULT landing is the diagnostics page -
the samskara tab's Overview twin (SamskaraHealthPanel cloned onto
rules; the clone's shape and deltas are recorded in
`docs/dev/plans/rules-diagnostics-plan.md`). The changelog is the
secondary surface, reached from the top bar's Changelog action;
the Diagnostics action (the pulse glyph) returns to the default
and clears an open rule. Both route through `$bindable` trigger
flags because the sub-view state lives in Rules.svelte.

One security-invester RPC backs the whole page:
`rules_health_snapshot()` recomputes everything per read (no
stored history, the `samskara_health_snapshot` pattern) under the
caller's own RLS scope:

- **Population** - active / pending / declined counts.
- **Pending drain** - six mutually exclusive buckets that sum to
  the pending total, in the claim RPC's evaluation order:
  claimable (the claim RPC's FULL predicate - the queue depth the
  worker sees), in flight (claim held), under the 48h first-crack
  age, embedding lag, pinned (the 8-attempt budget spent), and
  human-review hold (`last_author='user'` - the machine never
  disposes a row the human last wrote). Only the claimable row is
  thresholded ([50, 200]: the worker drains 4/tick = 96/day; half
  a day vs two days of drain).
- **Judging ledger** - judged-attempts / grounded / contradicted
  sums over the live corpus (deleted rows take their counts with
  them), plus the all-time autonomous transitions counted off the
  changelog's message prefixes (`Auto-promoted:` /
  `Auto-deleted:` / `Never evidenced:`).
- **Worker health** - the sweep's last-tick stamp (see below),
  stuck claims for both workers (a TTL-expired holder = a tick
  died mid-batch; self-heals within the hour), and the reaper's
  next take (pinned past the 30-day grace).
- **Fires** - totals, rules fired in the last 7 days, last-fired
  age, and the active corpus's mean confidence against the 0.5
  prior. Rules keep no per-fire event rows - `fire_count` /
  `last_fired_at` IS the fire record - so the 7-day window counts
  rules, not events.

The "last sweep tick" row is the one stat with added plumbing:
the venice function's `/rules-capture-sweep` route stamps the
app_config singleton (`rules_last_sweep_tick_at` +
`rules_last_sweep_summary` jsonb = the capture + judgment tick
summaries) after every run. A never-recorded stamp renders
informational ("never recorded"); a 2h-old tick warns (missed
hourly run), a 24h-old one alarms (dead cron).

The page refreshes itself. One fetch on mount paints it, then a
background loop refetches every 30 seconds while the panel is
mounted, plus once more on every visibilitychange-back-to-visible
(a tab returning from the background should not wait out the
remaining interval to learn the pipeline drained). The loop lives
in `startRulesHealthAutoRefresh` (`src/lib/ui/rules-health.ts`,
injectable handles, unit-pinned cadence) and its 30s constant
mirrors the desk-liveness pill's `DESK_REFRESH_MS` - the same
number, deliberately not imported, since the two surfaces share a
value and not a contract. Background ticks refetch silently: no
loading state, and a failed read keeps the prior cards on screen
(the next tick retries); only a page with nothing to show reports
the error.

## Delineation: rules and samskara

Two learned-preferences systems can inject overlapping guidance
into one reply - deliberately. The split is RATIFICATION, and
the overlap is accepted (same-direction redundancy, never
contradiction):

- **Rules** own explicit standing instructions. Every rule
  entered the corpus because the user said it (chat capture) or
  ratified it (drawer approval, or a live statement that
  promoted a mined candidate). Register: directive - a
  system-role block (wire row 4 in
  [`./prompt-augmentation.md`](./prompt-augmentation.md)).
- **Samskara** ([`./samskara.md`](./samskara.md)) owns patterns
  inferred from behavior: substrate -> mints, with no user
  ratification anywhere in the pipeline. Register: inner life -
  `<think>` blocks (wire rows 6-7).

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
the rules tool description and RULES_BLOCK teach "rules are
user-ratified; a merely-inferred pattern is not rule
material", and each injected block self-identifies its source
(the rules framing line says the rules were stated or ratified
by the user; the samskara fire marker says its expectations are
learned hunches, not rules the user stated).

## Interactions with other features

- **Samskara** - the delineation above (the two systems'
  ownership split and the accepted overlap); do not build
  cross-system dedup or precedence on either side. Mechanically,
  the D3 shared-embed hoist: one `localEmbed` per
  turn serves both fires; `queryFiredSamskaras` gained the
  optional precomputed embed; the fire-pair unit test pins the
  embed-reuse semantics. The rules fire adds one cheap RPC to the
  pregame race; the samskara bundle's timing and bookkeeping are
  unchanged. REVERSE READ (the judging worker): the rules judge
  is the first non-samskara reader of `samskara_substrate` - it
  matches rule situation embeddings against
  `query_embedding` rows (centered by the RULES mean, not the
  substrate mean) to retrieve "the exchanges that would have
  fired" each pending candidate. Read-only and fail-safe: no
  substrate -> no candidates -> rows stay pending (never
  activated), and the 30-day reaper collects the hopeless ones.
- **Prompt augmentation** - the rules block is wire row 4 (see
  that doc's contributors table, ordering note, skips section,
  and observability list).
- **Skills** - the routing split lives in BOTH prompt blocks
  (they ship together): task guidance stays skill material,
  conduct preferences route to rules. The combo-tool pattern is
  the skills precedent.
- **Memory** - the changelog/realtime/semantic-search twins;
  the routing split (a fact about the user is a memory, not a
  rule).
- **Second thoughts** - the refinement path fires rules on the
  probe's composite embed and splices next to the doubt think;
  the probe's own read-only contract is unchanged.
- **Settings** - the `rulesEnabled` toggle (default on).
- **Diagnostic pills** - the rules pill (per-turn payload,
  thread-keyed presence) opens the per-turn fired-rules modal; the
  full diagnostics PAGE is the Rules drawer tab's default surface
  (see Diagnostics above).
- **app_config** - the sweep's last-tick stamp columns (the
  diagnostics page reads them; the venice function writes them).
  Shared-table read, per-row writer-of-record: the singleton row
  is global, the stamp is operational metrics, not user data.
- **Embeddings** - the `rules` EMBED_SOURCES source; the
  claim/save pair.
- **Chat** - the drawer tab, the realtime relay, the
  `onRulesFired` handler.

## Gotchas

- **The block rides outside the prompt-prefix cache** - per-turn
  volatile content cannot ride row 1 (the metadata gotcha's
  rationale). Keep it byte-tight: the 800-char budget is the
  cache-cost defense.
- **`oneLine` every rendering** - rule statements are model- or
  user-authored text rendered into a system-role message; a
  newline forges structure. The formatter inlines the flatten
  (self-contained module) and a parity test pins it against
  system-prompt's `oneLine`.
- **Small corpora are permanent**: the centering posture is the
  steady-state design, not a cold-start workaround to remove
  once the corpus grows.
- **A situation edit blanks the rule until the backfill drains** -
  the fire skips the row (embedding null) for up to one drain
  cycle; accepted (memories behave the same). Companion window:
  the null embedding is invisible to the dedup lookup, so a twin
  can be minted until the backfill lands - same accepted-cost
  class as the embed-failure policy.
- **The replica-identity index is load-bearing** - dropping
  `rules_replident_idx` (or the alter) silently breaks DELETE
  realtime delivery to open Rules panels (the memories gotcha).
- **The snapshot's bucket literals are parity-pinned** - the 48h
  age gate, the 8-attempt budget, the 30-day grace, and the
  changelog message prefixes in `rules_health_snapshot` MUST stay
  in lockstep with the claim RPC, the fold, and the reaper
  (tests/rules-health.test.ts pins them, the
  rules-judgment-schema precedent). A drifted copy reports a
  queue the worker does not actually drain.
- **New tables go ABOVE the Data API grant block** - enforced by
  tests/schema-grants.test.ts; the rules section sits
  immediately before it on purpose.
- **The two blocks ship together**: a RULES_BLOCK without the
  SKILLS_BLOCK routing split (or vice versa) gives the model
  contradictory capture routing in the same prompt - pinned by
  system-prompt tests.
- **The dedup is check-then-insert, and the race is accepted**: a
  live chat save landing between the worker's dedup check and its
  insert produces a twin (and vice versa). Rare by construction -
  it needs a capture and a mine of the same preference inside one
  second-scale window - and the drawer's decline absorbs it. Same
  accepted-cost class as the next gotcha; no lock in v1.
- **The centering mean skews with a pending pile-up** (D5):
  `_rules_centering_mean` averages ALL embedded rows regardless of
  status - deliberate (the donor does the same; pending and active
  situations share one register). A big unjudged pending pile
  shifts the match statistics for as long as it lasts; the judged
  backlog drain dissolves it, and judge capacity (96/day)
  bounds the duration. Do not "fix" by filtering status here -
  that would shift pending-vs-pending centered cosines off the
  scale the 0.5 dedup bar was solved on.
- **A chat-edited pending candidate still gets judged**: the
  model's save-update stamps `last_author='assistant'`, so the
  judging worker cannot distinguish it from an untouched
  candidate (panel edits stamp 'user' and ARE exempt via the
  claim filter). Named limitation; the drawer's verdict still
  wins mid-flight (the fold's status guard) and decline-on-active
  covers the aftermath. If chat edits must also exempt, that
  needs a `human_touched` marker column.
- **No verdict ledger - the crash cost is re-judging**: the fold
  is one atomic claim-guarded RPC, so a crash before it loses
  that pass's verdicts and the retry re-judges (a few wasted
  completions, no double-count - the fold lands once or never).
  The partial-failure seam: a full-pool fetch with some judge
  completions failed folds without the gate, and the next tick's
  retrieval (no ledger to exclude already-judged pairs) may
  re-judge succeeded exchanges - accepted, rare, and bounded by
  the veto.
- **The reaper never collects a human-written row**: its filters
  include `last_author='assistant'` - a panel edit's
  human-review exile is permanent until the drawer acts. Dropping
  that filter would let the machine delete a row the human just
  re-wrote.
- **The mixed-version window**: the feature is additive-only
  (new tables; the old frontend never reads `rules`), so the
  deploy window needs no backfill of existing rows. The status
  column post-dates the feature: a payload without the field
  coerces to 'active' (coerceRuleStatus), which is what every
  pre-status row is.
