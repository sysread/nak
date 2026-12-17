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
   create entry visible). Click the rule row: statement,
   situation, rationale, confidence chip, author.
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
  snapshot reads without the rule).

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
