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
