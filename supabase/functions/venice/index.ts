// The `venice` edge function - the single deployed function that wraps our
// Venice.ai calls (Supabase's "fat function" guidance: few large functions,
// not many small). It routes internally by trailing path segment:
//   /embed     - browser-triggered, one vector for a search query or (legacy)
//                a single backfill row. Authenticated as the calling user.
//   /usage-analytics - browser-triggered, the account-wide per-model billing
//                roll-up behind the Settings Usage pane's chart. One cached
//                Venice response, no paging. Authenticated as the calling user.
//   /key-usage - browser-triggered, trailing-seven-day spend for the ONE key
//                this function calls Venice with - the per-key figure
//                /usage-analytics cannot give, since Venice bills per account.
//                Authenticated as the calling user.
//   /backfill  - cron-triggered (pg_cron -> pg_net), drains pending embeddings
//                across every table server-side. Service-role only. Acks
//                {accepted: true} immediately and drains detached (the
//                sweepHandler shape) - see runBackfillTick for the batch
//                sizing and why the drain cannot ride the response.
//   /text-parser - browser-triggered, forwards a multipart file upload to
//                  Venice's /augment/text-parser. Bug-driven: browser direct
//                  calls were CORS-rejected on non-image files; the function
//                  fixes both the chat-attachment and Library-upload paths.
//   /image-generate - browser-triggered, forwards a prompt + options to
//                     Venice's /image/generate. The generate_image tool calls
//                     it; the function pins variants=1/return_binary=false
//                     so the response is a single base64 image ready for the
//                     attachments path.
//   /decisions - browser-triggered, thin proxy for Venice's POST /decisions
//               (beta decision models): evaluates a state against typed
//               questions and relays the structured answers verbatim. The
//               body is shaped and coerced by the caller; this route just
//               attaches the shared key and forwards.
//
// The handlers are intentionally thin: request/response shaping, the Venice
// call, and the backfill orchestration live in ../_shared/* (pure, unit-tested
// offline). This file owns only the glue - CORS, routing, auth, sourcing the
// shared key, and error mapping.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  veniceDecision,
  veniceExtractText,
  veniceFetchModels,
  veniceFetchUsageAnalytics,
  veniceFetchKeyUsage,
  veniceGenerateImage,
  VeniceError,
  type VeniceModelType,
} from '../_shared/venice.ts';
import { EMBED_SOURCES } from '../_shared/embed-input.ts';
import {
  runBackfill,
  EMBEDDING_MODEL,
  type BackfillDeps,
} from '../_shared/backfill.ts';
import { localEmbed } from '../_shared/local-embed.ts';
import {
  resolveStreamContext,
  type StreamEnvelope,
} from './stream-probe.ts';
import {
  assertModelWithinCap,
  coercePriceCaps,
  type ModelPriceCaps,
} from '../_shared/price-cap.ts';
import { getStreamingResponse } from './getStreamingResponse.ts';
import { inlineAttachmentImages } from './inline-images.ts';
import { retryWikiThread, runWikiSweepTick } from './agents/wiki.ts';
import { runDigestSweepTick } from './agents/digest.ts';
import { runRulesCaptureSweepTick } from './agents/rules_capture.ts';
import { runRulesJudgmentTick } from './agents/rules_judgment.ts';
import { runWikiManualUpdate } from './agents/wiki_manual.ts';
import { dispatchFeedbackOp } from './tools/feedback-ops.ts';
import type { ToolContext } from './performToolCall.ts';
import { runWikiRecordsSweepTick } from './agents/wiki_records.ts';
import { runReflectionSweepTick } from './agents/reflection.ts';
import { runCurationSweepTick } from './agents/curation.ts';
import { runBiasSweepTick } from './agents/bias.ts';
import { runSamskaraSweepTick } from './agents/samskara.ts';
import { runIntentMintSweep } from './agents/intent.ts';
import { runIntentEmploymentSweepTick } from './agents/intent_employment.ts';
import { runSamskaraEvaluationSweepTick } from './agents/samskara_evaluation.ts';
import { runSamskaraBackfillSweepTick } from './agents/samskara_backfill.ts';
import {
  runWikiLibrarianManual,
  runWikiLibrarianSweepTick,
} from './agents/wiki_librarian.ts';
import { runRemManual, runRemSweepTick } from './agents/rem.ts';
import {
  runDeepSleepManual,
  runDeepSleepSweepTick,
} from './agents/deep_sleep.ts';
import { createAgentProgressPublisher } from '../_shared/agent-progress.ts';
import { persistManualRunOutcome } from '../_shared/manual-run-outcome.ts';
import { createEdgeLogger } from '../_shared/edge-log.ts';
import {
  isBlockedModelId,
  stripBlockedCatalogEntries,
} from '../_shared/blocked-models.ts';
import { isServiceRole } from '../_shared/service-role-auth.ts';
// MCP integration surface. Pure OAuth/transport helpers in
// ./mcp/oauth.ts (fetch-injectable, unit-testable) per-user token
// storage in ./mcp/token-store.ts (b-strict service-role), and the
// per-tool-call dispatcher (used by performToolCall) lives there too.
import { dispatchMcpRoute } from './mcp/handlers.ts';
import { runMcpCatalogRefreshTick } from './mcp/catalog-refresh.ts';
// Side-effect import: every tool module under ./tools/ calls
// registerTool() at module-load via this barrel, populating the
// performToolCall registry before the first /stream request lands.
import './tools/index.ts';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Backfill tunables. One invocation processes at most BACKFILL_MAX_ROWS rows or
// runs for at most BACKFILL_TIME_BUDGET_MS, whichever comes first, then stops;
// the every-minute cron tick resumes from the same claim state.
//
// The row cap is sized against the edge runtime's 2s CPU-time budget per
// isolate, and the sizing assumes a COLD isolate: a tick that spends ~1s of
// CPU crosses the isolate's 50% retirement line, so consecutive ticks never
// share a warm isolate and every tick pays the bundle parse plus the
// gte-small ONNX session load before the first inference. With local
// inference (Supabase.ai.Session) at ~100-180ms of CPU per embed call, 6
// rows fit under the budget with margin.
//
// A larger cap is not free throughput: past 2s of CPU the isolate is
// terminated mid-batch and the caller gets HTTP 546 WORKER_RESOURCE_LIMIT.
// This is the project's only every-minute cron route, so a per-minute 546
// cadence reads as "the cron fleet is dying" in net._http_response even
// while the drain keeps landing rows (each save commits before the kill).
// A rare overshoot - one unusually slow inference run - is still safe: the
// claim TTL expires the unfinished rows and the next tick re-claims them.
// The cap exists so the overshoot is the exception, not the cadence.
//
// BACKFILL_TIME_BUDGET_MS is the outer wall-clock bound (a slow model load,
// an RPC stall); the row cap binds first on a healthy tick.
const BACKFILL_MAX_ROWS = 6;
const BACKFILL_TIME_BUDGET_MS = 30_000;
const ROW_CLAIM_TTL_SECONDS = 120;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

/**
 * Build a service-role Supabase client from the env the edge runtime injects.
 * The service role bypasses RLS, which is what lets the function read the shared
 * app_config key and run the global (cross-member) backfill RPCs. Returns null
 * when the env is missing so callers can turn that into a 503.
 */
function adminClient(): SupabaseClient | null {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, { auth: { persistSession: false } });
}

/**
 * Read the project-global shared Venice key from app_config using the service
 * role (app_config has only an authenticated-read policy and no write policy;
 * the service role bypasses RLS). Returns null when the row is unseeded.
 */
async function readVeniceKey(admin: SupabaseClient): Promise<string | null> {
  const { data, error } = await admin
    .from('app_config')
    .select('venice_api_key')
    .eq('id', true)
    .maybeSingle();
  if (error || !data) return null;
  const key = (data as { venice_api_key?: string | null }).venice_api_key;
  return typeof key === 'string' && key.length > 0 ? key : null;
}

/**
 * Read the project-global model price caps from app_config (service role;
 * same access model as readVeniceKey). An unseeded row or absent columns
 * coerce to all-null caps, which the price-cap check treats as "no
 * ceiling" and short-circuits before any catalog fetch.
 */
async function readPriceCaps(admin: SupabaseClient): Promise<ModelPriceCaps> {
  const { data } = await admin
    .from('app_config')
    .select('max_input_usd_per_m, max_output_usd_per_m')
    .eq('id', true)
    .maybeSingle();
  return coercePriceCaps(data ?? {});
}

// Handler preambles. Every route needs the admin client, and the
// Venice-proxy routes additionally need the shared key; both
// failures map to the same 503s everywhere. The `| Response` return
// lets call sites stay two lines (`if (x instanceof Response) return
// x`) instead of repeating the error mapping per handler.

/** Admin client or the 503 every handler returns when env is missing. */
function requireAdmin(): SupabaseClient | Response {
  const admin = adminClient();
  if (!admin) return json({ error: 'function env missing SUPABASE_* secrets' }, 503);
  return admin;
}

/** Admin client + shared Venice key, or the matching 503. */
async function requireVeniceEnv(): Promise<
  { admin: SupabaseClient; apiKey: string } | Response
> {
  const admin = requireAdmin();
  if (admin instanceof Response) return admin;
  const apiKey = await readVeniceKey(admin);
  if (!apiKey) {
    return json({ error: 'no Venice key configured (app_config unseeded)' }, 503);
  }
  return { admin, apiKey };
}

/**
 * Pull the authenticated user id from the request's bearer JWT.
 * Returns null when the bearer is absent, malformed, or carries no
 * `sub` claim. Same trust assumption as isServiceRole: the gateway's
 * verify_jwt has already validated the signature, so reading the
 * payload directly is safe. The streaming function lives or dies on
 * this id - every downstream DB write filters by it.
 */
function userIdFromJwt(req: Request): string | null {
  const auth = req.headers.get('Authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const payload = JSON.parse(atob(b64)) as { sub?: unknown };
    return typeof payload.sub === 'string' && payload.sub.length > 0
      ? payload.sub
      : null;
  } catch {
    return null;
  }
}

/**
 * Hand off a promise to the Edge runtime so it continues executing
 * after the response returns. Wrapped to make local-runtime calls
 * (Deno without the Supabase edge globals, e.g. inside tests) a
 * no-op fallback: the promise still resolves, it just isn't watched
 * by a runtime. In production this is the load-bearing piece that
 * lets the streaming function survive the browser disconnect.
 */
function edgeWaitUntil(promise: Promise<unknown>): void {
  const er = (globalThis as {
    EdgeRuntime?: { waitUntil?(p: Promise<unknown>): void };
  }).EdgeRuntime;
  if (er && typeof er.waitUntil === 'function') {
    er.waitUntil(promise);
    return;
  }
  // Locally: keep a reference so the rejection isn't lost; the
  // top-level catch on getStreamingResponse handles failure modes,
  // but a stray rejection here surfaces during tests.
  promise.catch(() => {
    /* errors are surfaced via the END event on the channel */
  });
}

interface EmbedRequestBody {
  input?: string;
  model?: string;
}

async function handleEmbed(req: Request): Promise<Response> {
  let body: EmbedRequestBody;
  try {
    body = (await req.json()) as EmbedRequestBody;
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }
  if (!body.input) {
    return json({ error: 'body must include `input`' }, 400);
  }

  // Local inference via the built-in gte-small model. No API key or
  // Venice env needed - the model is pre-bundled in the edge runtime.
  // The browser still sends `model` in the body for backward compat;
  // the server ignores it since the model is fixed to EMBEDDING_MODEL.
  try {
    const embedding = await localEmbed(body.input);
    // Wrap in the OpenAI-compatible { data: [{ embedding }] } shape the
    // browser's veniceProxyApi.embed expects (see venice-proxy.ts).
    return json({ data: [{ embedding }] });
  } catch (err) {
    return json({ error: (err as Error).message }, 500);
  }
}

interface UsageAnalyticsRequestBody {
  startDate?: string;
  endDate?: string;
}

/**
 * Browser-triggered proxy for GET /billing/usage-analytics. The Usage pane
 * fetches this once and reads the pre-aggregated per-model roll-up Venice
 * computes server-side - one cached response in place of the multi-page walk
 * over the per-request /billing/usage ledger this route used to proxy.
 * Authenticated as the calling user: the gateway's verify_jwt has already
 * validated the session JWT (same model as /embed, no service-role check).
 * Venice reports billing per ACCOUNT, not per API key: the response covers
 * every key on the account plus Venice web-app usage, not just the shared key
 * this function calls with. No Venice billing endpoint accepts a key filter,
 * and the per-request ledger carries no key id on its rows, so the pane cannot
 * narrow this to our key. Any project member therefore sees the whole
 * account's usage - consistent with the shared-key trust model.
 *
 * Relays Venice's JSON verbatim; the browser (src/lib/usage.ts) picks out and
 * coerces the `byModel` slice, keeping this a thin passthrough with no
 * UsageModelBucket knowledge. POST from the browser (functions.invoke is always
 * POST) even though the upstream call is a GET.
 */
async function handleUsageAnalytics(req: Request): Promise<Response> {
  let body: UsageAnalyticsRequestBody;
  try {
    body = (await req.json()) as UsageAnalyticsRequestBody;
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }

  const env = await requireVeniceEnv();
  if (env instanceof Response) return env;
  const { apiKey } = env;

  try {
    const result = await veniceFetchUsageAnalytics({
      apiKey,
      params: { startDate: body.startDate, endDate: body.endDate },
    });
    return json(result);
  } catch (err) {
    if (err instanceof VeniceError) {
      // Mirror handleEmbed: surface Venice's 429 as a 429 so the browser can
      // back off; everything else collapses to 502 (bad upstream).
      return json({ error: err.message, kind: err.kind }, err.kind === 'rate_limit' ? 429 : 502);
    }
    return json({ error: (err as Error).message }, 500);
  }
}

/**
 * Browser-triggered proxy for GET /api_keys, reduced to the spend of the one
 * key this function calls Venice with. Backs the Usage pane's headline figure -
 * the "what has nak actually cost" number that /billing/usage-analytics cannot
 * answer, because Venice reports billing per account and offers no key filter.
 *
 * Unlike the sibling routes this does NOT relay Venice's body: /api_keys lists
 * every key on the shared account, and publishing that inventory to every
 * project member is too high a price for one number. veniceFetchKeyUsage picks
 * our row server-side (matching on the key's last six characters, the only
 * whoami handle Venice gives) and returns just its trailing-seven-day spend.
 *
 * Responds 200 with a null body when the key cannot be identified - a
 * legitimate outcome, not an error, and the pane renders it as a short note in
 * place of the figure. Authenticated as the calling user, same as
 * /usage-analytics: the gateway's verify_jwt has already validated the session
 * JWT. POST from the browser (functions.invoke is always POST) even though the
 * upstream call is a GET; no request body is read.
 */
async function handleKeyUsage(): Promise<Response> {
  const env = await requireVeniceEnv();
  if (env instanceof Response) return env;
  const { apiKey } = env;

  try {
    const result = await veniceFetchKeyUsage({ apiKey });
    return json(result);
  } catch (err) {
    if (err instanceof VeniceError) {
      // Mirror handleUsageAnalytics: 429 stays a 429 so the browser can back
      // off, everything else collapses to 502 (bad upstream). A 401 here means
      // the shared key is INFERENCE-typed rather than ADMIN - /api_keys is
      // ADMIN-only - and lands as a 502 the pane shows against the headline
      // alone, leaving the per-model chart below it working.
      return json({ error: err.message, kind: err.kind }, err.kind === 'rate_limit' ? 429 : 502);
    }
    return json({ error: (err as Error).message }, 500);
  }
}

/**
 * Browser-triggered proxy for GET /models?type=<text|image>. The Settings
 * model picker fetches this to populate the per-tier/vision dropdowns
 * (type=text, the default) and the image-generation picker (type=image)
 * with the live Venice catalog. Authenticated as the calling user (the
 * gateway's verify_jwt has already validated the session JWT - same model
 * as /usage, no service-role check); the catalog is account-agnostic, so
 * any project member sees the same list against the one shared key.
 *
 * The `type` rides in the POST body and is clamped to a closed set here
 * so an arbitrary value never reaches Venice; an unknown/absent value
 * falls back to 'text'.
 *
 * One server-side edit before relay: blocked model entries
 * (../_shared/blocked-models.ts) are stripped from the catalog, so no
 * picker - current or stale client - is ever offered one. Everything
 * else relays verbatim; the browser (src/lib/models/catalog.ts for
 * text, image-catalog.ts for image) flattens and coerces it, keeping
 * this handler free of CatalogModel knowledge. POST from the browser
 * (functions.invoke is always POST) even though the upstream call is a
 * GET.
 */
async function handleModels(req: Request): Promise<Response> {
  const env = await requireVeniceEnv();
  if (env instanceof Response) return env;
  const { apiKey } = env;

  // Body is optional - absent/garbage means the default text catalog.
  let type: VeniceModelType = 'text';
  try {
    const body = (await req.json()) as { type?: unknown };
    if (body?.type === 'image' || body?.type === 'inpaint' || body?.type === 'upscale') {
      type = body.type;
    }
  } catch {
    // No JSON body posted; keep the 'text' default.
  }

  try {
    const result = await veniceFetchModels({ apiKey, type });
    return json(stripBlockedCatalogEntries(result));
  } catch (err) {
    if (err instanceof VeniceError) {
      return json({ error: err.message, kind: err.kind }, err.kind === 'rate_limit' ? 429 : 502);
    }
    return json({ error: (err as Error).message }, 500);
  }
}

/**
 * Browser-triggered relay for POST /decisions, the beta decision-model
 * endpoint. Shape checks up front, shared-key relay, and the sibling
 * error mapping (429 with retryAfterMs, 502 with the upstream cause
 * logged, 500 unexpected). The caller owns the body shape
 * (model, state, questions) and the answer coercion - the helper and
 * this handler inspect nothing, so beta wire drift surfaces as an
 * upstream 400 instead of a coercion bug.
 */
async function handleDecisions(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'body must be a JSON object' }, 400);
  }

  // Blocked-model policy (../_shared/blocked-models.ts): a Grok id in
  // the wire body is refused before the shared key is even sourced.
  // The pickers cannot send one; this catches stale stored profiles
  // and hand-crafted calls.
  const decisionModel = (body as Record<string, unknown>).model;
  if (typeof decisionModel === 'string' && isBlockedModelId(decisionModel)) {
    return json({ error: 'model is not allowed' }, 403);
  }

  const env = await requireVeniceEnv();
  if (env instanceof Response) return env;
  const { apiKey } = env;

  try {
    const result = await veniceDecision({
      apiKey,
      body: body as Record<string, unknown>,
    });
    return json(result);
  } catch (err) {
    if (err instanceof VeniceError) {
      if (err.kind === 'rate_limit') {
        return json(
          { error: err.message, kind: err.kind, retryAfterMs: err.retryAfterMs ?? null },
          429
        );
      }
      console.error(
        `[venice/decisions] upstream failure kind=${err.kind} status=${err.status ?? 'n/a'}: ${err.message}`,
      );
      return json({ error: err.message, kind: err.kind }, 502);
    }
    console.error('[venice/decisions] unexpected error:', err);
    return json({ error: (err as Error).message }, 500);
  }
}

interface ImageGenerateRequestBody {
  model?: string;
  prompt?: string;
  negativePrompt?: string;
  stylePreset?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfgScale?: number;
  safeMode?: boolean;
  hideWatermark?: boolean;
  format?: 'webp' | 'png' | 'jpeg';
}

/**
 * Browser-triggered image-generation proxy for POST /image/generate. Mirrors
 * /embed's auth: the gateway's verify_jwt has already validated the session
 * JWT; we read the shared key from app_config via the service role. The body
 * keeps the camel-cased shape the browser's generate_image tool already uses;
 * veniceGenerateImage handles the snake_case translation Venice expects, the
 * variants=1 / return_binary=false defaults, and the content-policy header
 * check. Response is `{ imageBase64, mimeType }` ready to drop into a
 * message_attachments row.
 */
async function handleImageGenerate(req: Request): Promise<Response> {
  let body: ImageGenerateRequestBody;
  try {
    body = (await req.json()) as ImageGenerateRequestBody;
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }
  if (typeof body.model !== 'string' || typeof body.prompt !== 'string') {
    return json({ error: 'body must include `model` and `prompt`' }, 400);
  }

  // Blocked-model policy (../_shared/blocked-models.ts): the same 403
  // the chat routes give a Grok id. The image picker cannot send one;
  // this closes the direct route.
  if (isBlockedModelId(body.model)) {
    return json({ error: 'model is not allowed' }, 403);
  }

  const env = await requireVeniceEnv();
  if (env instanceof Response) return env;
  const { apiKey } = env;

  try {
    const result = await veniceGenerateImage({
      apiKey,
      model: body.model,
      prompt: body.prompt,
      negativePrompt: body.negativePrompt,
      stylePreset: body.stylePreset,
      width: body.width,
      height: body.height,
      seed: body.seed,
      steps: body.steps,
      cfgScale: body.cfgScale,
      safeMode: body.safeMode,
      hideWatermark: body.hideWatermark,
      format: body.format,
    });
    return json(result);
  } catch (err) {
    if (err instanceof VeniceError) {
      return json({ error: err.message, kind: err.kind }, err.kind === 'rate_limit' ? 429 : 502);
    }
    return json({ error: (err as Error).message }, 500);
  }
}

/**
 * Browser-triggered text extraction proxy for POST /augment/text-parser. The
 * browser cannot reach this Venice endpoint directly - Venice CORS-enables
 * chat/image/embeddings but not text-parser, which surfaced as a confusing
 * "Failed to fetch" on any non-image attachment. Forwarding through the
 * function makes the call server-side where browser CORS does not apply and
 * the shared key already lives. Authenticated as the calling user (gateway's
 * verify_jwt has already validated the session JWT - same model as /embed,
 * no service-role check).
 *
 * Multipart in, JSON out: the request body is a multipart/form-data with a
 * `file` part (Blob + filename); the response is `{ text }`. Forwarding
 * preserves the file's filename so Venice's content-type sniffing still
 * works. Failures relay through the VeniceError -> { error, kind } shape the
 * other routes use; 429 surfaces as 429, everything else collapses to 502.
 */
async function handleTextParser(req: Request): Promise<Response> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ error: 'invalid multipart body' }, 400);
  }
  const filePart = form.get('file');
  // A File satisfies Blob (it extends Blob in the browser/Deno standard), so
  // the Blob check covers both - File-ness is checked separately only to
  // recover the original filename.
  if (!(filePart instanceof Blob)) {
    return json({ error: 'body must include a `file` part' }, 400);
  }
  const filename =
    filePart instanceof File && filePart.name ? filePart.name : 'attachment';

  const env = await requireVeniceEnv();
  if (env instanceof Response) return env;
  const { apiKey } = env;

  try {
    const text = await veniceExtractText({ apiKey, file: filePart, filename });
    return json({ text });
  } catch (err) {
    if (err instanceof VeniceError) {
      return json({ error: err.message, kind: err.kind }, err.kind === 'rate_limit' ? 429 : 502);
    }
    return json({ error: (err as Error).message }, 500);
  }
}

// ---------------------------------------------------------------------------
// Fleet route factories. Every agent fleet exposes the same two route
// shapes - a cron-driven sweep and (for some) a user-triggered manual
// run - and the per-fleet variation is which tick/run function to
// call, not handler structure. The factories own the structure; each
// fleet contributes one line per route below. Fleet SEMANTICS
// (claim cadence, work-unit bounds, toggles) live with the tick/run
// functions in agents/*.ts, not here.
// ---------------------------------------------------------------------------

/**
 * Cron-driven sweep route: service-role only (pg_cron -> pg_net sends
 * the service-role bearer). The tick runs DETACHED under EdgeRuntime.waitUntil
 * and the response is an immediate `{accepted: true}`: an agent sweep
 * can outlive the HTTP window (pg_net's timeout is seconds; the local
 * gateway's is ~2.5 minutes), and a synchronous handler gets killed
 * with the dropped request - observed locally as a sweep that claimed
 * its row and died before reflecting it. Nothing reads the response
 * body anyway: pg_net ignores it, and tick outcomes reach the user's
 * Logs drawer through each fleet's edge logger.
 */
function sweepHandler(
  tick: (admin: SupabaseClient) => Promise<unknown>,
): (req: Request) => Promise<Response> {
  return async (req) => {
    if (!isServiceRole(req)) return json({ error: 'forbidden' }, 403);
    const admin = requireAdmin();
    if (admin instanceof Response) return admin;
    // Ticks are non-throwing by contract (each fleet catches and
    // folds failures into its summary), so a rejection here is an
    // infrastructure bug. No user has been claimed yet at this layer,
    // so there is no drawer to notify - the function log is the
    // surface.
    edgeWaitUntil(
      tick(admin).catch((err) => {
        console.error(
          '[sweep] tick rejected:',
          err instanceof Error ? err.message : String(err),
        );
      }),
    );
    return json({ accepted: true });
  };
}

/**
 * Factory for a user-triggered manual fleet run. The run can outlive the
 * gateway's response window (~2.5 min), so awaiting the whole pass before
 * responding would draw a gateway 504 on a long one (a librarian reading
 * conversations over a multi-round tool loop): the function finishes and
 * the edits land, but the response and the trailing terminal broadcast
 * never reach the browser. So this runs the fleet function DETACHED under
 * EdgeRuntime.waitUntil (same shape as the sweep routes and chat /stream)
 * and responds {accepted:true} immediately. The outcome can no longer
 * ride the HTTP body, so it is published as a terminal `result` event on
 * the agent-runs channel; the browser's real backstop is the in-flight
 * lease (profiles realtime), which settles the UI even if this
 * fire-and-forget broadcast is dropped.
 *
 * runId is REQUIRED: without it there is no channel to carry the result.
 * The browser mints it and subscribes to its agent-runs channel BEFORE
 * posting (the pre-subscribe rule), so the events published here are
 * never raced. The `run` adapter pulls any fleet-specific fields off the
 * parsed body; agent-level failures and in-flight collisions come back
 * inside the fleet's result union, surfaced via the `result` event.
 */
function detachedManualRunHandler(
  logSource: string,
  run: (
    admin: SupabaseClient,
    userId: string,
    body: Record<string, unknown>,
    onProgress: ((event: Record<string, unknown>) => void) | undefined,
  ) => Promise<unknown>,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const userId = userIdFromJwt(req);
    if (!userId) return json({ error: 'unauthorized' }, 401);
    const admin = requireAdmin();
    if (admin instanceof Response) return admin;

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid JSON body' }, 400);
    }
    const runId =
      typeof body.runId === 'string' && body.runId.length > 0 && body.runId.length <= 64
        ? body.runId
        : null;
    if (!runId) {
      return json({ error: 'runId is required for a detached manual run' }, 400);
    }

    const publisher = createAgentProgressPublisher(userId, runId);
    edgeWaitUntil(
      (async () => {
        let result: unknown;
        try {
          result = await run(admin, userId, body, (event) => publisher.publish(event));
        } catch (err) {
          // The fleet functions fold expected failures into their result
          // unions, so a throw here is an infrastructure bug. Surface it
          // as an error result so the browser still settles, and log it
          // to the requesting user's drawer.
          const log = createEdgeLogger(userId, logSource);
          log.error(
            'detached manual run failed unexpectedly',
            err instanceof Error ? err : new Error(String(err)),
          );
          await log.flush();
          result = { kind: 'error', error: 'internal error during manual run' };
        }
        // Persist the outcome to the profiles row BEFORE broadcasting it,
        // so a tab that reloaded mid-run can recover "what the run did"
        // even if it never sees this fire-and-forget `result` event. The
        // write produces a profiles UPDATE the client's outcome watcher
        // picks up; persist is best-effort and never blocks the broadcast.
        await persistManualRunOutcome(admin, userId, logSource, runId, result);
        // Terminal event - the outcome the HTTP body used to carry.
        publisher.publish({ kind: 'result', result });
        await publisher.flush();
      })(),
    );
    return json({ accepted: true });
  };
}

/**
 * Embeddings-backfill tick: the drain body sweepHandler detaches for the
 * every-minute cron route. Claims pending rows across every registered
 * source (EMBED_SOURCES), embeds them locally (no Venice key - see
 * _shared/local-embed.ts), and writes the vectors back through the
 * service-definer claim/save RPCs. Non-throwing by construction:
 * runBackfill folds claim/embed/save failures into its summary, so a
 * rejection at this layer is an infrastructure bug the factory's catch
 * surfaces in the function log.
 *
 * Two reasons the drain cannot ride the HTTP response. pg_net's request
 * window is seconds, and a cold tick spends ~7s loading the ONNX model
 * alone, so a synchronous handler is killed with the dropped request.
 * And nobody reads the body anyway (pg_net ignores it): per-user
 * outcomes reach the Logs drawer from inside the tick, and the drain's
 * real progress signal is the pending-embed count falling.
 */
async function runBackfillTick(admin: SupabaseClient): Promise<void> {
  // One holder id per invocation. The claim/save RPCs guard on it so an
  // overlapping invocation (a slow tick still running when the next fires)
  // can't save over a row this one claimed.
  const holderId = crypto.randomUUID();

  // Per-user drawer attribution. The claim RPCs return each row's
  // user_id; saves tally per owner so the tick can emit one
  // "embedded N item(s)" summary into each affected user's Logs
  // drawer. Keyed per source+id because ids are only unique within
  // a table.
  const rowOwner = new Map<string, string>();
  const embeddedByUser = new Map<string, number>();

  const deps: BackfillDeps = {
    claim: async (sourceIndex) => {
      const source = EMBED_SOURCES[sourceIndex];
      const { data, error } = await admin.rpc(source.claimRpc, {
        p_holder_id: holderId,
        p_ttl_seconds: ROW_CLAIM_TTL_SECONDS,
      });
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (typeof row.user_id === 'string') {
        rowOwner.set(`${sourceIndex}:${String(row.id)}`, row.user_id);
      }
      return { id: String(row.id), input: source.buildInput(row) };
    },
    embed: async (input) => {
      return await localEmbed(input);
    },
    save: async (sourceIndex, id, embedding) => {
      const source = EMBED_SOURCES[sourceIndex];
      const { data, error } = await admin.rpc(source.saveRpc, {
        p_id: id,
        p_holder_id: holderId,
        p_embedding: embedding,
        p_embedding_model: EMBEDDING_MODEL,
      });
      if (error) throw error;
      const saved = data === true;
      if (saved) {
        const owner = rowOwner.get(`${sourceIndex}:${id}`);
        if (owner) {
          embeddedByUser.set(owner, (embeddedByUser.get(owner) ?? 0) + 1);
        }
      }
      return saved;
    },
  };

  await runBackfill(deps, {
    sourceCount: EMBED_SOURCES.length,
    maxRows: BACKFILL_MAX_ROWS,
    timeBudgetMs: BACKFILL_TIME_BUDGET_MS,
  });

  // One drawer line per affected user, after the drain settles. Most
  // ticks touch nobody (queues run empty) and emit nothing.
  for (const [userId, count] of embeddedByUser) {
    const log = createEdgeLogger(userId, 'embeddings');
    log.info(`embedded ${count} item(s) in the background`);
    await log.flush();
  }
}

// The fleet routing table. One line per route; the referenced
// tick/run functions carry the fleet semantics and their doc
// comments.
// Embeddings backfill: the every-minute drain of pending vectors,
// batch-sized against the isolate CPU budget (see runBackfillTick
// above and the tunables at the top of the file).
const handleBackfill = sweepHandler(runBackfillTick);
const handleWikiSweep = sweepHandler(runWikiSweepTick);
const handleWikiRecordsSweep = sweepHandler(runWikiRecordsSweepTick);
const handleWikiLibrarianSweep = sweepHandler(runWikiLibrarianSweepTick);
const handleRemSweep = sweepHandler(runRemSweepTick);
const handleDeepSleepSweep = sweepHandler(runDeepSleepSweepTick);
// Reflection's ONLY driver: an hourly drain loop that claims and
// reflects eligible threads one at a time until the queue is empty or
// the tick's cap/budget stops it. Deliberately not tail-driven - see
// the drive-shape preamble in agents/reflection.ts.
const handleReflectionSweep = sweepHandler(runReflectionSweepTick);
// Curation catch-up drain (auto-title, thread topics, summaries,
// memory topics, recipe topics). The primary driver is the chat
// turn's waitUntil tail in getStreamingResponse; this route is
// what drains work created
// server-side (rem / deep-sleep consolidations re-queue memory tags)
// or left behind by a failed tail attempt.
const handleCurationSweep = sweepHandler(runCurationSweepTick);
const handleBiasSweep = sweepHandler(runBiasSweepTick);
const handleSamskaraSweep = sweepHandler(runSamskaraSweepTick);
// Daily intent minting sweep: per-user portfolio review that forms,
// pauses, revives, and retires the user's growth intentions from their
// descriptive layer. See agents/intent.ts.
const handleIntentMintSweep = sweepHandler(runIntentMintSweep);
// Hourly intent employment sweep: the settled-thread judge that records
// what happened with each active intention (opening/acted/reaction)
// into intent_employments - the minter's pruning telemetry. See
// agents/intent_employment.ts.
const handleIntentEmploymentSweep = sweepHandler(runIntentEmploymentSweepTick);
// Samskara evaluation sweep: the next-day retrospective judge that
// scores each fired samskara against the conversation it fired in
// (relevance-gated decay). Shadow mode in slice 1 - records verdicts
// + logs would-be health deltas, changes no health. See
// agents/samskara_evaluation.ts.
const handleSamskaraEvaluationSweep = sweepHandler(runSamskaraEvaluationSweepTick);
// Evidence-backfill sweep: the warmup-pool worker that judges each
// quarantined claim against the historical exchanges that would have
// fired it (see agents/samskara_backfill.ts and
// docs/dev/in-progress/samskara-backfill-plan.md).
const handleSamskaraBackfillSweep = sweepHandler(runSamskaraBackfillSweepTick);
// Hourly conversation-digest sweep: claims (user, local-day) pairs
// past the owner's midnight and writes one daily recap row per day.
// See agents/digest.ts.
const handleDigestSweep = sweepHandler(runDigestSweepTick);
// Hourly rules sweep: ONE cron entry, two work units (the reap
// cron's packed-statement precedent). The CAPTURE tick mines
// conversations idle 24h+ for the user's standing preferences and
// lands them as PENDING candidate rules; the JUDGMENT tick then
// autonomously triages the pending pile - retrieves the historical
// exchanges that would have fired each candidate, judges them, and
// activates/deletes/pins on the evidence (agents/rules_judgment.ts).
// The judgment tick runs whether or not capture found work: the
// judgment queue exists independent of new mining (plan D9).
async function runRulesSweepTick(admin: SupabaseClient): Promise<unknown> {
  const capture = await runRulesCaptureSweepTick(admin);
  const judgment = await runRulesJudgmentTick(admin);
  const summary = { capture, judgment };
  // Stamp the sweep's last-tick metrics onto the app_config singleton
  // for the Rules diagnostics page's "did the :21 cron run" row
  // (app_config.rules_last_sweep_*). Best-effort: the stamp reports on
  // the sweep and must never fail the sweep it reports on.
  try {
    const { error } = await admin
      .from('app_config')
      .update({
        rules_last_sweep_tick_at: new Date().toISOString(),
        rules_last_sweep_summary: summary,
      })
      .eq('id', true);
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error(
      '[rules-sweep] tick stamp failed:',
      err instanceof Error ? err.message : String(err),
    );
  }
  return summary;
}
const handleRulesCaptureSweep = sweepHandler(runRulesSweepTick);
// Daily MCP catalog refresh: re-fetches the tool catalog for every
// authorized integration using the stored (auto-refreshed) access
// token. No user interaction needed; a revoked grant marks the
// integration `expired` so the Settings UI can show a badge.
const handleMcpCatalogRefresh = sweepHandler(runMcpCatalogRefreshTick);
// All three manual fleet runs (wiki librarian, rem, deep-sleep) are
// detached: each pass can run minutes (conversation/memory reads over a
// multi-round loop) past the gateway window, so the route returns
// {accepted:true} and reports the outcome over the agent-runs channel +
// the in-flight lease.
const handleWikiLibrarianRun = detachedManualRunHandler('wiki-librarian', (admin, userId, body, onProgress) =>
  runWikiLibrarianManual(
    admin,
    userId,
    typeof body.instructions === 'string' ? body.instructions : null,
    onProgress,
  ),
);
const handleRemRun = detachedManualRunHandler('rem', (admin, userId, _body, onProgress) =>
  runRemManual(admin, userId, onProgress),
);
const handleDeepSleepRun = detachedManualRunHandler('deep-sleep', (admin, userId, _body, onProgress) =>
  runDeepSleepManual(admin, userId, onProgress),
);

/**
 * User-triggered retry of a wiki-skipped thread (the Wiki Skipped
 * panel's Retry button). Not a manual-run route: it has a required
 * threadId, no runId, and no progress channel. Authenticated as the
 * calling user; the gateway-validated id scopes every RPC the retry
 * makes. Responds with the WikiRetryResult union - agent-level
 * failures are an application outcome (kind: 'error'), not a
 * transport error, so the panel can render them without sniffing
 * status codes.
 *
 * Detached-survival: the retry claims the thread and runs the agent;
 * `edgeWaitUntil` keeps that work alive if the client disconnects
 * (a reload mid-retry), so the run finishes and the claim/skip-marker
 * settle even though this response never reaches the reloaded tab. The
 * connected client still gets the result synchronously (the same promise
 * is awaited). Liveness is recovered on the reloaded side from the
 * per-thread claim, surfaced by list_wiki_skipped_threads as `retrying`.
 */
/**
 * The admin UI's feedback surface (POST /feedback) - the third
 * consumer of the feedback ops module (the chat tool and the desk
 * CLI are the other two). Identity follows the wiki handlers'
 * pattern: userIdFromJwt -> 401 on null (including the
 * anon-key-is-a-valid-JWT-with-no-sub case) -> user-scoped work.
 * The admin allowlist is re-checked per request by the ops module's
 * gate (assertAdmin), so a family account's crafted request gets
 * the honest refusal; the tables stay zero-policy RLS - this route
 * is the ONLY browser path. POST-only: the router and CORS are
 * POST-shaped. Writer identity is 'human' (the administrator
 * typing): replies stamp author='human', filings stamp
 * filed_by='human'; transition actor stays 'account' (the ops
 * module owns that vocabulary).
 */
async function handleFeedback(req: Request): Promise<Response> {
  const userId = userIdFromJwt(req);
  if (!userId) return json({ error: 'unauthorized' }, 401);
  const admin = requireAdmin();
  if (admin instanceof Response) return admin;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }

  const ctx: ToolContext = {
    adminClient: admin,
    userId,
    threadId: null,
    signal: new AbortController().signal,
  };
  try {
    const result = await dispatchFeedbackOp(body, ctx, {
      author: 'human',
      // The thread is the reporter's status channel: a close/reopen
      // typed in the UI posts its note as a visible reply.
      postReply: true,
      // The browser only READS the desk-seen receipt: the panel's
      // detail loads and quiet refetches are the reporter reading,
      // not desk reads - stamping them would forge the receipt.
      stampDeskSeen: false,
    });
    return json(result);
  } catch (err) {
    // The ops module's throws are HONEST REFUSALS / validation
    // errors (the gate, the lost-race guard, per-op validation) -
    // application outcomes the UI renders, not transport failures.
    return json(
      { error: err instanceof Error ? err.message : 'feedback op failed' },
      400,
    );
  }
}

async function handleWikiRetry(req: Request): Promise<Response> {
  const userId = userIdFromJwt(req);
  if (!userId) return json({ error: 'unauthorized' }, 401);
  const admin = requireAdmin();
  if (admin instanceof Response) return admin;

  let body: { threadId?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }
  const threadId = typeof body.threadId === 'string' ? body.threadId : '';
  if (!threadId) return json({ error: 'threadId is required' }, 400);

  const run = retryWikiThread(admin, userId, threadId);
  // Survive a client disconnect (reload mid-retry): the same promise is
  // awaited for the connected client's response AND registered with the
  // runtime so a dropped request doesn't kill the run.
  edgeWaitUntil(run);
  const result = await run;
  return json(result);
}

/**
 * User-triggered per-article manual wiki update (the "Ask agent to
 * update" panel on Wiki.svelte). Synchronous - one non-streaming JSON
 * completion, no tool loop - so it returns the preview in the response
 * body (no runId / progress channel, unlike the librarian's detached
 * run). Authenticated as the calling user; the gateway-validated id
 * scopes the article + record reads. Responds with the
 * WikiManualUpdateResult union; parse / read failures are an
 * application outcome (kind: 'error'), not a transport error, so the
 * browser turns them into a retry banner without sniffing status codes.
 */
async function handleWikiManualUpdate(req: Request): Promise<Response> {
  const userId = userIdFromJwt(req);
  if (!userId) return json({ error: 'unauthorized' }, 401);
  const admin = requireAdmin();
  if (admin instanceof Response) return admin;

  let body: { articleId?: unknown; instructions?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }
  const articleId = typeof body.articleId === 'string' ? body.articleId : '';
  const instructions = typeof body.instructions === 'string' ? body.instructions : '';
  if (!articleId) return json({ error: 'articleId is required' }, 400);
  if (!instructions.trim()) return json({ error: 'instructions are required' }, 400);

  const result = await runWikiManualUpdate(admin, userId, { articleId, instructions });
  return json(result);
}

interface StreamRequestBody {
  threadId?: string;
  userMessageId?: string;
  /**
   * Full Venice wire body for the first round. The browser builds
   * this via buildChatBody() (src/lib/venice.ts) and ships it
   * verbatim; this route does not reshape it before getStreamingResponse
   * picks it up.
   */
  body?: Record<string, unknown>;
  /**
   * Reconnect-only flag. When true, the function does NOT start a new
   * completion - it returns the existing in-flight envelope (or a
   * no-stream marker when nothing is in flight) so the browser can
   * subscribe and observe. Set on reopen-thread / cross-device-ape paths.
   */
  reconnectOnly?: boolean;
  /**
   * Regenerate-from-here replace range: ids of the rows the new
   * completion replaces (the old assistant turn plus everything after
   * it, later user turns included). Forwarded to the terminal commit
   * RPC, which excludes them from its newer-user-message conflict
   * check and deletes them atomically with the commit. Absent on
   * plain sends.
   */
  supersededIds?: string[];
  /**
   * Destructive-edit atomic insert: the edited text that replaces
   * the old user message. When set, the commit RPC inserts it as a
   * new user message + deletes the old range in one transaction.
   */
  replaceUserMessageContent?: string;
  /**
   * Turn-entry priming inputs forwarded to getStreamingResponse's
   * priming stage. Priming runs server-side, so the browser sends these
   * inputs in the POST for that stage to consume. Absent leaves each
   * pipeline at its disabled/cold default.
   */
  priming?: {
    intuitionModelId?: string;
    intuitionPerceptionModelId?: string;
    /** Live mood snapshot for the trigger evaluator + payload stamp.
     *  Shared input: feeds BOTH pipelines' trigger evaluation and the
     *  pivot gate - send it whenever priming runs, even when
     *  `intuitionModelId` is absent. */
    intuitionMood?: { band: number; column: 'confident' | 'tentative' } | null;
    contextRecallEnabled?: boolean;
    /** The active chat model's context window (tokens) - see
     *  PrimingInputs.recallContextWindowTokens in priming.ts. */
    recallContextWindowTokens?: number;
    /** Skip the standard priming stage - set by the second-thoughts
     *  refinement turn AND quick sends (see PrimingInputs.skipPriming
     *  in priming.ts). */
    skipPriming?: boolean;
    /** The doubt note driving a refinement turn; enables the targeted
     *  read-only samskara probe (see PrimingInputs.refinementDoubtNote
     *  in priming.ts). */
    refinementDoubtNote?: string;
  };
}

// Boundary check for StreamRequestBody.supersededIds entries. The
// commit RPC takes uuid[]; a non-uuid id slipping through would not
// fail here but minutes later, as a cast error that kills an
// otherwise-good turn at terminal commit.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Browser-triggered streaming chat completion (the fresh-stream half
 * of /stream). POSTs threadId, userMessageId, and a Venice wire
 * body; the function returns the envelope synchronously and runs
 * the round chain in the background via EdgeRuntime.waitUntil. Live
 * events publish to the thread:<id>:stream Broadcast channel; the
 * row persistence happens server-side so a backgrounded mobile PWA
 * returns to find the assistant turn either complete or still in
 * flight regardless of whether the tab survived.
 *
 * Auth model: b-strict. Gateway's verify_jwt validates the session
 * JWT and the function extracts userId from the `sub` claim. Every
 * DB write is service-role; ownership is gated by the explicit
 * userId comparison against the thread row before anything starts.
 */
async function handleStreamFresh(
  req: Request,
  body: StreamRequestBody,
): Promise<Response> {
  if (typeof body.threadId !== 'string' || body.threadId.length === 0) {
    return json({ error: 'body.threadId is required' }, 400);
  }
  // userMessageId anchors the terminal commit's conflict check, so a
  // fresh stream must carry it.
  if (
    typeof body.userMessageId !== 'string' ||
    body.userMessageId.length === 0
  ) {
    return json({ error: 'body.userMessageId is required' }, 400);
  }
  if (!body.body || typeof body.body !== 'object') {
    return json({ error: 'body.body is required for fresh streams' }, 400);
  }

  const ctx = await resolveStreamContext(req, body.threadId, { json, userIdFromJwt, requireAdmin });
  if (ctx instanceof Response) return ctx;

  // A stream is already running on this thread (double-send, or a
  // second device racing the first). Hand back its envelope instead
  // of spawning a duplicate completion.
  if (ctx.inFlight) return json(ctx.inFlight);

  const apiKey = await readVeniceKey(ctx.admin);
  if (!apiKey) {
    return json({ error: 'no Venice key configured (app_config unseeded)' }, 503);
  }

  // Blocked-model policy (../_shared/blocked-models.ts): same posture
  // as the price-cap check below - a clean 403 before the stream
  // opens, never a mid-stream failure. The browser cannot send a Grok
  // id through the pickers or profile coercion; this is the server
  // backstop for a body built by anything else.
  const wireModel = (body.body as Record<string, unknown>).model;
  if (typeof wireModel === 'string' && isBlockedModelId(wireModel)) {
    return json({ error: 'model is not allowed' }, 403);
  }

  // Enforce the project-global model price cap (from app_config, seeded by
  // `mise run setup`) before opening the stream, so an over-cap model hands
  // the browser a clean 403 envelope rather than failing mid-stream. Inert
  // when no cap is configured; fails open on a catalog hiccup. Only
  // user-triggered chat is gated here - the developer-pinned agent fleet
  // and the intuition /complete path are not user model choices and stay
  // uncapped.
  try {
    await assertModelWithinCap({
      model: (body.body as Record<string, unknown>).model,
      apiKey,
      caps: await readPriceCaps(ctx.admin),
    });
  } catch (err) {
    if (err instanceof VeniceError) {
      return json({ error: err.message, kind: err.kind }, err.status ?? 403);
    }
    throw err;
  }

  // Inline owned image attachments as data URIs before the turn starts
  // (venice/inline-images.ts): the wire body's image_url parts arrive as
  // signed Storage URLs that Venice fetches server-side every round; a
  // slow or erroring fetch 400s the whole turn. The phase never throws
  // and degrades every failure to the signed URL, so the worst case is
  // the pre-inline behavior. Runs inside the synchronous envelope POST,
  // which is why it is bounded in bytes and time. After the inFlight
  // early-return and the 403 gates above, so double-sends and rejected
  // models never pay for downloads; every round and retry attempt below
  // inherits the inlined body.
  try {
    const inlined = await inlineAttachmentImages(
      ctx.admin,
      body.body as Record<string, unknown>,
      body.threadId
    );
    if (inlined.inlined > 0) {
      console.log(
        `[inline-images] inlined=${inlined.inlined} bytes=${inlined.bytesInlined}`
      );
    }
  } catch (err) {
    console.warn(
      `[inline-images] inline phase failed; images stay as signed URLs:`,
      err
    );
  }

  // Kick off the orchestrator. It owns its own AbortController (the
  // wall deadline + the control channel cancel) - the request signal
  // is NOT passed in because the request returns immediately after
  // this envelope and the orchestrator must survive that disconnect.
  // Silently drop malformed entries rather than 400ing the whole
  // request: the browser filters synthetic-row sentinels before
  // sending, so anything non-uuid here is a stray, and failing the
  // turn over it punishes the user for a value they never typed.
  const supersededIds = Array.isArray(body.supersededIds)
    ? body.supersededIds.filter(
        (id): id is string => typeof id === 'string' && UUID_RE.test(id),
      )
    : [];
  const promise = getStreamingResponse({
    apiKey,
    threadId: body.threadId,
    userMessageId: body.userMessageId,
    userId: ctx.userId,
    supersededIds,
    replaceUserMessageContent:
      typeof body.replaceUserMessageContent === 'string'
        ? body.replaceUserMessageContent
        : undefined,
    bodyTemplate: body.body as Record<string, unknown>,
    adminClient: ctx.admin,
    priming: body.priming,
    edgeWaitUntil,
  });
  edgeWaitUntil(promise);

  const envelope: StreamEnvelope = {
    channelName: ctx.channelName,
    assistantRowId: null,
    completedSoFar: '',
  };
  return json(envelope);
}

/**
 * The reconnect-only half of /stream: observe an in-flight turn
 * without starting one. Drives reopen-thread and cross-device
 * ape-mode - the caller can't know which user message the original
 * sender anchored on, so no userMessageId (or wire body) is
 * required. Returns the in-flight envelope when a stream is
 * running, or the noStreamInFlight marker so the browser renders
 * terminal state from the row instead of subscribing to a topic no
 * publisher feeds.
 */
async function handleStreamReconnect(
  req: Request,
  body: StreamRequestBody,
): Promise<Response> {
  if (typeof body.threadId !== 'string' || body.threadId.length === 0) {
    return json({ error: 'body.threadId is required' }, 400);
  }

  const ctx = await resolveStreamContext(req, body.threadId, { json, userIdFromJwt, requireAdmin });
  if (ctx instanceof Response) return ctx;

  if (ctx.inFlight) return json(ctx.inFlight);
  const envelope: StreamEnvelope = {
    channelName: ctx.channelName,
    assistantRowId: null,
    completedSoFar: '',
    noStreamInFlight: true,
  };
  return json(envelope);
}

/**
 * Wire-compat dispatcher for /stream. Fresh streams and reconnects
 * share the route (the browser flags reconnects with
 * `reconnectOnly: true` in the body), but they are two different
 * operations with different required fields and different return
 * semantics - so they are two handlers, and this shim only parses
 * the body once and picks one.
 */
async function handleStream(req: Request): Promise<Response> {
  let body: StreamRequestBody;
  try {
    body = (await req.json()) as StreamRequestBody;
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }
  return body.reconnectOnly === true
    ? handleStreamReconnect(req, body)
    : handleStreamFresh(req, body);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  // Route by the trailing path segment so a single function can host every
  // Venice endpoint. Deployed at /functions/v1/venice, so /functions/v1/venice/embed
  // lands here with a trailing `embed`.
  const route = new URL(req.url).pathname.split('/').filter(Boolean).pop();
  if (route === 'embed' && req.method === 'POST') return handleEmbed(req);
  if (route === 'usage-analytics' && req.method === 'POST') return handleUsageAnalytics(req);
  if (route === 'key-usage' && req.method === 'POST') return handleKeyUsage();
  if (route === 'models' && req.method === 'POST') return handleModels(req);
  if (route === 'backfill' && req.method === 'POST') return handleBackfill(req);
  if (route === 'wiki-sweep' && req.method === 'POST') return handleWikiSweep(req);
  if (route === 'wiki-records-sweep' && req.method === 'POST') return handleWikiRecordsSweep(req);
  if (route === 'reflection-sweep' && req.method === 'POST') return handleReflectionSweep(req);
  if (route === 'curation-sweep' && req.method === 'POST') return handleCurationSweep(req);
  if (route === 'bias-sweep' && req.method === 'POST') return handleBiasSweep(req);
  if (route === 'samskara-sweep' && req.method === 'POST') return handleSamskaraSweep(req);
  if (route === 'intent-mint-sweep' && req.method === 'POST') return handleIntentMintSweep(req);
  if (route === 'intent-employment-sweep' && req.method === 'POST') return handleIntentEmploymentSweep(req);
  if (route === 'samskara-evaluation-sweep' && req.method === 'POST') {
    return handleSamskaraEvaluationSweep(req);
  }
  if (route === 'samskara-backfill-sweep' && req.method === 'POST') {
    return handleSamskaraBackfillSweep(req);
  }
  if (route === 'digest-sweep' && req.method === 'POST') return handleDigestSweep(req);
  if (route === 'rules-capture-sweep' && req.method === 'POST') {
    return handleRulesCaptureSweep(req);
  }
  if (route === 'mcp-catalog-refresh' && req.method === 'POST') return handleMcpCatalogRefresh(req);
  if (route === 'wiki-retry' && req.method === 'POST') return handleWikiRetry(req);
  if (route === 'feedback' && req.method === 'POST') return handleFeedback(req);
  if (route === 'wiki-manual-update' && req.method === 'POST') return handleWikiManualUpdate(req);
  if (route === 'wiki-librarian-sweep' && req.method === 'POST') return handleWikiLibrarianSweep(req);
  if (route === 'wiki-librarian-run' && req.method === 'POST') return handleWikiLibrarianRun(req);
  if (route === 'rem-sweep' && req.method === 'POST') return handleRemSweep(req);
  if (route === 'rem-run' && req.method === 'POST') return handleRemRun(req);
  if (route === 'deep-sleep-sweep' && req.method === 'POST') return handleDeepSleepSweep(req);
  if (route === 'deep-sleep-run' && req.method === 'POST') return handleDeepSleepRun(req);
  if (route === 'text-parser' && req.method === 'POST') return handleTextParser(req);
  if (route === 'image-generate' && req.method === 'POST') return handleImageGenerate(req);
  if (route === 'decisions' && req.method === 'POST') return handleDecisions(req);
  if (route === 'stream' && req.method === 'POST') return handleStream(req);
  // MCP integration routes - dispatched via the handler module so
  // the router stays a thin table. The ctx carries the router
  // helpers (json, userIdFromJwt, requireAdmin, createEdgeLogger)
  // the handlers need without reaching back into this file.
  const mcpResponse = dispatchMcpRoute(route ?? '', req, {
    json,
    userIdFromJwt,
    requireAdmin,
    createEdgeLogger,
  });
  if (mcpResponse) return mcpResponse;

  return json({ error: 'not found' }, 404);
});
