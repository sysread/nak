// feedback (function-side combination tool)
//
// One tool behind an `op` enum discriminator: report / list / get /
// search / reply / close / reopen over the administrator's
// feedback_reports (bugs and friction the model hit in its own
// tools, plus feature ideas the user floated). The skills
// combo-tool pattern; the wire schema's header
// (src/lib/tools/feedback.schema.ts) carries the tool's surface
// rationale and the capture-trigger teaching.
//
// Authority (r5, symmetric governance): the ADMIN's account can
// close (done/wontfix, note required) and reopen a report from
// chat - 'close that report, it's moot' just works. The working
// transitions (open, in_progress) stay desk-only (the
// administrator's CLI); the model deliberately gets NO generic
// status op. Every transition lands an audit row in
// feedback_status_transitions naming the actor ('account' here,
// 'desk' for the CLI).
//
// ADMIN GATE, first in execute: the caller's userId must appear in
// app_config.admin_user_ids (a uuid[] allowlist written only by the
// service role via `mise run admin-grant`). The tool is declared on
// the wire for every account - the registry's never-gate-the-wire
// rule (undeclared tools produce silent empty completions) - so
// non-admin accounts get an honest refusal here instead. The check
// re-reads app_config per call: the row is also readable by family
// accounts (app_config's one select policy), so the server-side
// re-check is what makes the readable list safe to trust.
//
// Auth: b-strict throughout. The service-role admin client bypasses
// RLS (feedback_reports has NO policies on purpose - browser-blind
// by design), so every query stamps user_id on inserts and filters
// user_id on reads. A foreign id matches zero rows and the miss is
// reported honestly.
//
// The model CREATES and READS; it never updates or deletes. Status
// (open / in_progress / done / wontfix) belongs to the
// administrator's desk sessions (scripts/feedback.mjs) - a report
// cannot mark itself done. The tool never writes status; the DB
// default ('open') owns the insert, and no code path exists that
// patches or deletes a row (the Deno test's update()/delete()
// tripwires stay unhit).
//
// list is UNFILTERED by default (all statuses, newest-first, capped
// at 50 - the followups open-cap precedent) so the read-back path
// sees closed reports; the optional status filter narrows it.
// search spans ALL statuses on purpose: the dedup guard must see a
// report the desk already resolved before filing a duplicate.

import { registerTool, type ToolContext, type ToolDef } from '../performToolCall.ts';
import { ArgErrors } from './_validate.ts';
import { ilikeLogicTreePattern } from '../../_shared/ilike-pattern.ts';
import {
  MAX_FEEDBACK_BODY_CHARS,
  MAX_FEEDBACK_TITLE_CHARS,
  MAX_FEEDBACK_TOOL_NAME_CHARS,
  MAX_FEEDBACK_REPLY_BODY_CHARS,
  MAX_FEEDBACK_STATUS_NOTE_CHARS,
  FEEDBACK_SEARCH_LIMIT,
  FEEDBACK_LIST_LIMIT,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
} from '../../_shared/feedback-limits.ts';

// Reports are read back whole (title, body, and the desk-owned
// status fields): the read-back path is the point of the feature.
const REPORT_FULL_SELECT =
  'id, kind, title, body, tool_name, thread_id, status, ' +
  'status_note, created_at, updated_at';

const VALID_OPS = [
  'report',
  'list',
  'get',
  'search',
  'reply',
  'close',
  'reopen',
] as const;

interface ReportRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  tool_name: string | null;
  thread_id: string | null;
  status: string;
  status_note: string | null;
  created_at: string;
  updated_at: string;
}

interface ReplyRow {
  id: string;
  report_id: string;
  author: string;
  body: string;
  created_at: string;
}

interface TransitionRow {
  id: string;
  report_id: string;
  actor: string;
  from_status: string;
  to_status: string;
  note: string | null;
  created_at: string;
}

function strArg(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The admin gate. Throws the refusal (honest tool-result) when the
 * caller is not the administrator. The two cases get different
 * messages: an unseeded/empty allowlist is a setup gap ("run
 * admin-grant"), a non-member caller is a policy refusal.
 */
async function assertAdmin(ctx: ToolContext): Promise<void> {
  const { data, error } = await ctx.adminClient
    .from('app_config')
    .select('admin_user_ids')
    .eq('id', true)
    .maybeSingle();
  if (error) throw new Error(`feedback gate read failed: ${error.message}`);
  const ids = (data as { admin_user_ids?: unknown } | null)?.admin_user_ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error(
      'feedback reporting is not enabled yet: no administrators are ' +
        'on the allowlist. The administrator configures it once via ' +
        '`mise run admin-grant`.',
    );
  }
  if (!ids.includes(ctx.userId)) {
    throw new Error(
      'the feedback tool is available to the administrator account only. ' +
        'Reports about nak\'s tools go through the administrator.',
    );
  }
}

async function reportOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const kind = strArg(args.kind);
  const title = strArg(args.title);
  const body = strArg(args.body);
  const toolName = strArg(args.tool_name);

  const errs = new ArgErrors();
  if (!FEEDBACK_KINDS.includes(kind as (typeof FEEDBACK_KINDS)[number])) {
    errs.add(`kind must be one of: ${FEEDBACK_KINDS.join(', ')}`);
  }
  if (!title) errs.add('title is required for op=report');
  if (title.length > MAX_FEEDBACK_TITLE_CHARS) {
    errs.add(
      `title exceeds ${MAX_FEEDBACK_TITLE_CHARS}-char limit (got ${title.length})`
    );
  }
  if (!body) errs.add('body is required for op=report');
  if (body.length > MAX_FEEDBACK_BODY_CHARS) {
    errs.add(
      `body exceeds ${MAX_FEEDBACK_BODY_CHARS}-char limit (got ${body.length})`
    );
  }
  if (toolName.length > MAX_FEEDBACK_TOOL_NAME_CHARS) {
    errs.add(
      `tool_name exceeds ${MAX_FEEDBACK_TOOL_NAME_CHARS}-char limit (got ${toolName.length})`
    );
  }
  errs.throwIfAny();

  // RLS OFF: user_id stamped (service role bypasses the zero-policy
  // table). thread_id is server-stamped provenance, never an
  // argument; null when the dispatch has no thread (a librarian
  // agent misfire would otherwise forge provenance). status is NOT
  // in the payload - the DB default ('open') owns the entry state.
  const { data, error } = await ctx.adminClient
    .from('feedback_reports')
    .insert({
      user_id: ctx.userId,
      kind,
      title,
      body,
      tool_name: toolName || null,
      thread_id: ctx.threadId,
    })
    .select(REPORT_FULL_SELECT)
    .single();
  if (error) throw new Error(`feedback report failed: ${error.message}`);
  const row = data as unknown as ReportRow;
  return {
    filed: true,
    report: row,
    note:
      'The administrator works this queue outside the app; check its ' +
      'status on a later read (op=list or op=get).',
  };
}

async function listOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const status = strArg(args.status);

  const errs = new ArgErrors();
  if (status && !FEEDBACK_STATUSES.includes(status as (typeof FEEDBACK_STATUSES)[number])) {
    errs.add(`status must be one of: ${FEEDBACK_STATUSES.join(', ')}`);
  }
  errs.throwIfAny();

  // RLS OFF: the user_id filter scopes the projection to the owner.
  // Unfiltered by default (every status) so the read-back path sees
  // what the desk did with a report; the optional filter narrows to
  // one status (e.g. "what's still open").
  let query = ctx.adminClient
    .from('feedback_reports')
    .select(REPORT_FULL_SELECT)
    .eq('user_id', ctx.userId);
  if (status) query = query.eq('status', status);
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(FEEDBACK_LIST_LIMIT);
  if (error) throw new Error(`feedback list failed: ${error.message}`);
  const rows = (data ?? []) as unknown as ReportRow[];
  // Overflow is surfaced honestly, never silently dropped: the
  // model must know the listing was truncated (the followups
  // open-cap contract).
  return {
    reports: rows,
    ...(rows.length === FEEDBACK_LIST_LIMIT
      ? { note: `At the ${FEEDBACK_LIST_LIMIT}-report cap - more reports may exist.` }
      : {}),
  };
}

async function getOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const id = strArg(args.id);
  const errs = new ArgErrors();
  if (!id) errs.add('get requires a report id');
  errs.throwIfAny();

  // RLS OFF: user_id + id filters; a foreign id reads as a miss.
  // The honest miss shape (the rules/memory_get pattern): the model
  // can distinguish "no such report" from a transport error and
  // react (op=list) instead of retrying the same lookup.
  const { data, error } = await ctx.adminClient
    .from('feedback_reports')
    .select(REPORT_FULL_SELECT)
    .eq('user_id', ctx.userId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`feedback get failed: ${error.message}`);
  if (!data) return { found: false };
  // The thread: replies oldest-first so the back-and-forth reads in
  // conversation order. A reply-less report gets an empty array -
  // the model reads "no replies yet" as an answer, not a query
  // failure.
  const { data: replies, error: repErr } = await ctx.adminClient
    .from('feedback_report_replies')
    .select('id, report_id, author, body, created_at')
    .eq('report_id', id)
    .order('created_at', { ascending: true });
  if (repErr) throw new Error(`feedback replies read failed: ${repErr.message}`);
  // The governance trail: every status move with its actor, oldest
  // first, so the read-back answers "who did what to this report".
  const { data: transitions, error: trErr } = await ctx.adminClient
    .from('feedback_status_transitions')
    .select('id, report_id, actor, from_status, to_status, note, created_at')
    .eq('report_id', id)
    .order('created_at', { ascending: true });
  if (trErr) {
    throw new Error(`feedback transitions read failed: ${trErr.message}`);
  }
  return {
    found: true,
    report: data as unknown as ReportRow,
    replies: (replies ?? []) as unknown as ReplyRow[],
    transitions: (transitions ?? []) as unknown as TransitionRow[],
  };
}

/**
 * Shared close/reopen core: guard-read the current status, move it
 * with a conditional UPDATE (the WHERE carries the read status - a
 * concurrent desk move reads as zero rows and becomes the honest
 * lost-race error), then land the audit row best-effort (the
 * rules_changelog contract: the update already landed, the report
 * row's status is the truth).
 */
async function governOp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  kind: 'close' | 'reopen'
): Promise<unknown> {
  const reportId = strArg(args.report_id);
  const note = strArg(args.note);
  const resolution = kind === 'close' ? strArg(args.resolution) : 'open';

  const errs = new ArgErrors();
  if (!reportId) errs.add(`${kind} requires a report id (from list or search)`);
  if (kind === 'close') {
    if (resolution !== 'done' && resolution !== 'wontfix') {
      errs.add('close requires a resolution: done | wontfix');
    }
  }
  if (!note) errs.add(`${kind} requires a note saying why`);
  if (note.length > MAX_FEEDBACK_STATUS_NOTE_CHARS) {
    errs.add(
      `note exceeds ${MAX_FEEDBACK_STATUS_NOTE_CHARS}-char limit (got ${note.length})`
    );
  }
  errs.throwIfAny();

  // Guard read: the CURRENT status scopes the write (b-strict:
  // user_id + id). A miss here means "not yours / never existed";
  // the zero-row UPDATE below covers the concurrent-move case.
  const { data: current, error: curErr } = await ctx.adminClient
    .from('feedback_reports')
    .select('status')
    .eq('user_id', ctx.userId)
    .eq('id', reportId)
    .maybeSingle();
  if (curErr) throw new Error(`feedback ${kind} lookup failed: ${curErr.message}`);
  const fromStatus = (current as { status?: string } | null)?.status;
  if (!fromStatus) {
    throw new Error(
      `no report with id "${reportId}" - check the id with op=list`
    );
  }
  if (kind === 'reopen' && fromStatus !== 'done' && fromStatus !== 'wontfix') {
    throw new Error(
      `reopen applies to a CLOSED report - this one is "${fromStatus}" (the desk moves working status)`
    );
  }

  // RLS OFF: user_id + the status guard in the WHERE.
  const { data, error } = await ctx.adminClient
    .from('feedback_reports')
    .update({ status: resolution, status_note: note })
    .eq('user_id', ctx.userId)
    .eq('id', reportId)
    .eq('status', fromStatus)
    .select(REPORT_FULL_SELECT)
    .maybeSingle();
  if (error) throw new Error(`feedback ${kind} failed: ${error.message}`);
  if (!data) {
    throw new Error(
      `the report's status moved off "${fromStatus}" before this ${kind} landed - re-read with op=get and try again`
    );
  }

  // Best-effort audit row (the rules_changelog contract): the
  // status already landed, so a failed insert is logged, never
  // re-thrown. actor='account' - this is Jeff governing via chat
  // (the desk CLI stamps 'desk' atomically in its CTE).
  try {
    await ctx.adminClient.from('feedback_status_transitions').insert({
      report_id: reportId,
      actor: 'account',
      from_status: fromStatus,
      to_status: resolution,
      note,
    });
  } catch (err) {
    console.warn(`feedback ${kind} transition insert failed:`, err);
  }
  return {
    closed: kind === 'close',
    status: resolution,
    report: data as unknown as ReportRow,
  };
}

async function replyOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {  const reportId = strArg(args.report_id);
  const body = strArg(args.body);

  const errs = new ArgErrors();
  if (!reportId) errs.add('reply requires a report id (from list or search)');
  if (!body) errs.add('body is required for op=reply');
  if (body.length > MAX_FEEDBACK_REPLY_BODY_CHARS) {
    errs.add(
      `body exceeds ${MAX_FEEDBACK_REPLY_BODY_CHARS}-char limit (got ${body.length})`
    );
  }
  errs.throwIfAny();

  // The existence check is user_id-scoped: a foreign report reads as
  // a miss (b-strict - the service role could insert anywhere, so
  // the discipline IS the boundary).
  const { data: existing, error: exErr } = await ctx.adminClient
    .from('feedback_reports')
    .select('id')
    .eq('user_id', ctx.userId)
    .eq('id', reportId)
    .maybeSingle();
  if (exErr) throw new Error(`feedback reply lookup failed: ${exErr.message}`);
  if (!existing) {
    throw new Error(
      `no report with id "${reportId}" - check the id with op=list or op=search`
    );
  }

  // RLS OFF: user_id stamped; author='assistant' is the tool's side
  // of the thread (the desk CLI stamps 'desk'). Replies never move
  // status - content, not lifecycle.
  const { data, error } = await ctx.adminClient
    .from('feedback_report_replies')
    .insert({
      report_id: reportId,
      user_id: ctx.userId,
      author: 'assistant',
      body,
    })
    .select('id, report_id, author, body, created_at')
    .single();
  if (error) throw new Error(`feedback reply failed: ${error.message}`);
  return { replied: true, reply: data as unknown as ReplyRow };
}

async function searchOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const query = strArg(args.query);
  const errs = new ArgErrors();
  if (!query) errs.add('query is required for op=search');
  errs.throwIfAny();

  // The QUOTED logic-tree builder: an unquoted comma in the query
  // splits the PostgREST .or tree and fails the whole request (the
  // skills search rationale). The tree needs the FULL
  // `field.ilike.<pattern>` form - a bare pattern is not a logic
  // tree and PostgREST rejects it ("failed to parse logic tree";
  // caught live by the model dogfooding the first report flow).
  const pattern = ilikeLogicTreePattern(query);
  // RLS OFF: user_id filter. NO status filter: the dedup guard must
  // see a report the desk already closed before filing a duplicate.
  const { data, error } = await ctx.adminClient
    .from('feedback_reports')
    .select(REPORT_FULL_SELECT)
    .eq('user_id', ctx.userId)
    .or(`title.ilike.${pattern},body.ilike.${pattern}`)
    .limit(FEEDBACK_SEARCH_LIMIT);
  if (error) throw new Error(`feedback search failed: ${error.message}`);
  const rows = (data ?? []) as unknown as ReportRow[];
  return {
    reports: rows,
    ...(rows.length === FEEDBACK_SEARCH_LIMIT
      ? { note: `At the ${FEEDBACK_SEARCH_LIMIT}-result cap - narrow the phrase if the report you want is missing.` }
      : {}),
  };
}

export const feedbackTool: ToolDef = {
  name: 'feedback',
  async execute(args: Record<string, unknown>, ctx: ToolContext) {
    // The gate runs FIRST: a non-admin caller gets the refusal no
    // matter what op it asked for, and no query touches
    // feedback_reports at all.
    await assertAdmin(ctx);

    const op = strArg(args.op);
    switch (op) {
      case 'report':
        return reportOp(args, ctx);
      case 'list':
        return listOp(args, ctx);
      case 'get':
        return getOp(args, ctx);
      case 'search':
        return searchOp(args, ctx);
      case 'reply':
        return replyOp(args, ctx);
      case 'close':
        return governOp(args, ctx, 'close');
      case 'reopen':
        return governOp(args, ctx, 'reopen');
      default:
        throw new Error(
          `op must be one of: ${VALID_OPS.join(', ')}`
        );
    }
  },
};

registerTool(feedbackTool);
