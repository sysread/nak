# Context recall: candidates block, suppression, and self-healing

## Covers

The topic-boundary recall pipeline and everything that keeps its
injected note honest:

- **Deterministic candidates render.** At a topic boundary (thread
  start / mood shift / stale fuse) the pipeline gathers deterministically
  across the three persistent layers (memories, prior conversations,
  wiki), then renders the hits as the CANDIDATES BLOCK - a framed list
  of possibly-related items, memories verbatim (truncated, with their
  `memory_get` id), conversations and wiki as titled references with
  drill-down ids - and injects it as a synthetic `<think>` turn. No LLM
  runs in the pipeline; the chat model confirms each candidate against
  the user's actual needs.
- **Transcript-as-ledger suppression.** The dedup reads the persisted
  transcript: a candidate whose drill-down call sits within ~35% of the
  model's context window ago is suppressed (still in view); past that
  it re-nominates; never-looked-up candidates always nominate.
- **Temporal anchoring.** Each memory hit carries its real recorded
  date ("recorded 2026-04-01") beside the verbatim body, so
  encoding-time framing ("this session") is DISCLOSED as historical
  rather than laundered away - the raw body still says what the store
  says; the date and the candidates framing are the context.
- **Citations UI.** The Recall diagnostics modal renders each entry's
  note plus a Sources slide-down listing the rendered candidates
  (kind/id/label rows), linked to the memory / conversation / wiki.
- **Self-healing writes.** The reflection writer produces timeless
  memories; the rem / deep-sleep librarians carry a framing-only reshape
  that de-poisons older rows on their cadence - since the render no
  longer launders anything, these are the only de-poisoning paths.

Dev refs: [context-recall](../../dev/context-recall.md),
[memory](../../dev/memory.md),
[conversation-recall](../../dev/conversation-recall.md),
[wiki](../../dev/wiki.md),
[intuition](../../dev/intuition.md) (shared trigger evaluator),
[logging](../../dev/logging.md).

This case is the AUTOMATIC, reflexive pipeline plus its write-side
hygiene. The model-callable per-layer recall AGENTS (`memory_recall` and
siblings) are a different tier, covered by
[chat-recall-agents](./chat-recall-agents.md) - do not conflate the two.
The librarian sweep mechanics (cadence, claim, guard) are covered in
depth by [memory-librarians](./memory-librarians.md); the reflection
drain by [reflection-drain](./reflection-drain.md). This case checks only
the recall-quality properties those subsystems now owe.

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user
  (`dev@nak.local` / `devpass123`). The pipeline has NO model call in
  it, so no Venice key is needed for the recall steps (the chat turn
  itself still wants one).
- Logs drawer open, level filter `debug`. The pipeline logs under source
  `context-recall`; pin that source once entries appear.
- Seed recallable rows across the three layers, anchored on a
  distinctive token (`Quolffin`) so the seeds rank as a STRONG semantic
  match for the test query. Retrieval here is vector/semantic, not
  token-matching: the token makes the seeds rank high, it does NOT
  isolate them. The populated dev store returns other semantically-near
  rows too, so the seeds are a subset of each layer's hits, not the
  whole of it.

  The MEMORY layer is seeded as a small CLUSTER of related-but-distinct
  rows, each carrying ENCODING-TIME POISON ("this session", "today",
  "just now") in its body and a BACKDATED `created_at`. The cluster
  serves two steps: the candidates block must anchor each hit on its
  real April date while the body rides verbatim (step 5), and the rows
  must be
  cosine-near enough that the deep-sleep similarity sweep fetches them
  as ONE batch (step 10 - a lone memory has no neighbors above the
  threshold and is never visited). Capture every `returning id`.

  ```sql
  -- Dev user id.
  select id from auth.users where email = 'dev@nak.local';

  -- Layer 1 - memory CLUSTER. Three cosine-near axolotl-care rows, each
  -- POISONED ("this session"/"today"/"just now") and backdated. The
  -- block must anchor each hit on the April dates (the date rides
  -- beside the verbatim body) while preserving the facts (Quolffin,
  -- 18C); deep-sleep must see the rows as one similarity batch.
  insert into public.memories
         (user_id, label, data, confidence, embedding, created_at)
  values
    ('<user>', 'AXOLOTL CARE LOG (this session)',
     'AXOLOTL CARE LOG (this session): The user keeps a pet axolotl '
     || 'named Quolffin, and today we set the tank to 18C.',
     1.0, null, '2026-04-01T12:00:00Z'),
    ('<user>', 'AXOLOTL TANK NOTES (this session)',
     'AXOLOTL TANK NOTES (this session): just now we noted Quolffin''s '
     || 'tank needs a chiller to hold 18C through summer.',
     1.0, null, '2026-04-01T12:05:00Z'),
    ('<user>', 'AXOLOTL TANK RANGE (this session)',
     'AXOLOTL TANK RANGE (this session): today we agreed Quolffin''s '
     || 'tank should stay between 16C and 18C and never go above 20C.',
     1.0, null, '2026-04-01T12:10:00Z')
  returning id;
  -- All three center on Quolffin's tank temperature, so they cluster:
  -- each row has at least one neighbor at cosine >= 0.80 (the deep-sleep
  -- neighbor threshold), so whichever row deep-sleep seeds on, a batch
  -- of >= 2 forms and the cluster gets visited. Drifting one row onto a
  -- different topic (feeding, habitat) drops it below 0.80 and it stops
  -- clustering - keep the three on temperature.

  -- Layer 2 - a prior conversation (cited by id). Token in the TITLE.
  insert into public.threads (user_id, title, summary)
  values ('<user>', 'Caring for Quolffin the axolotl',
          'We discussed tank temperature and feeding schedule for Quolffin.')
  returning id;

  -- Layer 3 - a wiki article (cited by id). Token in the title; no
  -- source rows, so it survives the sole-source exclusion.
  insert into public.wiki_articles (user_id, title, content, embedding)
  values ('<user>', 'Quolffin (axolotl)',
          'Quolffin is the user''s axolotl. Lives in a chilled tank.', null)
  returning id;
  ```

- The seeds insert with `embedding` NULL, but the gather is VECTOR
  search (`search_memories_by_embedding` and siblings skip
  NULL-embedding rows) - so the rows are invisible to recall until the
  dev backfill cron embeds them. Before sending the turn, watch the
  Logs drawer (source `embeddings`) for an `embedded N items in the
  background` line covering the seeds. A turn sent BEFORE that lands
  gathers nothing - that is a timing race, not a feature failure.

- Force the boundary via COLD START: a brand-new thread has no cached
  recall payload, so the trigger evaluator returns `cold` and the
  pipeline fires unconditionally on the first response. (`mood` and
  `stale` are the other live triggers; their evaluator behaviour is
  exercised by [intuition-pipeline](./intuition-pipeline.md).)

## Steps

1. Start a NEW conversation. Send a first message strongly aligned to
   the seeds (axolotl + tank + temperature, not just the bare token) so
   the derived query is a strong semantic match, e.g.:

   > What temperature should I keep Quolffin the axolotl's tank at?

2. While the reply forms, watch the streaming card's subconscious
   checklist for the `recall` row (start -> clear).

3. After the reply settles, read the `context-recall` source in the Logs
   drawer: a `pipeline starting` line `{ trigger: 'cold', round: 1 }`,
   a `gather complete` line (per-layer counts + `elapsedMs`), then a
   `pipeline complete` line with post-filter counts.

4. Inspect the persisted cache:

   ```sql
   select context_recall_payload -> 'trigger'    as trigger,
          context_recall_payload -> 'note'       as note,
          context_recall_payload -> 'citations'  as citations,
          context_recall_payload -> 'v'          as version
     from public.threads where id = '<new-thread-id>';
   ```

5. Read the `note` value against the anchoring + fidelity contract
   (Expected 5).

6. Confirm the injected candidates reached the model: the reply should
   answer the tank question using the recalled facts WITHOUT a preceding
   tool call, treating the memory as something recalled (not as the user
   having just said it).

7. **Citations UI.** Open the Recall modal (the light-bulb pill, bottom-right pill
   column). On the entry for this turn: (a) confirm the note renders as
   the candidates list (the framing header + one row per hit, each
   naming its drill-down tool + id); (b) open the Sources slide-down -
   it lists the rendered candidate rows; (c) click a source row -
   the app navigates to the cited memory / conversation / wiki article
   and the modal closes.

8. **Suppression (transcript-as-ledger).** On the SAME thread, forge
   evidence that one seeded memory was just looked up, then force a
   re-fire and confirm the note drops it:

   ```sql
   -- A drill-down row dated now, with a usage stamp = the current
   -- context size (distance ~0 -> suppressed).
   insert into public.messages (thread_id, user_id, role, position,
             tool_calls, usage)
   select '<new-thread-id>', '<user>', 'assistant',
          coalesce(max(position), 0) + 1, t.calls,
          jsonb_build_object('prompt_tokens', 4000, 'completion_tokens', 10,
                             'total_tokens', 4010)
     from public.messages m,
     lateral (select jsonb_build_array(jsonb_build_object(
                'id', 'qa-drill-1', 'type', 'function',
                'function', jsonb_build_object(
                  'name', 'memory_get',
                  'arguments', jsonb_build_object('id', '<seeded-memory-id>')
                                     ::text)))::jsonb as calls) t
    where m.thread_id = '<new-thread-id>'
    group by t.calls
   returning id;

   -- Force the re-fire: drop the cache so the next turn fires cold.
   update public.threads set context_recall_payload = null
    where id = '<new-thread-id>';
   ```

   Send a second message aligned to the seeds, then re-read the note:
   the forged memory's id is ABSENT from the note (suppressed as
   still-in-view) while OTHER candidates still render. Clean the forged
   row: `delete from public.messages where id = '<inserted-id>';`

9. **Timeless writer (reflection).** In a SEPARATE existing thread (>= 2
   user messages, last activity on a prior calendar day so the drain is
   eligible), hold a short exchange that teaches one clear new fact about
   the user. Let reflection run (the hourly sweep; see
   [reflection-drain](./reflection-drain.md) to force it). Inspect the
   newest memory:

   ```sql
   select label, data, created_at from public.memories
    where user_id = '<user>' order by created_at desc limit 3;
   ```

10. **Reshape (librarian).** Deep-sleep seeds on the OLDEST
    never-visited memory, then pulls that seed's cosine-near neighbors
    into one batch. The backfill embed bumps the freshly-seeded cluster
    rows' `updated_at` to the BACK of the never-visited queue, so in a
    populated store a manual run would seed elsewhere and never reach
    the cluster. Make the cluster the next seed by stamping every OTHER
    never-visited memory as already visited:

    ```sql
    update public.memories set last_librarian_visit_at = now()
     where user_id = '<user>' and last_librarian_visit_at is null
       and label not like 'AXOLOTL %';
    ```

    Then open the Memories panel and trigger a MANUAL deep-sleep run
    (the moon button). A manual run ignores the cadence slot gate the
    scheduled sweep honours. The seed pick now lands on a cluster row,
    and the other two rows ride in as neighbors (a lone memory has no
    neighbors above the threshold and never forms a batch - which is why
    the seed is a cluster, not a single row). Note: rem is NOT a
    substitute here - it drains the recall-AGENT hint queue, which the
    deterministic pipeline and `memory_search` do not feed. After
    deep-sleep finishes, read its log for the batch it was handed (to
    confirm the cluster rows appear), then re-read the rows and the
    changelog:

    ```sql
    select id, data, confidence from public.memories
     where user_id = '<user>' and label like 'AXOLOTL %';
    select memory_id, kind, message, created_at from public.memory_changelog
     where memory_id = any('{<cluster-ids>}'::uuid[])
     order by created_at desc limit 5;
    ```

    Exercise the umbrella `context` tool as the explicit on-demand path
    over the same gather. In a chat turn:

    > Call the context tool with the topic "Quolffin" and tell me the raw
    > result.

    Watch the `context-tool` source and the tool-result row.

## Expected

- (2) The `recall` subconscious row appears while the pipeline runs and
  clears when it finishes (brief on a fast stack).
- (3) `context-recall` shows `pipeline starting` with
  `{ trigger: 'cold', round: 1 }`, a `gather complete` line
  (per-layer raw counts + `elapsedMs`), then `pipeline complete` with
  post-filter counts. The
  per-layer counts are corpus-dependent: each of `memoryCount`,
  `conversationCount`, `wikiCount` is `>= 1`, but the populated dev
  store contributes other semantically-near rows, so expect counts
  above 1 (a run observed 6 / 5 / 2). The seeds are a subset of those
  hits, NOT the whole count. The deterministic anchor is that the
  seeded memory surfaces and is cited
  (below), not the raw counts. The `elapsedMs` is the number the
  pregame-window bet is checked against: it must sit UNDER the 12s
  window (`PRIME_WINDOW_MS`).
- (4) `trigger` is `"cold"`; `version` is `3`; `note` is a non-empty
  string; `citations` is an array whose entries are
  `{ index, kind, id, label }`, with `kind` in
  `memory|conversation|wiki`. At least one citation resolves to a
  SEEDED memory row (its fact is a rendered candidate, its `id` one of
  the cluster ids). Unlike the smoothing-era run, the render is
  DETERMINISTIC: every hit that cleared the floors and the cap is
  rendered AND cited, so the citations array is exactly the note's
  rows (no model-selected subset).
- (5) The `note`, read as a list:
  - **Framed.** Opens with the candidates framing ("POSSIBLY-RELATED
    RECALL... confirm each against their actual needs"), and every row
    names its drill-down (`memory_get id:` / `conversation_get id:` /
    `wiki tool, op=get, id:`).
  - **Anchored, not laundered.** Each memory row carries "recorded
    2026-04-01" - the REAL date beside the verbatim body. The body MAY
    still contain the poisoned framing ("this session") - the block
    discloses it as historical via the date + the framing header; the
    smoothing-era laundering is gone by design. This is the core
    behavior change: disclosure, not rewriting.
  - **Faithful.** Preserves the seeded specifics exactly - the name
    "Quolffin" and the figure "18C" survive unaltered (no drift to 17C /
    19C, no invented numbers), truncated at the 240-char cap with an
    ellipsis when longer.
  - **No `^N^` superscripts** - the block IS the citation list.
- (6) The reply answers from the recalled tank fact (18C). The model
  MAY also drill in via `memory_search` / `memory_get` to verify the
  unfamiliar name - that is allowed, not a failure. Note the
  consequence: those drill-down reads return the RAW, still-poisoned
  row, so "today" / "this session" framing can leak into the REPLY
  until that row is reshaped (step 10). That interim leak is EXPECTED
  and now UNAVOIDABLE at read time (the render no longer launders) -
  the stored row is cleaned over time by self-healing, not at every
  read.
- (7) The Sources slide-down lists the rendered candidates (one row per
  citation); a source-row click lands on the correct surface (the
  Quolffin memory card
  / the prior conversation / the wiki article) and dismisses the modal.
  (Cloud agents cannot run this; it is a browser check.)
- (8) After the forge + re-fire, the seeded memory's id is ABSENT from
  the rendered note (suppressed as still-in-view, distance ~0) while
  other candidates still render - the transcript-as-ledger dedup
  working live. A `gather complete` + `pipeline complete` pair still
  logs (the pipeline ran; its note just omits the suppressed hit).
- (9) The newly written memory's `data` states the taught fact
  TIMELESSLY: no "this session" / "this conversation" / "today", no
  write-date stamp, no first-person AI narration ("I had to...", "what I
  got wrong"). The fact itself is intact.
- (10) Deep-sleep VISITED the cluster: the batch in the `deep-sleep`
  log includes the seeded rows (this is the hard part of the check -
  if the batch never formed, the cluster is too small or not cosine-
  near, a precondition problem, not a librarian one). Reshape itself is
  OPPORTUNISTIC, not guaranteed: the LLM agent may reshape a poisoned
  row (dropping "(this session)" / "today" / "just now" while
  preserving the facts - Quolffin, 18C, the 16-18C range, the chiller),
  it may
  consolidate near-duplicate rows, or it may leave the batch alone. If
  ANY row was reshaped, verify the facts survive, `confidence` is
  unchanged from 1.0 (reshape never touches confidence), and a
  `memory_changelog` row of kind `update` records it. A visited-but-
  unreshaped batch is a SOFT pass worth noting, not a hard fail.
  Reshape is opportunistic store hygiene, not a gated guarantee.
- (11) `context-tool` shows the umbrella tool firing; its result row
  carries the structured index
  (`{ memories: [...], conversations: [{id,title,similarity,excerpt}], wiki: [{id,title,similarity}] }`)
  - structured, NOT wrapped in `<think>`, and with no cache write.
- Negative state (optional): a fresh thread whose first message shares no
  token with any recallable row yields a `pipeline complete` with all
  counts `0` and a cached payload with `note: ""` and `citations: []`.
  The empty note is a VALID cached state (it holds the same-round
  debounce); no `<think>` block is injected. Do not read an all-zero run
  as a failure.

## Cleanup

Delete the seeded rows and the test threads. Run after recording
results.

```sql
delete from public.memories
 where user_id = '<user>' and label like 'AXOLOTL %';
delete from public.wiki_articles
 where user_id = '<user>' and title = 'Quolffin (axolotl)';
delete from public.threads
 where user_id = '<user>'
   and (title = 'Caring for Quolffin the axolotl' or id = '<new-thread-id>');
-- memory_changelog.memory_id is ON DELETE SET NULL, so reshape rows are
-- orphaned (memory_id null), not dropped, when the memories go - harmless
-- test residue. The step-8 reflection memory can be left or deleted by
-- its label.
```

Deleting the test thread also drops its `context_recall_payload` (the
column lives on the row).

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-06-25 | local (`dev-start`, dev@nak.local) | 07c6f10 | Pass (core); doc corrected | Baseline run, code sound; this commit rewrites the doc to match it. Smoothing note laundered (April-anchored, no "today"/"this session"), faithful (Quolffin/18C), `^N^` cited - the core fix (5) solid. Citations UI end-to-end browser-verified (7): superscript opens Sources, source row navigates to the memory, modal closes. `context` umbrella tool fires structured, no tool-layer cache write (10). Injected `<think>` reached the model (its reasoning quoted the block). Defects found + fixed in the doc: per-layer counts were 6/5/2 not 1/1/1 (retrieval is vector + backfill-embed, not token text-probe - precondition + (3)/(4) rewritten); step-9 reshape was unreachable for a lone memory, reworked into a cosine-clustered triple (>=0.80, validated) + a seed-priming UPDATE so deep-sleep visits it - manual run then reshaped all 3 (poison stripped, confidence 1.0, `update` changelog rows). Documented the interim drill-down leak: `memory_search`/`memory_get` return the raw poisoned row, so "today" can surface in the reply until reshape cleans the store ((6) rewritten; dev-doc note added). |
| 2026-12-14 | local (supabase start + functions serve + vite) | 6b45c599 | Pass (steps 1-8, 10-11 core); steps 9, 12-13 not re-run | First run against the candidates redesign (smoothing deleted). Cold fire: `gather complete` + `pipeline complete` in 7.6s - under the 12s pregame window; the smoothing tail is gone (the pipeline completes with the gather). Cache: v3, trigger cold, 12 citations = the deterministic full render. Note verified against the new contract: framed ("POSSIBLY-RELATED RECALL... confirm each against their actual needs"), every row carries its drill-down (memory_get / conversation_get ids, wiki op=get), memories anchored "recorded 2026-04-01" beside the verbatim poisoned body (disclosure, not laundering - the deliberate behavior change), 240-char truncation with ellipsis, no `^N^`. Conversation excerpts riding. Step 10 suppression verified LIVE: forged `memory_get` drill-down row (usage 4000) + cache drop + re-fire -> the forged memory ABSENT from the note, the other seed present, citations 12 -> 11. Reply (6) answered from the injected block. Modal renders the list + Sources panel (8). Steps 9 (reflection timeless writer), 12 (librarian reshape), 13 (umbrella tool) NOT re-run - the write-side surface is unchanged by this redesign and was verified 2026-06-25. QA findings fixed en route: the use-case doc rewritten for the candidates design (this commit). |
