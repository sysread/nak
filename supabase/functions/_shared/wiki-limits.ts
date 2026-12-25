/**
 * Wiki char-limit constants for the edge function side.
 * Mirrors the limits in src/lib/wiki.ts. Consolidated here
 * so the wiki combination tool (tools/wiki.ts), the record helpers
 * (tools/_record_helpers.ts),
 * the wiki agent (agents/wiki.ts), the wiki_records agent
 * (agents/wiki_records.ts), and the embed input composer
 * (_shared/embed-input.ts) all reference one source instead of
 * maintaining independent copies.
 *
 * The browser-side src/lib/wiki.ts remains the canonical source for
 * the four copied limits; tests/wiki-limits-parity.test.ts pins this
 * mirror against drift.
 */

export const MAX_WIKI_TITLE_CHARS = 200;
export const MAX_WIKI_CONTENT_CHARS = 24000;
export const MAX_WIKI_RECORD_CONTENT_CHARS = 8000;
export const MAX_WIKI_RECORD_TAGS = 24;
export const MAX_WIKI_RECORD_TAG_CHARS = 40;
export const MAX_WIKI_CHANGELOG_MESSAGE_CHARS = 200;
