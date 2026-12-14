# Recall Candidates Plan (context recall: deterministic note + dedup ledger)

Status: DRAFT - cold read + evidence/consistency round 1 folded in;
round 2 review pending.

## SYNOPSIS

Replace the context-recall note's narrative smoothing (an LLM call at
the tail of the pregame) with a deterministic, thatch-style candidate
list: top-k hits per layer above a per-kind score floor, each carrying
the label/body text already available at gather time. The injected
block - the CANDIDATES BLOCK - is framed as possibly-related items the
chat model must confirm against the user's needs, and suppression of
already-seen items reads the PERSISTED TRANSCRIPT as its ledger:
drill-down tool calls reference item ids, and assistant rows'
persisted prompt-token counts date them - an item whose lookup sits
within ~35% of the model's context window ago is suppressed; past
that it re-surfaces.

## BACKGROUND

The payload. The pipeline's output is a `ContextRecallPayload`
(`venice/priming/context-recall.ts:238-247`, `v: 2` today): the note
text, citation rows, and stamp fields. It is cached in
`threads.context_recall_payload` (jsonb); the injection guard
(`isPayloadFreshForInjection`) re-splices it into the wire history on
every turn while it is wall-clock fresh, and the trigger evaluator's
same-round debounce suppresses a re-gather while the cache's
`computed_at_round` has caught up to the current round. The coercer
(`coerceContextRecallPayload`, `context-recall-payload.ts:109`)
rejects unknown-version or malformed rows to null, which downgrades
the thread to a cold fire. The shape is MIRRORED in the browser:
`src/lib/context-recall/types.ts` carries its own payload type and
version check (`:51-55`, `:152`) under a lockstep mandate
(`context-recall-payload.ts:5-13`); every browser read path (the
realtime echo merge, `Chat.svelte:1283-1285`; the Recall modal,
`Recall.svelte:74`) runs payloads through the mirror coercer.

The pipeline today (`context-recall.ts:164`): derives a query from the
last user+assistant exchange (`:276`), embeds it once locally
(`:351`), fans out four layers in parallel (`:359-365`), then runs
NARRATIVE SMOOTHING - an LLM call to Venice
(`context-recall-smoothing.ts:344-353`, model `z-ai-glm-5-3-flash`,
thinking disabled, 800-token cap, ~5k prompt) - and finally stamps the
follow-up ask ledger (`:234-236`, the existing surfacing-budget
mechanism for due follow-ups).

Measured on the local stack (2026-12-14 QA, serve log): 11.4s on a
tiny corpus, 18.0s on the next turn - both against the shared 12s
pregame window (`PRIME_WINDOW_MS`, merged today as 88fb21a1), so
recall LOST the window on real turns. Two costs:

- **The smoothing LLM round-trip** sits at the pipeline's tail (it
  needs the gathered index first); it is corpus-independent.
- **Exact sequential vector scans** are corpus-dependent BY DESIGN:
  `supabase/schema.sql:477-478` - "No HNSW/ivfflat index on
  embedding... exact scan is correct at this corpus size and an
  approximate index silently changes recall" (same for
  `memories`, `:1756`). The conversation layer's RPC
  (`search_thread_chunks_by_embedding`, `schema.sql:7252`) also
  carries a recursive fork-resolution CTE per scan.

The smoothing model's jobs: compress the index into first-person
prose, filter irrelevant hits ("output nothing if none of it is
relevant"), and bridge sources. The index machinery it consumes
already exists and is deterministic: `numberRecallSources`
(`smoothing.ts:174` - numbered hits with kind/id/label; memories
carry verbatim body + recorded date + confidence tag),
`renderRecallSourceBlock` (`:215-236` - the
`[3] (memory, recorded 2026-11-02, hedged) label: body` list),
`citationsFromSources` (`:198` - the persisted
`{index, kind, id, label}` rows).

Similarity availability DIFFERS by layer (verified): the conversation
RPC returns raw cosine (`schema.sql:7263`); the wiki RPC returns raw
cosine; the memory RPC returns NO similarity -
`search_memories_by_embedding` (`schema.sql:5288-5296`) orders by a
confidence-boosted score without returning it, and its scored sibling
(`:5313-5325`) returns the BOOSTED score, not raw cosine.

The earlier headless-recall-sub-agent design was killed because its
synthesis hallucinated; the verbatim index cannot (facts ride inline).

## DECISIONS

- **D1 - The note becomes the CANDIDATES BLOCK.** No LLM in the
  pipeline. The payload's `note` field stays a single string; it
  renders as two sections (the candidate list + the follow-ups
  block). The smoothing failure path (return-null at
  `context-recall.ts:215-222`) dies with the call.
- **D2 - Candidate framing, with named lookups (Jeff).** The block's
  preamble tells the chat model these items MIGHT be related and must
  be confirmed against the user's actual needs before use. Drill-down
  is id-addressed per kind; the REAL tool names are: `memory_get`
  (takes an id - `tools/memory_get.ts:28,35`), `conversation_get`
  (id + optional query - `tools/conversation_get.ts:231-233`), and
  the `wiki` COMBINATION tool with `op: 'get'`
  (`tools/wiki.ts:561-585` - there is NO `wiki_get` tool; wiki's
  verbs merged into one tool, and its save/delete ops also carry ids
  and must not read as lookups). The note only nominates; the model
  looks up.
- **D3 - Keep similarity; suppression FIRST, then floor, then
  top-k.** Render order is fixed and observable: (1) drop hits the
  transcript-scan suppression (D4) says are still in view - so a
  suppressed hit never wastes a slot and fresher lower-ranked hits
  backfill; (2) drop hits below the per-kind score floor; (3) cut at
  the per-kind top-k. The k values are the existing constants
  (`CONTEXT_MEMORY_LIMIT 6`, `CONTEXT_CONVERSATION_LIMIT 5`,
  `CONTEXT_WIKI_LIMIT 3`, `context-recall.ts:58-64`).
  **Similarity plumbing:** the memory RPC gains a raw-cosine return
  column (an edit on `search_memories_by_embedding`,
  `schema.sql:5288+`) so all three
  layers floor on the same raw measure - NOT the boosted score (its
  confidence bias would confound a shared floor). The edit DEPENDS on
  the drop-if-exists lines at `schema.sql:5282-5283` running first:
  PostgreSQL rejects return-type changes via CREATE OR REPLACE
  (RETURNS TABLE columns are named OUT parameters), so those drops
  are what make the column addition legal; existing callers tolerate
  the extra column. The floors are NEW
  numbers - there is no in-repo relevance-floor precedent
  (`FIRE_SCORE_FLOOR = 0.01`, `samskara-format.ts:101`, is a dust
  filter for retired samskaras, not a relevance bar). Initial values,
  explicitly structural judgment pending calibration QA: memory 0.35,
  conversation 0.30, wiki 0.30 cosine. **Non-semantic hits** (memory
  ILIKE fallback, `context-recall.ts:424-438`; conversation
  exact-title arm, `:456-468`) carry no similarity: they are EXEMPT
  from the floor (the exact-title arm exists for short queries where
  semantic search may find nothing), still subject to suppression and
  top-k, and ordered AFTER scored hits within their kind.
- **D4 - Dedup: the transcript IS the ledger (Jeff).** No new column,
  no cross-turn server state. Every drill-down call is already
  persisted in the transcript: the assistant row's `tool_calls` carry
  `{id, type: 'function', function: {name, arguments: JSON-string}}`
  (`getStreamingResponse.ts:2131-2138`), the following `tool` row
  carries the result, and terminal assistant rows' `usage.prompt_tokens`
  records the context size at terminal commit (`:1458`).
  **Data source:** the in-memory history (`PrimingMessage` =
  role + content only, `priming.ts:98-101`) carries neither
  tool_calls nor usage - the suppression scan reads PERSISTED
  messages rows via the admin client the pipeline already holds
  (one bounded read: the thread's assistant rows' tool_calls + usage,
  newest-first, HARD-CAPPED at the 200 newest rows - the
  threshold-crossing stop is client-side, so without the SQL cap a
  long thread pays an unbounded read inside the window this plan
  exists to save; own-thread rows only - fork-inherited prefixes are
  out of scope). **Acted-on is decided by the CALL, not the result:**
  a drill-down whose lookup FAILED (`found: false`) still counts -
  the model saw the outcome either way; the threshold re-nominates
  it in due time. **Distance math:** current context size (the newest
  assistant row WITH usage) minus the prompt tokens of the first
  assistant row WITH usage after the drill-down result. Multi-round
  tool chains' intermediate rows never gain usage (only the terminal
  commit writes it, `:1458` vs `persistRoundAssistantRow:2123-2139`)
  - scanning to the first usage-bearing row overstates distance
  slightly, which fails toward re-exposure (the intended bias).
  Missing usage entirely: distance zero is the SUPPRESS branch, so
  unknown/negative distance is instead treated as PAST the threshold
  (re-nominate; a shrinking context fails toward re-exposure).
  **Suppression rule:** acted-on (a matching drill-down call:
  `name === 'memory_get' | 'conversation_get'` with `args.id`, or
  `name === 'wiki'` with `args.op === 'get'` - save/delete ops carry
  ids too and never count) AND distance under `RECALL_REREPORT_FRACTION
  (0.35) x contextWindow` -> suppressed from the note (the content is
  still in view at its original position); distance past the threshold
  -> re-nominated; never acted on -> always nominated - the ephemeral
  note is the item's only exposure and does not accumulate, so there
  is nothing to double-report; re-nominating until acted on IS the
  periodic re-exposure. **The window's path:** the registry is
  browser-only (unimportable from the served Deno runtime), so the
  BROWSER passes the active profile's `contextWindow` in the priming
  inputs (the same pattern as `intuitionModelId`); absent input falls
  back to a conservative 128000 - a smaller window shrinks the
  threshold and fails toward re-exposure.
- **D5 - Label/body enrichment (Jeff).** Memory hits: body truncated
  to 240 chars (structural judgment - roughly two sentences) with the
  memory id appended for `memory_get` lookup. Conversation hits:
  title + their `excerpt` (returned by the search RPC,
  `schema.sql:7267`). Wiki hits: title only - the `wiki_articles` row
  carries no summary text (verified: `schema.sql:12034-12050`; if the
  row grows one, the renderer can take it). A hit with no optional
  text renders a bare title - the title plus kind IS the nomination;
  the renderer never skips a hit that cleared D3.
- **D6 - Ledgers.** No reported-ids ledger column exists or is added
  - D4's transcript-as-ledger needs none. The FOLLOW-UP ASK ledger
  (`stampFollowupLedger`, `context-recall.ts:234`) is a different
  mechanism with its own surfacing budget and stays stamped as today.
  An empty candidates list (all hits suppressed or below floor) stays
  a valid cached negative; the round still writes the payload so the
  same-round debounce holds.
- **D7 - Payload v3.** `ContextRecallPayload.v` bumps to 3 in BOTH
  mirrors (server `context-recall-payload.ts` AND browser
  `src/lib/context-recall/types.ts:152` - the lockstep mandate); the
  coercers accept ONLY v3 - any prior-version cache coerces to null,
  which downgrades the thread to a cold fire (one recompute under v3;
  no v2 payload is served or partially migrated; v1 payloads predate
  the smoothing round and are likewise rejected). **v3 citations:**
  the rows stay `{index, kind, id, label}` per rendered candidate -
  the modal's citation panel lists them as the candidate links; the
  note body carries NO `^N^` markers, so the panel's orphan-ref logic
  no-ops (the panel shows the candidate list, not inline anchors).
- **D8 - Coordination (Jeff):** another session is rewriting the
  docs; the doc step is BLOCKED until Jeff signals the rewrite has
  landed in main. The branch is already based on the landed tip
  (c4c6f6a5, the legibility round two). Docs are written LAST,
  against the rewrites.
- **D9 - The escalation path if scans dominate (shelved HNSW).**
  The bet this plan makes: removing smoothing (corpus-independent,
  measured tail) brings the pipeline inside the window on the local
  corpus. If step 0's gather line shows the GATHER ALONE exceeding
  the window even after this change, the next lever is the recorded
  no-HNSW decision (`schema.sql:477`) - an HNSW index with high
  ef_search on `thread_chunks`/`memories` embeddings, reversing the
  "exact scan at this corpus size" call. That is Jeff's deliberate
  prior decision to revisit with corpus evidence, not part of this
  plan.

## PLAN

0. Observability first: add a gather-stage INFO line
   (`context-recall gather complete`, elapsedMs + per-layer counts)
   after the gather resolves (call at `context-recall.ts:182`, insert
   after the `:188` abort check) - info level so the default serve
   log shows it.
1. `context-recall.ts`: gather functions keep `similarity` (and the
   memory layer's RPC gains its raw-cosine column); delete the
   smoothing call block (`:190-223`); render the candidates block
   (persisted-transcript suppression -> floor -> top-k -> render;
   follow-ups block appended); payload v3.
2. `supabase/schema.sql`: `create or replace` the memory search RPC
   with the raw-similarity return column
   (`schema.sql:5288+`).
3. Browser mirror: `src/lib/context-recall/types.ts` - payload type
   v3 + coercer version bump (the lockstep mandate,
   `context-recall-payload.ts:5-13`); the priming inputs gain the
   active profile's `contextWindow` (browser computes and passes it).
4. `context-recall-smoothing.ts`: DELETE (its render helpers move
   into `context-recall.ts`); the system prompt, model constant, and
   the toolComplete call go; `tests/context-recall-smoothing.test.ts`
   is rewritten against the moved helpers (or deleted where it only
   tested the deleted call).
5. `src/screens/Recall.svelte` (the modal; it lives under
   `src/screens/`, NOT `src/components/` - only `RecallEntry.svelte`
   is there) + the citation panel (`RecallEntry.svelte:54-89`) render
   the v3 shape; adjust copy only if it lies.
6. Tests: payload coerce v2->v3 (both mirrors); suppression scan
   (drill-down match incl. wiki op=get vs save; distance math; the
   no-usage-before-terminal rule; missing-usage edge); renderer
   (floors, top-k, truncation, bare-title, non-semantic exemption);
   orchestration (no smoothing stub, candidates-block shape). The v3
   bump ALSO breaks fixtures the step must pre-name:
   `tests/recall.test.ts:25` (typed `v: 2` fixture),
   `tests/thread-buckets.test.ts:128-142` (fixture must pass the
   coercer), `tests/diagnostic-pills.test.ts:12,126` (stale `as
   never` fixtures), `priming-orchestration.test.ts:97`,
   `priming-payloads.test.ts:124,129` (server mirrors).
7. Docs (LAST, after Jeff's signal): `context-recall.md` +
   `prompt-augmentation.md` + `followups.md` (its `:100` pointer at
   the deleted smoothing file) against the rewrites; QA use-case
   execution + results rows (context-recall-priming.md) at
   completion.

## RISKS

- **The threshold replaces the model's relevance judgment.** A
  miscalibrated floor ships noise (or silence). Mitigation: the D2
  framing - the chat model re-judges every candidate; the floors'
  calibration QA is the follow-up dial. Initial values are pinned in
  D3 as explicit structural judgment.
- **Prose bridging is lost** (accepted - Jeff: "understood on the
  loss-of-first-person-narrative").
- **Registry `contextWindow` is advisory** (backend may differ) - the
  threshold is a heuristic; wrong-by-a-factor windows only shift
  re-report timing. The browser-passed value falls back to 128000
  when absent.
- **If the GATHER alone still exceeds the window after smoothing's
  removal** (the scan-cost curve, Jeff's corpus hypothesis): the note
  degrades exactly as today (cached payload / late persist), and the
  measured gather line from step 0 is the evidence that escalates
  D9's HNSW decision. This plan does not block on that outcome.

## VERIFICATION

- `mise run functions-test` + full `mise run check` (exit code read
  directly).
- **Timing assertion (the point of the plan):** post-change, the
  recall pipeline's `elapsedMs` on the local stack must land UNDER
  the 12s window on a normal turn - read from the serve log. The
  step-0 gather line attributes any miss: gather-over-window is the
  D9 escalation trigger.
- Local stack QA: turn with hits (checklist + candidates-block shape
  on the wire), suppression across the token threshold (backdate a
  drill-down call's consuming row or forge its usage via dev-sql so
  the distance crosses the threshold), empty-note turn, modal
  renders v3 payloads (the browser coercer bumped - without it the
  modal silently shows nothing).
- Use-case results rows appended (docs/qa/use-cases/
  context-recall-priming.md) - after the docs hold-off lifts.
