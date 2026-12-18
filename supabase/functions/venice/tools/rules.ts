// rules (function-side combination tool)
//
// One tool behind an `op` enum discriminator: list / get / search /
// save / confirm / disconfirm / delete over the user's saved rules
// (one-line standing instructions for how Nak should behave, each
// bound to a situation). The skills combo-tool pattern; the wire
// schema's header (src/lib/tools/rules.schema.ts) carries the tool's
// surface rationale.
//
// Auth: b-strict throughout. The service-role admin client bypasses
// RLS, so every query stamps user_id on inserts and filters user_id
// on reads, updates, and deletes (the skills preamble pattern). A
// foreign or unknown id matches zero rows and the miss is reported
// honestly.
//
// Tool CONTENT writes (save-create / save-update / delete) stamp
// last_author = 'assistant'; the browser panel stamps 'user'. Signal
// ops (confirm / disconfirm) and the enable toggle change no content
// and leave last_author alone. updated_at is NEVER set here: the
// touch_rule_updated_at trigger owns it on every UPDATE.
//
// Dedup on save-create is EMBEDDING-based, not name-based (rules
// have no natural key): the situation text is embedded verbatim and
// matched against existing rules via rules_nearest_by_statement
// (centered cosine >= RULES_NEAR_DUP_COSINE, the samskara mint bar).
// The hit's semantics depend on the matched row's STATUS:
//   - 'active': a NO-OP - the existing rule is returned untouched. A
//     duplicate save is not evidence the rule proved right (that is
//     what the explicit confirm op is for), so unlike thatch's
//     reinforce-on-dedup and samskara's health bump, nothing moves.
//   - 'declined': also a NO-OP, and NEVER promotes - a declined
//     verdict is permanent (the pair-declines precedent), and the
//     matched row is what suppresses re-capture.
//   - 'pending': PROMOTES. The row was mined by the capture worker
//     and sat awaiting the user's drawer approval; a live user
//     statement of the same preference is stronger evidence than
//     mining, so the save flips status to 'active' (the samskara
//     dedup-reinforce trust semantics) and logs a promotion changelog
//     row. Status is the ONLY thing promotion changes - confidence
//     still moves only through explicit signals, and last_author is
//     untouched (the signal-ops contract).
// Embed-failure policy: the
// save proceeds WITHOUT the dedup check and the row ships a null
// embedding for the backfill - a rare accepted twin beats a failed
// save. The saved row ALWAYS ships a null embedding (the create
// embed is for the dedup check only); the backfill owns every
// null->vector transition.
//
// Every MUTATING op lands a rules_changelog row (statement snapshot
// + one-line message): create / update for save, the signal kinds
// for confirm / disconfirm, delete for delete. Content-affecting
// rows also stamp chars_before / chars_after (the statement's length
// either side; the memory/wiki changelog's NULL=unknown, 0=known-
// empty contract; a promotion stamps the candidate's length on both
// sides). The read ops (list / get / search) log nothing. A failed
// changelog insert never rolls back the mutation that already landed.
//
// delete is an irreversible hard-delete in the model's hands (the
// skills decision): a wrong rule is not evidence to preserve, and
// the model deleting its own wrong rule is the system working.

import { registerTool, type ToolContext, type ToolDef } from '../performToolCall.ts';
import { ArgErrors } from './_validate.ts';
import { ilikeLogicTreePattern } from '../../_shared/ilike-pattern.ts';
import { localEmbed } from '../../_shared/local-embed.ts';
import { padEmbeddingForStorage } from '../../_shared/backfill.ts';
import {
  MAX_RULE_STATEMENT_CHARS,
  MAX_RULE_SITUATION_CHARS,
  MAX_RULE_RATIONALE_CHARS,
  MAX_RULE_CHANGELOG_MESSAGE_CHARS,
  RULES_SEARCH_LIMIT,
  RULES_NEAR_DUP_COSINE,
} from '../../_shared/rules-limits.ts';

// list/search return the full rule: rules are one-liners by schema
// cap (400 chars), so there is no body-less projection to protect -
// the skills tool's split exists because skill bodies run to 32k.
const RULE_FULL_SELECT =
  'id, statement, situation, rationale, enabled, confidence, ' +
  'confirm_count, disconfirm_count, fire_count, last_fired_at, ' +
  'last_author, status, created_at, updated_at';

const VALID_OPS = [
  'list',
  'get',
  'search',
  'save',
  'confirm',
  'disconfirm',
  'delete',
] as const;

type RuleChangelogKind =
  | 'create'
  | 'update'
  | 'delete'
  | 'confirm'
  | 'disconfirm';

interface RuleRow {
  id: string;
  statement: string;
  situation: string;
  rationale: string | null;
  enabled: boolean;
  confidence: number;
  confirm_count: number;
  disconfirm_count: number;
  fire_count: number;
  last_fired_at: string | null;
  last_author: string;
  status: string;
  created_at: string;
  updated_at: string;
}

function strArg(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Append a changelog row for a completed mutation. Best-effort by
 * contract: the mutation already landed, so a failed changelog insert
 * is logged, never re-thrown (the memory tools' shape).
 *
 * `chars_before` / `chars_after` record the statement's char length
 * either side of the change (the memory/wiki changelog's contract:
 * NULL = unknown, 0 = known-empty). Omit them for writes that do not
 * touch the statement - a signal, the enable toggle - so the row
 * reads "no size info" instead of implying a zero-length statement.
 */
async function appendChangelog(
  ctx: ToolContext,
  args: {
    rule_id: string | null;
    kind: RuleChangelogKind;
    statement: string;
    message: string;
    chars_before?: number;
    chars_after?: number;
  }
): Promise<void> {
  try {
    const { error } = await ctx.adminClient.from('rules_changelog').insert({
      user_id: ctx.userId,
      rule_id: args.rule_id,
      kind: args.kind,
      statement_at_change: args.statement,
      message: args.message,
      chars_before: args.chars_before ?? null,
      chars_after: args.chars_after ?? null,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn(`rules changelog insert failed (${args.kind}):`, err);
  }
}

async function listOp(ctx: ToolContext): Promise<unknown> {
  // RLS OFF: the user_id filter scopes the projection to the owner.
  // created_at desc (the browse index's order), not name - rules have
  // no name key.
  const { data, error } = await ctx.adminClient
    .from('rules')
    .select(RULE_FULL_SELECT)
    .eq('user_id', ctx.userId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`rules list failed: ${error.message}`);
  return { rules: (data ?? []) as unknown as RuleRow[] };
}

async function getOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const id = strArg(args.id);
  // RLS OFF: user_id + id filters; a foreign id reads as a miss. The
  // honest miss shape memory_get uses: the model can distinguish
  // "no such rule" from a transport error and react (op=list)
  // instead of retrying the same lookup.
  const { data, error } = await ctx.adminClient
    .from('rules')
    .select(RULE_FULL_SELECT)
    .eq('user_id', ctx.userId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`rules get failed: ${error.message}`);
  if (!data) return { found: false };
  return { found: true, rule: data as unknown as RuleRow };
}

async function searchOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const query = strArg(args.query);
  // The QUOTED logic-tree builder: an unquoted comma in the query
  // splits the PostgREST .or tree and fails the whole request (the
  // skills search rationale).
  const pattern = ilikeLogicTreePattern(query);
  // RLS OFF: user_id filter.
  const { data, error } = await ctx.adminClient
    .from('rules')
    .select(RULE_FULL_SELECT)
    .eq('user_id', ctx.userId)
    .or(
      `statement.ilike.${pattern},situation.ilike.${pattern},rationale.ilike.${pattern}`,
    )
    .order('created_at', { ascending: false })
    .limit(RULES_SEARCH_LIMIT);
  if (error) throw new Error(`rules search failed: ${error.message}`);
  return { rules: (data ?? []) as unknown as RuleRow[] };
}

async function insertRule(
  ctx: ToolContext,
  statement: string,
  situation: string,
  rationale: string | null
): Promise<RuleRow> {
  // RLS OFF: user_id stamped on insert. last_author 'assistant' -
  // this is the model's capture path. embedding is deliberately NOT
  // set here (null ships, the backfill embeds; see the preamble).
  const { data, error } = await ctx.adminClient
    .from('rules')
    .insert({
      user_id: ctx.userId,
      statement,
      situation,
      rationale,
      last_author: 'assistant',
    })
    .select(RULE_FULL_SELECT)
    .single();
  if (error) throw new Error(`rules create failed: ${error.message}`);
  return data as unknown as RuleRow;
}

async function updateRuleRow(
  ctx: ToolContext,
  id: string,
  patch: { statement?: string; situation?: string; rationale?: string | null }
): Promise<RuleRow> {
  // RLS OFF: user_id + id filters. last_author 'assistant' (a content
  // write); updated_at rides the trigger. A situation change fires
  // the clear-rules-embedding trigger (re-embed on the next drain).
  const { data, error } = await ctx.adminClient
    .from('rules')
    .update({ ...patch, last_author: 'assistant' })
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select(RULE_FULL_SELECT)
    .maybeSingle();
  if (error) throw new Error(`rules update failed: ${error.message}`);
  if (!data) {
    throw new Error(
      `no rule with id "${id}" - run op=list (or op=search) to find the id`,
    );
  }
  return data as unknown as RuleRow;
}

async function saveOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const id = strArg(args.id);
  const statement = strArg(args.statement);
  const situation = strArg(args.situation);
  const rationale = strArg(args.rationale);

  if (id) {
    const patch: { statement?: string; situation?: string; rationale?: string | null } = {};
    if (statement) patch.statement = statement;
    if (situation) patch.situation = situation;
    if (args.rationale !== undefined) patch.rationale = rationale || null;
    // The prior statement's length, read BEFORE the update lands - the
    // wiki_update pre-read shape. Only the statement is measured: it is
    // the rule content replayed into the priming fire block; situation
    // and rationale are matching/audit metadata, not prompt payload.
    const { data: prior, error: priorErr } = await ctx.adminClient
      .from('rules')
      .select('statement')
      .eq('id', id)
      .eq('user_id', ctx.userId)
      .maybeSingle();
    if (priorErr) throw new Error(`rules update pre-read failed: ${priorErr.message}`);
    const row = await updateRuleRow(ctx, id, patch);
    await appendChangelog(ctx, {
      rule_id: row.id,
      kind: 'update',
      statement: row.statement,
      message: `Updated via chat: ${statement || row.statement}`.slice(0, 200),
      chars_before:
        typeof prior?.statement === 'string' ? prior.statement.length : undefined,
      chars_after: row.statement.length,
    });
    return row;
  }

  // Create path: the D5 dedup runs BEFORE the insert. The situation
  // text is embedded verbatim (the same text the backfill will
  // embed, so dedup and fire share one space - the
  // samskara-predictions verbatim rule). The embed is for the CHECK
  // ONLY: the saved row always ships a null embedding (the backfill
  // owns every null->vector transition).
  let near: { id: string; cosine: number } | null = null;
  try {
    const rawEmbedding = await localEmbed(situation);
    if (rawEmbedding && rawEmbedding.length > 0) {
      const padded = padEmbeddingForStorage(rawEmbedding);
      const { data, error } = await ctx.adminClient.rpc(
        'rules_nearest_by_statement',
        { p_query_embedding: padded, p_user_id: ctx.userId },
      );
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as Array<{ id: string; cosine: number }>;
      near = rows.length > 0 ? rows[0] : null;
    }
  } catch (err) {
    // Embed-failure policy (D5): the save proceeds WITHOUT the dedup
    // check - a rare accepted twin beats a failed capture.
    console.warn('rules create: dedup embed failed; saving without the check', err);
  }
  if (near && near.cosine >= RULES_NEAR_DUP_COSINE) {
    // The dedup hit: read the existing rule and branch on its STATUS
    // (the preamble's three cases). last_author is untouched on every
    // branch - activation is not a content write (the signal-ops
    // contract).
    const { data, error } = await ctx.adminClient
      .from('rules')
      .select(RULE_FULL_SELECT)
      .eq('id', near.id)
      .eq('user_id', ctx.userId)
      .maybeSingle();
    if (error) throw new Error(`rules dedup read failed: ${error.message}`);
    if (data) {
      const existing = data as unknown as RuleRow;
      if (existing.status === 'pending') {
        // The promote path (the samskara dedup-reinforce trust
        // semantics): the user's live statement confirms a mined
        // candidate. Status flips; nothing else moves.
        const { data: activated, error: actErr } = await ctx.adminClient
          .from('rules')
          .update({ status: 'active' })
          .eq('id', existing.id)
          .eq('user_id', ctx.userId)
          .select(RULE_FULL_SELECT)
          .maybeSingle();
        if (actErr) throw new Error(`rules promote failed: ${actErr.message}`);
        await appendChangelog(ctx, {
          rule_id: existing.id,
          kind: 'update',
          statement: existing.statement,
          message: 'Promoted pending candidate - captured live in chat',
          // A promotion changes service status, not text; stamp the
          // candidate's length on both sides so the row reads "known
          // size, unchanged" rather than the unknown-size null.
          chars_before: existing.statement.length,
          chars_after: existing.statement.length,
        });
        if (activated) {
          return {
            ...(activated as unknown as RuleRow),
            dedup_hit: true,
            promoted: true,
            similarity: near.cosine,
          };
        }
        // The pending row vanished between the read and the update
        // (deleted mid-flight); fall through and create.
      } else {
        // 'active' (duplicate save) and 'declined' (a permanent
        // verdict) are no-ops: return the row UNTOUCHED. A duplicate
        // save is not evidence the rule proved right (the explicit
        // confirm op is that), and a declined preference is settled.
        return {
          ...existing,
          dedup_hit: true,
          similarity: near.cosine,
        };
      }
    }
    // The near twin was deleted between the check and the read;
    // fall through and create.
  }
  const row = await insertRule(ctx, statement, situation, rationale || null);
  await appendChangelog(ctx, {
    rule_id: row.id,
    kind: 'create',
    statement: row.statement,
    message: `Captured via chat: ${situation}`.slice(0, 200),
    // A create has nothing before it - known-empty, not unknown.
    chars_before: 0,
    chars_after: row.statement.length,
  });
  return row;
}

/**
 * The explicit-signal ops: confirm / disconfirm route through the
 * rules_adjust_confidence RPC (the k=5 posterior), then land a
 * signal changelog row. No content changes, so last_author is
 * untouched. The message is REQUIRED on signals: a signal without a
 * stated reason is not auditable evidence.
 */
async function signalOp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  signal: 'confirm' | 'disconfirm'
): Promise<unknown> {
  const id = strArg(args.id);
  const message = strArg(args.message);
  const { data, error } = await ctx.adminClient.rpc('rules_adjust_confidence', {
    p_rule_id: id,
    p_signal: signal,
    p_user_id: ctx.userId,
  });
  if (error) throw new Error(`rules ${signal} failed: ${error.message}`);
  if (!data) {
    throw new Error(
      `no rule with id "${id}" - run op=list (or op=search) to find the id`,
    );
  }
  const current = await ctx.adminClient
    .from('rules')
    .select(RULE_FULL_SELECT)
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (current.error) throw new Error(`rules ${signal} read failed: ${current.error.message}`);
  const row = current.data as unknown as RuleRow | null;
  if (row) {
    await appendChangelog(ctx, {
      rule_id: row.id,
      kind: signal,
      statement: row.statement,
      message,
    });
  }
  return {
    id,
    signal,
    ...(data as { confidence: number; confirm_count: number; disconfirm_count: number }),
  };
}

async function deleteOp(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  const id = strArg(args.id);

  // Snapshot the statement BEFORE the row is gone so the changelog
  // row reads without a join (the memory_delete shape).
  const { data: before, error: snapErr } = await ctx.adminClient
    .from('rules')
    .select('statement')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (snapErr) throw new Error(`rules delete lookup failed: ${snapErr.message}`);

  // RLS OFF: user_id filter scopes the delete to the owner. .select
  // makes a zero-row match detectable so the result can distinguish
  // "deleted" from "nothing matched".
  const { data, error } = await ctx.adminClient
    .from('rules')
    .delete()
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) throw new Error(`rules delete failed: ${error.message}`);
  const deleted = Array.isArray(data) && data.length > 0;
  if (!deleted) {
    return {
      deleted: false,
      reason: 'No rule with that id - already deleted, never existed, or not yours.',
    };
  }
  await appendChangelog(ctx, {
    rule_id: null,
    kind: 'delete',
    statement: before?.statement ?? '(statement unavailable)',
    message: strArg(args.message) || 'Deleted via chat',
    // A delete has nothing after it. When the pre-read failed the
    // prior length is genuinely unknown - omit, never 0.
    chars_before:
      typeof before?.statement === 'string' ? before.statement.length : undefined,
    chars_after: 0,
  });
  return { deleted: true, id };
}

export const rulesTool: ToolDef = {
  name: 'rules',
  async execute(args: Record<string, unknown>, ctx: ToolContext) {
    const op = strArg(args.op);
    const id = strArg(args.id);
    const statement = strArg(args.statement);
    const situation = strArg(args.situation);
    const rationale = strArg(args.rationale);
    const query = strArg(args.query);
    const message = strArg(args.message);

    // Shared pre-route validation. The op-conditional required-field
    // rules cannot live in the flat JSON Schema (the central
    // validator has no per-branch view), so they are collected here
    // in one ArgErrors pass.
    const errs = new ArgErrors();
    if (!op) errs.add('op is required');
    else if (!VALID_OPS.includes(op as (typeof VALID_OPS)[number])) {
      errs.add(`op must be one of: ${VALID_OPS.join(', ')}`);
    }
    // Length limits, agent-readable with the actual length so the
    // fix is obvious (the JSON Schema maxLength covers these too;
    // this is the belt for schema-less dispatch paths).
    if (statement.length > MAX_RULE_STATEMENT_CHARS) {
      errs.add(
        `statement exceeds ${MAX_RULE_STATEMENT_CHARS}-char limit (got ${statement.length})`,
      );
    }
    if (situation.length > MAX_RULE_SITUATION_CHARS) {
      errs.add(
        `situation exceeds ${MAX_RULE_SITUATION_CHARS}-char limit (got ${situation.length})`,
      );
    }
    if (rationale.length > MAX_RULE_RATIONALE_CHARS) {
      errs.add(
        `rationale exceeds ${MAX_RULE_RATIONALE_CHARS}-char limit (got ${rationale.length})`,
      );
    }
    if (message.length > MAX_RULE_CHANGELOG_MESSAGE_CHARS) {
      errs.add(
        `message exceeds ${MAX_RULE_CHANGELOG_MESSAGE_CHARS}-char limit (got ${message.length})`,
      );
    }
    if (op === 'get' && !id) {
      errs.add('get requires a rule id');
    }
    if (op === 'search' && !query) {
      errs.add('query is required for op=search');
    }
    if (op === 'save' && !id) {
      if (!statement) errs.add('statement is required when creating (omit id to create)');
      if (!situation) errs.add('situation is required when creating');
    } else if (
      op === 'save' &&
      !statement &&
      !situation &&
      args.rationale === undefined
    ) {
      errs.add('id was given but nothing to change - provide statement, situation, and/or rationale');
    }
    if ((op === 'confirm' || op === 'disconfirm') && !id) {
      errs.add(`${op} requires a rule id`);
    }
    if ((op === 'confirm' || op === 'disconfirm') && !message) {
      errs.add(`${op} requires a message saying what happened (the signal is audited)`);
    }
    if (op === 'delete' && !id) {
      errs.add('delete requires a rule id');
    }
    errs.throwIfAny();

    switch (op) {
      case 'list':
        return listOp(ctx);
      case 'get':
        return getOp(args, ctx);
      case 'search':
        return searchOp(args, ctx);
      case 'save':
        return saveOp(args, ctx);
      case 'confirm':
        return signalOp(args, ctx, 'confirm');
      case 'disconfirm':
        return signalOp(args, ctx, 'disconfirm');
      case 'delete':
        return deleteOp(args, ctx);
      default:
        // Unreachable behind the validation above; kept so an
        // unknown op can never fall through to a silent success.
        throw new Error(
          `unknown op "${op}" - must be one of: ${VALID_OPS.join(', ')}`,
        );
    }
  },
};

registerTool(rulesTool);
