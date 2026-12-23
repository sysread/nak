/**
 * Coverage for the chat transcript's render-plan fold
 * (src/lib/ui/message-blocks.ts). Pure functions - plain vitest, no
 * mount, no harness. The recovery-row filtering cases are the load-
 * bearing ones: synthesizeRecoveryMessages keeps the wire shape valid
 * by inserting marker rows, and the builder must hide BOTH the
 * synthetic (in-memory) and persisted shapes from the user without
 * touching any legitimate row.
 */
import { describe, it, expect } from 'vitest';
import type { Message } from '../src/lib/supabase';
import type { OpenAIToolCall } from '../src/lib/tools';
import {
  buildMessageBlocks,
  findOpeningUserMessageIdForTail,
} from '../src/lib/ui/message-blocks';
import { RECOVERY_MARKER } from '../src/lib/conversation-recovery';
import {
  ASK_USER_PENDING_FLAG,
  ASK_USER_ANSWERED_FLAG,
} from '../src/lib/ask-user';

let seq = 0;
function msg(over: Partial<Message>): Message {
  seq += 1;
  return {
    id: `m${seq}`,
    thread_id: 't1',
    role: 'assistant',
    content: '',
    created_at: '2024-01-01T00:00:00Z',
    ...over,
  } as Message;
}

function call(id: string, name: string, args: string = '{}'): OpenAIToolCall {
  return { id, type: 'function', function: { name, arguments: args } };
}

const ASK_ARGS = JSON.stringify({
  question: 'Which one?',
  options: [
    { label: 'A', description: 'first' },
    { label: 'B', description: 'second' },
  ],
});

const PENDING_CONTENT = JSON.stringify({
  [ASK_USER_PENDING_FLAG]: true,
  question: 'Which one?',
  options: [
    { label: 'A', description: 'first' },
    { label: 'B', description: 'second' },
  ],
});

describe('buildMessageBlocks - plain rows', () => {
  it('passes user and assistant text rows through in order', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'hi' });
    const a = msg({ id: 'a1', content: 'hello' });
    expect(buildMessageBlocks([u, a])).toEqual([
      { kind: 'plain', message: u },
      { kind: 'plain', message: a },
    ]);
  });

  it('returns an empty plan for an empty transcript', () => {
    expect(buildMessageBlocks([])).toEqual([]);
  });
});

describe('buildMessageBlocks - tool folding', () => {
  it('folds tool-result rows under their assistant parent as one tool-group round', () => {
    const a = msg({
      id: 'a1',
      content: '',
      tool_calls: [call('c1', 'web_search'), call('c2', 'memory_recall')],
    });
    const r1 = msg({ id: 'r1', role: 'tool', tool_call_id: 'c1', content: '{"ok":1}' });
    const r2 = msg({ id: 'r2', role: 'tool', tool_call_id: 'c2', content: '{"ok":2}' });
    const blocks = buildMessageBlocks([a, r1, r2]);
    expect(blocks).toHaveLength(1);
    const group = blocks[0];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds).toHaveLength(1);
    expect(group.rounds[0].assistant.tool_calls).toHaveLength(2);
    expect(group.rounds[0].resultsByCallId).toEqual({ c1: r1, c2: r2 });
    expect(group.calls).toEqual([call('c1', 'web_search'), call('c2', 'memory_recall')]);
    expect(group.resultsByCallId).toEqual({ c1: r1, c2: r2 });
  });

  it('emits a tool-group with no results for an orphaned tool round (results never landed)', () => {
    const a = msg({ id: 'a1', tool_calls: [call('c1', 'web_search')] });
    const blocks = buildMessageBlocks([a]);
    expect(blocks).toHaveLength(1);
    const group = blocks[0];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.resultsByCallId).toEqual({});
  });

  it('never emits a standalone block for a tool row, even without a parent', () => {
    const orphan = msg({ id: 'r1', role: 'tool', tool_call_id: 'c9', content: '{}' });
    expect(buildMessageBlocks([orphan])).toEqual([]);
  });

  it('does not mutate the store-owned assistant row when narrowing tool_calls', () => {
    const calls = [call('c1', 'update_title', '{"title":"T"}'), call('c2', 'web_search')];
    const a = msg({ id: 'a1', tool_calls: calls });
    const blocks = buildMessageBlocks([a]);
    // The original row keeps both calls; the narrowed copy drops the
    // hidden update_title one.
    expect(a.tool_calls).toHaveLength(2);
    const group = blocks.find((b) => b.kind === 'tool-group');
    if (!group || group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds[0].assistant.tool_calls).toEqual([calls[1]]);
  });
});

describe('buildMessageBlocks - multi-round merge', () => {
  /** One completion round: an assistant-with-tool-calls row + its results. */
  function round(
    id: string,
    calls: OpenAIToolCall[],
    results: Array<[string, string]> = [],
    over: Partial<Message> = {}
  ): Message[] {
    const a = msg({ id, tool_calls: calls, ...over });
    const rows = results.map(([callId, content], i) =>
      msg({ id: `${id}-r${i}`, role: 'tool', tool_call_id: callId, content })
    );
    return [a, ...rows];
  }

  it('folds ALL consecutive rounds between the user message and the final prose into ONE card', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round('a1', [call('c1', 'web_search')], [['c1', '{"ok":1}']]),
      ...round('a2', [call('c2', 'memory_recall')], [['c2', '{"ok":2}']]),
      ...round('a3', [call('c3', 'read_file'), call('c4', 'read_file')], [['c3', '{}'], ['c4', '{}']]),
      msg({ id: 'final', content: 'the answer' }),
    ];
    const blocks = buildMessageBlocks(messages);
    expect(blocks.map((b) => b.kind)).toEqual(['plain', 'tool-group', 'plain']);
    const group = blocks[1];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds.map((r) => r.assistant.id)).toEqual(['a1', 'a2', 'a3']);
    expect(group.roundCount).toBe(3);
    expect(group.calls.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(Object.keys(group.resultsByCallId)).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('merges an in-flight tail stretch with no terminal prose yet (streaming)', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round('a1', [call('c1', 'web_search')], [['c1', '{"ok":1}']]),
      msg({ id: 'a2', tool_calls: [call('c2', 'read_file')] }), // results not landed
    ];
    const blocks = buildMessageBlocks(messages);
    expect(blocks.map((b) => b.kind)).toEqual(['plain', 'tool-group']);
    const group = blocks[1];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds.map((r) => r.assistant.id)).toEqual(['a1', 'a2']);
  });

  it('carries sibling blocks through the merge, in round order, anchored to their own round', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      // Round 1: a successful image generation.
      ...round('a1', [call('c1', 'image')], [['c1', JSON.stringify({ filename: 'pic.webp', width: 16, height: 9 })]]),
      // Round 2: a rename alongside a visible call.
      ...round(
        'a2',
        [call('c2', 'update_title', '{"title":"New"}'), call('c3', 'web_search')],
        [['c2', '{"title":"New"}'], ['c3', '{}']]
      ),
      // Round 3: a pending ask-user.
      ...round('a3', [call('c4', 'ask_user', ASK_ARGS)], [['c4', PENDING_CONTENT]]),
      msg({ id: 'final', content: 'done' }),
    ];
    const blocks = buildMessageBlocks(messages);
    expect(blocks.map((b) => b.kind)).toEqual([
      'plain', 'tool-group', 'generated-image', 'rename', 'ask-user', 'plain',
    ]);
    const img = blocks[2];
    const ren = blocks[3];
    const ask = blocks[4];
    if (img.kind !== 'generated-image') throw new Error('expected image block');
    if (ren.kind !== 'rename') throw new Error('expected rename block');
    if (ask.kind !== 'ask-user') throw new Error('expected ask-user block');
    expect(img.assistantId).toBe('a1');
    expect(ren.assistantId).toBe('a2');
    expect(ask.assistantId).toBe('a3');
    const group = blocks[1];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    // The hidden update_title and ask_user calls stay out of the
    // card's calls.
    expect(group.calls.map((c) => c.id)).toEqual(['c1', 'c3']);
    // Three completion rounds merged: two with visible calls, the
    // ask-only round counted too.
    expect(group.roundCount).toBe(3);
  });

  it('splits into two cards on visible assistant prose between rounds', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round('a1', [call('c1', 'web_search')], [['c1', '{}']]),
      msg({ id: 'mid', content: 'here is what I found so far' }),
      ...round('a2', [call('c2', 'read_file')], [['c2', '{}']]),
      msg({ id: 'final', content: 'done' }),
    ];
    const blocks = buildMessageBlocks(messages);
    expect(blocks.map((b) => b.kind)).toEqual([
      'plain', 'tool-group', 'plain', 'tool-group', 'plain',
    ]);
    const g1 = blocks[1];
    const g2 = blocks[3];
    if (g1.kind !== 'tool-group' || g2.kind !== 'tool-group') throw new Error('expected tool-groups');
    expect(g1.rounds.map((r) => r.assistant.id)).toEqual(['a1']);
    expect(g2.rounds.map((r) => r.assistant.id)).toEqual(['a2']);
  });

  it('splits on a demoted all-hidden round that carries prose', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round('a1', [call('c1', 'web_search')], [['c1', '{}']]),
      ...round('a2', [call('c2', 'update_title', '{"title":"T"}')], [['c2', '{"title":"T"}']], { content: 'renaming for you' }),
      ...round('a3', [call('c3', 'read_file')], [['c3', '{}']]),
    ];
    const blocks = buildMessageBlocks(messages);
    expect(blocks.map((b) => b.kind)).toEqual([
      'plain', 'tool-group', 'plain', 'rename', 'tool-group',
    ]);
  });

  it('merges across a hidden-only no-content round (its rename lands after the card)', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round('a1', [call('c1', 'web_search')], [['c1', '{}']]),
      ...round('a2', [call('c2', 'update_title', '{"title":"T"}')], [['c2', '{"title":"T"}']]),
      ...round('a3', [call('c3', 'read_file')], [['c3', '{}']]),
    ];
    const blocks = buildMessageBlocks(messages);
    expect(blocks.map((b) => b.kind)).toEqual(['plain', 'tool-group', 'rename']);
    const group = blocks[1];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds.map((r) => r.assistant.id)).toEqual(['a1', 'a3']);
    // The hidden-only rename round counts as a merged round even
    // though it carries no calls.
    expect(group.roundCount).toBe(3);
  });

  it('merges across recovery rows and draft rows', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round('a1', [call('c1', 'web_search')], [['c1', '{}']]),
      msg({ id: 'rec', content: `x ${RECOVERY_MARKER}` }),
      ...round('a2', [call('c2', 'read_file')], [['c2', '{}']]),
      msg({ id: 'd1', role: 'user', content: 'draft', status: 'draft' }),
    ];
    const blocks = buildMessageBlocks(messages);
    expect(blocks.map((b) => b.kind)).toEqual(['plain', 'tool-group']);
    const group = blocks[1];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds.map((r) => r.assistant.id)).toEqual(['a1', 'a2']);
  });

  it('merges merged-round prose and reasoning into the card body', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round('a1', [call('c1', 'web_search')], [['c1', '{}']], { content: 'Let me look.', reasoning: 'thinking 1' }),
      ...round('a2', [call('c2', 'read_file')], [['c2', '{}']], { content: '', reasoning: 'thinking 2' }),
      msg({ id: 'final', content: 'done' }),
    ];
    const group = buildMessageBlocks(messages)[1];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.content).toBe('Let me look.');
    expect(group.reasoning).toBe('thinking 1\n\nthinking 2');
  });

  it('renumbers citation refs and indexes across merged rounds', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const messages = [
      u,
      ...round(
        'a1',
        [call('c1', 'web_search')],
        [['c1', '{}']],
        {
          content: 'claim one ^1^ and ^2^, multi ^1,2^',
          citations: [
            { index: 1, url: 'https://a', title: 'A' },
            { index: 2, url: 'https://b', title: 'B' },
          ] as Message['citations'],
        }
      ),
      ...round(
        'a2',
        [call('c2', 'web_search')],
        [['c2', '{}']],
        {
          content: 'claim three ^1^',
          citations: [{ index: 1, url: 'https://c', title: 'C' }] as Message['citations'],
        }
      ),
      msg({ id: 'final', content: 'done' }),
    ];
    const group = buildMessageBlocks(messages)[1];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.content).toBe('claim one ^1^ and ^2^, multi ^1,2^\n\nclaim three ^3^');
    expect(group.citations?.map((c) => c.index)).toEqual([1, 2, 3]);
    expect(group.citations?.[2].url).toBe('https://c');
  });

  it('keeps a single-round stretch byte-identical to the old per-round shape', () => {
    const a = msg({
      id: 'a1',
      content: 'some prose',
      reasoning: 'r',
      tool_calls: [call('c1', 'web_search')],
      created_at: '2024-01-01T00:00:00Z',
    });
    const r = msg({ id: 'r1', role: 'tool', tool_call_id: 'c1', content: '{}' });
    const group = buildMessageBlocks([a, r])[0];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds).toHaveLength(1);
    expect(group.content).toBe('some prose');
    expect(group.reasoning).toBe('r');
    expect(group.citations).toBeNull();
    expect(group.usage).toBeNull();
    expect(group.secondThoughts).toBeNull();
    expect(group.createdAt).toBe('2024-01-01T00:00:00Z');
  });
});

describe('buildMessageBlocks - recovery-row hiding', () => {
  it('hides a synthetic recovery assistant row (marker in content)', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'hi' });
    const recovery = msg({
      id: 'recovery-a-1',
      content: `*(The previous response was interrupted before I finished. Picking up from here.)*\n\n${RECOVERY_MARKER}`,
    });
    expect(buildMessageBlocks([u, recovery])).toEqual([
      { kind: 'plain', message: u },
    ]);
  });

  it('hides a persisted recovery row the same way (substring test covers both shapes)', () => {
    // A persisted recovery row is a normal DB row whose content still
    // carries the marker - no synthetic flag to key on.
    const persisted = msg({ id: 'db-row', content: `note ${RECOVERY_MARKER}` });
    expect(buildMessageBlocks([persisted])).toEqual([]);
  });

  it('hides a recovery row regardless of role', () => {
    const u = msg({ id: 'u1', role: 'user', content: `hi ${RECOVERY_MARKER}` });
    expect(buildMessageBlocks([u])).toEqual([]);
  });

  it('keeps legitimate rows that do not carry the marker', () => {
    const a = msg({ id: 'a1', content: 'a normal reply about recovery' });
    expect(buildMessageBlocks([a])).toHaveLength(1);
  });

  it('hides a recovery row without disturbing the blocks around it', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const a = msg({ id: 'a1', tool_calls: [call('c1', 'web_search')] });
    const r = msg({ id: 'r1', role: 'tool', tool_call_id: 'c1', content: '{"e":1}' });
    const recovery = msg({ id: 'rec', content: `x ${RECOVERY_MARKER}` });
    const u2 = msg({ id: 'u2', role: 'user', content: 'next' });
    const kinds = buildMessageBlocks([u, a, r, recovery, u2]).map((b) => b.kind);
    expect(kinds).toEqual(['plain', 'tool-group', 'plain']);
  });
});

describe('buildMessageBlocks - draft-row hiding', () => {
  it('hides a draft user row at the tail', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'hi' });
    const a = msg({ id: 'a1', content: 'hello' });
    const draft = msg({ id: 'd1', role: 'user', content: 'edited text', status: 'draft' });
    expect(buildMessageBlocks([u, a, draft])).toEqual([
      { kind: 'plain', message: u },
      { kind: 'plain', message: a },
    ]);
  });

  it('hides a draft row without disturbing the blocks around it', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'go' });
    const a = msg({ id: 'a1', content: 'reply' });
    const draft = msg({ id: 'd1', role: 'user', content: 'pending edit', status: 'draft' });
    const u2 = msg({ id: 'u2', role: 'user', content: 'after' });
    // A draft should always be the last row (the invariant), but the
    // filter should still work if a draft appears mid-conversation.
    const kinds = buildMessageBlocks([u, a, draft, u2]).map((b) => b.kind);
    expect(kinds).toEqual(['plain', 'plain', 'plain']);
  });

  it('keeps a normal user row with status=null', () => {
    const u = msg({ id: 'u1', role: 'user', content: 'hi', status: null });
    expect(buildMessageBlocks([u])).toHaveLength(1);
  });

  it('hides a draft even when the content is empty', () => {
    const draft = msg({ id: 'd1', role: 'user', content: '', status: 'draft' });
    expect(buildMessageBlocks([draft])).toEqual([]);
  });
});

describe('buildMessageBlocks - hidden tools', () => {
  it('drops an all-hidden turn with no body entirely', () => {
    const a = msg({
      id: 'a1',
      content: '',
      tool_calls: [call('c1', 'update_title', '{"title":""}')],
    });
    expect(buildMessageBlocks([a])).toEqual([]);
  });

  it('demotes an all-hidden turn with body text to a plain block', () => {
    const a = msg({
      id: 'a1',
      content: 'renamed it for you',
      tool_calls: [call('c1', 'update_title', '{"title":"New"}')],
    });
    const kinds = buildMessageBlocks([a]).map((b) => b.kind);
    expect(kinds).toEqual(['plain', 'rename']);
  });

  it('renders visible calls in a tool-group while filtering the hidden siblings', () => {
    const a = msg({
      id: 'a1',
      tool_calls: [
        call('c1', 'update_title', '{"title":"New"}'),
        call('c2', 'web_search'),
      ],
    });
    const blocks = buildMessageBlocks([a]);
    expect(blocks.map((b) => b.kind)).toEqual(['tool-group', 'rename']);
    const group = blocks[0];
    if (group.kind !== 'tool-group') throw new Error('expected tool-group');
    expect(group.rounds[0].assistant.tool_calls?.map((c) => c.function.name)).toEqual([
      'web_search',
    ]);
  });

  it('renders a tool call to a retired/unknown tool as a normal tool card', () => {
    // Persisted rows referencing a tool that no longer exists (e.g.
    // the retired toggle_toolbox) must still render as the generic
    // tool-group card, not crash or vanish.
    const a = msg({ id: 'a1', tool_calls: [call('c1', 'some_retired_tool')] });
    expect(buildMessageBlocks([a]).map((b) => b.kind)).toEqual(['tool-group']);
  });
});

describe('buildMessageBlocks - rename blocks', () => {
  it('prefers the persisted tool-result title over the call args', () => {
    const a = msg({
      id: 'a1',
      tool_calls: [call('c1', 'update_title', '{"title":"From Args"}')],
    });
    const r = msg({
      id: 'r1',
      role: 'tool',
      tool_call_id: 'c1',
      content: '{"title":"From Result"}',
    });
    const blocks = buildMessageBlocks([a, r]);
    expect(blocks).toEqual([
      { kind: 'rename', key: 'c1', assistantId: 'a1', title: 'From Result' },
    ]);
  });

  it('falls back to the call args when the result has not landed', () => {
    const a = msg({
      id: 'a1',
      tool_calls: [call('c1', 'update_title', '{"title":"From Args"}')],
    });
    const [block] = buildMessageBlocks([a]);
    if (block.kind !== 'rename') throw new Error('expected rename');
    expect(block.title).toBe('From Args');
  });

  it('falls back to the call args when the result is malformed or empty', () => {
    const a = msg({
      id: 'a1',
      tool_calls: [call('c1', 'update_title', '{"title":"From Args"}')],
    });
    const junk = msg({ id: 'r1', role: 'tool', tool_call_id: 'c1', content: 'not json' });
    const empty = msg({
      id: 'r2',
      role: 'tool',
      tool_call_id: 'c1',
      content: '{"title":"   "}',
    });
    for (const result of [junk, empty]) {
      const [block] = buildMessageBlocks([a, result]);
      if (block.kind !== 'rename') throw new Error('expected rename');
      expect(block.title).toBe('From Args');
    }
  });

  it('skips the rename block entirely when neither source yields a title', () => {
    const a = msg({
      id: 'a1',
      tool_calls: [call('c1', 'update_title', 'not json either')],
    });
    expect(buildMessageBlocks([a])).toEqual([]);
  });
});

describe('buildMessageBlocks - generated-image blocks', () => {
  it('emits one image card per successful image call, after the tool-group', () => {
    const a = msg({ id: 'a1', tool_calls: [call('c1', 'image')] });
    const r = msg({
      id: 'r1',
      role: 'tool',
      tool_call_id: 'c1',
      content: JSON.stringify({ filename: 'pic.webp', width: 16, height: 9 }),
    });
    const blocks = buildMessageBlocks([a, r]);
    expect(blocks.map((b) => b.kind)).toEqual(['tool-group', 'generated-image']);
    const img = blocks[1];
    if (img.kind !== 'generated-image') throw new Error('expected image block');
    expect(img).toEqual({
      kind: 'generated-image',
      key: 'c1',
      assistantId: 'a1',
      filename: 'pic.webp',
      aspectRatio: '16 / 9',
    });
  });

  it('skips the card for a failed or still-in-flight generation', () => {
    const a = msg({ id: 'a1', tool_calls: [call('c1', 'image')] });
    const failed = msg({
      id: 'r1',
      role: 'tool',
      tool_call_id: 'c1',
      content: '{"error":"nope"}',
    });
    expect(buildMessageBlocks([a, failed]).map((b) => b.kind)).toEqual(['tool-group']);
    expect(buildMessageBlocks([a]).map((b) => b.kind)).toEqual(['tool-group']);
  });
});

describe('buildMessageBlocks - ask-user blocks', () => {
  function askTurn(resultContent: string | null): Message[] {
    const a = msg({ id: 'a1', tool_calls: [call('c1', 'ask_user', ASK_ARGS)] });
    if (resultContent === null) return [a];
    const r = msg({ id: 'r1', role: 'tool', tool_call_id: 'c1', content: resultContent });
    return [a, r];
  }

  it('renders a pending card from the persisted sentinel', () => {
    const blocks = buildMessageBlocks(askTurn(PENDING_CONTENT));
    expect(blocks).toHaveLength(1);
    const block = blocks[0];
    if (block.kind !== 'ask-user') throw new Error('expected ask-user');
    expect(block.state).toBe('pending');
    expect(block.question).toBe('Which one?');
    expect(block.options).toHaveLength(2);
    expect(block.answeredContent).toBeNull();
  });

  it('renders an answered card for option and free_form answers', () => {
    for (const via of ['option', 'free_form']) {
      const answered = JSON.stringify({
        [ASK_USER_ANSWERED_FLAG]: true,
        answer: 'A',
        via,
      });
      const [block] = buildMessageBlocks(askTurn(answered));
      if (block.kind !== 'ask-user') throw new Error('expected ask-user');
      expect(block.state).toBe('answered');
      expect(block.answeredContent?.answer).toBe('A');
      // The question survives from the call args - the answer
      // envelope doesn't echo it.
      expect(block.question).toBe('Which one?');
    }
  });

  it('renders an abandoned card for every abandonment via', () => {
    for (const via of [
      'abandoned_on_refresh',
      'abandoned_on_new_send',
      'cancelled_by_sibling_ask_user',
    ]) {
      const abandoned = JSON.stringify({
        [ASK_USER_ANSWERED_FLAG]: true,
        answer: null,
        via,
      });
      const [block] = buildMessageBlocks(askTurn(abandoned));
      if (block.kind !== 'ask-user') throw new Error('expected ask-user');
      expect(block.state).toBe('abandoned');
    }
  });

  it('skips the card while the result row has not persisted yet', () => {
    // Sub-second window between assistant-row write and tool-row
    // write: a card with no backing row would target a non-existent
    // tool_call_id on submit.
    expect(buildMessageBlocks(askTurn(null))).toEqual([]);
  });

  it('skips the card when the call args are unusable', () => {
    const a = msg({ id: 'a1', tool_calls: [call('c1', 'ask_user', 'garbage')] });
    const r = msg({ id: 'r1', role: 'tool', tool_call_id: 'c1', content: PENDING_CONTENT });
    expect(buildMessageBlocks([a, r])).toEqual([]);
  });
});

describe('findOpeningUserMessageIdForTail', () => {
  it('returns the most recent user message id', () => {
    const rows = [
      msg({ id: 'u1', role: 'user' }),
      msg({ id: 'a1' }),
      msg({ id: 'u2', role: 'user' }),
      msg({ id: 'r1', role: 'tool', tool_call_id: 'c1' }),
    ];
    expect(findOpeningUserMessageIdForTail(rows)).toBe('u2');
  });

  it('returns null for a transcript with no user rows', () => {
    expect(findOpeningUserMessageIdForTail([])).toBeNull();
    expect(findOpeningUserMessageIdForTail([msg({ id: 'a1' })])).toBeNull();
  });
});
