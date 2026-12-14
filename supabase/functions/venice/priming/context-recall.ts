// context-recall (function-side pipeline)
//
// The cheap survey tier of context recall - the canonical implementation,
// extracted from the browser during the priming relocation. On a
// topic-boundary trigger it runs three deterministic vector searches
// across the persistent layers (memories / conversations / wiki) and
// renders the hits as the CANDIDATES BLOCK - a deterministic list of
// possibly-related items (memories verbatim, conversations and wiki as
// titled references) the orchestrator injects as a synthetic assistant
// <think> turn before the live round. There is no LLM in this pipeline;
// the chat model confirms each candidate against the user's needs
// (the block's framing tells it so) and drills down by id when it needs
// more.
//
// Why deterministic render, not LLM synthesis: an earlier design ran
// headless recall sub-agents that synthesized first-person notes - that
// synthesis hallucinated (paraphrasing a memory into a claim the store
// never made) and cost three model round-trips on every topic boundary.
// A later narrative-smoothing pass (one LLM call compressing the index
// into prose) died for latency: it sat at the pipeline's tail and blew
// the shared pregame window on real turns. The verbatim index cannot
// hallucinate and costs nothing but the searches themselves; memory
// facts ride verbatim and conversations / wiki ride as id references
// for on-demand drill-down (memory_get / conversation_get / the wiki
// tool's op=get).
//
// Service-side specifics:
//   - Embeddings go through localEmbed (Supabase.ai.Session) with no
//     API key needed; the model is pre-bundled in the edge runtime.
//   - The three searches hit the same RPCs the memory_search / wiki_search
//     tools use, called with an explicit p_user_id arg because the admin
//     client has no auth.uid().
//   - The query is derived from the in-memory history the orchestrator
//     passes (not a listMessages DB read - the orchestrator already holds
//     the turn's messages).
//   - The suppression scan (dedup) reads the PERSISTED transcript - the
//     one cross-turn state a serverless function has. See D4 in
//     docs/dev/plans/recall-candidates-plan.md.
//
// Failure model:
//   - Each search layer degrades independently inside the gather; one
//     throwing or returning nothing contributes an empty list rather than
//     failing the whole run.
//   - When every layer is empty (or every hit is suppressed) the pipeline
//     still returns a payload with note: '' so the trigger evaluator's
//     same-round debounce holds.
//   - A signal abort, or a throw outside the per-layer isolation, returns
//     null (no payload written). Caller leaves the prior cache in place.

import { type SupabaseClient } from '@supabase/supabase-js';
import { type EdgeLogger } from '../../_shared/edge-log.ts';
import {
  type ContextRecallPayload,
  type ContextRecallCitation,
} from './context-recall-payload.ts';
import {
  padEmbeddingForStorage,
} from '../../_shared/backfill.ts';
import { localEmbed } from '../../_shared/local-embed.ts';
import { selectDueFollowups } from '../../_shared/followups.ts';
// Confidence-tag classifier is single-sourced in the memory_search tool
// port; reuse it so the bands cannot drift between the tool and recall.
import { classifyMemoryConfidence } from '../tools/memory_search.ts';

// Per-layer caps. Memories ride inline so the cap also bounds injected
// token cost;
// conversations and wiki are id lists, so their caps bound how many
// drill-down candidates the model weighs.
const CONTEXT_MEMORY_LIMIT = 6;
const CONTEXT_CONVERSATION_LIMIT = 5;
const CONTEXT_WIKI_LIMIT = 3;
// Follow-ups ride inline like memories (short by construction). This
// caps the SEMANTIC matches; the date-due pull has its own cap
// (DUE_SURFACE_CAP in _shared/followups.ts).
const CONTEXT_FOLLOWUP_LIMIT = 3;

// Per-kind raw-cosine floors (D3): a semantic hit below its kind's
// floor is not nominated. Structural judgment pending calibration QA -
// there is no in-repo relevance-floor precedent (FIRE_SCORE_FLOOR is a
// dust filter, not a relevance bar). Non-semantic hits (ILIKE /
// exact-title fallbacks, similarity null) are EXEMPT: they exist for
// short queries where semantic search may find nothing.
const MEMORY_SCORE_FLOOR = 0.35;
const CONVERSATION_SCORE_FLOOR = 0.3;
const WIKI_SCORE_FLOOR = 0.3;

// Re-report threshold (D4): a drill-down item stays suppressed until
// this fraction of the model's context window has scrolled past since
// its lookup. Jeff's number - attention distance, not wall time.
const RECALL_REREPORT_FRACTION = 0.35;

// Fallback context window when the browser passes none (D4): small
// enough that the threshold fails toward re-exposure.
const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;

// Memory bodies ride the note verbatim, truncated here (D5): a hit
// carries its id for memory_get lookup, so the cap bounds window cost
// without hiding the item. ~Two sentences.
const MEMORY_BODY_CAP_CHARS = 240;

// The suppression scan's row cap (D4): the read is client-stopped at
// the threshold crossing, but the SQL needs its own hard cap so a long
// thread cannot pay an unbounded read inside the pregame window.
const SUPPRESSION_SCAN_ROWS = 200;

// Character ceiling on the derived search query. The query is embedded by
// every layer's search; an unbounded assistant turn would blow past the
// embedding model's window. We keep the tail because the last user
// message sits at the end and carries the strongest topic signal.
const MAX_RECALL_QUERY_CHARS = 4000;

// Longest derived query the conversation layer will bother running its
// exact-title ILIKE against. That arm asks "does any thread title CONTAIN
// this query", which can only be true when the query is shorter than a
// title - it pays off on a bare opening message ("bread"), and is a
// guaranteed zero-row scan of every one of the user's threads once the
// query carries a full exchange. Thread titles are auto-generated one-
// liners (the longest in a real store measured 80 chars), so a query past
// this length cannot be a substring of any of them and the arm is skipped
// rather than run to fail. Skipping also keeps a 4000-char pattern out of
// the PostgREST request URL.
const MAX_TITLE_MATCH_QUERY_CHARS = 80;

export interface ContextIndexMemory {
  id: string;
  label: string;
  data: string;
  confidence_tag: string | null;
  // Real recorded date (ISO timestamptz). The candidates block anchors
  // the recollection on this instead of any stale "(this session)"
  // framing baked into the memory body.
  created_at: string;
  // Raw cosine vs the query embedding (the memory RPC's similarity
  // column); null on ILIKE-fallback rows - floor-exempt (D3).
  similarity: number | null;
}

export interface ContextIndexRef {
  id: string;
  title: string;
  // Raw cosine vs the query embedding; null on exact-title-arm hits -
  // floor-exempt (D3).
  similarity: number | null;
  // The best-matching chunk's text, for conversation hits (the search
  // RPC returns it); null for exact-title hits and wiki refs.
  excerpt: string | null;
}

// An open follow-up - a question the assistant saved for itself whose
// outcome it does not know. The epistemic state is computed here (not
// left to the smoothing model): 'upcoming' = the dated event hasn't
// happened yet; 'pending' = outcome unknown (date passed, or undated).
// `proactive` marks rows the date-due pull selected - they carry the
// "you've been meaning to ask" framing even without topical relevance.
export interface ContextIndexFollowup {
  id: string;
  question: string;
  context: string;
  state: 'upcoming' | 'pending';
  proactive: boolean;
  // Carried so the post-smoothing ledger stamp can increment without a
  // re-read; never rendered. 0 on semantic rows (only proactive rows
  // are ever stamped).
  surface_count: number;
}

export interface ContextIndex {
  memories: ContextIndexMemory[];
  conversations: ContextIndexRef[];
  wiki: ContextIndexRef[];
  followups: ContextIndexFollowup[];
}

interface MemoryRow {
  id: string;
  label: string;
  data: string;
  confidence: number | null;
  created_at: string;
  // Raw cosine (the memory RPC's similarity column); absent on
  // ILIKE-fallback rows.
  similarity?: number | null;
}

interface ThreadHit {
  id: string;
  title: string;
  // Raw cosine + the best chunk's text on semantic hits; absent on
  // exact-title-arm hits.
  similarity?: number | null;
  excerpt?: string | null;
}

interface WikiHit {
  id: string;
  title: string;
  similarity?: number | null;
}

export interface RunContextRecallOptions {
  admin: SupabaseClient;
  userId: string;
  threadId: string;
  history: Array<{ role: string; content?: string | null }>;
  round: number;
  mood: { band: number; column: 'confident' | 'tentative' } | null;
  nowMs: number;
  trigger: 'title' | 'mood' | 'stale' | 'cold' | 'pivot';
  // The active chat model's context window (tokens), passed by the
  // browser (the registry is Deno-unimportable). Drives the
  // re-report threshold; absent -> the conservative default.
  contextWindowTokens?: number;
  signal?: AbortSignal;
  log: EdgeLogger;
}

/**
 * Run the gather + stitch and return a fresh payload. The orchestrator
 * owns trigger evaluation, cache read, and persistence - this does not
 * do those. Returns null only when the pipeline genuinely cannot run
 * (aborted, or a throw outside the per-layer isolation); an empty note
 * is a VALID payload (note='').
 */
export async function runContextRecallPipeline(
  opts: RunContextRecallOptions,
): Promise<ContextRecallPayload | null> {
  const { round, mood, nowMs, trigger, signal, log } = opts;
  const startedAt = Date.now();
  log.info('context-recall pipeline starting', { trigger, round });

  if (signal?.aborted) return null;

  // Total safety net. gatherContextIndex isolates each search layer
  // internally, but deriveRecallQuery and the embed call outside the
  // layers can still throw. This pipeline runs on the live turn's
  // critical path, so a throw here would crash the user's chat turn
  // rather than degrade priming: any failure returns null, the caller
  // leaves the prior cache in place, and the turn proceeds with no
  // recall block.
  let index: ContextIndex;
  const gatherStartedAt = Date.now();
  try {
    index = await gatherContextIndex(opts);
  } catch (err) {
    log.warn('context-recall gather failed; skipping recall this round', err);
    return null;
  }

  if (signal?.aborted) return null;

  // The gather line the window bet is verified against (plan step 0):
  // if THIS exceeds the pregame window, the scan-cost curve wins and
  // the shelved HNSW decision (plan D9) is the escalation.
  log.info('context-recall gather complete', {
    trigger,
    round,
    memoryCount: index.memories.length,
    conversationCount: index.conversations.length,
    wikiCount: index.wiki.length,
    followupCount: index.followups.length,
    elapsedMs: Date.now() - gatherStartedAt,
  });

  // Dedup suppression (D4): the persisted transcript is the ledger.
  // A candidate whose drill-down lookup sits within the re-report
  // threshold of the current context size is still in the model's
  // view - suppressed so the note carries fresh pointers only.
  const { suppressedIds } = await scanDrilldownSuppressions(opts);

  // Candidate filters, in the contracted order (D3): suppression, then
  // the per-kind floor, then the per-kind top-k - a suppressed hit
  // never wastes a slot; fresher lower-ranked hits backfill.
  const memories = filterCandidates(
    index.memories,
    suppressedIds,
    MEMORY_SCORE_FLOOR,
    CONTEXT_MEMORY_LIMIT,
  );
  const conversations = filterCandidates(
    index.conversations,
    suppressedIds,
    CONVERSATION_SCORE_FLOOR,
    CONTEXT_CONVERSATION_LIMIT,
  );
  const wiki = filterCandidates(
    index.wiki,
    suppressedIds,
    WIKI_SCORE_FLOOR,
    CONTEXT_WIKI_LIMIT,
  );
  const filtered: ContextIndex = {
    memories,
    conversations,
    wiki,
    followups: index.followups,
  };

  // Deterministic render (D1/D2): the note IS the candidates block -
  // no smoothing model, no relevance judgment between here and the
  // wire. The think-marker preamble carries the candidate framing.
  const sources = numberRecallSources(filtered);
  const note = renderRecallNote(filtered, sources);
  const citations = citationsFromSources(sources);

  // Stamp the follow-up ask ledger only now - after the render came up
  // non-empty, i.e. this turn will actually inject it. Stamping at
  // gather time (the original shape) counted a surfacing even when the
  // smoothing call failed or returned empty, so a flaky path
  // could burn a loop's whole ask budget (MAX_UNANSWERED_SURFACINGS)
  // and expire it without the user ever being asked once. Best-effort:
  // a failed stamp costs one extra ask, never the turn.
  if (note.length > 0) {
    await stampFollowupLedger(opts, index.followups);
  }

  const payload: ContextRecallPayload = {
    v: 3,
    note,
    citations,
    computed_at_round: round,
    computed_at_band: mood?.band ?? null,
    computed_at_column: mood?.column ?? null,
    computed_at_at: nowMs,
    trigger,
  };

  // Post-filter counts tell a debugging eye which layers carried
  // signal on a given thread (and how much the suppression + floors
  // trimmed).
  log.info('context-recall pipeline complete', {
    trigger,
    round,
    memoryCount: memories.length,
    conversationCount: conversations.length,
    wikiCount: wiki.length,
    followupCount: index.followups.length,
    citationCount: citations.length,
    noteLength: note.length,
    elapsedMs: Date.now() - startedAt,
  });
  return payload;
}

/**
 * Build the search query from the turn's messages: the last user turn
 * plus the assistant response immediately before it. The previous
 * assistant turn carries the context the user's latest message is
 * responding to, which sharpens retrieval on short follow-ups ("what
 * about the second option?") that would otherwise embed to noise.
 *
 * Trailing assistant / tool rows after the last user turn are ignored -
 * we anchor on the last USER message and look backward from there.
 * Returns the empty string when there is no user turn yet.
 */
function deriveRecallQuery(
  messages: Array<{ role: string; content?: string | null }>,
): string {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx === -1) return '';

  const parts: string[] = [];
  // Nearest assistant turn with real text before the user's message.
  // Skip tool_calls-only assistant rows (empty content) - they carry no
  // readable topic signal.
  for (let i = lastUserIdx - 1; i >= 0; i--) {
    const m = messages[i];
    if (
      m.role === 'assistant' &&
      typeof m.content === 'string' &&
      m.content.trim().length > 0
    ) {
      parts.push(m.content.trim());
      break;
    }
  }
  const userText = messages[lastUserIdx].content?.trim() ?? '';
  if (userText.length > 0) parts.push(userText);

  const query = parts.join('\n\n');
  return query.length > MAX_RECALL_QUERY_CHARS
    ? query.slice(query.length - MAX_RECALL_QUERY_CHARS)
    : query;
}

/**
 * Embed the query once and run the three persistent-layer searches in
 * parallel, assembling the index. Each layer degrades independently: a
 * search that throws or returns nothing contributes an empty array
 * rather than failing the whole gather - allSettled (not Promise.all)
 * is load-bearing here, because this runs on the live turn's critical
 * path and one layer throwing must never surface as a chat-turn failure.
 */
async function gatherContextIndex(
  opts: RunContextRecallOptions,
): Promise<ContextIndex> {
  const { signal } = opts;
  const empty: ContextIndex = {
    memories: [],
    conversations: [],
    wiki: [],
    followups: [],
  };
  if (signal?.aborted) return empty;

  const query = deriveRecallQuery(opts.history);
  // No user turn yet -> nothing to search semantically. The follow-up
  // layer's date-due pull still runs: a due ask belongs at thread open,
  // which is exactly when the history may hold no user text.
  if (query.length === 0) {
    try {
      return { ...empty, followups: await gatherFollowups(opts, null) };
    } catch (err) {
      opts.log.warn('context-recall followup layer failed', err);
      return empty;
    }
  }

  // Embed once and share the vector across all three layers. A failure
  // degrades to a null embedding - the memory layer falls back to ILIKE,
  // the conversation layer to exact-title-only, and the wiki layer to
  // nothing, each independently.
  let queryEmbedding: number[] | null = null;
  try {
    const raw = await localEmbed(query);
    if (raw.length > 0) queryEmbedding = padEmbeddingForStorage(raw);
  } catch {
    // Degrade per-layer rather than failing the gather. The fallbacks
    // below each handle a null embedding.
    queryEmbedding = null;
  }

  const [memoriesR, conversationsR, wikiR, followupsR] =
    await Promise.allSettled([
      gatherMemories(opts, query, queryEmbedding),
      gatherConversations(opts, query, queryEmbedding),
      gatherWiki(opts, queryEmbedding),
      gatherFollowups(opts, queryEmbedding),
    ]);

  if (memoriesR.status === 'rejected')
    opts.log.warn('context-recall memory layer failed', memoriesR.reason);
  if (conversationsR.status === 'rejected')
    opts.log.warn(
      'context-recall conversation layer failed',
      conversationsR.reason,
    );
  if (wikiR.status === 'rejected')
    opts.log.warn('context-recall wiki layer failed', wikiR.reason);
  if (followupsR.status === 'rejected')
    opts.log.warn('context-recall followup layer failed', followupsR.reason);

  return {
    memories: memoriesR.status === 'fulfilled' ? memoriesR.value : [],
    conversations:
      conversationsR.status === 'fulfilled' ? conversationsR.value : [],
    wiki: wikiR.status === 'fulfilled' ? wikiR.value : [],
    followups: followupsR.status === 'fulfilled' ? followupsR.value : [],
  };
}

// Memory layer: vector search via search_memories_by_embedding, ILIKE
// fallback when the query couldn't be embedded. Memories ride inline
// (verbatim text cannot hallucinate).
async function gatherMemories(
  opts: RunContextRecallOptions,
  query: string,
  queryEmbedding: number[] | null,
): Promise<ContextIndexMemory[]> {
  const { admin, userId } = opts;
  let rows: MemoryRow[];
  if (queryEmbedding) {
    // Overfetch past k so the post-filters (suppression, floor) can
    // backfill - a suppressed hit never wastes a slot (D3).
    const { data, error } = await admin.rpc('search_memories_by_embedding', {
      query_embedding: queryEmbedding,
      match_limit: CONTEXT_MEMORY_LIMIT + 3,
      p_user_id: userId,
    });
    if (error) {
      // RPC failure falls back to ILIKE rather than a hard error.
      rows = await ilikeMemories(opts, query);
    } else {
      rows = (data ?? []) as MemoryRow[];
    }
  } else {
    rows = await ilikeMemories(opts, query);
  }
  return rows.map((m) => ({
    id: m.id,
    label: m.label,
    data: m.data,
    confidence_tag: classifyMemoryConfidence(m.confidence),
    created_at: m.created_at,
    // ILIKE-fallback rows carry no similarity - floor-exempt (D3).
    similarity: m.similarity ?? null,
  }));
}

// ILIKE substring fallback on label + data. RLS OFF on the admin client,
// so the user scope is an explicit user_id filter.
async function ilikeMemories(
  opts: RunContextRecallOptions,
  query: string,
): Promise<MemoryRow[]> {
  const pattern = `%${query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const { data, error } = await opts.admin
    .from('memories')
    .select('id, label, data, confidence, created_at')
    .eq('user_id', opts.userId)
    .or(`label.ilike.${pattern},data.ilike.${pattern}`)
    .order('updated_at', { ascending: false })
    .limit(CONTEXT_MEMORY_LIMIT + 3);
  if (error) throw new Error(`ilikeMemories failed: ${error.message}`);
  return (data ?? []) as MemoryRow[];
}

// Conversation layer: exact-title ILIKE plus a semantic RPC, deduped,
// with the current thread excluded so a thread never recalls itself.
async function gatherConversations(
  opts: RunContextRecallOptions,
  query: string,
  queryEmbedding: number[] | null,
): Promise<ContextIndexRef[]> {
  const { admin, userId, threadId } = opts;
  // Overfetch past k so the post-filters (suppression, floor) can
  // backfill (D3); one more for dropping the current thread.
  const limit = CONTEXT_CONVERSATION_LIMIT + 3;

  // Exact-title arm, only when the query is short enough to be a title
  // substring (see MAX_TITLE_MATCH_QUERY_CHARS). A longer query resolves
  // to an empty hit list without touching the DB, and the semantic arm
  // below carries the layer.
  const exactPromise =
    query.length <= MAX_TITLE_MATCH_QUERY_CHARS
      ? admin
          .from('threads')
          .select('id, title')
          .eq('user_id', userId)
          // Deleted (hidden) threads never surface in recall; the
          // semantic arm's RPC applies the same filter server-side.
          .eq('hidden', false)
          .ilike('title', `%${query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`)
          .order('updated_at', { ascending: false })
          .limit(limit)
      : Promise.resolve({ data: [] as ThreadHit[], error: null });

  // Ranks transcript chunks and keeps each thread's best-matching one,
  // so this layer surfaces a conversation for what was SAID in it
  // rather than only for how its title and summary read. That matters
  // most here: unlike the conversation_search tool, nothing downstream
  // gets to rephrase and retry - whatever this arm returns is what the
  // model is primed with.
  const semanticPromise = queryEmbedding
    ? admin.rpc('search_thread_chunks_by_embedding', {
        query_embedding: queryEmbedding,
        match_limit: limit,
        p_user_id: userId,
      })
    : Promise.resolve({ data: [] as unknown[], error: null });

  const [exactRes, semRes] = await Promise.all([exactPromise, semanticPromise]);
  if (exactRes.error) {
    throw new Error(`searchThreads (exact) failed: ${exactRes.error.message}`);
  }
  // A semantic failure shouldn't kill the whole layer - fall back to
  // exact-only.
  const semanticRows =
    semRes.error !== null ? [] : ((semRes.data ?? []) as ThreadHit[]);

  const out: ContextIndexRef[] = [];
  const seen = new Set<string>();
  // Semantic hits first (scored + excerpted), then the exact-title arm
  // fills remaining slots - a scored hit outranks an unscored one for
  // the same thread (D3's ordering rule).
  for (const hit of [
    ...semanticRows,
    ...((exactRes.data ?? []) as ThreadHit[]),
  ]) {
    if (hit.id === threadId) continue; // a thread should not recall itself
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    out.push({
      id: hit.id,
      title: hit.title,
      similarity: hit.similarity ?? null,
      excerpt: hit.excerpt ?? null,
    });
    if (out.length >= CONTEXT_CONVERSATION_LIMIT) break;
  }
  return out;
}

// Wiki layer: semantic-only via search_wiki_articles_by_embedding, with
// the sole-source exclusion (drop articles whose only source row is THIS
// thread, so a thread does not recall its own synthesised article).
async function gatherWiki(
  opts: RunContextRecallOptions,
  queryEmbedding: number[] | null,
): Promise<ContextIndexRef[]> {
  const { admin, userId, threadId } = opts;
  // No embedding -> no vector hits. The function-side wiki_search tool
  // likewise treats an un-embeddable query as "no wiki hits"; match that
  // simpler posture rather than an ILIKE title listing.
  if (!queryEmbedding) return [];

  // Overfetch a small constant so trimming sole-source rows rarely drops
  // below the cap.
  const fetchLimit = CONTEXT_WIKI_LIMIT + 3;
  const { data, error } = await admin.rpc('search_wiki_articles_by_embedding', {
    query_embedding: queryEmbedding,
    match_limit: fetchLimit,
    p_user_id: userId,
  });
  if (error) {
    throw new Error(`searchWikiArticlesByEmbedding failed: ${error.message}`);
  }
  const rows = (data ?? []) as WikiHit[];
  if (rows.length === 0) return [];

  // Sole-source filter: fetch the source thread ids for the candidate
  // articles and drop any whose only source is the excluded thread.
  // Articles with multiple sources (cross-thread syntheses) and orphans
  // (no source rows) both stay.
  const sourcesByArticle = await listSourceThreadIdsForArticles(
    admin,
    rows.map((a) => a.id),
  );
  const kept: ContextIndexRef[] = [];
  for (const article of rows) {
    const sources = sourcesByArticle.get(article.id);
    if (sources && sources.size === 1 && sources.has(threadId)) continue;
    kept.push({
      id: article.id,
      title: article.title,
      similarity: article.similarity ?? null,
      excerpt: null,
    });
    if (kept.length >= CONTEXT_WIKI_LIMIT) break;
  }
  return kept;
}

interface FollowupRow {
  id: string;
  question: string;
  context: string;
  relevant_after: string | null;
  last_surfaced_at: string | null;
  surface_count: number;
}

interface FollowupSemanticHit {
  id: string;
  question: string;
  context: string;
  relevant_after: string | null;
}

// Follow-up layer: the two surfacing axes of the assistant's pending
// questions (docs/dev/followups.md), unioned.
//   - Semantic: open loops matching the derived query, via
//     search_followups_by_embedding. NOT cooldown-gated - when the user
//     brings the topic up, the unresolved status is always relevant.
//   - Date-due: open loops whose relevant_after has passed, selected by
//     the pure cooldown/expiry/cap logic in _shared/followups.ts. These
//     are the proactive asks, so the gather stamps the surfacing ledger
//     (last_surfaced_at / surface_count) and lazily flips
//     policy-expired rows to 'expired'. Ledger writes are best-effort:
//     a failed stamp costs one extra ask somewhere, never the turn.
async function gatherFollowups(
  opts: RunContextRecallOptions,
  queryEmbedding: number[] | null,
): Promise<ContextIndexFollowup[]> {
  const { admin, userId, nowMs, log } = opts;
  const nowIso = new Date(nowMs).toISOString();

  // Date-due pull. RLS OFF: explicit user_id filter.
  const { data: dueData, error: dueErr } = await admin
    .from('followups')
    .select('id, question, context, relevant_after, last_surfaced_at, surface_count')
    .eq('user_id', userId)
    .eq('status', 'open')
    .not('relevant_after', 'is', null)
    .lte('relevant_after', nowIso);
  if (dueErr) throw new Error(`followups due pull failed: ${dueErr.message}`);
  const { due, expiredIds } = selectDueFollowups(
    (dueData ?? []) as FollowupRow[],
    nowMs,
  );

  // Semantic matches. Skipped without an embedding, same posture as the
  // wiki layer - the due pull above already covered the proactive axis.
  let semantic: FollowupSemanticHit[] = [];
  if (queryEmbedding) {
    const { data, error } = await admin.rpc('search_followups_by_embedding', {
      query_embedding: queryEmbedding,
      match_limit: CONTEXT_FOLLOWUP_LIMIT,
      p_user_id: userId,
    });
    if (error) {
      // Semantic failure degrades to due-only rather than killing the
      // layer - the proactive ask is the half that has no other path.
      log.warn('followups semantic search failed', error);
    } else {
      semantic = (data ?? []) as FollowupSemanticHit[];
    }
  }

  // Union, due rows first (they carry the proactive framing). The
  // epistemic state is computed here so the smoothing model never has
  // to date-math: upcoming = dated event still ahead; pending =
  // outcome unknown (date passed, or undated).
  const out: ContextIndexFollowup[] = [];
  const seen = new Set<string>();
  for (const row of due) {
    seen.add(row.id);
    out.push({
      id: row.id,
      question: row.question,
      context: row.context,
      state: 'pending',
      proactive: true,
      surface_count: row.surface_count,
    });
  }
  for (const hit of semantic) {
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    const at = hit.relevant_after ? Date.parse(hit.relevant_after) : NaN;
    out.push({
      id: hit.id,
      question: hit.question,
      context: hit.context,
      state: Number.isFinite(at) && at > nowMs ? 'upcoming' : 'pending',
      proactive: false,
      surface_count: 0,
    });
  }

  // Expiry flips at gather time - it is a policy judgment about the
  // row, not about this turn's delivery. The ASK LEDGER deliberately
  // does NOT stamp here: the pipeline stamps it after the smoothing
  // pass ships a non-empty note (see runContextRecallPipeline), so a
  // failed or empty smoothing never burns ask budget.
  if (expiredIds.length > 0) {
    const { error } = await admin
      .from('followups')
      .update({ status: 'expired', updated_at: nowIso })
      .in('id', expiredIds)
      .eq('user_id', userId)
      .eq('status', 'open');
    if (error) log.warn('followup expiry flip failed', error);
  }

  return out;
}

/**
 * Increment the ask ledger for the follow-ups the date-due pull
 * surfaced this round. Called by the pipeline only after a non-empty
 * note exists - a surfacing counts when it ships, not when it is
 * gathered. Semantic rows (proactive=false) are never stamped: topical
 * surfacing is not an ask-prompt, so it must not consume ask budget.
 * Best-effort: errors are logged and swallowed (a lost stamp costs one
 * extra ask before cooldown/expiry catches up; two devices racing the
 * read-modify-write can likewise lose an increment - accepted, not
 * worth a coordination primitive).
 */
async function stampFollowupLedger(
  opts: Pick<RunContextRecallOptions, 'admin' | 'userId' | 'nowMs' | 'log'>,
  followups: readonly ContextIndexFollowup[],
): Promise<void> {
  const proactive = followups.filter((f) => f.proactive);
  if (proactive.length === 0) return;
  const nowIso = new Date(opts.nowMs).toISOString();
  await Promise.all(
    proactive.map((row) =>
      opts.admin
        .from('followups')
        .update({
          last_surfaced_at: nowIso,
          surface_count: row.surface_count + 1,
        })
        .eq('id', row.id)
        .eq('user_id', opts.userId)
        .then(({ error }) => {
          if (error) opts.log.warn('followup ledger stamp failed', error);
        }),
    ),
  );
}

// Test-only surface: the follow-up gather/stamp split is a timing
// contract - the due pull must not consume ask budget unless a note
// actually ships - so both halves get offline coverage with a scripted
// admin client in supabase/functions/tests/followup-gather.test.ts
// (their exports ride the consolidated __test at the bottom of the
// module).

// Map article id -> set of source thread ids. Articles with no rows in
// wiki_article_sources are absent from the map (orphans). RLS OFF on the
// admin client; the wiki_article_sources rows are scoped through the
// articles' user, but we read by article id only - the candidate ids
// already came from a user-scoped RPC.
async function listSourceThreadIdsForArticles(
  admin: SupabaseClient,
  articleIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (articleIds.length === 0) return out;
  const { data, error } = await admin
    .from('wiki_article_sources')
    .select('article_id, thread_id')
    .in('article_id', [...articleIds]);
  if (error) throw new Error(`listSourceThreadIds failed: ${error.message}`);
  for (const row of (data ?? []) as Array<Record<string, unknown>>) {
    const articleId = row.article_id;
    const threadId = row.thread_id;
    if (typeof articleId !== 'string' || typeof threadId !== 'string') continue;
    const set = out.get(articleId);
    if (set) set.add(threadId);
    else out.set(articleId, new Set([threadId]));
  }
  return out;
}

// --- The candidates block (deterministic render + dedup suppression) ---

// A drill-down call recovered from a persisted assistant row.
interface DrillLookup {
  id: string;
}

interface ScanRow {
  tool_calls: unknown;
  usage: { prompt_tokens?: number } | null;
}

/**
 * The pure suppression walk over persisted assistant rows
 * (newest-first): recovers each row's drill-down lookups and pairs
 * them with the context size of the first usage-bearing row that
 * follows (the completion that consumed them). An item is suppressed
 * when its lookup's attention distance - the newest usage row's
 * prompt tokens minus the consuming row's - is under the threshold.
 * Unknown or negative distance (no usage row after the call, a
 * shrunken context) fails toward re-exposure: the item re-nominates.
 */
function suppressIdsFromRows(
  rows: readonly ScanRow[],
  threshold: number,
): { suppressedIds: Set<string>; currentContextTokens: number | null } {
  let currentContextTokens: number | null = null;
  // Prompt tokens of the first usage-bearing row after anything older
  // - the consuming completion for a drill-down found at this depth.
  let lastSeenUsage: number | null = null;
  const suppressed = new Set<string>();
  for (const row of rows) {
    const usage = row.usage?.prompt_tokens;
    if (typeof usage === 'number' && Number.isFinite(usage)) {
      if (currentContextTokens === null) currentContextTokens = usage;
      lastSeenUsage = usage;
    }
    for (const lookup of parseDrilldowns(row.tool_calls)) {
      if (lastSeenUsage === null || currentContextTokens === null) continue;
      const distance = currentContextTokens - lastSeenUsage;
      if (distance >= 0 && distance < threshold) {
        suppressed.add(lookup.id);
      }
    }
  }
  return { suppressedIds: suppressed, currentContextTokens };
}

/**
 * The suppression scan (D4): fetch the thread's persisted assistant
 * rows (tool_calls + usage) newest-first and run the suppression walk.
 * A failed read degrades to "nothing suppressed" - the note
 * over-nominates by one turn rather than under-reports.
 */
async function scanDrilldownSuppressions(
  opts: RunContextRecallOptions,
): Promise<{ suppressedIds: Set<string> }> {
  const { admin, threadId } = opts;
  const { data, error } = await admin
    .from('messages')
    .select('tool_calls, usage')
    .eq('thread_id', threadId)
    .eq('role', 'assistant')
    // Wire order (position), not wall clock - this walk reconstructs
    // the transcript the model sees, newest first.
    .order('position', { ascending: false })
    .limit(SUPPRESSION_SCAN_ROWS);
  if (error) {
    opts.log.warn('context-recall suppression scan failed; over-nominating', error);
    return { suppressedIds: new Set() };
  }
  const rows = (data ?? []) as ScanRow[];
  const windowTokens =
    opts.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
  const threshold = RECALL_REREPORT_FRACTION * windowTokens;
  return suppressIdsFromRows(rows, threshold);
}

/**
 * Recover drill-down lookups from one assistant row's tool_calls. The
 * persisted shape is `[{id, type: 'function', function: {name,
 * arguments: JSON-string}}]`; arguments are parsed per call. Real tool
 * names only: memory_get / conversation_get take an id; the wiki verbs
 * live in the `wiki` combination tool, so only `op: 'get'` counts (its
 * save/delete ops carry ids too and are not lookups).
 */
function parseDrilldowns(toolCalls: unknown): DrillLookup[] {
  const out: DrillLookup[] = [];
  if (!Array.isArray(toolCalls)) return out;
  for (const call of toolCalls) {
    if (!call || typeof call !== 'object') continue;
    const fn = (call as Record<string, unknown>).function;
    if (!fn || typeof fn !== 'object') continue;
    const f = fn as Record<string, unknown>;
    if (typeof f.name !== 'string' || typeof f.arguments !== 'string') continue;
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(f.arguments) as Record<string, unknown>;
    } catch {
      continue;
    }
    const id = args.id;
    if (typeof id !== 'string' || id.length === 0) continue;
    if (f.name === 'memory_get' || f.name === 'conversation_get') {
      out.push({ id });
    } else if (f.name === 'wiki' && args.op === 'get') {
      out.push({ id });
    }
  }
  return out;
}

/**
 * The contracted filter chain (D3): suppression first (a suppressed
 * hit never wastes a slot - lower-ranked hits backfill), then the
 * per-kind floor (skipped for non-semantic hits, whose similarity is
 * null and which exist for short queries semantic search can miss),
 * then the top-k cut.
 */
function filterCandidates<
  T extends { id: string; similarity: number | null },
>(
  hits: readonly T[],
  suppressedIds: ReadonlySet<string>,
  floor: number,
  limit: number,
): T[] {
  const out: T[] = [];
  for (const hit of hits) {
    if (out.length >= limit) break;
    if (suppressedIds.has(hit.id)) continue;
    if (hit.similarity !== null && hit.similarity < floor) continue;
    out.push(hit);
  }
  return out;
}

/** One gathered source, assigned a stable 1-based citation number. */
interface NumberedRecallSource {
  index: number;
  kind: 'memory' | 'conversation' | 'wiki';
  id: string;
  /** Memory label, conversation title, or wiki title. */
  label: string;
  /** Memory body (rides inline, truncated); null for refs. */
  body: string | null;
  /** Memory's recorded date as YYYY-MM-DD; null when unparseable / ref. */
  recordedDate: string | null;
  /** Qualitative confidence tag for memories (hedged / shaky surface a
   *  low-confidence recollection the model should qualify); null for
   *  corroborated / neutral memories and for conversation / wiki refs. */
  confidenceTag: string | null;
  /** Conversation excerpt (the best chunk's text); null elsewhere. */
  excerpt: string | null;
}

/**
 * Number the gathered index into a flat source list: memories first
 * (they ride inline with their recorded date), then conversation refs,
 * then wiki refs. The numbering is what the block's `[N]` markers and
 * the citation rows both key on, so it must be assigned once and
 * shared.
 */
function numberRecallSources(index: ContextIndex): NumberedRecallSource[] {
  const out: NumberedRecallSource[] = [];
  let n = 1;
  for (const m of index.memories) {
    out.push({
      index: n++,
      kind: 'memory',
      id: m.id,
      label: m.label,
      body: truncateMemoryBody(m.data),
      recordedDate: formatRecordedDate(m.created_at),
      confidenceTag: m.confidence_tag,
      excerpt: null,
    });
  }
  for (const c of index.conversations) {
    out.push({
      index: n++,
      kind: 'conversation',
      id: c.id,
      label: c.title,
      body: null,
      recordedDate: null,
      confidenceTag: null,
      excerpt: c.excerpt,
    });
  }
  for (const w of index.wiki) {
    out.push({
      index: n++,
      kind: 'wiki',
      id: w.id,
      label: w.title,
      body: null,
      recordedDate: null,
      confidenceTag: null,
      excerpt: null,
    });
  }
  return out;
}

/** Project numbered sources into the persisted citation rows. */
function citationsFromSources(
  sources: readonly NumberedRecallSource[],
): ContextRecallCitation[] {
  return sources.map((s) => ({
    index: s.index,
    kind: s.kind,
    id: s.id,
    label: s.label,
  }));
}

/** Cap a memory body to the note budget (D5) and flatten whitespace -
 *  chunk texts carry raw newlines that would blur the block's
 *  list structure. The id rides separately so the model can
 *  memory_get the rest. */
function truncateMemoryBody(data: string): string {
  const flat = data.replace(/\s+/g, ' ').trim();
  return flat.length > MEMORY_BODY_CAP_CHARS
    ? `${flat.slice(0, MEMORY_BODY_CAP_CHARS)}...`
    : flat;
}

// Format an ISO timestamptz into YYYY-MM-DD for temporal anchoring.
// Returns null on an unparseable value so the caller omits the date
// rather than emitting "Invalid Date". (new Date(string) is fine in
// edge code - the Date ban applies only to workflow scripts.)
function formatRecordedDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * Render the candidates block the chat model reads. Memories show
 * their recorded date inline so the model can anchor temporally, and
 * every row names its drill-down (tool + id) - the nomination is
 * actionable. Conversations ride their excerpt when the search
 * returned one.
 */
function renderCandidatesBlock(
  sources: readonly NumberedRecallSource[],
): string {
  return sources
    .map((s) => {
      if (s.kind === 'memory') {
        const when = s.recordedDate ? `, recorded ${s.recordedDate}` : '';
        // Only hedged / shaky get an inline flag; corroborated / neutral
        // read as plain facts (matches classifyMemoryConfidence's bands).
        const tag =
          s.confidenceTag === 'hedged' || s.confidenceTag === 'shaky'
            ? `, ${s.confidenceTag}`
            : '';
        return `[${s.index}] (memory${when}${tag}) ${s.label}: ${s.body ?? ''} (memory_get id: ${s.id})`;
      }
      if (s.kind === 'conversation') {
        const excerpt =
          s.excerpt !== null && s.excerpt.trim().length > 0
            ? `: "${truncateMemoryBody(s.excerpt)}"`
            : '';
        return `[${s.index}] (prior conversation) ${s.label} (conversation_get id: ${s.id})${excerpt}`;
      }
      return `[${s.index}] (wiki article) ${s.label} (wiki tool, op=get, id: ${s.id})`;
    })
    .join('\n');
}

/**
 * Render the follow-ups block. Separate from the numbered source list
 * on purpose: follow-ups carry no citations (there is no drill-down
 * tool behind them - question and context ride verbatim), and their
 * state labels ("due" / "upcoming" / "outcome unknown") are computed
 * by the gather, never inferred by the model.
 */
function renderFollowupBlock(
  followups: readonly ContextIndexFollowup[],
): string {
  return followups
    .map((f) => {
      const flag =
        f.state === 'upcoming'
          ? 'upcoming - has not happened yet'
          : f.proactive
            ? 'due - you have been meaning to ask'
            : 'outcome unknown';
      const context = f.context.trim().length > 0 ? ` (${f.context})` : '';
      return `- [${flag}] ${f.question}${context}`;
    })
    .join('\n');
}

/**
 * The full note: the candidates block plus the follow-ups block, under
 * one framing header (D2). An index with neither renders as an empty
 * string - the caller caches that as the negative result.
 */
function renderRecallNote(
  index: ContextIndex,
  sources: readonly NumberedRecallSource[],
): string {
  if (sources.length === 0 && index.followups.length === 0) return '';
  const parts: string[] = [];
  if (sources.length > 0) {
    parts.push(
      'POSSIBLY-RELATED RECALL (candidates - might be related to what the user needs; confirm each against their actual needs before acting on it, and look it up by id when you need more):',
      renderCandidatesBlock(sources),
    );
  }
  if (index.followups.length > 0) {
    parts.push(
      'OPEN FOLLOW-UPS (questions you saved to ask this user later; you do NOT know the outcomes):',
      renderFollowupBlock(index.followups),
    );
  }
  return parts.join('\n\n');
}

// Test-only surface. The suppression-scan parsing / filter / render
// helpers are internal to the pipeline; they're exposed here (not as
// production exports) so the deterministic logic can be pinned without
// a live DB. Same pattern as the smoothing file this module replaced.
export const __test = {
  gatherFollowups,
  stampFollowupLedger,
  parseDrilldowns,
  suppressIdsFromRows,
  filterCandidates,
  numberRecallSources,
  citationsFromSources,
  renderCandidatesBlock,
  renderFollowupBlock,
  renderRecallNote,
  formatRecordedDate,
};

