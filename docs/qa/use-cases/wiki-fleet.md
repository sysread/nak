# Wiki: autonomous sweep, retry, librarian sweep + manual run

## Covers

The autonomous wiki agent's cron sweep and skipped-thread retry,
and the wiki librarian's scheduled sweep and user-triggered manual
run with live progress narration
([dev: wiki](../../dev/wiki.md)).

## Preconditions

- Local stack up, signed in as the dev user; `SR` = service-role
  key, `JWT` = the dev user's access token (password grant against
  `/auth/v1/token`).
- Sweep eligibility: a thread with 2+ user messages whose newest
  message predates today (user tz) and whose wiki pointer is
  stale. Reset one:

  ```sql
  update threads set last_wiki_processed_msg_id = null,
         wiki_claim_holder = null, wiki_claim_expires_at = null,
         wiki_failure_count = 0 where id = '<thread>';
  ```

- Librarian sweep eligibility: 3+ wiki articles on the user and a
  stale cadence stamp:

  ```sql
  update profiles set wiki_librarian_last_run_at = null
   where user_id = '<user>';
  ```

## Steps

1. Autonomous sweep: `curl -s -X POST .../venice/wiki-sweep` with
   the service bearer; watch the drawer's `wiki` source.
2. Retry: pick (or forge) a thread carrying a content-classifier
   skip marker and POST `/wiki-retry` with the user JWT and
   `{"threadId":"<id>"}`.
3. Librarian sweep: `curl -s -X POST .../venice/wiki-librarian-sweep`
   with the service bearer; watch `wiki-librarian`.
4. Librarian manual run: in the Wiki drawer tab, press the
   sparkles button, optionally with instructions; watch the
   progress strip AND the drawer.
5. Cadence gate: immediately re-tick step 3.
6. Retry reload-recovery: in the Wiki Skipped panel, click **Retry**
   on a skipped row; before it finishes, reload the page and reopen
   the Skipped panel. Separately, while one retry is in flight, fire a
   second `/wiki-retry` for the same thread.

## Expected

- (1) `{"accepted":true}` immediately (detached tick); the drawer
  shows `[wiki] picked up -> asking <model> -> finished`; the wiki
  agent updates an existing article over creating a duplicate
  (update-over-create discipline); the thread's pointer advances.
  The stored reasoning is the agent's truthful summary with NO
  `[unverified self-report]` annotation - the sweep counts the
  user's changelog rows before/after and only marks a claim it
  cannot verify (an honest edit, or a truthful no-op, passes clean).
- (2) Result union `{kind:'ok'|'no-op'|'error'}` in the response
  body, never a transport error for agent-level failures; on ok
  the skip marker clears. A retry whose reasoning claims edits that
  the changelog can't confirm comes back with the
  `[unverified self-report]` annotation appended to the reasoning
  shown on the row's chip.
- (3) `{"accepted":true}`; one user claimed (most overdue);
  cadence stamp written BEFORE the run; articles consolidated /
  out-of-scope ones deleted per the librarian's workflow. The stored
  reasoning carries NO `[unverified self-report]` annotation when
  the librarian's edits really landed.
- (4) The strip renders live steps with model-narrated activity
  text (the explicit withProgressNarration wrapper injects the
  `activity` param on manual runs only). The step in flight is
  marked by an animating `- \ | /` spinner - visibly cycling, not a
  static or merely rotating glyph - and settles to a check or cross
  as the next step opens; a spinning *Working* row holds the bottom
  of the list for the whole run, and exactly one spinner is ever
  visible in the list (the tail yields to a pending row rather than
  stacking). The "running in the background" notice shown for a run
  this strip did not start carries the same animating spinner. The
  result card renders
  the final text as Markdown with a tool-count line; a concurrent
  run surfaces the busy message instead of doubling.
- (5) `{"accepted":true}` but the drawer shows no librarian run -
  the 12h cadence stamp from step 3 refuses the claim (slot
  consumed, by design).
- (6) After reload the row re-renders the disabled **Retrying...**
  button (the `retrying` flag from `list_wiki_skipped_threads`,
  backed by the per-thread `wiki_claim_*` claim) rather than looking
  idle; the run finishes server-side (EdgeRuntime.waitUntil) and the
  skip clears on success. The second concurrent `/wiki-retry` returns
  `{kind:'busy'}` and does not start a second run; the claim's TTL is
  the backstop that clears a stale `retrying` flag if a run dies.

## Cleanup

None usually - wiki writes are real but reviewable in the article
changelog. Delete QA-created articles by hand if forged.

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-06-09 | local | 7962dbd | pass (1,2) | concurrent shim+curl ticks claimed different threads; real wiki_update on the Nak article; retry kind=ok |
| 2026-06-09 | local | aef4b0c | pass (3,4,5) | textbook sweep (delete + merge + changelog); manual run exact scoped rename; collision -> busy; gate refused stamped user |
| 2026-06-10 | local | 8877595 | pass (4) | post-A1/A3 manual run end to end: confirm card -> live strip with model-narrated activities ("Scanning all wiki articles...") through withProgressNarration + the manualRunHandler factory -> result card with final text + "3 tool calls over 1 article" |
| 2026-06-10 | local | 8877595 | pass (3, by shared path) | sweepHandler factory proven by the rem/deep-sleep/reflection sweep ticks earlier today (same code path); librarian sweep semantics unchanged since the 2026-06-09 pass |
| 2026-11-04 | local (agent-sweep-verification wt, self-hosted) | 4d086e0c | pass (1,3) | Post-fix run of the self-report verification extension. ZZQA-SW fixtures (article + settled thread + third article, cadence cleared), service-role POSTs. Step 1: the article agent updated the ZZQA-SW article (3 tool calls, changelog update row landed), claimed "Updated the ZZQA-SW Test Project article..." and the stored reasoning has NO annotation - the changelog count moved, so the claim verifies. Step 3: the librarian ran (4 tool calls), gave an honest no-op ("No edits this cycle...") - no annotation (negation guard). The false-claim annotation branch is proven offline (wiki_sweep_verification.test.ts / wiki_librarian_verification.test.ts false-claim + count-failure + matcher matrices); in-situ it cannot fire on demand without a model fumble - same accepted gap as the wiki-records use case's 2026-11-03 focused run (docs/qa/use-cases/wiki-records.md results log). Fixtures cleaned up. |
| 2026-12-16 | local stack | 9b0e005a (the aggregate block + librarian heal) | pass (3,4,5) | Re-run of the librarian arms this change touches. ARM 3: the scheduled sweep (dev shim startup tick) claimed the dev user (cadence pre-cleared), ran the standard body WITH the new writing standard + conformance step (5 tool calls): two prose-conformance heals landed changelog rows and the stored reasoning claimed them with NO annotation. ARM 4: the manual sparkles run (empty instructions) - live strip with narrated steps + the result card ("14 tool calls over 3 articles"); its fact-check pass deleted a QA-seeded article per the standing misattribution discipline (correct on fake data; see wiki-clarity-self-heal's row). ARM 5: an immediate service-role re-tick returned `{"accepted":true}` and started NO run - the 12h cadence stamp refused the claim (no new wiki_agent_log row). ARMS 1, 2, 6 not re-run: the autonomous sweep, retry, and reload-recovery surfaces are untouched by this change (only the shared block's content changed, covered live through the librarian paths + the chat arms in chat-clarity's row). |
