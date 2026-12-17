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
 * The model CREATES reports and READS them back; it can never edit
 * or delete one, and never touches status - the status lifecycle
 * (open / in_progress / done / wontfix) belongs to the
 * administrator's desk sessions (scripts/feedback.mjs), so a
 * report cannot mark itself done. It CAN reply on a report (the
 * reply-thread scope: the back-and-forth is content, not
 * lifecycle). list is
 * UNFILTERED by default so the read-back path sees closed reports;
 * search spans ALL statuses so the dedup guard sees a report the
 * desk already resolved before filing a duplicate; get returns the
 * report with its replies.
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
  if (typeof args.kind === 'string' && args.kind) {
    lines.push(`**Kind:** ${args.kind}`);
  }
  if (typeof args.title === 'string' && args.title) {
    lines.push(`**Title:** ${args.title}`);
  }
  if (typeof args.tool_name === 'string' && args.tool_name) {
    lines.push(`**About tool:** ${args.tool_name}`);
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
    'get: one report by id, with its reply thread. search: reports ' +
    'matching a phrase, all statuses. reply: add a follow-up to an ' +
    'existing report (context the user added, "still broken", what ' +
    'you tried). You cannot edit, delete, or change the status of a ' +
    'report - the administrator owns that lifecycle and replies on ' +
    'the desk side answer you there. ' +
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
    'first one. Say so in the reply whenever you file a report.',
  shortDescription:
    'file bug/idea reports about nak to the administrator',
  formatArgs: formatFeedbackArgs,
  parameters: {
    type: 'object',
    properties: {
      op: {
        type: 'string',
        enum: ['report', 'list', 'get', 'search', 'reply'],
        description:
          'The operation to run. report: file a new report. list: ' +
          'browse reports newest-first, all statuses by default. ' +
          'get: load one report by id with its replies. search: ' +
          'find reports matching a phrase. reply: add a follow-up ' +
          'to an existing report.',
      },
      kind: {
        type: 'string',
        enum: [...FEEDBACK_KINDS],
        description:
          'report only. bug: a tool behaved wrongly or failed for a ' +
          'structural reason. friction: it works but fights the task ' +
          '(caps, schemas, missing parameters). idea: a feature the ' +
          'user suggested or a capability worth adding.',
      },
      title: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_FEEDBACK_TITLE_CHARS,
        description:
          'report only. One-line summary the administrator sees in ' +
          'the queue ("memory_search caps query at 20 - too tight ' +
          'for multi-topic lookups").',
      },
      body: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_FEEDBACK_BODY_CHARS,
        description:
          'report and reply, required. What happened, what you ' +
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
      id: {
        type: 'string',
        description:
          'get only. Report uuid (from list or search).',
      },
      report_id: {
        type: 'string',
        description:
          'reply only. The report to reply on (uuid from list or ' +
          'search). The reply thread is where follow-up context ' +
          'lands ("still broken after the fix", what you tried).',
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
