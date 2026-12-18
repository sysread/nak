# Feedback UI: the administrator's drawer section

Status: PLAN (round-0 draft; the coordinator dispatches this
plan's fresh-context reviewers per Jeff's workflow).

## SYNOPSIS

An administrator-only Feedback section in nak's UI: a drawer tab
listing the reports (search + detail panel), a filing screen for
Jeff's own ideas, replies on threads, and close/reopen controls.
Attribution goes three-way per Jeff's ruling: `human` (Jeff via
the UI), `nak` (the chat LLM via the tool), `desk` (the CLI).
Non-admin accounts never see the tab, and - the privacy floor -
cannot read reports even by crafting requests, because reports
carry internal notes.

The chat tool and the desk CLI keep working identically; this
adds a third consumer on the same op surface.

## BACKGROUND

- **The browser never touches the feedback tables today**: all
  three (`feedback_reports`, `feedback_report_replies`,
  `feedback_status_transitions`) are RLS-enabled with ZERO
  policies - the grant block's own rule makes them unreachable
  through the Data API no matter what it grants
  (docs/dev/feedback.md Gotchas; supabase/schema.sql
  "Data API reachability grants" comment). The venice function's
  service-role client is the only writer/reader.
- **The gate today is dispatch-time in the tool**
  (supabase/functions/venice/tools/feedback.ts - assertAdmin
  reads app_config.admin_user_ids per call). `admin_user_ids` is
  READABLE by every authenticated account (app_config's one
  policy) - the client-side tab visibility can key off the same
  column without a new read surface
  (docs/dev/feedback.md "Where state lives" row in
  architecture.md).
- **A user-auth route tier exists**: `/decisions` is
  browser-triggered but GATEWAY-JWT-ONLY - handleDecisions does
  NO identity check. The identity pattern for `/feedback` is the
  wiki handlers (handleWikiRetry / handleWikiManualUpdate,
  index.ts:919-941, 954-973): userIdFromJwt -> 401 on null
  (including the anon-key-is-a-valid-JWT-with-no-sub case) ->
  user-scoped work. A `/feedback` route joins that tier.
- **The drawer-tab pattern is settled**: the Rules/Skills tabs -
  a DrawerTab union value, the tab in Chat.svelte's tablist,
  "list in drawer, detail in panel" (docs/dev/rules.md Files:
  routing.svelte.ts drawer value + RulesList + Rules.svelte
  panel). Lazy loads per tab.
- **The UI split contract** (docs/dev/frontend-organization.md):
  pure primitives in `src/lib/ui/<feature>.ts` (tested plain),
  Svelte glue in `src/components/`. The rules feature is the
  worked example (ui/rules.ts, ui/rules-list.ts, rules-store.svelte.ts).
- **The reply author check today**: `author in ('assistant',
  'desk')` (schema.sql feedback_report_replies). The constraint
  swap follows the messages_role_check idempotent pattern
  (drop constraint if exists + data backfill + re-add).
- **Reports have no attribution column** - the reporter's
  user_id only. A `filed_by` column (chat | human) is the
  "columns over migrations" add.

## DECISIONS

- **D1 - The admin gate's server half: a `/feedback` route in
  the venice function; RLS stays ZERO-POLICY.** The alternative -
  SELECT policies subquerying `admin_user_ids` - was REJECTED on
  blast radius: it converts three browser-blind tables into
  Data-API-readable ones, and every future policy bug on them is
  a privacy leak of internal notes. With the route, the browser's
  only path is the function, which re-checks the allowlist
  server-side per request (the same assertAdmin the tool uses) -
  the crafting-a-request floor holds by construction. Realtime is
  likewise OFF (poll-on-open + a refresh control): publication
  membership would deliver nothing through zero-policy RLS, and
  the drawer is an admin surface where on-open freshness is
  enough.
- **D2 - One op surface, three consumers.** The tool's op
  functions (reportOp/listOp/getOp/searchOp/replyOp/governOp)
  move to an exported ops module consumed by BOTH the tool
  dispatch and the new route handler - one b-strict
  implementation, one validation, no drift. The route takes the
  same op enum the tool's wire schema declares.
- **D3 - Attribution.** `feedback_report_replies.author` becomes
  `('human','nak','desk')`: the idempotent backfill maps
  'assistant' -> 'nak' BEFORE the constraint re-add; the tool's
  reply op stamps 'nak'; the desk CLI stamps 'desk' (unchanged);
  the UI's reply box stamps 'human'. `feedback_reports.filed_by`
  (new column, check ('nak','human'), default 'nak'): chat
  filings stay 'nak'; the UI filing screen stamps 'human'.
  Renderers label human -> "You" (the only human who can see the
  section is Jeff), nak/assistant -> "Nak", desk -> "Desk".
- **D4 - The drawer tab `feedback`**, the rules pattern: the
  DrawerTab union + Chat.svelte tab (gated on the admin flag) +
  lazy-loaded list/detail; search rides the route's search op
  (server-side ILIKE - the desk's builder); list renders on-open
  and refresh. The detail panel shows the body, the thread with
  author labels, the transition history, and the close/reopen
  and reply controls (the same ops the tool exposes - symmetric
  governance, UI-side).- **D5 - The client admin flag**: a facade method reading
  app_config.admin_user_ids (authenticated-readable - no new
  exposure) cached in the app-state store at unlock; the tab and
  route calls hide/refuse on false. The flag is UI ONLY - the
  server re-checks every request (D1).
- **D6 - The UI split**: pure primitives (list formatting,
  author labels, status colors, the op-payload builders) in
  `src/lib/ui/feedback.ts` + `tests/feedback-ui.test.ts`; the
  Svelte side is composition only (FeedbackList, FeedbackDetail,
  FeedbackComposer) + a small store for the route IO.

## PLAN

- **M1 - Schema**: the author-check migration (backfill
  'assistant' -> 'nak', drop + re-add the check with the three
  authors) + `filed_by` on feedback_reports (idempotent add +
  default 'nak').
- **M2 - The ops module + route**: export the tool's op
  functions; the `/feedback` route (user-auth tier, POST-ONLY -
  the router + CORS are POST-shaped): the wiki-handler identity
  pattern -> assertAdmin -> dispatch op -> JSON. The tool
  dispatch refactored onto the same module (op behavior
  unchanged; the existing Deno tool tests pass after updating
  the author pins 'assistant' -> 'nak').
- **M3 - Browser plumbing**: the facade proxy method (the
  decide() shape) -> the admin flag in app-state -> the
  DrawerTab + Chat.svelte tab (admin-gated) -> the store +
  primitives + components.
- **M4 - Docs + QA**: the desk CLI's list/next gain the
  filed_by render (a small scripts/lib + script change with a
  pin); feedback.md (the UI surface + D1-D3),
  frontend-relevant ledgers (tools.md, architecture.md's
  production-path rows gain 'human'/'ui' writers),
  docs/user/feedback-reports.md (the section promise), the QA
  use-case steps + results rows. The architecture production-path
  table gains UI-path rows with Writer = FUNCTION (the UI files
  through the route; the browser still never touches the
  tables).

Tests written first per surface: route-handler Deno tests (the
decisions-route stub shape), ui-primitive vitest, the author-label
pins.

## RISKS

- **Route auth bugs = privacy leak**: mitigated by reusing the
  function's existing JWT-verified tier + assertAdmin, and the
  zero-policy tables cannot leak via the Data API regardless.
- **The author migration on a live table**: idempotent, additive;
  old rows render as Nak after the backfill.
- **The coupled-deploy window** (r2 wording): the deploy order
  (schema sync BEFORE the function deploy) means the only window
  is schema-applied + old function - the tool stamps 'nak'
  against a constraint that still lacks it - which fails LOUDLY
  (a check violation) and SELF-HEALS in the same deploy when the
  new function lands seconds later; the reverse (new function +
  old schema) is prevented by the ordering.
- **Catalog/prompt drift**: none - the chat tool's wire schema
  description already teaches v2 governance; the UI adds no
  prompt surface.

## VERIFICATION

- Gate green; route tests + UI primitive tests first-then-green.
- Playwright QA: the drawer as admin (list/search/file/reply/
  close/reopen + author labels), the tab hidden for a non-admin
  seed user, the route refusing a crafted request from a
  non-admin account (curl with a family JWT - the privacy floor).
- Teardown verified by process checks.

## AMENDMENT (round-1 review folded - REVISE verdict, no blocker)

The reviewer verified the privacy gate HOLDS by construction
(gateway JWT -> assertAdmin; zero-policy RLS blocks Data API +
realtime; user-scoped ops; no RPC touches the tables). Folded:

- **SF-1 - The identity pattern**: the route follows
  handleWikiRetry/handleWikiManualUpdate (index.ts:919-941,
  954-973): userIdFromJwt -> 401 on null -> user-scoped work -
  INCLUDING the anon-key-is-a-valid-JWT-with-no-sub case (401).
  NOT handleDecisions, which carries no identity check. The
  /decisions citation in D1 is corrected to this.
- **SF-2 - The tool tests DO change**: the author pins at
  feedback_tool.test.ts:478/498 assert 'assistant' - the M1
  swap updates them to 'nak' (+ any 'assistant' assertions in
  the desk script tests). The "pass untouched" claim is retired;
  the ops-module refactor still must not change op BEHAVIOR.
- **SF-3 - Coupled-deploy window** (RISKS): old function + new
  check (the tool stamps 'nak' against a constraint that lacks
  it) and new function + old rows both fail LOUDLY and
  retryably; the deploy order (schema sync BEFORE function
  deploy) means the window is one phase wide inside one deploy.
- **SF-4 - The production-path table**: Writer stays FUNCTION
  for every new row (the UI files THROUGH the route; the browser
  still never touches the tables).
- **SF-5 - The routing contract**: DrawerTab union +
  DRAWER_VALUES membership, the deep link
  `?drawer=feedback&report=<id>` (the rule=<id> pattern),
  tests/routing.test.ts updates; the screen lives in
  src/screens/, the list in src/components/ (the rules
  placement).
- **SF-6 - The states**: empty (no reports - "queue clear" copy),
  loading (on-open + refresh), error (route failure surfaces a
  retry line); a close/reopen lost-race error auto-refetches the
  report before surfacing.
- **Nits taken**: actor stays ('account','desk') with a render
  label map (author vocabulary and actor vocabulary are
  different axes); the route is POST-only (the router + CORS
  are POST-shaped - GET dropped); the QA non-admin seed recipe
  is named (a second local user via adminCreateUser, checked
  for tab-hiding + route refusal); the four citation nits
  (zero-policy in the Data model section; the desk's builder
  follows the edge tool's ilike pattern; rules-store.svelte.ts
  is at src/lib/ root; feedback.md's Files op-enum line
  refreshed); the desk list/next render filed_by.
