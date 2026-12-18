/**
 * Schema-only export for `feedback` - the third combination-tool
 * surface in nak (the skills/rules pattern: one tool, one `op`
 * enum discriminator, flat optional per-op parameters). Impl lives
 * in the venice edge function
 * (supabase/functions/venice/tools/feedback.ts), which
 * self-registers for dispatch.
 *
 * ADMINISTRATOR-ONLY, refused at dispatch (never at the wire - see
 * the registry's never-gate rule in ../tools/index.ts): the edge
 * tool checks ctx.userId against app_config.admin_user_ids (a
 * service-role-only allowlist seeded by `mise run admin-grant`).
 * Family accounts read the catalog line and get an honest refusal
 * instead of a silent empty completion.
 *
 * The model CREATES reports and READS them back; it governs the
 * TERMINAL transitions as the administrator's account - close
 * (done/wontfix, note required) and reopen - with every transition
 * landing an audit row naming the actor ('account' from the tool,
 * 'desk' for the CLI). The WORKING transitions (open,
 * in_progress) stay desk-only: the model gets close/reopen, never
 * a generic status op, and can never edit or delete a report. It
 * CAN reply on a report (the reply-thread scope: the
 * back-and-forth is content, not lifecycle). list is
 * UNFILTERED by default so the read-back path sees closed reports;
 * search spans ALL statuses so the dedup guard sees a report the
 * desk already resolved before filing a duplicate; get returns the
 * report with its replies and transition history.
 *
 * Per-op required fields cannot be expressed in one flat JSON
 * Schema, so the edge impl routes validation on `op` with ArgErrors
 * (the 2026-10-29 calibration record in skills.schema.ts covers the
 * enum-vs-oneOf rationale).
 */
import {
  MAX_FEEDBACK_BODY_CHARS,
  MAX_FEEDBACK_TITLE_CHARS,
  MAX_FEEDBACK_TOOL_NAME_CHARS,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
} from '../feedback';

function formatFeedbackArgs(args: Record<string, unknown>): string {
  const lines: string[] = [];
  // The op leads: the detail panel should read what kind of
  // feedback call this is before any operand.
  if (typeof args.op === 'string' && args.op) {
    lines.push(`**Op:** ${args.op}`);
  }
  if (typeof args.id === 'string' && args.id) {
    lines.push(`**Id:** ${args.id}`);
  }
  if (typeof args.report_id === 'string' && args.report_id) {
    lines.push(`**Report id:** ${args.report_id}`);
  }
  if (typeof args.resolution === 'string' && args.resolution) {
    lines.push(`**Resolution:** ${args.resolution}`);
  }
  if (typeof args.kind === 'string' && args.kind) {
    lines.push(`**Kind:** ${args.kind}`);
  }
  if (typeof args.title === 'string' && args.title) {
    lines.push(`**Title:** ${args.title}`);
  }
  if (typeof args.tool_name === 'string' && args.tool_name) {
    lines.push(`**About tool:** ${args.tool_name}`);
  }
  if (typeof args.attachment_filename === 'string' && args.attachment_filename) {
    lines.push(`**Attachment:** ${args.attachment_filename}`);
  }
  if (typeof args.query === 'string' && args.query) {
    lines.push(`**Query:** ${args.query}`);
  }
  if (typeof args.status === 'string' && args.status) {
    lines.push(`**Status filter:** ${args.status}`);
  }
  return lines.join('\n');
}

export const feedbackSchema = {
  name: 'feedback',
  description:
    "File and read the administrator's feedback reports: bugs and " +
    'friction you hit in your OWN tools, and feature ideas the user ' +
    'floats in conversation. Administrator-only; other accounts are ' +
    'refused. One tool, one op. report: file a new report. list: ' +
    'reports newest-first (all statuses, so closed ones are visible). ' +
    'get: one report by id, with its reply thread and transition ' +
    'history. search: reports matching a phrase, all statuses. ' +
    'reply: add a follow-up to an existing report (context the user ' +
    'added, "still broken", what you tried). close: resolve a report ' +
    '(done or wontfix, with a required note) when the user says it ' +
    'is moot, fixed, or not wanted. reopen: put a closed report back ' +
    'to open (with a note) when it turns out to be live again. You ' +
    'cannot edit or delete a report, and the working transitions ' +
    '(open, in_progress) belong to the administrator\'s desk - close ' +
    'and reopen are the only status moves you can make. ' +
    'File a report when: a tool call fails for a STRUCTURAL reason ' +
    '(a cap that is too tight, a schema that fights the task, a ' +
    'parameter that keeps missing what you need), the same friction ' +
    'recurs across turns, or the user suggests a feature or ' +
    'improvement for nak. Do NOT file one-off transient errors ' +
    '(a network blip, a rate limit) - those are not reports; and ' +
    'when the user asks you to fix something mid-conversation, the ' +
    'fix is your reply, the report is for the pattern. Before ' +
    'filing, check what is already filed first (op=list, or ' +
    'op=search) so you do not duplicate a report already filed - ' +
    'closed ones count too. When no reports ' +
    'exist yet, do not let the empty store talk you out of the ' +
    'first one. Say so in the reply whenever you file a report or ' +
    'change a report\'s status.',
  shortDescription:
    'file and govern bug/idea reports about nak',
  formatArgs: formatFeedbackArgs,
  parameters: {
    type: 'object',
    properties: {
      op: {
        type: 'string',
        enum: [
          'report',
          'list',
          'get',
          'search',
          'reply',
          'close',
          'reopen',
          'intake_status',
        ],
        description:
          'The operation to run. report: file a new report (kind, ' +
          'title, and body are ALL required; optionally attach an ' +
          'image from this conversation with attachment_filename). ' +
          'list: browse reports newest-first, all statuses by ' +
          'default. get: load one report by id with its replies and ' +
          'transitions. search: find reports matching a phrase. ' +
          'reply: add a follow-up to an existing report. close: ' +
          'resolve a report (done/wontfix). reopen: reopen a closed ' +
          "report. intake_status: is the desk listening? (the " +
          'desk\'s heartbeat + the open count - read-only).',
      },
      kind: {
        type: 'string',
        enum: [...FEEDBACK_KINDS],
        description:
          'report only, required. bug: a tool behaved wrongly or failed for a ' +
          'structural reason. friction: it works but fights the task ' +
          '(caps, schemas, missing parameters). idea: a feature the ' +
          'user suggested or a capability worth adding. There is no ' +
          'test kind: to verify the pipeline, file kind=bug with a ' +
          'title prefixed "test:" and the desk will wontfix it.',
      },
      title: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_FEEDBACK_TITLE_CHARS,
        description:
          'report only, REQUIRED (a report without a title is ' +
          'rejected - provide it with the first call). The one-line ' +
          'summary the administrator sees in the queue ' +
          '("memory_search caps query at 20 - too tight ' +
          'for multi-topic lookups").',
      },
      body: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_FEEDBACK_BODY_CHARS,
        description:
          'report and reply, REQUIRED (rejection otherwise - provide ' +
          'it with the first call). What happened, what you ' +
          'expected instead, and the smallest reproduction or ' +
          'example you can give. For an idea: the user\'s words ' +
          'for what they want plus the concrete gap it would ' +
          'fill. (reply caps at 2000 chars - the edge tool ' +
          'enforces the per-op bound.)',
      },
      tool_name: {
        type: 'string',
        maxLength: MAX_FEEDBACK_TOOL_NAME_CHARS,
        description:
          'report only, optional. The tool the report is about ' +
          '(e.g. memory_search). Omit for reports about flows or ' +
          'missing capabilities rather than a specific tool.',
      },
      attachment_filename: {
        type: 'string',
        minLength: 1,
        description:
          'report only, optional. Attach an image from THIS ' +
          'conversation: its exact filename from ' +
          '<thread_attachments> - a screenshot you made or one the ' +
          'user posted. Images only; never a path or an id (you ' +
          'have neither). The image is copied to the report, so ' +
          'conversation cleanup cannot take it away.',
      },
      id: {
        type: 'string',
        description:
          'get only. Report uuid (from list or search).',
      },
      report_id: {
        type: 'string',
        description:
          'reply / close / reopen only. The report to operate on ' +
          '(uuid from list or search). The reply thread is where ' +
          'follow-up context lands ("still broken after the fix", ' +
          'what you tried); close/reopen move its status.',
      },
      resolution: {
        type: 'string',
        enum: ['done', 'wontfix'],
        description:
          'close only. done: the issue is resolved or moot. ' +
          'wontfix: it will not be acted on. A required note ' +
          'saying why rides the audit trail.',
      },
      note: {
        type: 'string',
        minLength: 1,
        maxLength: 500,
        description:
          'close / reopen only, required. One line saying why the ' +
          'report is being resolved or reopened - it lands in the ' +
          'transition audit trail ("user says moot", "still broken ' +
          'after the fix").',
      },
      query: {
        type: 'string',
        minLength: 1,
        description:
          'search only. A phrase matched case-insensitively against ' +
          'report titles and bodies, across ALL statuses - a closed ' +
          'report still counts as existing when you are checking ' +
          'for a duplicate. Capped at 20 results.',
      },
      status: {
        type: 'string',
        enum: [...FEEDBACK_STATUSES],
        description:
          'list only, optional. Restrict the listing to one status ' +
          '(e.g. open to see what the administrator has not yet ' +
          'handled). The default shows every status.',
      },
    },
    required: ['op'],
    additionalProperties: false,
  },
} as const;
