/**
 * Rules char-limit constants for the edge function side. Mirrors the
 * limits in src/lib/rules.ts (the skills-limits island pattern - the
 * edge function cannot load browser modules).
 *
 * The browser-side src/lib/rules.ts remains the canonical source; all
 * constants are mirrored so the pair stays a complete copy: a partial
 * mirror invites drift the next time a constant is added. Keep in
 * lockstep with the browser original - tests/rules-limits-parity.test.ts
 * pins the pair.
 */

export const MAX_RULE_STATEMENT_CHARS = 400;
export const MAX_RULE_SITUATION_CHARS = 400;
export const MAX_RULE_RATIONALE_CHARS = 1000;
export const MAX_RULE_CHANGELOG_MESSAGE_CHARS = 200;
export const RULES_SEARCH_LIMIT = 20;

// The near-duplicate bar every writer shares - chat save-create
// (venice/tools/rules.ts) and the capture worker
// (venice/agents/rules_capture.ts) both read a
// rules_nearest_by_statement hit at or above this as "the rule
// already exists". Canonical: RULES_NEAR_DUP_COSINE in
// src/lib/rules.ts (the panel's create-form advisory).
export const RULES_NEAR_DUP_COSINE = 0.5;
