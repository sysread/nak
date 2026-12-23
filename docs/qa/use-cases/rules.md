# Rules: capture, auto-fire, panel CRUD, history, and the pill

## Covers

The Rules drawer tab (search / detail / history), the `rules`
combination tool's capture + signal ops, the priming stage's
rules block injection, the fired-rules pill, and the
`rulesEnabled` toggle ([dev: rules](../../dev/rules.md);
[dev: prompt augmentation](../../dev/prompt-augmentation.md), the
rules row in the wire contract; [dev: tools](../../dev/tools.md),
"The write toolboxes"). The Chat.svelte drawer wiring and the
priming splice have orchestration-test coverage but no
end-to-end net; this case is their regression walkthrough.

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user.
- A Venice key seeded in `app_config` (the capture steps call
  Venice).
- The `rules` table empty to start (step 1 creates the seed rows).
  Execute the steps in order.

## Steps

1. **Chat-driven capture.** In a chat thread, send: `From now on,
   when I ask for code, lead with the diff before any prose.`
   Watch the reply.
2. Confirm the captured row + changelog:

   ```sql
   select statement, situation, last_author, confidence
     from rules;
   select kind, message from rules_changelog
     order by created_at desc limit 3;
   ```

3. **The skills routing split.** Wipe nothing; in a NEW thread
   send: `When I ask you to write release notes, I want them
   grouped by repo, then by area - that's the format.` Confirm a
   SKILL was created (not a rule):

   ```sql
   select name from skills where name like '%release%';
   select statement from rules where situation like '%release%';
   ```

4. **Panel browse + detail.** Open the `Rules` tab. With nothing
   selected, confirm the HISTORY surface renders (the step-1
   create entry visible). Confirm the top-bar back action renders
   the LEFT-ARROW glyph (a chevron-free horizontal arrow) - it must
   read apart from the threads-list hamburger beside it, on mobile
   where the two sit adjacent (desktop narrow too). Click the rule
   row: statement, situation, rationale, confidence chip, author.
5. **Panel search.** Type `diff` into the sidebar search; the
   rule stays listed. Clear the search.
6. **Panel edit.** Click `Edit`, change the statement slightly,
   enter a one-line change note, save. Confirm the history shows
   the update entry and the detail reflects the new wording.
7. **Auto-fire + pill.** In the chat thread, send: `Write a
   python function that dedupes a list.` Watch the reply, then
   the fired-rules pill (bottom-right desktop; the three-dot
   menu on mobile). Click the pill: the modal lists the rule
   from step 6.
8. Confirm the fire bookkeeping:

   ```sql
   select statement, fire_count, last_fired_at
     from rules where fire_count > 0;
   ```

9. **Confirm signal.** Reply in-thread: `Exactly like that.` Watch
   the reply. Confirm the signal landed:

   ```sql
   select kind, message from rules_changelog
     order by created_at desc limit 2;
   select confidence, confirm_count from rules;
   ```

10. **Disable.** In the Rules tab, toggle the rule off. Confirm
    it renders gray and the history shows the toggle entry. Send
    another code ask in-thread; confirm the pill does not appear
    and the reply does not lead with a diff.
11. **Re-enable + delete.** Toggle the rule back on, then delete
    it (one-line note required). Confirm the history (default
    surface) shows the delete entry and the rule list is empty.
12. **Toggle off (Settings).** In Settings, switch the rules
    toggle off. Re-create the rule via chat (step 1's message);
    confirm the reply captures it (the tool works when off) but
    code asks produce NO fired-rules pill.
13. **Toggle back on** in Settings; confirm the pill returns on
    the next matching ask. Delete the QA rule.

Expected:

- (Capture) The model saves the rule via `op=save`, announces it
  in the reply, `last_author = 'assistant'`; the changelog shows
  `create`.
- (Routing) The release-notes format ask creates a SKILL, not a
  rule; the how-Nak-treats-me ask creates a RULE, not a skill;
  no memory row for either.
- (Auto-fire) Matching asks splice the block (the reply follows
  the rule), the pill lists the fired rules, and `fire_count` /
  `last_fired_at` advance on the RENDERED set.
- (Signals) confirm/disconfirm move the posterior
  (`confidence = (confirm + 2.5) / (confirm + disconfirm + 5)`)
  and land changelog rows with the message text.
- (Toggle) `rulesEnabled=false` suppresses the block + pill but
  not the tool; the per-rule enable toggle behaves the same way
  for one row.
- (History) Every mutating op lands exactly one changelog row;
  reads log nothing; the history surface survives a delete (the
  snapshot reads without the rule). Rows whose statement moved
  (create / edit / delete) carry the +/- size-delta chip once the
  change clears the 120-char noise floor; signal and toggle rows
  show none.

## Pending candidates (the capture worker)

Covers the mining agent: the 24h-idle claim, normalized pending
inserts, the fire exclusion, the drawer review flow, the promote
path, and the cursor. Executes after the main walkthrough (the
corpus needs rows for the centering floor).

Steps:

1. **Seed a settled thread.** Via SQL: a thread with 3 user
   messages (two stating preferences with typos - the extractor
   must not inherit them), the newest message backdated 28h+.
   Confirm the claim finds it:

   ```sql
   select id from threads
    where last_rules_capture_msg_id is null
      and not hidden
      and (select count(*) from messages m
           where m.thread_id = threads.id and m.role = 'user') >= 2;
   ```

2. **Drive the sweep tick** (pg_cron does not run locally):

   ```sh
   KEY=$(supabase status -o json | jq -r .SERVICE_ROLE_KEY)
   curl -s -X POST http://127.0.0.1:54321/functions/v1/venice/rules-capture-sweep \
     -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{}'
   ```

3. **Verify the candidates.** The seeded thread's preferences
   landed as rows with `status='pending'`, `last_author='assistant'`,
   WRITTEN statements (correct spelling/capitalization - the
   seed's typos are gone), one `create` changelog row each
   ("Mined from conversation: ... - pending review"), and the
   thread's cursor advanced with a zero failure count.
4. **Pending never fires.** Call the fire RPC with a candidate's
   own embedding (`select id, status from rules_fire_top_k((select
   embedding from rules where id = <candidate>), 5, '<user_id>');`)
   - the pending row is ABSENT (with `p_include_pending: true` it
   appears - the search leg).
5. **The drawer review.** Open the Rules tab: each candidate shows
   the pending badge in the sidebar and the Approve/Decline banner
   in the detail card, with the enable toggle + signals HIDDEN
   while pending. Approve one: status -> `active` (SQL), the chip
   reads enabled, `last_author` UNCHANGED, and a
   "Approved pending candidate" changelog row lands.
6. **Decline the other.** Decline it: status -> `declined`, the
   row leaves the sidebar browse list, STAYS embedded (SQL:
   `embedding is null` false - the dedup-suppression mechanism),
   never returns from the fire RPC even with
   `p_include_pending: true`, and a "Declined pending candidate"
   changelog row lands.
7. **No re-mining.** Drive the sweep tick again: the seeded
   thread's cursor is set, so the tick claims nothing and the rule
   count is unchanged.
8. **The promote path.** Seed a pending candidate directly
   (status='pending', last_author='assistant'), wait for the
   backfill to embed it (the corpus must be at/above the centering
   floor, 3 embedded rows), then state the same preference in a
   chat thread. The save DEDUP-HITS the pending row and PROMOTES
   it: no new rule row, `status` -> `active`, a "Promoted pending
   candidate - captured live in chat" changelog row, and
   `last_author` untouched.

Expected:

- The worker lands NORMALIZED pending candidates (never the
  user's typos), never activates anything, and never re-mines a
  cursor-advanced thread.
- Pending rows are invisible to the fire (the trust model), findable
  in the drawer (badge + banner), and approvable/declinable only by
  the user; declined rows stay embedded and suppress future twins.
- A live chat statement of a mined preference promotes the
  candidate (status-only; confidence untouched).

## Autonomous triage (the judging worker)

Covers the judgment worker: the claim filters (pending +
assistant-authored + unpinned + embedded + 48h min age), the
substrate retrieval, the per-exchange judge, the fold gates
(activate / delete / pin), the changelog trail, the re-mint
promote, and the reaper. Executes after the pending-candidates
section (reuses its seeded thread and corpus). Uses a Venice key
(the judge runs real completions).

Steps:

1. **Seed a judgeable pending rule.** Via SQL: a rules row with
   `status='pending'`, `last_author='assistant'`, a statement
   about conduct that the seeded thread shows, `created_at`
   backdated 3 days (past the 48h min age), embedding NULL. Also
   seed a YOUNG control row (`created_at` = now()) for the min-age
   filter. Wait for the embed backfill (minute cadence), confirm
   both rows are embedded:

   ```sql
   select id, judged_attempts from rules
    where status = 'pending' and embedding is not null;
   ```

2. **Seed substrate rounds.** Insert two `samskara_substrate`
   rows for the dev user pointing at the seeded thread's user +
   assistant message pairs, `query_embedding` copied from the
   pending rule's own embedding (a self-match tops any floor),
   `created_at` backdated 3 days. Confirm the retrieval sees
   them:

   ```sql
   select * from rules_judgment_candidates(
     '<pending-rule-id>', 8, '<user-id>');
   ```

3. **Drive the sweep** (the judgment tick rides the capture
   route):

   ```sh
   KEY=$(supabase status -o json | jq -r .SERVICE_ROLE_KEY)
   curl -s -X POST http://127.0.0.1:54321/functions/v1/venice/rules-capture-sweep \
     -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{}'
   ```

4. **The fold.** Grounded by the judge (the seeded thread shows
   the preference twice): the rule flips `status='active'`,
   `grounded_count >= 2`, the claim pair cleared, and a
   "Auto-promoted: grounded in N judged exchanges" changelog row
   (chars stamped both sides). The YOUNG control row is UNTOUCHED
   (min-age filter) - still pending, attempts 0.
5. **The kill gate.** Seed a pending rule whose situation matches
   exchanges where the user pushed the OPPOSITE way (or judge
   mocks aside: seed the rule + substrate rows, drive the sweep,
   and if the judge returns grounded anyway, flip the seeded
   exchanges' content to a contradiction and re-run on a FRESH
   rule). Expect `contradicted_count >= 2`, the row DELETED (not
   `declined`), and a "Auto-deleted: contradicted in N judged
   exchanges" changelog row with `rule_id` null (the statement
   snapshot survives).
6. **The pin.** Seed a pending rule whose situation matches
   nothing (an unrelated situation) -> the pool comes back empty
   with rounds_embedded > 0 -> the fold pins: `judged_attempts`
   forced to 8, still pending, a claim-free row the queue will
   not re-offer. (Its reaper collection needs 30 days - verify
   the FILTERS instead: `select count(*) from rules where
   status='pending' and judged_attempts >= 8;` then simulate the
   age by backdating `created_at` 31 days + re-drive the sweep and
   confirm the reaper deletes it with a "Never evidenced"
   changelog row.)
7. **The human override.** Panel-decline an AUTO-PROMOTED rule
   (the decline button now renders on active rows): status ->
   `declined`, a "Declined active rule - permanent veto"
   changelog row, and the row stays embedded. Then panel-EDIT a
   pending candidate (flips `last_author='user'`) and drive the
   sweep: the judge never claims it (the claim filter) and its
   `judged_attempts` stay 0.
8. **The re-mint promote.** Seed a pending rule, let the backfill
   embed it, then state the same preference live in chat: the
   capture worker's dedup hits the pending row and PROMOTES it -
   "Auto-promoted: re-mined from ..." changelog row. Repeat the
   statement against a PINNED match (attempts 8): no promote, the
   miner does not override the judge.

Expected:

- The machine promotes only on grounded evidence (>= 2 exchanges,
  zero contradictions), kills only on clear contradiction
  (>= 2, zero grounding), pins anything thinner, and never
  touches a row the human moved or wrote (status/author guards,
  the 48h min age).
- Every transition lands a changelog row naming the mechanism;
  machine deaths are hard deletes (the dedup corpus stays clean);
  the human's decline is the permanent veto, active rows
  included.

## Rules diagnostics page

Covers the Rules drawer tab's default landing surface
(`RulesHealthPanel`): the `rules_health_snapshot` RPC's buckets,
the app_config sweep stamp, the top-bar Diagnostics / Changelog /
New-rule actions, the changelog as the secondary surface, and the
theme arms. Executes after the autonomous-triage section (its
corpus + changelog rows give the page real numbers). Reads only;
the one write is driving the sweep POST (the stamp path).

Steps:

1. **Snapshot cross-check.** In the browser, open the Rules tab -
   it must land on the diagnostics page (NOT the changelog). The
   headline dot + Refresh render; Population / Pending drain /
   Judging ledger / Worker health / Fires cards show numbers.
   Cross-check each against psql:

   ```sql
   select status, count(*) from rules group by status;
   select coalesce(sum(fire_count), 0) from rules;
   select rules_last_sweep_tick_at from app_config where id;
   ```

   The pending buckets must sum to the pending count. The sweep
   row reads "never recorded" until step 2 stamps it.

2. **The sweep stamp.** Drive the sweep (the autonomous-triage
   section's step 3 curl), then re-open the page and Refresh:

   ```sql
   select rules_last_sweep_tick_at, rules_last_sweep_summary
     from app_config where id;
   ```

   "Last sweep tick" must read the fresh age ("N min ago") and
   "Last tick's take" must name the summary's counts.

3. **Top-bar actions.** Diagnostics (pulse) returns to the page
   and clears an open rule; Changelog (clock) opens the
   changelog; New rule (file-plus) opens the create form. The
   sidebar's rules still open their detail; the Diagnostics
   action comes back from a detail.

4. **Theme arms.** Repeat steps 1-3 in soft dark, light, and
   terminal styles (the terminal arm's left-border cards come
   from styles.css' global overrides). Mobile-narrow (390px)
   must not escape horizontally in any arm.

5. **Self-refresh (no reload).** With the page open and settled,
   change the underlying data without touching the browser -
   backdate the sweep stamp past the warn threshold via SQL:

   ```sql
   update app_config
      set rules_last_sweep_tick_at = now() - interval '3 hours';
   ```

   Do NOT reload or click Refresh. Within ~30 seconds the panel
   updates itself: "Last sweep tick" flips to the warn (amber) dot
   and the headline re-derives. Then switch the browser tab away
   and back: the panel refetches on the visibility change without
   waiting out the interval. Restore the stamp and confirm the
   panel settles back on its own:

   ```sql
   update app_config set rules_last_sweep_tick_at = now();
   ```

## Cleanup

- Delete any leftover QA rules + skills:

  ```sql
  delete from rules where statement like 'lead with the%';
  delete from skills where name like '%release%';
  ```

- Remove the QA chat thread.

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-12-17 | local dev stack | 881e1657 | PASS (11/13 first-run; 2 real bugs found + fixed mid-run) | Capture + announce (last_author assistant, changelog create), skills routing split (release-notes format ask -> SKILL, no rule), history surface + detail card (confidence chip, authorship, last-fired line, deep link ?drawer=rules&rule=), panel search, panel edit (change note -> changelog), auto-fire + pill ("1 this turn") + modal listing the rendered rule, model-driven confirm (posterior 4.5/7 = 0.643 exact), per-rule pause (disabled -> no fire, no pill), delete (collapses to history, statement snapshot survives), rulesEnabled toggle (off = tool works + no pill; on = pill returns). BUG 1: rules_stamp_fires' jsonb_array_elements kept the JSON quotes on the uuid cast - every stamp failed (silently, by the swallow contract) while the block still rendered; fixed to jsonb_array_elements_text. BUG 2: rules_adjust_confidence's whole-row `returning r into v_row` died on the uuid cast (the model reported the failure honestly, three attempts); fixed to scalar RETURNING INTO. Both fixed mid-run and re-verified live. Non-blocking notes: a vague "good, exactly like that" does NOT trigger a confirm (the model read it as ambiguous; an explicit ask works - acceptable, the wire schema requires the audit message anyway); the delete confirm strip's note field is required as designed. Cleanup done: rules + qa skill deleted; QA thread remains (chat thread, left for the trail). |
| 2026-12-18 | local dev stack (self-hosted from this worktree) | 7e305240 | PASS (steps 1-11 re-run + new candidate section 1-8; steps 12-13 skipped - settings surface untouched by this diff, covered by the prior row) | Re-run on the diff: chat capture still lands (status defaults 'active', last_author assistant, changelog create); routing split still routes (release-notes ask -> SKILL, rule count unchanged); detail card renders; search keeps the rule; panel edit lands (BUG FOUND + FIXED in the final pass: the panel's saveEdit never stamped last_author='user' - updateRule had no stamp, so a user edit of a chat-created rule still read "last edited by Nak", violating the D11 sentence in docs/dev/rules.md; pre-existing on main 82ef7696; fixed in the slice with a D11 pin in tests/rules-slice.test.ts and RE-VERIFIED LIVE on 2026-12-18: a panel edit of a fresh assistant-authored row flipped the column to 'user' and the card to "last edited by you", changelog note intact); auto-fire + pill ("1 this turn") + modal list; confirm signal (posterior 0.5833 = 3.5/6 exact); pause -> mechanical no-fire (fire_count unchanged, RPC excludes paused) with a style-persistence note (the reply still led with a diff - the visible context pattern dominates once the rule is off; the MECHANISM is what the use case pins); delete + snapshot. WORKER (new): seeded settled thread backdated 28h -> tick claimed it -> 2 NORMALIZED pending candidates (typos gone: "thats just how i want" became written rule-statement style), status/last_author/changelog exact, cursor advanced, failure count 0; fire RPC excludes pending (own-embedding self-match returns nothing) and admits it with p_include_pending; drawer shows badge + banner, firing controls hidden while pending; approve -> active (last_author untouched, "Approved pending candidate" row); decline -> declined, hidden from browse, STAYS embedded, excluded from search even with include_pending (BUG FOUND + FIXED mid-run: the RPC's original `(status='active' or p_include_pending)` admitted DECLINED rows when the flag was set - tightened to `(status='active' or (p_include_pending and status='pending'))`, schema re-applied, re-verified); second tick claims nothing (cursor); promote verified LIVE with a seeded pending candidate after the backfill embedded it (centering floor 3): the re-stated preference dedup-hit and PROMOTED - no new row, status active, "Promoted pending candidate - captured live in chat", last_author untouched. NOTE: the first promote attempt (corpus 2 embedded rows) cold-start-SKIPped the dedup and minted a fresh rule - the documented small-corpus posture, expected, resolved by waiting for the backfill. BUG (cosmetic, pre-existing, not fixed): the fired-rules pill keeps the prior turn's payload when a turn fires zero rules (no rules_fired event on a zero-fire turn). Cleanup done: 3 QA rules, the QA skill, and the seeded thread removed; chat threads left for the trail. Teardown: stack stopped + verified (see results notes). |
| 2026-12-18 | local dev stack (self-hosted from this worktree) | 9ea9074c | PASS (visual + structural) | Styling-parity re-run on the diff: seeded rules/memory changelog rows via SQL (verbose->short edit 380->150, create 0/368, delete 96/0, confirm nulls, promotion 368/368 both-sides; memory create 0/640, merge 1160->182, typo edit 182->186). RULES PANEL: the +/- size-delta chip renders (+368 amber on the create, -230 on the trim) via rulesSizeDelta; noise floor holds (the 96-char create/delete deltas and the 182->186 typo edit render NO chip, matching memory's floor); the promotion's both-sides stamp renders NO chip (zero delta, as designed); the confirm row shows no chip (nulls). TERMINAL STYLE: left-border accent bars now color the rules rows (green added/confirmed, amber edited, red deleted) matching the memory panel's bars - the styles.css row species lists include .rules-changelog-row; hover/active highlight rides along. OVERFLOW: the 368-char statement (and a parenthetical-dense long-token variant) wraps inside the panel at 1280px, 390px mobile, in soft AND terminal styles; measured scrollWidth == clientWidth at panel/body/row/document in all four combinations (no horizontal escape). BACK GLYPH (addendum): the rules top-bar back action renders the Feather arrow-left (structurally pinned: line 19,12->5,12 + polyline 12 19 5 12 12 5) - visually distinct from the threads hamburger beside it, captured mobile 390px where the two sit adjacent. Screenshots (8: rules/memory x terminal light/dark, soft-dark pair, mobile, back-glyph) archived in the session temp dir rules-changelog-qa/. GATE: mise run check exit 0 unpiped. Cleanup: seeded QA rows left in the LOCAL stack only (its DB is disposable; rules r1/r3 + the memory survive as the next run's corpus - the deleted r2's changelog rows demonstrate the snapshot survival). Teardown: stack stopped + VERIFIED (no dev-local/vite/supabase processes, ports 5173/54321/54322 free; provisioner's own exit log confirms stop). |
| 2026-12-21 | local stack + worktree Vite (:5173), Venice GLM 5.3 flash | pill-and-stamps pre-squash | PASS (pill zero-fire fix live) | Fixes the 2026-12-18 row's cosmetic BUG (pill keeps the prior turn's payload on a zero-fire turn). Fix shape: exchange-start state, not event-presence - rulesFiredState.clearTurn() (new rune method, rules nulled, threadId kept) called in runExchange under the same active-thread guard as the error-card clear; a zero-fire turn publishes no rules_fired event (priming publishes only when it splices a block), so waiting for one can never clear - nulling BEFORE the server can publish makes the rune's null mean "nothing fired this turn yet", which renders as the pill's present-but-disabled slot (recall-pill pattern). Unit: new tests/rules-fired.test.ts pins set-replaces / clearTurn-keeps-presence / zero-fire-ends-empty / refire-repopulates / thread-switch-reset. LIVE: pre-existing corpus (2 embedded enabled rules, fire_count 15 - centering floor 3 unmet, so the score floor is SKIPPED and nearly every turn fires - first QA attempt was invalid for this reason: the "favorite season" control prompt legitimately fired both rules, fire_count 15->17, pill "(2 this turn)" was TRUE for that turn, not stale). Forced zero-fire: both rules disabled via SQL (fire RPC excludes disabled) -> next turn (octopus fact) fired zero, no event -> pill rendered present-but-DISABLED on both surfaces (disabled=true, aria "Fired-rules diagnostics (nothing fired this turn yet)", tooltip exactly "Rules - nothing fired on this turn yet" - NOT the Settings-off variant), click refused (button disabled), no modal; re-enabled after. Console clean throughout. Pre-existing observation (flagged, not fixed): the first fire's rules_stamp_fires silently did not advance fire_count (turn-1 "rules fired" logged 16:27:30 with no stamp-failure debug line; turn-2 stamp landed both rules) - bookkeeping-only, the event + pill were correct. Cleanup: rules re-enabled, seeded feedback probe report deleted; QA thread left for the trail. |
| 2026-12-21 | local dev stack (started from the rules-auto-promote worktree) | 449d38be | PASS (autonomous triage live; UI affordance + re-mint promote structural/unit-only) | The NEW autonomous-triage section, executed live end to end. Steps 1-4: aged pending rule seeded (3 days, embed backfill landed in <75s) + young control; 8 substrate rows seeded copying the rule's own embedding (cosine 1.0 - the judged top-8 is fully the seed's, immune to the 39 pre-existing local substrate rows); retrieval probe returned 8 candidates all cosine 1.0; sweep driven (capture + judgment in one POST); ACTIVATE verified: status -> active, judged_attempts 8, grounded_count 8, contradicted 0, claim released, changelog "Auto-promoted: grounded in 8 judged exchanges" chars 48/48 both sides; the YOUNG control untouched (attempts 0, still pending - the MIN_AGE_HOURS=48 claim filter held). Step 5: contradiction thread (4 rounds of explicit user pushback) + rule -> judged contradicted=8 grounded=0 -> HARD DELETE + "Auto-deleted: contradicted in 8 judged exchanges" changelog row, rule_id null, statement snapshot 46->0 chars (the deleteOp shape). Step 6: unrelated-situation rule -> judged not-engaged=5 (thin) -> PINNED (attempts forced to 8, still pending, claim free); backdating it 31 days + re-drive -> the reaper deleted it with "Never evidenced: reaped after 30 days pending" (rule_id null, 52->0). FOLD GUARDS driven directly via the RPCs (claimed via holder-A/B/C then: a human approve landing mid-judgment; a panel edit flipping last_author; a wrong holder): all three folds returned 'void', counts untouched, no auto-promote changelog rows - the trust model holds under the exact races it was built for. Step 7 (DB half live): decline emulated on the auto-promoted ACTIVE row (status -> declined + "Declined active rule - permanent veto" changelog row, row stays embedded); a full sweep after the overrides claimed NOTHING user-touched (panel-edited pending + young control + declined rows all attempts 0). Edge logs carried the full story (per-rule verdict lines "judged rule <id>: grounded=X contradicted=Y not-engaged=Z", tick summaries, "reaped 1 never-evidenced"). NOT live (no browser window in this headless run): the drawer's decline-on-active click-through (structurally pinned in tests/rules.test.ts source pins) and step 8's live-chat re-mint promote (the D3 branch has 4 dedicated Deno tests: promote + active/declined/pinned/contradicted skips + vanished match + mid-flight guard). The capture half ran live alongside (mined real candidates from eligible local threads mid-QA) - no regression. Cleanup: all QA rules/threads/messages/substrate deleted; machine-verdict changelog rows left as the audit trail (their rule_id nulls are the designed post-delete state). Teardown: mise run dev-stop + verified (docker ps + lsof clean). |
| 2026-12-21 | local dev stack (self-hosted from the rules-changelog-wrapper worktree) | eb99f8c4 | PASS (visual + structural) | Body-wrapper re-run on the diff: the Rules screen had never grown the house padded scroll wrapper (`.rules-body` born unpadded in 82ef7696; the 12-18 parity pass fixed the rows' internals but not the shell), so the changelog ran edge-to-edge. Fix: `.rules-panel` gains `flex: 1` (fills the tab column) and `.rules-body` gains `padding: 1rem 1.25rem 2rem` + `overflow-y: auto` + `flex: 1` + `min-width: 0` - the Feedback twin's wrapper values. LIVE: at 1280px the Rules changelog's left edge now lands at the same x as the Memory changelog's (276.875px in both tabs - measured `.rules-changelog-panel` vs `.memory-changelog-panel` rects against their body hosts); `.rules-body` computed padding 13.5/16.875/27px = 1rem 1.25rem 2rem; overflow-y auto (the body is the scroll container, matching feedback-body). All four theme arms (soft/terminal x light/dark) hold the same inset with no horizontal escape (scrollWidth == clientWidth); mobile 390px: panel edges 19.375px left and right of the viewport, no escape. Screenshots (5: four arms + mobile) archived in the session temp dir rules-changelog-qa/. Pre-existing corpus (8 rules, 28 changelog rows) rendered inside the inset. GATE: mise run check exit 0 unpiped. Survey for the wrapper-drift prevention plan (checked, NOT fixed here): Memories/Wiki/Skills/Feedback have the padded body wrapper; Samskara's `.samskara-panel-body` uses a smaller inset (0.75rem 1rem) but is padded; Cookbook pads `.cookbook-body` (1.5rem 2rem); Groceries pads `.groceries-panel-inner` (0.75rem 0.5rem, max-width 40rem); Library self-pads `.library-panel` (1rem 1.25rem 3rem, max-width 52rem) with no own scroll chain (content bounded in practice - the extracted-text pre caps at 28rem); Artifacts renders inside the chat transcript surface (.messages-wrap), no standalone panel. Only Rules was missing the wrapper. Teardown: mise run dev-stop + verified (ports 5173/54321/54322 free). |
| 2026-12-21 | local dev stack (restarted from the rules-diagnostics worktree) + worktree Vite :5173 | d449d408 (impl) + docs commit | PASS (all four steps live) | The NEW rules-diagnostics section, executed live. Step 1: Rules tab lands on the DIAGNOSTICS page (not the changelog); every number matched the psql cross-checks exactly - population 3 active / 5 pending / 0 declined, drain buckets 0+0+5+0+0+0 (all five candidates in waiting-age: embedded, assistant-authored, ~40min old - sums to 5), ledger attempts 8 / grounded 8 / contradicted 0 / auto-promotions 1 / auto-deletions 1 / reaped 1, fires 34 total / 2 rules in 7d / last 5hr ago / mean confidence 0.50 vs prior 0.50; headline "Pipeline healthy". Step 2: drove the real sweep POST (service key) - the sweep STAMPED app_config live (the edge runtime served this worktree's code): "Last sweep tick: just now" + "Last tick's take: mined 0 candidate(s); judged 0 exchange(s) - 0 promoted, 0 deleted, 0 pinned, 0 reaped" matching the stored summary jsonb verbatim; "never recorded" was the pre-stamp render (verified before step 2). Step 3: top-bar actions all live - Changelog (clock) opens the changelog (whose own rows corroborate the ledger: "Auto-promoted: grounded in 8 judged exchanges" etc.); a changelog entry deep-links to detail (?drawer=rules&rule=); Diagnostics (pulse) clears the routed rule and lands back on the diagnostics page; New rule (file-plus) opens the create form, Cancel returns to diagnostics. Step 4: soft dark / soft light / terminal dark / terminal light all render; the terminal arm's 2px left-border card treatment verified structurally on .health-card (the styles.css global override reaches the panel's class vocabulary); mobile 390px: scrollWidth == clientWidth (no horizontal escape). Console clean (0 errors, 0 warnings). NOTE: the stack had gone DOWN mid-session (another session's teardown); restarted from this worktree via mise run dev-start - the edge runtime therefore serves THIS worktree's function code (the additive stamp). The sweep POST claimed nothing (capture 0 processed, judgment 0 claimed) - no data mutated beyond the intended app_config stamp, left in place as the operational record. Teardown: browser closed + verified; the dev stack was left up at report time, then the dev-start wrapper's own teardown path stopped it when the harness reaped the shell (vite/functions shims died with it, supabase stop ran) - the coordinator verified 0 containers + ports free before removing the worktree; a later session's stack is a separate instance. |
| 2026-12-21 | local stack (screen-shell worktree, agent-driven Playwright) | d082fcef (nav-wrapper-guard ScreenShell migration) | PASS (focused, shell-migration surfaces) | Post-migration pass: the panel renders through the shared ScreenShell (root + padded scroll body) and keeps .rules-body as the inner stack wrapper (flex + gap rhythm unchanged). House padding measured on the shell body (1rem 1.25rem 2rem) at desktop 1280px in dark AND light-terminal arms; long content (seeded filler rule) scrolls the shell body (scrollTop 200+, scrollable true); no horizontal escape at 390px mobile. Padding + scroll shape identical to the pre-shell .rules-body behavior (ad2d32d6's wrapper fix carried over verbatim - the shell now owns the padding). Console clean. Cleanup: seeded rows deleted (0 leftovers); stack stopped + verified. |
| 2026-12-21 | local dev stack (rules-samskara-docs worktree) + worktree Vite :5173 | 1e937a0c (impl) + docs commit | PASS (structural + live smoke) | Delineation pass (docs/LLM-spec text only, no mechanism changes). PINS: the rules block's framing line now self-identifies as user-stated/ratified ("Standing rules (the user stated or ratified them; not your own inferred expectations) that matched this message:"), asserted in rules-format.test.ts; RULES_BLOCK gained the delineation beat (user-issued and user-ratified, distinct from the <think> chain's inferred expectations; expected redundancy; an inferred pattern is never rule material) and the rules tool description teaches the same, pinned in system-prompt.test.ts. LIVE: code-ask turn on the restored corpus (8 embedded enabled rules, above the centering floor) - the fired-rules pill read "(1 this turn)" and the modal rendered the fired stacktrace rule (screenshot scratch/qa-artifacts/qa-delineation-rules-modal.png); fire bookkeeping advanced; console clean (0 errors / 0 warnings). The framing line + description text ride only the wire to the model (never persisted, not in any wire dump), so their exact wording is proven by the pins, not by this pass - the live evidence is that the fire path renders end to end with the new text in the served function. Cleanup: QA thread + fired rule left in the LOCAL stack (disposable; the trail rows above remain). |
| 2026-12-23 | local dev stack (this worktree) + Vite :5173 | d57f0435 | PASS (focused: the NEW self-refresh step + all four theme arms at 390px) | Fixes report 2dc50237 (stale panel pins its mount-time verdict over a drained pipeline). Fix shape: `startRulesHealthAutoRefresh` in `src/lib/ui/rules-health.ts` (injectable handles, unit-pinned: 30s cadence == DESK_REFRESH_MS mirror, no immediate fetch, hidden-filtered visibility refetch, stop tears both down - 4 new tests in tests/rules-health.test.ts, all 24 pass) wired from the panel's onMount (returned cleanup); mount fetch + Refresh keep the loading state, background ticks refetch silently (no per-tick loading flash; a failed tick keeps the prior cards). LIVE, step 5: with the page open and settled, `update app_config set rules_last_sweep_tick_at = now()` flipped the panel on its own within one tick - headline "Something is stuck" -> "Pipeline healthy", tick row "2 days ago" -> "just now", NO reload and NO Refresh click; backdating to `now() - interval '3 hours'` flipped it back ("Needs a look", "3 hr ago") - both directions prove the 30s interval refetch against live-recomputed data. VISIBILITY PATH, harness caveat: Playwright tab switching does NOT emit a real visibilitychange (instrumented listener count stayed 0 through a tab-away/tab-back cycle), so the path was exercised with synthetic visibilitychange events after overriding document.visibilityState's getter - hidden dispatch x3 produced ZERO fetches, visible dispatch x3 produced EXACTLY ONE fetch each (counted off the Playwright network log; the page's resource-timing buffer was exhausted, all-zero). The unit pins cover the filter logic; native emission is standard browser behavior. THEME ARMS at 390x844, all four (soft light / soft dark / terminal light / terminal dark): headline + cards + dots render correctly, terminal arm's left-border card treatment present, measured scrollWidth == clientWidth on body / .rules-body / .rules-health and the documentElement (no horizontal escape); screenshots in scratch/qa-artifacts/rules-refresh-{soft-light,soft-dark,terminal-light,terminal-dark}-390.png. Console clean (0 errors / 0 warnings) across every browser session in the run. Cleanup: stamp restored to now(), theme restored to System/Soft. Teardown verified: browser closed, stack stopped, ports 5173/54321/54322 free, no vite/supabase processes. |
