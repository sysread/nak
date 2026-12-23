/**
 * The chat transcript's render plan - the fold from the raw message
 * list (src/lib/supabase Message rows in position order) into the
 * block list the message loop in src/screens/Chat.svelte renders.
 * Pure functions only - no runes, no Svelte imports, no DOM. The
 * screen wraps `buildMessageBlocks` in a $derived so message
 * mutations re-group automatically (e.g. when the chat-loop pushes a
 * new tool-result row mid-turn).
 *
 * The decisions encoded here are the ones a port to another framework
 * would carry across unchanged: which rows fold under which (tool
 * results under their assistant parent, and a whole user-turn STRETCH
 * of consecutive tool rounds under one merged card), which rows are
 * hidden from the user entirely (recovery rows, housekeeping tool
 * calls), and which tool calls sprout dedicated sibling blocks
 * (generated images, renames, ask-user cards) instead of the generic
 * tool-group card.
 *
 * Interacts with: src/lib/conversation-recovery.ts (the recovery-row
 * marker this module filters on), src/lib/ui/generated-image.ts (the
 * per-call image descriptors), src/lib/ask-user.ts (the call-args and
 * result-content parsers behind the ask-user block states),
 * src/lib/ui/assistant-body.ts (the citation-ref shape the merged
 * content renumbers against).
 */
import type { Message } from '../supabase';
import type { OpenAIToolCall } from '../tools';
import { isRecoveryMessage } from '../conversation-recovery';
import { generatedImagesForGroup } from './generated-image';
import {
  parseAskUserCallArgs,
  parseAskUserContent,
  ASK_USER_PENDING_FLAG,
  type AskUserAnsweredContent,
} from '../ask-user';

/**
 * One completion round folded into a tool-group card: the assistant
 * row narrowed to its visible tool_calls, plus the persisted result
 * rows for those calls. A card spans one round when the turn made a
 * single completion round, and several when the model chained rounds
 * between the user message and its final prose.
 */
export interface ToolGroupRound {
  assistant: Message;
  resultsByCallId: Record<string, Message>;
}

/**
 * One renderable unit of the transcript. Tool-result rows are folded
 * into their round's tool-group, and consecutive rounds of one
 * user-turn stretch fold into ONE tool-group so the UI shows a single
 * card per stretch of tool work; plain user / assistant-text rows
 * pass through.
 *
 * Exported as the named return shape of `buildMessageBlocks` - no
 * consumer imports it by name today; the screen narrows on the `kind`
 * discriminant directly. Not dead code.
 */
export type MessageBlock =
  | { kind: 'plain'; message: Message }
  // One merged card for a stretch of consecutive tool rounds. The
  // per-round rows stay in `rounds` (each round's assistant id anchors
  // regenerate / delete / fade-out state, and its resultsByCallId keeps
  // round scoping); the flat fields are the merged presentation the
  // card renders: every round's visible calls and results in transcript
  // order, the rounds' prose joined with blank lines, the reasoning
  // traces joined the same way, citations concatenated with per-round
  // index offsets (the body's ^N^ refs are shifted to match), the last
  // round's usage + second thoughts, and the first round's timestamp.
  | {
      kind: 'tool-group';
      rounds: ToolGroupRound[];
      /** Every tool-call round the stretch merged, hidden-only included. */
      roundCount: number;
      calls: OpenAIToolCall[];
      resultsByCallId: Record<string, Message>;
      content: string;
      reasoning: string | null;
      citations: Message['citations'];
      secondThoughts: unknown;
      usage: Message['usage'];
      createdAt: string;
    }
  // A image tool call's output, rendered as its own card
  // directly below the tool-group block for the turn it fired on.
  // `key` is the tool_call_id (stable across renders); `assistantId`
  // anchors it to the originating round's assistant row; `filename` +
  // `aspectRatio` let GeneratedImageCard resolve the image by filename
  // and size its loading placeholder. A separate block (not the
  // AssistantBody attachment slot) because the image hydrates by
  // filename, not via the realtime attachment path - see
  // src/lib/ui/generated-image.ts.
  | {
      kind: 'generated-image';
      key: string;
      assistantId: string;
      filename: string;
      aspectRatio: string;
    }
  // Rendered as a single faded "Renamed to X" line where an
  // `update_title` call fired. Carries a stable `key` so the #each
  // keyed loop can distinguish multiple renames within one turn
  // (unlikely, but the model could do it). `assistantId` anchors
  // the block to its originating round's assistant row for debugging /
  // future deep-link needs.
  | { kind: 'rename'; key: string; assistantId: string; title: string }
  // Rendered as an AskUserCard for an `ask_user` tool call. Three
  // states (pending / answered / abandoned) derive from the tool-
  // result row's content (see parseAskUserContent). `key` is the
  // tool_call_id, stable across renders so the #each loop doesn't
  // tear down the card on every messages mutation. `answeredContent`
  // is set when state isn't 'pending'. The question and options ride
  // on the block rather than being re-parsed in the template because
  // the model's original ask lives only in the call's arguments - the
  // answered result shape doesn't echo it.
  | {
      kind: 'ask-user';
      key: string;
      assistantId: string;
      state: 'pending' | 'answered' | 'abandoned';
      question: string;
      options: { label: string; description: string }[];
      answeredContent: AskUserAnsweredContent | null;
    };

// Tool names rendered as something other than a standard tool-call
// card. `update_title` and `ask_user` are filtered from the standard
// tool-group card because each has its own dedicated rendering
// surface ("Renamed to X" line, AskUserCard respectively). The
// underlying tool_calls and tool-result rows still live in the
// message store and go out on the wire on replay; this is purely a
// display filter.
const HIDDEN_TOOL_NAMES = new Set(['update_title', 'ask_user']);

/**
 * The citation-ref shape the markdown extension recognizes
 * (`^N^` and the whitespace-tolerant multi-ref `^i,j^`) - keep in
 * sync with CITATION_REF_PATTERN in src/lib/ui/assistant-body.ts,
 * which pins the same shape for the click-delegation side.
 */
const CITATION_REF_GLOBAL = /\^(\d+(?:\s*,\s*\d+)*)\^/g;

/**
 * Shift a content slice's `^N^` citation refs by `offset` so they
 * keep pointing at the right row of the MERGED citations array (each
 * round numbers its refs against its own array; concatenation has to
 * renumber one side, and shifting the refs alongside the citation
 * objects keeps every superscript click landing on the same source).
 * Runs on the block-local copy only - the persisted rows are never
 * touched. Offset 0 (the common single-round case) is a no-op.
 */
function shiftCitationRefs(content: string, offset: number): string {
  if (offset === 0 || !content) return content;
  return content.replace(CITATION_REF_GLOBAL, (_match, refs: string) => {
    const shifted = refs
      .split(',')
      .map((n) => String(parseInt(n.trim(), 10) + offset))
      .join(',');
    return `^${shifted}^`;
  });
}

/**
 * Pull the sanitised title out of an update_title call + its
 * optional result row. Prefers the tool-result (post-sanitisation,
 * post-persist) because that's exactly what was written to the DB;
 * falls back to the call's raw arguments when the result hasn't
 * landed yet (mid-turn, before persistence finishes). Returns null
 * if neither source yields a non-empty title - in which case the
 * rename block is skipped entirely rather than rendering an empty
 * indicator.
 */
function titleFromRenameCall(
  call: { function: { arguments: string } },
  result: Message | undefined
): string | null {
  if (result) {
    try {
      const parsed = JSON.parse(result.content) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        'title' in parsed &&
        typeof (parsed as { title: unknown }).title === 'string'
      ) {
        const t = (parsed as { title: string }).title.trim();
        if (t) return t;
      }
    } catch {
      // fall through to args
    }
  }
  try {
    const parsed = JSON.parse(call.function.arguments || '{}') as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'title' in parsed &&
      typeof (parsed as { title: unknown }).title === 'string'
    ) {
      const t = (parsed as { title: string }).title.trim();
      if (t) return t;
    }
  } catch {
    // malformed JSON on the wire is the model's fault; skip the block
  }
  return null;
}

/**
 * The dedicated sibling blocks one round sprouts: one generated-image
 * card per successful image call, one rename line per resolvable
 * update_title call, one ask-user card per answerable ask_user call.
 * Order within the round: images, then renames, then ask-user.
 * `scoped` holds the round's own result rows (images resolve against
 * the round's calls); `resultsByCallId` is the transcript-wide map
 * the rename / ask parsers read (same map the old inline code used).
 */
function siblingBlocks(
  m: Message,
  visibleCalls: OpenAIToolCall[],
  scoped: Record<string, Message>,
  resultsByCallId: Record<string, Message>
): MessageBlock[] {
  const out: MessageBlock[] = [];
  // One generated-image card per successful image call. The card
  // resolves the image by filename rather than reading the assistant
  // row's attachments, because the server-side per-round attach never
  // echoes back over realtime (see generated-image.ts). Skipped for
  // failed/in-flight calls - the descriptor is only parseable once
  // the result lands.
  for (const img of generatedImagesForGroup(visibleCalls, scoped)) {
    out.push({
      kind: 'generated-image',
      key: img.key,
      assistantId: m.id,
      filename: img.filename,
      aspectRatio: img.aspectRatio,
    });
  }
  // One rename block per successful update_title call.
  const renameCalls = (m.tool_calls ?? []).filter(
    (c) => c.function.name === 'update_title'
  );
  for (const call of renameCalls) {
    const title = titleFromRenameCall(call, resultsByCallId[call.id]);
    if (title !== null) {
      out.push({
        kind: 'rename',
        key: call.id,
        assistantId: m.id,
        title,
      });
    }
  }
  // One ask-user block per `ask_user` call. The question and options
  // come from the call's arguments (the model's original ask) so they
  // survive into the answered history view, which carries only the
  // answer payload. The tool-result row's content determines the
  // state and the answer envelope (if any).
  const askUserCalls = (m.tool_calls ?? []).filter(
    (c) => c.function.name === 'ask_user'
  );
  for (const call of askUserCalls) {
    const args = parseAskUserCallArgs(call.function.arguments);
    if (!args) continue;
    const resultRow = resultsByCallId[call.id];
    const parsedResult = resultRow
      ? parseAskUserContent(resultRow.content)
      : null;
    let state: 'pending' | 'answered' | 'abandoned';
    let answeredContent: AskUserAnsweredContent | null = null;
    if (!parsedResult) {
      // Result row not yet persisted; the chat-loop is in the
      // sub-second window between assistant-row write and
      // tool-row write. Skip the block until the row lands -
      // emitting a card with no backing row would make submit
      // operations target a non-existent tool_call_id.
      continue;
    }
    if (ASK_USER_PENDING_FLAG in parsedResult) {
      state = 'pending';
    } else {
      answeredContent = parsedResult;
      const via = parsedResult.via;
      if (via === 'option' || via === 'free_form') {
        state = 'answered';
      } else {
        state = 'abandoned';
      }
    }
    out.push({
      kind: 'ask-user',
      key: call.id,
      assistantId: m.id,
      state,
      question: args.question,
      options: args.options,
      answeredContent,
    });
  }
  return out;
}

/**
 * Merge a stretch's rounds into the single card the screen renders:
 * every round's visible calls and results in transcript order, the
 * prose joined with blank lines (per-round citation refs shifted to
 * the merged array's numbering), reasoning traces joined the same
 * way, the last round's usage + second thoughts, the first round's
 * timestamp.
 */
function buildMergedToolGroup(
  rounds: ToolGroupRound[],
  roundCount: number
): MessageBlock {
  const calls: OpenAIToolCall[] = [];
  const resultsByCallId: Record<string, Message> = {};
  const contentParts: string[] = [];
  const reasonings: string[] = [];
  const citations: NonNullable<Message['citations']> = [];
  let secondThoughts: unknown = null;
  let usage: Message['usage'] = null;
  let base = 0;
  for (const round of rounds) {
    const row = round.assistant;
    calls.push(...(row.tool_calls ?? []));
    Object.assign(resultsByCallId, round.resultsByCallId);
    const offset = base;
    if (row.citations && row.citations.length > 0) {
      for (const c of row.citations) citations.push({ ...c, index: c.index + offset });
    }
    base += row.citations?.length ?? 0;
    if (row.content && row.content.trim().length > 0) {
      contentParts.push(shiftCitationRefs(row.content, offset));
    }
    if (row.reasoning && row.reasoning.trim().length > 0) {
      reasonings.push(row.reasoning);
    }
    if (row.second_thoughts != null) secondThoughts = row.second_thoughts;
    if (row.usage != null) usage = row.usage;
  }
  return {
    kind: 'tool-group',
    rounds,
    roundCount,
    calls,
    resultsByCallId,
    content: contentParts.join('\n\n'),
    reasoning: reasonings.length > 0 ? reasonings.join('\n\n') : null,
    citations: citations.length > 0 ? citations : null,
    secondThoughts,
    usage,
    createdAt: rounds[0].assistant.created_at,
  };
}

/**
 * An open stretch of consecutive tool rounds: the rounds folded so
 * far plus the sibling blocks their rounds sprouted (emitted after
 * the merged card, in round order, when the stretch closes).
 * `roundCount` counts EVERY tool-call round in the stretch -
 * including hidden-only rounds that contribute no calls to the card
 * (a mid-turn ask_user round is still a model pass the card spans).
 */
interface Stretch {
  rounds: ToolGroupRound[];
  siblings: MessageBlock[];
  roundCount: number;
}

/**
 * Fold the transcript's message rows into the render plan. Returns a
 * fresh array; the input rows are never mutated (each narrowed
 * assistant row is a copy).
 *
 * The merge rule: consecutive tool-call rounds between the user
 * message and the final assistant prose fold into ONE tool-group.
 * Rows that keep a stretch open (invisible to the user): tool result
 * rows, recovery rows, draft rows, and an all-hidden assistant round
 * with no body text. Rows that close it (visible): a user row, an
 * assistant row without tool calls (the terminal prose), and an
 * all-hidden round WITH body text (it renders as a plain block).
 */
export function buildMessageBlocks(messages: readonly Message[]): MessageBlock[] {
  // First pass: index tool rows by their tool_call_id.
  const resultsByCallId: Record<string, Message> = {};
  for (const m of messages) {
    if (m.role === 'tool' && m.tool_call_id) {
      resultsByCallId[m.tool_call_id] = m;
    }
  }

  const blocks: MessageBlock[] = [];
  let stretch: Stretch | null = null;
  const closeStretch = () => {
    if (!stretch) return;
    if (stretch.rounds.length > 0) {
      blocks.push(buildMergedToolGroup(stretch.rounds, stretch.roundCount));
    }
    blocks.push(...stretch.siblings);
    stretch = null;
  };

  for (const m of messages) {
    if (m.role === 'tool') continue; // folded under their round
    // Filter synthetic and persisted recovery rows from the UI.
    // synthesizeRecoveryMessages adds them so the wire shape stays
    // valid for the next provider call (tool -> user without an
    // intervening assistant is a provider 400), but they read as
    // noise to the user - the failure is already conveyed by the
    // failed tool card and the completion-status card at the tail.
    // Hiding them here keeps the wire fix while sparing the user the
    // meta-note. They do not close an open stretch: recovery rows are
    // invisible plumbing between rounds of the same turn. Catches
    // both shapes via the RECOVERY_MARKER substring test: synthetic
    // rows (created in memory by the recovery walk) and persisted
    // rows (saved to the DB on the next user send).
    if (isRecoveryMessage(m)) continue;
    // Draft user rows (fork-and-edit flow) never render as cards.
    // The composer is the only surface that shows the draft text.
    // On send, the row is promoted to status=null and becomes a
    // normal user message, so this filter only applies while the
    // draft is pending. Like recovery rows, a draft never closes a
    // stretch (it is invisible; the promoted row closes it as a user
    // row).
    if (m.status === 'draft') continue;
    if (m.role === 'user') {
      closeStretch();
      blocks.push({ kind: 'plain', message: m });
      continue;
    }
    if (
      m.role === 'assistant' &&
      m.tool_calls &&
      m.tool_calls.length > 0
    ) {
      const visibleCalls = m.tool_calls.filter(
        (c) => !HIDDEN_TOOL_NAMES.has(c.function.name)
      );
      const scoped: Record<string, Message> = {};
      for (const call of visibleCalls) {
        const r = resultsByCallId[call.id];
        if (r) scoped[call.id] = r;
      }
      const siblings = siblingBlocks(m, visibleCalls, scoped, resultsByCallId);
      if (visibleCalls.length === 0) {
        // Every call on this round is hidden. With body text the
        // round is user-visible prose: close the stretch and render
        // the plain block (siblings ride right after it - the rare
        // "ok, tools off" reply that also renamed something). With
        // no body the round is invisible machinery: it joins the
        // open stretch as a sibling-only round, so a mid-turn
        // rename/ask-user round neither splits the card nor
        // vanishes its audit trail.
        if (m.content && m.content.trim().length > 0) {
          closeStretch();
          blocks.push({ kind: 'plain', message: m });
          blocks.push(...siblings);
        } else {
          stretch ??= { rounds: [], siblings: [], roundCount: 0 };
          stretch.roundCount += 1;
          stretch.siblings.push(...siblings);
        }
        continue;
      }
      // A visible tool round: open the stretch (or extend it) and
      // carry the round's siblings along for the post-card emission.
      stretch ??= { rounds: [], siblings: [], roundCount: 0 };
      stretch.roundCount += 1;
      // Copy the message so we can narrow tool_calls to just the
      // visible ones without mutating the store-owned row.
      stretch.rounds.push({
        assistant: { ...m, tool_calls: visibleCalls },
        resultsByCallId: scoped,
      });
      stretch.siblings.push(...siblings);
      continue;
    }
    // Assistant row without tool calls: the turn's terminal prose (or
    // an empty leftover row). Always closes the stretch - this is the
    // boundary the merged card ends at.
    closeStretch();
    blocks.push({ kind: 'plain', message: m });
  }
  // A stretch still open at the tail is the in-flight turn (the
  // terminal prose row hasn't persisted yet). Flush it so streaming
  // renders the merged card too.
  closeStretch();
  return blocks;
}

/**
 * Walk backward through messages from the tail to find the most
 * recent role='user' message - the one that opened the currently-
 * suspended (or just-resumed) turn. Returns null if no user
 * message is present (cold thread), which means the resume cannot
 * proceed and the caller surfaces a warning.
 */
export function findOpeningUserMessageIdForTail(
  messages: readonly Message[]
): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') return m.id;
  }
  return null;
}
