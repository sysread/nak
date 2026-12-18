// The `feedback-attachment-gc` edge function - the daily backstop that
// reclaims feedback-bucket objects no report row claims. The filing
// form uploads the screenshot BEFORE the report op lands (the
// client-minted-path pattern); an upload whose report op fails or is
// abandoned leaves an orphan object, and SQL can't reach Storage to
// drop it. Reports are never deleted, so upload-then-abandon is the
// only orphan source. Cron-triggered (pg_cron -> pg_net ->
// nak_trigger_feedback_gc in schema.sql). Service-role only.
//
// A direct clone of wiki-record-file-gc (the orphan IS the object -
// no row-vs-object re-check), reusing its pure driver; the auth/client
// helpers are duplicated on purpose - independent functions over a
// shared module - except the service-role bearer check, which lives in
// ../_shared/service-role-auth.ts (the 2026-11 legacy-key outage).
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createEdgeLogger } from '../_shared/edge-log.ts';
import { runWikiRecordFileGc, type WikiRecordFileGcDeps } from '../_shared/wiki-record-file-gc.ts';
import { isServiceRole } from '../_shared/service-role-auth.ts';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Grace window keeping a freshly-uploaded object (uploaded a beat
// before its report op lands) from being mistaken for an orphan, plus
// per-invocation bounds. Daily cron + a generous cap keeps each tick
// small; the next tick resumes if a backlog ever exceeds the cap.
const MIN_AGE_SECONDS = 3600;
const BATCH_SIZE = 100;
const MAX_ROWS = 5000;
const TIME_BUDGET_MS = 25_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function adminClient(): SupabaseClient | null {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, { auth: { persistSession: false } });
}

async function handleGc(req: Request): Promise<Response> {
  if (!isServiceRole(req)) return json({ error: 'forbidden' }, 403);

  const admin = adminClient();
  if (!admin) return json({ error: 'function env missing SUPABASE_* secrets' }, 503);

  // Per-user attribution for the Logs drawer. Every key is
  // `<user_id>/<uuid>/<filename>` (the bucket RLS prefix), so the owner
  // is the first path segment - no DB lookup needed.
  const reclaimedByUser = new Map<string, number>();

  const deps: WikiRecordFileGcDeps = {
    listOrphans: async (batchSize) => {
      const { data, error } = await admin.rpc('list_orphan_feedback_objects', {
        p_min_age_seconds: MIN_AGE_SECONDS,
        p_limit: batchSize,
      });
      if (error) throw error;
      return ((data ?? []) as Array<{ name: string }>).map((r) => r.name);
    },
    deleteObjects: async (paths) => {
      if (paths.length === 0) return;
      const { error } = await admin.storage.from('feedback').remove(paths);
      if (error) throw error;
      for (const p of paths) {
        const userId = p.split('/')[0];
        if (userId) reclaimedByUser.set(userId, (reclaimedByUser.get(userId) ?? 0) + 1);
      }
    },
  };

  try {
    const summary = await runWikiRecordFileGc(deps, {
      batchSize: BATCH_SIZE,
      maxRows: MAX_ROWS,
      timeBudgetMs: TIME_BUDGET_MS,
    });
    return json(summary);
  } catch (err) {
    return json({ error: (err as Error).message }, 500);
  } finally {
    for (const [userId, count] of reclaimedByUser) {
      const log = createEdgeLogger(userId, 'feedback-attachment-gc');
      log.info(`reclaimed ${count} orphaned feedback screenshot object(s)`);
      await log.flush();
    }
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method === 'POST') return handleGc(req);
  return json({ error: 'not found' }, 404);
});
