/**
 * Schema-only export for `rules` - the second combination-tool
 * surface in nak (the skills pattern: one tool, one `op` enum
 * discriminator, flat optional per-op parameters; the 2026-10-29
 * calibration record in skills.schema.ts covers the enum-vs-oneOf
 * rationale). Impl lives in the venice edge function
 * (supabase/functions/venice/tools/rules.ts), which self-registers
 * for dispatch.
 *
 * Rules are one-line instructions for how Nak should behave with the
 * user, each bound to a situation - distinct from skills (task
 * guidance), memories (facts about the user), custom prompts
 * (always-on persona), and the samskara instincts (patterns inferred
 * from behavior, never ratified by the user; see docs/dev/rules.md's
 * Delineation section). The matched subset is spliced into the turn
 * by the priming stage; the tool is the model's capture and
 * maintenance surface.
 *
 * Per-op required fields cannot be expressed in one flat JSON
 * Schema, so the edge impl routes validation on `op` with ArgErrors.
 * save's dedup is EMBEDDING-based (the situation text is embedded and
 * matched against existing rules), not name-based: a duplicate save
 * is a no-op that returns the existing rule.
 */
import {
  MAX_RULE_STATEMENT_CHARS,
  MAX_RULE_SITUATION_CHARS,
  MAX_RULE_RATIONALE_CHARS,
} from '../rules';

function formatRulesArgs(args: Record<string, unknown>): string {
  const lines: string[] = [];
  // The op leads: the detail panel should read what kind of rules
  // call this is before any operand.
  if (typeof args.op === 'string' && args.op) {
    lines.push(`**Op:** ${args.op}`);
  }
  if (typeof args.id === 'string' && args.id) {
    lines.push(`**Rule id:** ${args.id}`);
  }
  if (typeof args.statement === 'string' && args.statement) {
    lines.push(`**Statement:** ${args.statement}`);
  }
  if (typeof args.situation === 'string' && args.situation) {
    lines.push(`**Situation:** ${args.situation}`);
  }
  if (typeof args.rationale === 'string' && args.rationale) {
    lines.push(`**Rationale:** ${args.rationale}`);
  }
  if (typeof args.query === 'string' && args.query) {
    lines.push(`**Query:** ${args.query}`);
  }
  if (typeof args.message === 'string' && args.message) {
    lines.push(`**Message:** ${args.message}`);
  }
  return lines.join('\n');
}

export const rulesSchema = {
  name: 'rules',
  description:
    "Read and maintain the user's saved rules: one-line standing " +
    'instructions for how Nak should behave with them, each bound to ' +
    'a situation. Rules hold what the user ratified - preferences ' +
    'they stated or approved. They are distinct from the learned ' +
    'expectations in your <think> blocks, which are patterns you ' +
    'inferred on your own: same-direction guidance from both is ' +
    'expected redundancy, not a conflict to reconcile, and a ' +
    'pattern you merely inferred is never rule material unless the ' +
    'user said it. One tool, one op. list: every rule. get: one rule ' +
    'by id. search: rules matching a phrase. save: create a rule, ' +
    'or update one by id (the create checks for a semantically ' +
    'existing rule first and returns it instead of duplicating; if ' +
    'the match is a pending candidate, the save ACTIVATES it). ' +
    'confirm / disconfirm: record that the user upheld or pushed ' +
    'back on a rule (moves its confidence; requires a message ' +
    'saying what happened). delete: remove a rule permanently. ' +
    'Capture in the same turn the trigger appears: a stated ' +
    'standing preference, a correction of how Nak just behaved, or ' +
    'the same steer twice in one conversation. Some rules were ' +
    'mined from settled conversations and sit pending review; you ' +
    'cannot approve or decline a pending candidate yourself - that ' +
    'is the user\'s Rules drawer action. Nak\'s own evidence judge ' +
    'may also activate or remove mined candidates on their judged ' +
    'history; you cannot force either outcome.',
  shortDescription: 'read and maintain behavior rules',
  formatArgs: formatRulesArgs,
  parameters: {
    type: 'object',
    properties: {
      op: {
        type: 'string',
        enum: [
          'list',
          'get',
          'search',
          'save',
          'confirm',
          'disconfirm',
          'delete',
        ],
        description:
          'The operation to run. list: browse every rule. get: load ' +
          'one rule by id. search: find rules matching a phrase. ' +
          'save: create or update a rule. confirm / disconfirm: ' +
          'record the user upholding / pushing back on a rule. ' +
          'delete: remove a rule.',
      },
      id: {
        type: 'string',
        description:
          'Rule uuid (from list or search). get: fetches that rule. ' +
          'save: updates it, passing only the fields that change. ' +
          'confirm / disconfirm / delete: the rule to operate on.',
      },
      statement: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_RULE_STATEMENT_CHARS,
        description:
          'save only. The one-line rule itself - imperative, ' +
          'behavior-shaped ("lead with the diff when I ask for ' +
          'code"). Required to create.',
      },
      situation: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_RULE_SITUATION_CHARS,
        description:
          'save only. WHERE the rule applies, phrased as the user ' +
          'would re-state it ("when I ask for code", "when drafting ' +
          'messages for me"). This text is the match surface: the ' +
          'priming stage embeds it and fires the rule when a message ' +
          'semantically matches. Required to create; changing it ' +
          're-embeds the rule.',
      },
      rationale: {
        type: 'string',
        maxLength: MAX_RULE_RATIONALE_CHARS,
        description:
          "save only, optional. What happened to earn the rule - " +
          'the correction or preference it came from, kept so the ' +
          'history page can show provenance.',
      },
      query: {
        type: 'string',
        minLength: 1,
        description:
          'search only. A phrase matched case-insensitively against ' +
          'rule statements, situations, and rationales. Results ' +
          'carry the full rule (they are one-liners). The sweep is ' +
          'capped at 20 results.',
      },
      message: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description:
          'confirm / disconfirm / delete only. One line saying what ' +
          'happened ("user said I should keep answers short"), ' +
          'recorded in the rule\'s history. confirm / disconfirm ' +
          'without a message are rejected.',
      },
    },
    required: ['op'],
    additionalProperties: false,
  },
} as const;
