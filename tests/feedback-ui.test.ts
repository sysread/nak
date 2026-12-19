/**
 * Coverage for the feedback UI's pure primitives (src/lib/ui/
 * feedback.ts): the author/actor label maps, status chip labels and
 * classes, list-row formatting, the thread stamp widening (sub-minute
 * reply pairs), the op-payload builders, the form
 * validators, and the lost-race classifier the store's close/reopen
 * path keys on. Plain vitest, node env - no mount, no DOM.
 */
import { describe, it, expect } from 'vitest';
import {
  ROW_SNIPPET_CHARS,
  actorLabel,
  authorLabel,
  clearFeedbackUnseen,
  closeFeedbackPayload,
  deskSeenMarker,
  feedbackActionNotice,
  feedbackAttachmentFileError,
  feedbackAttachmentPath,
  feedbackEmptyMessage,
  feedbackFileFormError,
  feedbackGovernFormError,
  feedbackPanelSurface,
  feedbackReplyFormError,
  filedDateLabel,
  hasUnseenFeedbackActivity,
  isFeedbackLostRaceError,
  markFeedbackUnseen,
  reportFeedbackPayload,
  replyFeedbackPayload,
  reopenFeedbackPayload,
  statusChipClass,
  statusChipLabel,
  threadStampLabel,
  titleSnippet,
} from '../src/lib/ui/feedback';
import {
  MAX_FEEDBACK_BODY_CHARS,
  MAX_FEEDBACK_REPLY_BODY_CHARS,
  MAX_FEEDBACK_STATUS_NOTE_CHARS,
  MAX_FEEDBACK_TITLE_CHARS,
  MAX_FEEDBACK_TOOL_NAME_CHARS,
} from '../src/lib/feedback';
import { MAX_ATTACHMENT_BYTES } from '../src/lib/attachments';
import { feedbackSchema } from '../src/lib/tools/feedback.schema';

describe('author labels', () => {
  it('renders the three-way attribution per D3', () => {
    // human -> "You": the only human who can see the section is Jeff.
    expect(authorLabel('human')).toBe('You');
    expect(authorLabel('nak')).toBe('Nak');
    expect(authorLabel('desk')).toBe('Desk');
  });

  it('renders the legacy assistant spelling as Nak', () => {
    // Rows written before the author-check migration are backfilled
    // to 'nak', but a drifted payload spelling 'assistant' still
    // reads as the same writer instead of leaking the raw value.
    expect(authorLabel('assistant')).toBe('Nak');
  });

  it('falls back to the raw value for an unknown author', () => {
    // Mislabeling a new author as one of the known three would lie;
    // the raw string is the honest fallback.
    expect(authorLabel('ghost')).toBe('ghost');
  });
});

describe('actor labels', () => {
  it('renders the transition actor vocabulary', () => {
    // Actor is a different axis from author: 'account' is a
    // close/reopen from the administrator's side (chat or UI),
    // 'desk' the CLI. The render labels match the author map's
    // "You" / "Desk" because the account is Jeff's either way.
    expect(actorLabel('account')).toBe('You');
    expect(actorLabel('desk')).toBe('Desk');
    expect(actorLabel('ghost')).toBe('ghost');
  });
});

describe('status chips', () => {
  it('labels every known status', () => {
    expect(statusChipLabel('open')).toBe('Open');
    expect(statusChipLabel('in_progress')).toBe('In progress');
    expect(statusChipLabel('done')).toBe('Done');
    expect(statusChipLabel('wontfix')).toBe("Won't fix");
  });

  it('renders no chip for an unknown status', () => {
    // The recipe-records outcome-chip pattern: an unknown value
    // renders nothing rather than a lying default chip.
    expect(statusChipLabel('moot')).toBeNull();
    expect(statusChipClass('moot')).toBeNull();
  });

  it('gives every known status a chip class', () => {
    // The class is the whole color contract - the component owns the
    // CSS rules; the primitive just names the chip.
    expect(statusChipClass('open')).toBe('feedback-status-open');
    expect(statusChipClass('in_progress')).toBe('feedback-status-in-progress');
    expect(statusChipClass('done')).toBe('feedback-status-done');
    expect(statusChipClass('wontfix')).toBe('feedback-status-wontfix');
  });
});

describe('list-row formatting', () => {
  it('collapses a long title to one line at the snippet ceiling', () => {
    const long = 'x'.repeat(ROW_SNIPPET_CHARS + 10);
    const cut = titleSnippet(long);
    expect(cut.length).toBe(ROW_SNIPPET_CHARS);
    expect(cut.endsWith('...')).toBe(true);
  });

  it('collapses whitespace runs so a multiline title reads as one row', () => {
    expect(titleSnippet('  bug:\n  memory_search   caps  ')).toBe(
      'bug: memory_search caps'
    );
  });

  it('keeps a short title verbatim', () => {
    expect(titleSnippet('search caps')).toBe('search caps');
  });

  it('renders the queue-clear copy for an empty list and the no-matches copy for a search', () => {
    expect(feedbackEmptyMessage('   ')).toContain('Queue clear');
    expect(feedbackEmptyMessage('caps')).toBe('No matches.');
  });

  it('formats a full date-time stamp, empty for an unparseable stamp', () => {
    expect(filedDateLabel('2026-12-17T10:00:00Z')).toBe('2026-12-17 10:00');
    expect(filedDateLabel('2027-01-05T08:07:00Z')).toBe('2027-01-05 08:07');
    expect(filedDateLabel('not a date')).toBe('');
  });
});

describe('thread stamp widening (the sub-minute reply pair)', () => {
  it('widens colliding adjacent rows to seconds so the newest-first pair reads truthfully', () => {
    // The desk replied 25s after the human under the same minute:
    // newest-first puts the desk reply on top, and identical minute
    // stamps would read the pair backwards.
    const thread = [
      { created_at: '2026-12-18T10:00:30Z' },
      { created_at: '2026-12-18T10:00:05Z' },
    ];
    expect(threadStampLabel(thread, 0)).toBe('2026-12-18 10:00:30');
    expect(threadStampLabel(thread, 1)).toBe('2026-12-18 10:00:05');
  });

  it('keeps minute precision when no adjacent row shares the minute', () => {
    const thread = [
      { created_at: '2026-12-18T10:02:30Z' },
      { created_at: '2026-12-18T10:00:05Z' },
    ];
    expect(threadStampLabel(thread, 0)).toBe('2026-12-18 10:02');
    expect(threadStampLabel(thread, 1)).toBe('2026-12-18 10:00');
  });

  it('boundary rows compare against their single neighbor', () => {
    const thread = [
      { created_at: '2026-12-18T10:00:30Z' }, // first: neighbor below only
      { created_at: '2026-12-18T10:00:59Z' }, // middle: both neighbors
      { created_at: '2026-12-18T10:01:10Z' }, // last: neighbor above only
    ];
    // First widens against its only neighbor (same minute)...
    expect(threadStampLabel(thread, 0)).toBe('2026-12-18 10:00:30');
    // ...the middle widens against either neighbor...
    expect(threadStampLabel(thread, 1)).toBe('2026-12-18 10:00:59');
    // ...the last does not: its only neighbor sits in the prior
    // minute, so its minute stamp is already unambiguous.
    expect(threadStampLabel(thread, 2)).toBe('2026-12-18 10:01');
  });

  it('only adjacency widens: rows sharing a minute across a gap stay minute-precision', () => {
    const thread = [
      { created_at: '2026-12-18T10:00:30Z' },
      { created_at: '2026-12-18T10:05:00Z' },
      { created_at: '2026-12-18T10:00:05Z' },
    ];
    // Rows 0 and 2 share the 10:00 minute but are not neighbors.
    expect(threadStampLabel(thread, 0)).toBe('2026-12-18 10:00');
    expect(threadStampLabel(thread, 1)).toBe('2026-12-18 10:05');
    expect(threadStampLabel(thread, 2)).toBe('2026-12-18 10:00');
  });

  it('a single-row thread never widens (no neighbor to collide with)', () => {
    const thread = [{ created_at: '2026-12-18T10:00:30Z' }];
    expect(threadStampLabel(thread, 0)).toBe('2026-12-18 10:00');
  });
});

describe('op-payload builders', () => {
  it('builds the report payload, omitting an empty tool name', () => {
    expect(
      reportFeedbackPayload({
        kind: 'bug',
        title: 't',
        body: 'b',
        toolName: 'memory_search',
      })
    ).toEqual({
      op: 'report',
      kind: 'bug',
      title: 't',
      body: 'b',
      tool_name: 'memory_search',
    });
    expect(
      reportFeedbackPayload({ kind: 'idea', title: 't', body: 'b' })
    ).toEqual({ op: 'report', kind: 'idea', title: 't', body: 'b' });
  });

  it('builds the reply / close / reopen payloads', () => {
    expect(replyFeedbackPayload('r1', 'still broken')).toEqual({
      op: 'reply',
      report_id: 'r1',
      body: 'still broken',
    });
    expect(closeFeedbackPayload('r1', 'done', 'moot')).toEqual({
      op: 'close',
      report_id: 'r1',
      resolution: 'done',
      note: 'moot',
    });
    expect(reopenFeedbackPayload('r1', 'live again')).toEqual({
      op: 'reopen',
      report_id: 'r1',
      note: 'live again',
    });
  });

  it('rides attachment_path on the report payload only when provided', () => {
    expect(
      reportFeedbackPayload({
        kind: 'bug',
        title: 't',
        body: 'b',
        attachmentPath: 'uid-1/abcd/screenshot.png',
      })
    ).toEqual({
      op: 'report',
      kind: 'bug',
      title: 't',
      body: 'b',
      attachment_path: 'uid-1/abcd/screenshot.png',
    });
    expect(
      reportFeedbackPayload({ kind: 'idea', title: 't', body: 'b' })
            ).not.toHaveProperty('attachment_path');
  });
});

describe('screenshot attachments', () => {
  it('mints the feedback-bucket key as <user_id>/<uuid>/<basename>', () => {
    const path = feedbackAttachmentPath('uid-1', 'shot.png');
    const parts = path.split('/');
    expect(parts[0]).toBe('uid-1');
    expect(parts[2]).toBe('shot.png');
    // The middle segment is a uuid-shaped blob (36 chars with dashes).
    expect(parts[1]).toMatch(/^[0-9a-f-]{36}$/);
    // A path-y filename collapses to its basename - no forged segments.
    expect(feedbackAttachmentPath('uid-1', '../../etc/passwd').endsWith('passwd')).toBe(true);
  });

  it('accepts an image under the per-file cap and rejects the rest', () => {
    expect(
      feedbackAttachmentFileError({ mimeType: 'image/png', sizeBytes: 1024 })
    ).toBeNull();
    expect(
      feedbackAttachmentFileError({
        mimeType: 'text/plain',
        sizeBytes: 1024,
      })
    ).toMatch(/image/i);
    expect(
      feedbackAttachmentFileError({
        mimeType: 'image/jpeg',
        sizeBytes: MAX_ATTACHMENT_BYTES + 1,
      })
    ).toMatch(/MB or smaller/);
  });

  it('v1 wire contract: the chat schema does not declare attachment_path', () => {
    // The model has no upload path in v1 - the report op's
    // attachment_path is reachable only through the admin UI's REST
    // route. The wire schema stays closed over it (the central
    // validator rejects undeclared keys), so a crafted model arg
    // cannot smuggle a foreign pointer in.
    const properties = Object.keys(
      (feedbackSchema as {
        parameters: { properties: Record<string, unknown> };
      }).parameters.properties
    );
    expect(properties).not.toContain('attachment_path');
  });

  it('v2 wire contract: the chat schema declares attachment_filename', () => {
    // The model's only handle on a chat attachment is its filename
    // (<thread_attachments> advertises filenames; the image tool's
    // ops take filename) - the param accepts exactly that, and the
    // ops module resolves + user-pins it server-side.
    const properties = Object.keys(
      (feedbackSchema as {
        parameters: { properties: Record<string, unknown> };
      }).parameters.properties
    );
    expect(properties).toContain('attachment_filename');
  });

  it('formatArgs renders the attachment line when the report call carries a filename', () => {
    const fmt = (
      feedbackSchema as unknown as {
        formatArgs: (args: Record<string, unknown>) => string;
      }
    ).formatArgs;
    expect(
      fmt({ op: 'report', kind: 'bug', attachment_filename: 'shot.png' })
    ).toContain('**Attachment:** shot.png');
    // Absent param renders no line (the panel shows what was sent).
    expect(fmt({ op: 'report', kind: 'bug' })).not.toContain('Attachment');
  });

  it('the schema JSON stays under its wire budget', () => {
    // The math-schema budget pattern (math.test.ts pins 1200 there).
    // The feedback description's capture-trigger teaching is
    // load-bearing, so the baseline is larger; the budget is the v2
    // attachment-param landing size plus ~5% headroom, not a license
    // to grow. Lives in this island because the wire serializes
    // browser-side and the schema's extensionless import is not
    // Deno-resolvable.
    const wire = JSON.stringify(feedbackSchema);
    expect(wire.length).toBeLessThan(5600);
  });
});

describe('form validators', () => {
  it('validates the filing form against the canonical caps', () => {
    expect(
      feedbackFileFormError({
        kind: 'bug',
        title: 't',
        body: 'b',
        toolName: '',
      })
    ).toBeNull();
    expect(
      feedbackFileFormError({ kind: 'moot', title: 't', body: 'b', toolName: '' })
    ).toContain('kind');
    expect(
      feedbackFileFormError({ kind: 'bug', title: '', body: 'b', toolName: '' })
    ).toContain('title');
    expect(
      feedbackFileFormError({
        kind: 'bug',
        title: 'x'.repeat(MAX_FEEDBACK_TITLE_CHARS + 1),
        body: 'b',
        toolName: '',
      })
    ).toContain('Title');
    expect(
      feedbackFileFormError({ kind: 'bug', title: 't', body: '', toolName: '' })
    ).toContain('body');
    expect(
      feedbackFileFormError({
        kind: 'bug',
        title: 't',
        body: 'x'.repeat(MAX_FEEDBACK_BODY_CHARS + 1),
        toolName: '',
      })
    ).toContain('Body');
    expect(
      feedbackFileFormError({
        kind: 'bug',
        title: 't',
        body: 'b',
        toolName: 'x'.repeat(MAX_FEEDBACK_TOOL_NAME_CHARS + 1),
      })
    ).toContain('Tool name');
  });

  it('validates the reply body', () => {
    expect(feedbackReplyFormError('still broken')).toBeNull();
    // The caller trims; the validator refuses the empty result.
    expect(feedbackReplyFormError('')).toContain('reply');
    expect(
      feedbackReplyFormError('x'.repeat(MAX_FEEDBACK_REPLY_BODY_CHARS + 1))
    ).toContain('Reply');
  });

  it('validates the close/reopen note and resolution', () => {
    expect(feedbackGovernFormError('done', 'moot')).toBeNull();
    expect(feedbackGovernFormError(null, 'live again')).toBeNull();
    // close needs a resolution choice; reopen passes null.
    expect(feedbackGovernFormError(null, 'note')).toBeNull();
    expect(
      feedbackGovernFormError('moot' as 'done' | 'wontfix' | null, 'note')
    ).toContain('resolution');
    expect(feedbackGovernFormError('done', '')).toContain('note');
    expect(
      feedbackGovernFormError(
        'done',
        'x'.repeat(MAX_FEEDBACK_STATUS_NOTE_CHARS + 1)
      )
    ).toContain('Note');
  });
});

describe('lost-race classifier', () => {
  it('recognizes the ops module guard-refusal wording', () => {
    // governOp's conditional UPDATE reads as a zero-row write when a
    // concurrent move wins; its refusal is the one message the
    // store's auto-refetch keys on.
    expect(
      isFeedbackLostRaceError(
        'the report\'s status moved off "open" before this close landed - re-read with op=get and try again'
      )
    ).toBe(true);
    expect(
      isFeedbackLostRaceError(
        'the report\'s status moved off "done" before this reopen landed - re-read with op=get and try again'
      )
    ).toBe(true);
  });

  it('refuses everything else', () => {
    expect(
      isFeedbackLostRaceError('the feedback tool is available to the administrator account only.')
    ).toBe(false);
    expect(isFeedbackLostRaceError('Network error contacting the venice function')).toBe(false);
  });
});

describe('panel surface', () => {
  it('routes a report id to the detail surface', () => {
    expect(feedbackPanelSurface('r1', false)).toBe('detail');
    // A routed detail wins over a stray filing flag - starting the
    // filing form clears the route, so both set is not a state the
    // panel can reach.
    expect(feedbackPanelSurface('r1', true)).toBe('detail');
  });

  it('falls back to the filing form, then the landing surface', () => {
    expect(feedbackPanelSurface(null, true)).toBe('file');
    expect(feedbackPanelSurface(null, false)).toBe('landing');
  });
});

describe('action notice', () => {
  const DONE = {
    file: 'Report filed.',
    reply: 'Reply posted.',
    close: 'Report closed.',
    reopen: 'Report reopened.',
  };

  it('renders nothing while idle', () => {
    expect(feedbackActionNotice({ kind: 'idle' }, DONE)).toBeNull();
  });

  it('renders the busy line, the per-action done line, and the error', () => {
    expect(
      feedbackActionNotice({ kind: 'busy', action: 'reply' }, DONE)
    ).toEqual({ className: 'subtle', text: 'Working...' });
    expect(
      feedbackActionNotice({ kind: 'done', action: 'close' }, DONE)
    ).toEqual({ className: 'subtle', text: 'Report closed.' });
    expect(
      feedbackActionNotice(
        { kind: 'error', action: 'file', message: 'Add a title first.' },
        DONE
      )
    ).toEqual({ className: 'error', text: 'Add a title first.' });
  });
});

describe('desk read receipts', () => {
  it('marks a message at or before the watermark, in filedDateLabel form', () => {
    expect(
      deskSeenMarker('2026-12-17T10:00:00Z', '2026-12-17T10:05:00Z')
    ).toBe('Seen by desk 2026-12-17 10:05');
    // Exactly at the stamp qualifies (created_at <= desk_seen_at): the
    // desk's read landed in the same minute the message was written.
    expect(
      deskSeenMarker('2026-12-17T10:05:00Z', '2026-12-17T10:05:00Z')
    ).toBe('Seen by desk 2026-12-17 10:05');
  });

  it('renders nothing without a stamp - the desk has never read', () => {
    // Null/undefined/empty all mean no watermark yet (rows filed
    // before the column existed read as null forever - honest).
    expect(deskSeenMarker('2026-12-17T10:00:00Z', null)).toBeNull();
    expect(deskSeenMarker('2026-12-17T10:00:00Z', undefined)).toBeNull();
    expect(deskSeenMarker('2026-12-17T10:00:00Z', '')).toBeNull();
  });

  it('renders nothing for a message newer than the watermark', () => {
    // The receipt's whole point: a reply filed AFTER the desk's last
    // read shows no marker until the desk reads again.
    expect(
      deskSeenMarker('2026-12-17T11:00:00Z', '2026-12-17T10:05:00Z')
    ).toBeNull();
  });

  it('renders nothing for an unparseable stamp on either side', () => {
    expect(deskSeenMarker('2026-12-17T10:00:00Z', 'not a date')).toBeNull();
    expect(deskSeenMarker('not a date', '2026-12-17T10:05:00Z')).toBeNull();
  });
});

describe('unseen-activity indicators (the log-relay nav dot)', () => {
  it('marks a report unseen once, preserving order', () => {
    expect(markFeedbackUnseen([], 'b')).toEqual(['b']);
    expect(markFeedbackUnseen(['a'], 'b')).toEqual(['a', 'b']);
    // A repeat event for the same report must not duplicate the mark.
    expect(markFeedbackUnseen(['a', 'b'], 'b')).toEqual(['a', 'b']);
  });

  it('clears a mark and tolerates an absent id', () => {
    expect(clearFeedbackUnseen(['a', 'b'], 'a')).toEqual(['b']);
    expect(clearFeedbackUnseen(['b'], 'a')).toEqual(['b']);
    expect(clearFeedbackUnseen([], 'a')).toEqual([]);
  });

  it('the row dot shows only for marked ids', () => {
    expect(hasUnseenFeedbackActivity('a', ['a', 'b'])).toBe(true);
    expect(hasUnseenFeedbackActivity('c', ['a', 'b'])).toBe(false);
    expect(hasUnseenFeedbackActivity('a', [])).toBe(false);
  });
});
