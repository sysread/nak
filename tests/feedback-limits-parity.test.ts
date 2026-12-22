// Lockstep guard for the feedback char-limit pair. src/lib/feedback.ts
// is the canonical constants file; supabase/functions/_shared/
// feedback-limits.ts is the Deno-island mirror the edge tool imports
// (the edge function cannot load browser modules). Both are
// importable from vitest - the mirror is pure constants - so the
// pair is asserted directly. A drift otherwise surfaces only as the
// edge tool rejecting a value the browser schema advertised (or vice
// versa), with nothing pointing at the mirror; the mirror's own
// header commits to staying a complete copy, and this pin makes that
// commitment checkable. (The rules-limits-parity template.)
import { describe, expect, it } from 'vitest';
import * as canonical from '../src/lib/feedback';
import * as mirror from '../supabase/functions/_shared/feedback-limits';

// Sorted export names both files must carry - catches a constant
// added to one file but not the other. The canonical file may carry
// MORE than the mirror: browser-only helpers live there and have no
// edge-side reason to exist. Those extras are pinned in
// CANONICAL_EXTRAS so a future canonical export has to be added
// here deliberately.
const EXPECTED_KEYS = [
  'DESK_ALIVE_WINDOW_MINUTES',
  'FEEDBACK_KINDS',
  'FEEDBACK_LIST_LIMIT',
  'FEEDBACK_SEARCH_LIMIT',
  'FEEDBACK_STATUSES',
  'MAX_FEEDBACK_BODY_CHARS',
  'MAX_FEEDBACK_REPLY_BODY_CHARS',
  'MAX_FEEDBACK_STATUS_NOTE_CHARS',
  'MAX_FEEDBACK_TITLE_CHARS',
  'MAX_FEEDBACK_TOOL_NAME_CHARS',
];

const CANONICAL_EXTRAS: string[] = ['DESK_POLL_FRESH_MINUTES'];

describe('feedback limits Deno-island mirror', () => {
  it('exports the same constant set as the canonical file', () => {
    expect(Object.keys(mirror).sort()).toEqual(EXPECTED_KEYS);
    // The mirror's set is a strict subset: every mirror key is
    // canonical, and the canonical file's extras are exactly the
    // pinned ones - no accidental exports on either side.
    const canonicalKeys = Object.keys(canonical).sort();
    expect(canonicalKeys).toEqual(expect.arrayContaining(EXPECTED_KEYS));
    expect(canonicalKeys.filter((k) => !EXPECTED_KEYS.includes(k))).toEqual(
      CANONICAL_EXTRAS
    );
  });

  it('mirrors every constant value exactly', () => {
    expect(mirror.MAX_FEEDBACK_TITLE_CHARS).toBe(
      canonical.MAX_FEEDBACK_TITLE_CHARS
    );
    expect(mirror.MAX_FEEDBACK_BODY_CHARS).toBe(
      canonical.MAX_FEEDBACK_BODY_CHARS
    );
    expect(mirror.MAX_FEEDBACK_TOOL_NAME_CHARS).toBe(
      canonical.MAX_FEEDBACK_TOOL_NAME_CHARS
    );
    expect(mirror.MAX_FEEDBACK_STATUS_NOTE_CHARS).toBe(
      canonical.MAX_FEEDBACK_STATUS_NOTE_CHARS
    );
    expect(mirror.FEEDBACK_SEARCH_LIMIT).toBe(canonical.FEEDBACK_SEARCH_LIMIT);
    expect(mirror.FEEDBACK_LIST_LIMIT).toBe(canonical.FEEDBACK_LIST_LIMIT);
    expect(mirror.MAX_FEEDBACK_REPLY_BODY_CHARS).toBe(
      canonical.MAX_FEEDBACK_REPLY_BODY_CHARS
    );
    expect(mirror.FEEDBACK_KINDS).toEqual(canonical.FEEDBACK_KINDS);
    expect(mirror.DESK_ALIVE_WINDOW_MINUTES).toBe(
      canonical.DESK_ALIVE_WINDOW_MINUTES
    );
    expect(mirror.FEEDBACK_STATUSES).toEqual(canonical.FEEDBACK_STATUSES);
  });
});
