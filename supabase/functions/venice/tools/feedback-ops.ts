// feedback OPS (function-side) - the shared implementation behind
// two surfaces: the `feedback` combination tool (the chat model's
// dispatch, feedback.ts) and the /feedback route (the admin UI's
// REST surface, wired in venice/index.ts). One b-strict
// implementation, one validation, no drift: both surfaces hand a
// ToolContext-shaped {adminClient, userId, threadId} and an op
// from the same enum.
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
// ADMIN GATE, first in every dispatch: the caller's userId must
// appear in app_config.admin_user_ids (a uuid[] allowlist written
// only by the service role via `mise run admin-grant`). The tool is
// declared on the wire for every account - the registry's
// never-gate-the-wire rule (undeclared tools produce silent empty
// completions) - so non-admin accounts get an honest refusal here
// instead. The check re-reads app_config per call: the row is also
// readable by family accounts (app_config's one select policy), so
// the server-side re-check is what makes the readable list safe to
// trust.
//
// Auth: b-strict throughout. The service-role admin client bypasses
// RLS (feedback_reports has NO policies on purpose - browser-blind
// by design), so every query stamps user_id on inserts and filters
// user_id on reads. A foreign id matches zero rows and the miss is
// reported honestly.
//
// The reply/report WRITER is options.author ('nak' from the chat
// tool - the default; 'human' from the admin UI): replies stamp
// author, reports stamp filed_by. Server-set either way - never a
// wire-forwardable argument.
//
// list is UNFILTERED by default (all statuses, newest-first, capped
// at 50 - the followups open-cap precedent) so the read-back path
// sees closed reports; the optional status filter narrows it.
// search spans ALL statuses on purpose: the dedup guard must see a
// report the desk already resolved before filing a duplicate.

import type { ToolContext } from '../performToolCall.ts';
import { ArgErrors } from './_validate.ts';
import { findImageAttachmentByFilename } from './_image_ops.ts';
import { ilikeLogicTreePattern } from '../../_shared/ilike-pattern.ts';
import { createEdgeLogger, type EdgeLogger } from '../../_shared/edge-log.ts';
import {
  FEEDBACK_LOG_SOURCE,
  feedbackLogMessage,
  feedbackReplyEvent,
  feedbackStatusChangeEvent,
  isNotifyWorthy,
  type FeedbackLogEvent,
} from '../../_shared/feedback-log.ts';

/** One emit for both flag levels: notify-worthy events ride the
 * logger's notify() (the ingest fires the OS notification and the
 * entry is exempt from the drawer buffer's cap); the rest stay
 * drawer-only info lines. The flag decision is the emit site's -
 * this helper is the ONLY place the event meets the flag. */
function emitFeedbackLog(log: EdgeLogger, event: FeedbackLogEvent): void {
  if (isNotifyWorthy(event)) log.notify(feedbackLogMessage(event), event);
  else log.info(feedbackLogMessage(event), event);
}
import {
  MAX_FEEDBACK_BODY_CHARS,
  MAX_FEEDBACK_TITLE_CHARS,
  MAX_FEEDBACK_TOOL_NAME_CHARS,
  MAX_FEEDBACK_REPLY_BODY_CHARS,
  MAX_FEEDBACK_STATUS_NOTE_CHARS,
  DESK_ALIVE_WINDOW_MINUTES,
  FEEDBACK_SEARCH_LIMIT,
  FEEDBACK_LIST_LIMIT,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
} from '../../_shared/feedback-limits.ts';

// Reports are read back whole (title, body, and the desk-owned
// status fields): the read-back path is the point of the feature.
// desk_seen_at is the read-receipt watermark the UI derives markers
// from - it is read on every surface but stamped only per the
// option contract below.
const REPORT_FULL_SELECT =
  'id, kind, title, body, tool_name, attachment_path, thread_id, status, ' +
  'status_note, desk_seen_at, desk_claim_holder, desk_claim_expires, ' +
  'filed_by, created_at, updated_at';

export const VALID_OPS = [
  'report',
  'list',
  'get',
  'search',
  'reply',
  'close',
  'reopen',
  'intake_status',
] as const;

export interface ReportRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  tool_name: string | null;
  attachment_path: string | null;
  thread_id: string | null;
  status: string;
  status_note: string | null;
  desk_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReplyRow {
  id: string;
  report_id: string;
  author: string;
  body: string;
  created_at: string;
}

export interface TransitionRow {
  id: string;
  report_id: string;
  actor: string;
  from_status: string;
  to_status: string;
  note: string | null;
  created_at: string;
}

export function strArg(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The admin gate. Throws the refusal (honest tool-result) when the
 * caller is not the administrator. The two cases get different
 * messages: an unseeded/empty allowlist is a setup gap ("run
 * admin-grant"), a non-member caller is a policy refusal.
 */
export async function assertAdmin(ctx: ToolContext): Promise<void> {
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

/**
 * Resolve the caller's OWN chat image by filename and copy its bytes
 * into the feedback bucket; returns the copy's storage path (the
 * value `feedback_reports.attachment_path` claims). Every failure is
 * an honest refusal thrown BEFORE the report is filed.
 *
 * Two-query ownership shape, both proven: first the b-strict user pin
 * (the thread in scope must belong to the caller - the ops module
 * owns its boundary and never trusts the dispatch layer's upstream
 * thread validation), then the image tools' shared filename resolver,
 * whose miss diagnostics (the non-image redirect, the honest absence)
 * the attachment-vision-tools tests pin. The second query re-derives
 * what the first already proved - it is the price of reusing the
 * pinned resolver verbatim instead of forking its diagnostics.
 */
async function copyChatImageToFeedback(
  ctx: ToolContext,
  filename: string
): Promise<string> {
  if (!ctx.threadId) {
    throw new Error(
      'attaching a chat image needs the conversation\'s context - ' +
        'file the report from the conversation that has the image, ' +
        'or without attachment_filename'
    );
  }
  const { data: thread, error: thErr } = await ctx.adminClient
    .from('threads')
    .select('user_id')
    .eq('id', ctx.threadId)
    .maybeSingle();
  if (thErr) throw new Error(`feedback report failed: ${thErr.message}`);
  const ownerId = (thread as { user_id?: string } | null)?.user_id;
  if (!thread || ownerId !== ctx.userId) {
    throw new Error(
      'attachment_filename names an image that is not yours - attach ' +
        'an image from the current conversation only'
    );
  }
  const att = await findImageAttachmentByFilename(ctx, filename, 'feedback');
  if (!att.storage_path) {
    throw new Error(
      `"${filename}" was deleted from the conversation (expired) - ` +
        'its data is gone; file the report without it'
    );
  }
  // The dest filename collapses to its basename (the filing form's
  // rule: slashes would forge folder segments in the bucket key).
  const dest =
    `${ctx.userId}/${crypto.randomUUID()}/` +
    (filename.split(/[\\/]/).pop() || 'image');
  const { data: blob, error: dlErr } = await ctx.adminClient.storage
    .from('attachments')
    .download(att.storage_path);
  if (dlErr || !blob) {
    throw new Error(
      `the image "${filename}" could not be read from chat storage - ` +
        'try again, or file the report without the attachment'
    );
  }
  const { error: upErr } = await ctx.adminClient.storage
    .from('feedback')
    .upload(dest, blob, { contentType: att.mime_type });
  if (upErr) {
    throw new Error(
      `attaching "${filename}" failed at upload (${upErr.message}) - ` +
        'the report was NOT filed; retry, or file without the attachment'
    );
  }
  return dest;
}

export async function reportOp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  options?: FeedbackOpOptions
): Promise<unknown> {
  const kind = strArg(args.kind);
  const title = strArg(args.title);
  const body = strArg(args.body);
  const toolName = strArg(args.tool_name);
  const rawAttachment = args.attachment_path;
  const attachmentPath = typeof rawAttachment === 'string'
    ? rawAttachment.trim()
    : '';
  // v2: the model names a CHAT image by its filename (the only handle
  // the attachments system gives the model - <thread_attachments>
  // advertises filenames; ids and storage paths never reach it).
  const rawChatImage = args.attachment_filename;
  const chatImageName = typeof rawChatImage === 'string'
    ? rawChatImage.trim()
    : '';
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
  // attachment_path (v1: the admin UI's screenshot upload) must name an
  // object in the CALLER'S own feedback-bucket folder - the storage
  // policy already enforced that on the upload; this re-checks the
  // pointer the row will claim. A foreign prefix or a `..` segment
  // would let the row point at someone else's object.
  if (attachmentPath) {
    const ownPrefix = `${ctx.userId}/`;
    const segments = attachmentPath.split('/');
    if (
      !attachmentPath.startsWith(ownPrefix) ||
      segments.some((s) => s === '..' || s.length === 0) ||
      attachmentPath.length > 1024
    ) {
      errs.add(
        'attachment_path must be a feedback-bucket path under the ' +
          "caller's own folder (<user_id>/<id>/<filename>)"
      );
    }
  } else if (rawAttachment !== undefined && rawAttachment !== null) {
    // A crafted non-string (the REST route forwards raw JSON) is a
    // refusal, not a silent drop - the caller meant to attach
    // something.
    errs.add('attachment_path must be a string storage path when present');
  }
  // One column, two sources: the filing form's direct upload and the
  // chat-image copy are alternative inputs, never combined.
  if (attachmentPath && chatImageName) {
    errs.add(
      'pass either attachment_path (a filing-form upload) or ' +
        'attachment_filename (a chat image), not both - the report ' +
        'carries one attachment'
    );
  } else if (
    rawChatImage !== undefined && rawChatImage !== null && !chatImageName
  ) {
    errs.add(
      'attachment_filename must be a non-empty string filename when present'
    );
  }
  errs.throwIfAny();

  // v2 chat-image attachment: resolve the caller's own image and copy
  // its bytes into the feedback bucket BEFORE the insert. Copy, not
  // reference: the panel's signed-URL read is feedback-bucket only
  // (both buckets share the <user_id>/<uuid>/<filename> key shape, so
  // a stored chat path would be both unrenderable and
  // indistinguishable), and a chat attachment can be deleted while a
  // report lives forever - the wiki record_file_attach precedent. A
  // failed copy files nothing: the report must not claim a path that
  // does not exist.
  let chatImagePath: string | null = null;
  if (chatImageName) {
    chatImagePath = await copyChatImageToFeedback(ctx, chatImageName);
  }

  // RLS OFF: user_id stamped (service role bypasses the zero-policy
  // table). thread_id is server-stamped provenance, never an
  // argument; null when the dispatch has no thread (a librarian
  // agent misfire would otherwise forge provenance). status is NOT
  // in the payload - the DB default ('open') owns the entry state.
  // filed_by is the writer identity (options; 'nak' by default).
  const { data, error } = await ctx.adminClient
    .from('feedback_reports')
    .insert({
      user_id: ctx.userId,
      kind,
      title,
      body,
      tool_name: toolName || null,
      attachment_path: attachmentPath || chatImagePath,
      thread_id: ctx.threadId,
      filed_by: options?.author ?? 'nak',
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

export async function listOp(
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

export async function getOp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  options?: FeedbackOpOptions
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
  // The thread: replies newest-first (the natural read - the latest
  // word leads; Jeff's ruling on report 4dc3ef40). A reply-less
  // report gets an empty array - the model reads "no replies yet"
  // as an answer, not a query failure.
  const { data: replies, error: repErr } = await ctx.adminClient
    .from('feedback_report_replies')
    .select('id, report_id, author, body, created_at')
    .eq('report_id', id)
    .order('created_at', { ascending: false });
  if (repErr) throw new Error(`feedback replies read failed: ${repErr.message}`);
  // The governance trail: every status move with its actor, newest
  // first - matching the thread's order, so both read-backs lead
  // with the most recent event.
  const { data: transitions, error: trErr } = await ctx.adminClient
    .from('feedback_status_transitions')
    .select('id, report_id, actor, from_status, to_status, note, created_at')
    .eq('report_id', id)
    .order('created_at', { ascending: false });
  if (trErr) {
    throw new Error(`feedback transitions read failed: ${trErr.message}`);
  }
  // The desk-seen receipt (the read-receipt watermark): the read
  // landed whole, so the watermark advances to now() - every thread
  // message up to this moment reads as "seen by desk". Best-effort:
  // the reads already succeeded; a failed stamp re-reads (and
  // re-stamps) on the next get. The UI route opts out - see the
  // option's contract.
  if (options?.stampDeskSeen !== false) {
    try {
      const { error: stampErr } = await ctx.adminClient
        .from('feedback_reports')
        .update({ desk_seen_at: new Date().toISOString() })
        .eq('user_id', ctx.userId)
        .eq('id', id);
      if (stampErr) {
        console.warn('feedback desk-seen stamp failed:', stampErr.message);
      }
    } catch (err) {
      console.warn('feedback desk-seen stamp failed:', err);
    }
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
export async function governOp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  kind: 'close' | 'reopen',
  options?: FeedbackOpOptions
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
  // or the UI (the desk CLI stamps 'desk' atomically in its CTE).
  try {
    await ctx.adminClient.from('feedback_status_transitions').insert({
      report_id: reportId,
      actor: 'account',
      from_status: fromStatus,
      to_status: resolution,
      note,
    });
    // The thread as the status channel: a UI-side transition posts
    // the note as a reply so the reporter sees it (the chat tool
    // skips this - the conversation was the channel). Also
    // best-effort: the transition + audit are the record; a failed
    // reply never rolls them back.
    if (options?.postReply) {
      await ctx.adminClient.from('feedback_report_replies').insert({
        report_id: reportId,
        user_id: ctx.userId,
        author: options.author ?? 'human',
        body: note,
      });
    }
  } catch (err) {
    console.warn(`feedback ${kind} transition insert failed:`, err);
  }
  // The drawer + notification emit (report bc314e8f): the status
  // change rides the user's log channel as a structured event; the
  // notify flag is set HERE (the emit site - isNotifyWorthy) and the
  // browser's ingest honors it blindly. Emit + flush, best-effort:
  // the status already landed above, and the flush's allSettled
  // never throws.
  const log = createEdgeLogger(ctx.userId, FEEDBACK_LOG_SOURCE);
  const event = feedbackStatusChangeEvent(
    reportId,
    fromStatus,
    resolution,
    note,
    'account',
  );
  emitFeedbackLog(log, event);
  await log.flush();
  return {
    closed: kind === 'close',
    status: resolution,
    report: data as unknown as ReportRow,
  };
}

export interface FeedbackOpOptions {
  /** The writer identity for content rows: 'nak' (the chat tool's
   * default) or 'human' (the admin UI). */
  author?: 'nak' | 'human';
  /** Post the transition note as a thread reply: the UI sets this -
   * the thread is the reporter's only status channel, and a
   * close/reopen typed in the UI must be visible on it. The CHAT
   * tool leaves it false: the close already happened in the
   * conversation, in front of the reporter. */
  postReply?: boolean;
  /**
   * Whether op=get advances the desk-seen receipt (the read-receipt
   * watermark on the report). Defaults to true - "a read is a read"
   * for desk-side surfaces (the chat tool; any future dispatch
   * through this module). The /feedback REST route opts OUT: the
   * browser's detail loads and quiet refetches are the REPORTER
   * reading their own thread, run automatically by the panel's
   * machinery - stamping them would forge "Seen by desk" receipts
   * the moment Jeff opens the panel, the exact confusion the
   * receipt exists to remove.
   */
  stampDeskSeen?: boolean;
}

async function replyOp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  options?: FeedbackOpOptions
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

  // RLS OFF: user_id stamped; author is the WRITER identity -
  // 'nak' from the chat tool (the default), 'human' from the admin
  // UI route (options). Replies never move status - content, not
  // lifecycle.
  const { data, error } = await ctx.adminClient
    .from('feedback_report_replies')
    .insert({
      report_id: reportId,
      user_id: ctx.userId,
      author: options?.author ?? 'nak',
      body,
    })
    .select('id, report_id, author, body, created_at')
    .single();
  if (error) throw new Error(`feedback reply failed: ${error.message}`);
  // The drawer + notification emit (report bc314e8f): same event
  // shape as the status change. The notify flag keys on the author
  // (isNotifyWorthy): a desk reply is out-of-band and notifies,
  // nak/human replies are Jeff's own words already in front of him
  // and stay drawer-only. The flag is decided HERE, not handler-side.
  const log = createEdgeLogger(ctx.userId, FEEDBACK_LOG_SOURCE);
  const event = feedbackReplyEvent(
    reportId,
    options?.author ?? 'nak',
    body,
  );
  emitFeedbackLog(log, event);
  await log.flush();
  return { replied: true, reply: data as unknown as ReplyRow };
}

export async function searchOp(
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

/**
 * The desk's liveness: is anyone listening? Reads the heartbeat the
 * desk CLI's poll/ack cycle stamps (app_config.
 * feedback_desk_last_seen) + the open-report count. Read-only - the
 * chat model can ANSWER 'is anyone listening?' honestly but still
 * cannot change status. A stale/absent heartbeat reads as
 * 'unattended' by explicit field, never by omission.
 */
export async function intakeStatusOp(
  _args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const { data, error } = await ctx.adminClient
    .from('app_config')
    .select('feedback_desk_last_seen')
    .eq('id', true)
    .maybeSingle();
  if (error) {
    throw new Error(`feedback liveness read failed: ${error.message}`);
  }
  const lastSeen =
    (data as { feedback_desk_last_seen?: string | null } | null)
      ?.feedback_desk_last_seen ?? null;

  // The open count is the admin's own queue (b-strict: user_id
  // filter - the reporter's account IS the admin's).
  const { count, error: cntErr } = await ctx.adminClient
    .from('feedback_reports')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', ctx.userId)
    .eq('status', 'open');
  if (cntErr) throw new Error(`feedback open count failed: ${cntErr.message}`);

  const alive =
    lastSeen !== null &&
    Date.now() - Date.parse(normalizeTs(lastSeen)) <
      DESK_ALIVE_WINDOW_MINUTES * 60_000;
  return {
    desk_alive: alive,
    last_seen: lastSeen,
    open_count: count ?? 0,
    ...(alive
      ? {}
      : {
          note:
            lastSeen === null
              ? 'the desk has never run - stamp it once with `mise run feedback poll` or `ack`.'
              : 'the desk looks unattended (heartbeat older than the alive window) - reports will wait.',
        }),
  };
}

function normalizeTs(value: string): string {
  // pg renders timestamptz offsets as '+00' (two-digit) - ES
  // Date.parse rejects that form (it wants '+00:00' or 'Z').
  return value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
}

/** The heartbeat stamp the desk CLI's poll/ack cycle runs (the
 * service-role-equivalent Management API write - the same trust
 * boundary as every app_config write). */
export function buildHeartbeatSql() {
  return `update public.app_config set feedback_desk_last_seen = now() where id = true;`;
}

/**
 * The shared op dispatcher: gate FIRST (a non-admin caller gets the
 * refusal no matter what op it asked for, and no query touches
 * feedback_reports at all), then the op switch. Both surfaces (the
 * chat tool and the /feedback route) call this.
 */
export async function dispatchFeedbackOp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  options?: FeedbackOpOptions
): Promise<unknown> {
  await assertAdmin(ctx);

  const op = strArg(args.op);
  switch (op) {
    case 'report':
      return reportOp(args, ctx, options);
    case 'list':
      return listOp(args, ctx);
    case 'get':
      return getOp(args, ctx, options);
    case 'search':
      return searchOp(args, ctx);
    case 'reply':
      return replyOp(args, ctx, options);
    case 'close':
      return governOp(args, ctx, 'close', options);
    case 'reopen':
      return governOp(args, ctx, 'reopen', options);
    case 'intake_status':
      return intakeStatusOp(args, ctx);
    default:
      throw new Error(
        `op must be one of: ${VALID_OPS.join(', ')}`
      );
  }
}
