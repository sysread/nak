# Rules plan

Status: DRAFT (pre-refinement)

A per-user rules engine for chat: durable one-line rules for how
Nak should behave ("when I ask for code, lead with the diff"),
each bound to a situation, fired by semantic match on every turn
and injected into the model's context automatically. Modeled on
thatch's Locutus Rules engine (report from the thatch intake desk,
2026-12-16, at thatch main ec070fd; spot-checked against
`~/dev/thatch/src/{db,locutus,scoring-engine,tool-defs}.ts`) and
exposed the way memories and samskara are: a drawer tab with
search, a detail panel, a history (changelog) surface, and a
diagnostic pill.

## SYNOPSIS

- New `rules` store: one row = situation (the match surface,
  embedded) + statement (the rule) + rationale (what earned it)
  and a confirm/disconfirm posterior (thatch's model, k=5
  pseudo-counts, prior 0.5), plus a `last_author` stamp
  (skills pattern).
- Capture: the chat model saves/refines rules via a new `rules`
  combination tool (the skills combo-tool pattern); the user
  edits the same store from the panel. No background writer in
  v1 (matches thatch: no sweeps, no decay).
- Auto-presentation: a server-side priming-stage fire (the
  samskara-fire shape) - embed the user's message once, top-k
  matching rules by centered cosine, splice a system-role block
  after the history and before the `<think>` chain.
- Browser: a `rules` drawer tab (Memories pattern) - sidebar
  semantic search, detail panel with inline edit + confirm /
  disconfirm, changelog panel as the default history surface -
  plus a diagnostic pill listing the rules fired this turn. The
  only background writer is the embedding backfill (as for every
  embeddable table); there is no maintenance writer - no sweeps,
  no decay (matches thatch).
- Riders: prompt-augmentation contract update (new injector),
  dev + user docs, QA use case.

## DECISIONS (resolved scope, do not re-litigate)

- **D1 - One table; the matcher is a column, not a graph.**
  Thatch splits matchers from rules with many-to-many edges so
  one rule can serve several drafting surfaces (db.ts:479-527).
  Nak v1 folds them 1:1: each rule row carries its own
  `situation` text and embedding. The samskara 1:1
  claim+embedding shape is the house precedent for matched
  injection; the edge graph is generality a personal store does
  not need yet. Adding edges later is an additive migration.
- **D2 - Injection is a system-role block, not a `<think>`
  block.** Rules are user-issued standing instructions; the
  `<think>` chain is framed as the model's inner life with
  explicit silent-override permission (prompt-augmentation.md
  "Provenance markers and fourth-wall framing",
  docs/dev/prompt-augmentation.md:105-135) - the wrong register
  and the wrong attribution (assistant rows, not user
  authority). Row-1 appendices are cache-stable by contract
  (prompt-augmentation.md "The contributors" table and the
  metadata/cache gotcha at :265-276); per-turn matched rules
  are volatile, so they ride outside the cached prefix with the
  other volatile injections. Position: spliced immediately
  after the history and BEFORE the `<think>` chain, preserving
  the chain's documented "closest to the generation point"
  property (prompt-augmentation.md "The `<think>` chain is
  recency-ordered" bullet, :92-97). The
  block opens with a provenance HTML comment naming nak, and
  RULES_BLOCK (system prompt) states the yield rule: a rule
  conflicting with the user's explicit current request loses.
- **D3 - One shared embed per turn.** The priming stage embeds
  the user text once (today the only UNCONDITIONAL per-turn
  embed is `queryFiredSamskaras`'s localEmbed call,
  supabase/functions/venice/priming/samskara.ts:182, which
  `fireSamskaras` (:272) wraps and the think-chain stage drives
  with userText at priming.ts:788; context recall also embeds,
  but only on refresh turns - context-recall.ts:430) and passes
  the vector to both the samskara fire and the rules fire. A
  rules fire without samskara activity still embeds (the embed
  is hoisted to the priming stage, not owned by samskara).
  Mechanism: the embed is STARTED at stage entry and shared as
  a promise - awaiting a finished vector before the stage's
  Promise.all would serialize embed latency ahead of the
  pregame window and extend priming wall-clock past
  PRIME_WINDOW_MS (priming.ts:76, 766-784). Blast radius:
  `queryFiredSamskaras` has a third caller, the second-thoughts
  refinement probe (priming.ts:610), whose query is the
  composite doubt-note + user text (:605-607) and which KEEPS
  its own per-call embed - it cannot use the shared userText
  vector; on that path the rules fire reuses the probe's
  composite-query vector instead (see the injection matrix).
  The hoist threads an optional precomputed embed through
  `fireSamskaras` -> `queryFiredSamskaras`, which has two
  production callers today (`fireSamskaras` at
  samskara.ts:285, the refinement probe at priming.ts:610) and
  gains the rules fire as its third.
- **D4 - Confidence is thatch's posterior, moved only by
  explicit signals.** confirm/disconfirm counts with k=5
  pseudo-counts and prior 0.5:
  confidence = (confirm + k*0.5) / (confirm + disconfirm + k),
  applied atomically in one UPDATE inside a Postgres RPC
  (scoring-engine.ts:343-366, minus the soft term). No decay,
  no staleness, no judge, no cron maintenance in v1 - thatch
  ships none and nak's rule count will be small. V1 signal
  vocabulary is confirm/disconfirm only: no `soft` op on the
  wire (a partial pushback is a disconfirm whose message
  carries the nuance), and the soft weight is NOT shipped - a
  parameter no input can reach is dead config; re-adding it
  later is additive.
- **D5 - Dedup at creation, centered cosine 0.50; a hit moves
  nothing.** Raw gte-small cosine floors at ~0.67 regardless of
  meaning, so thresholds are centered (samskara.md "Similarity
  calibration"; MINT_DEDUP_COSINE=0.50 centered).
  `rules_nearest_by_statement` returns the closest existing
  rule. A hit is a NO-OP: return the existing row, no insert,
  no confidence change, no changelog entry - a duplicate save
  is not evidence the rule proved right, and D4 forbids moving
  confidence on anything but an explicit signal. (Thatch's
  reinforce-on-dedup is not ported; samskara's reinforce is
  different there - it folds genuinely re-observed substrate
  evidence, which a duplicate save is not.) The panel's create
  form runs the same check and shows a "like this existing
  rule" prompt. The save-time embed is for the DEDUP CHECK ONLY
  (both writer paths): the saved row always ships a null
  embedding, and the backfill owns every null->vector
  transition. Embed-failure policy: if the embed call fails,
  the save proceeds WITHOUT the dedup check, the embedding
  stays null for the backfill, and a warn is logged - the
  accepted cost is a rare twin rather than a failed save.
- **D12 - Small-corpus posture: on-the-fly mean, explicit
  cold-start behavior.** The centered cosine needs a per-user
  corpus mean. Samskara materializes one into a table refreshed
  by its hourly sweep with count floors (schema.sql:8627,
  8722-8732); rules has no background maintenance (D4), so
  `_rules_centering_mean` computes the mean INLINE in the RPCs
  (avg of situation_embedding over the user's embedded rules -
  ALL of them, not just enabled ones, so toggling a rule never
  shifts the match statistics; firing filters on enabled
  separately) - viable because the corpus stays small by design
  (D10). Cold start, below `RULES_CENTER_MIN_COUNT = 3`
  embedded rules: centering is skipped entirely - the dedup
  check SKIPS (every save is allowed; samskara's cold-start
  rule, schema.sql:8726-8731) and the fire runs on raw cosine
  with NO score-floor rejection, firing every embedded enabled
  rule up to k - with two rules, "both apply" is the honest
  answer, and raw-cosine saturation (the D5 premise) only
  destroys RELEVANCE ordering, which a corpus too small for
  statistics cannot supply anyway. At/above the floor, the
  centered ramp and the score floor apply normally.
- **D6 - The embedding input is the situation text, verbatim.**
  Fire matches user-message embedding to situation embedding;
  composing the embed input would split the space (the
  samskara-predictions verbatim lesson, embed-input.ts:212-222).
- **D7 - Changelog logs signals, not fires.** kinds: create /
  update / delete / confirm / disconfirm (memory_changelog
  shape: statement snapshot, commit-style message 1-200 chars,
  select+insert-only RLS - schema.sql memory section). Fires
  are too frequent for the history; they get `last_fired_at` +
  `fire_count` columns and the live pill instead. Deliberate
  divergence to state in the eventual rules.md: memories'
  changelog excludes confidence-only ops as nudge churn
  (memory.md "What gets logged"), but rules DO log
  confirm/disconfirm - an explicit signal is the rule's
  evidence history, the very thing the page exists to show.
- **D8 - A per-rule `enabled` flag.** A rule that sometimes
  misfires should be pausable without losing its history.
  Disabled rows never fire, render gray, and stay editable.
- **D9 - Settings toggle `rulesEnabled`, default on.** Gates
  the fire injection and the pill only; the tool and panel stay
  available (the intents-toggle pattern: prompt-augmentation.md
  contributors table). Server-side gate reads settings with the
  DEFAULT-ON polarity `!== false` - the intents comparator at
  priming.ts:215 is `=== true` because intents are default-off;
  copying it blind would read every existing profile (no key)
  as off. Browser plumbing enumerated in M4.
- **D10 - No topics filter in v1.** Search is semantic + ILIKE
  (the memories pipeline). Topic tagging is a curation unit for
  a corpus that will stay small; deferred.
- **D11 - Panel writes are direct RLS writes (the memories
  pattern), with the browser owning the audit trail.** The
  panel's content writes (create / edit / delete) call the
  facade against the session client (RLS in force); the browser
  inserts the changelog row (insert-only RLS policy allows it -
  the Memories panel does exactly this for its direct edits,
  memory.md "What gets logged") and stamps `last_author='user'`
  on content writes only (create/update; a delete's row is
  gone; signals and the enable toggle change no content and
  leave `last_author` alone). Signal ops (confirm /
  disconfirm) and the enable toggle are also direct writes;
  their changelog kinds come from D7's vocabulary
  (enable-toggle -> kind `update`, message "enabled" /
  "disabled"). The create form's near-duplicate check embeds
  the proposed situation via the existing `SupabaseService.embed`
  proxy (the same browser embed path `searchMemoriesSemantic`
  uses - the first browser WRITE-path embed, marked with a
  comment; one extra round trip on create only) and runs
  `rules_nearest_by_statement`; the row it eventually saves
  still ships a null embedding for the backfill (D5). The
  save-time tool path (M3) is the model's twin of this same
  contract.

## The thatch model being adapted

From the intake desk's report + source spot-checks:

- Four tables (matchers / rules / edges / provenance); rules
  carry confidence + confirm/disconfirm counts; every signal
  writes provenance with a rationale (db.ts:479-527).
- One update tool takes matcher + rule + signal + rationale in
  a single call, embeds both texts, dedups at creation, and
  either mints (+edge) or adjusts confidence
  (tool-defs.ts:1893-1930).
- Two read surfaces: a query tool (embed context, match
  matchers, score rules, cap 20) and an auto-fire nudge on the
  user's own messages (runtime.ts:~2670-2710), scored
  matcher-cosine x edge-weight x confidence
  (scoring-engine.ts:157).
- Maintenance: config toggle default-on; dedup at creation
  only; no decay; no hygiene pass; the evidence trail is the
  provenance ledger.

Nak keeps the semantic core (situation-matched rules, evidence-
moved confidence, provenance-as-history, creation-time dedup)
and swaps the transport to nak's shapes: Supabase tables + RPCs
instead of SQLite, the priming stage instead of a prompt nudge,
a combo tool instead of four flat tools, a drawer tab instead
of CLI list output.

## State and transition matrix

Row state (DB, per rule):

| state | values | transitions | who |
| --- | --- | --- | --- |
| enabled | true / false | either direction | user only (panel toggle; no tool op in v1) |
| embedding | null / vector | null -> vector only (backfill claim); text edit -> null (trigger) | embed backfill; edit paths |
| confidence | (confirm + k*p0) / (confirm + disconfirm + k), 0..1 | confirm raises, disconfirm lowers; no decay | confirm/disconfirm ops only |
| fire bookkeeping | fire_count, last_fired_at | stamped on every fire | server fire path only |

Panel state machine (screen modes, the skills-panel shape):

| mode | entered when | exits to |
| --- | --- | --- |
| history (default) | no `route.rule` | detail: row click; create: New |
| create | New button | history: cancel/save (saving past the near-duplicate prompt IS the save - the prompt is advisory, D5) |
| detail | `route.rule` set | history: back; edit: Edit; confirm-delete strip |
| edit | Edit in detail | detail: save/cancel; confirm-delete strip (delete is reachable from detail AND edit, matching the Skills panel machine) |

Realtime precedence (applied after the bus event's refetch):

1. DELETE of the open rule wins over everything -> history mode
   with a removed-elsewhere notice.
2. Local edit state beats a realtime UPDATE (last write wins on
   save; cancel refetches).
3. Search filters the sidebar only; a detail selection outside
   the results stays open with a clear-search hint.

Per-turn injection states:

| condition | outcome |
| --- | --- |
| `rulesEnabled` off | no block, no pill payload |
| on, no rule above the score floor (corpus >= center floor) | no block, no payload |
| on, corpus below the center floor (D12) | block with all embedded enabled rules (up to k); payload published |
| on, matches | block spliced after history; pill payload published |
| second-thoughts refinement turn | rules fire with the probe's composite-query vector; block + payload as above |
| quick-send turn | no block, no payload (deliberate full skip, parity with samskara) |

Pill: present-but-disabled (rendered, inert - the recall-pill
pattern) until a payload arrives this turn -> visible with the
fired count -> click opens the modal listing them. Absent on
the brand-new-chat screen.

## Deltas from the thatch locutus template

Verified against `~/dev/thatch/src` at ec070fd (db.ts, locutus.ts,
scoring-engine.ts, tool-defs.ts), 2026-12-16.

| # | divergence | template behavior | nak choice |
| --- | --- | --- | --- |
| 1 | matcher/rules split | 4 tables, matchers many-to-many rules via weighted edges (db.ts:479-527) | 1:1 `situation` column on the rule row (D1) |
| 2 | auto-surface | prompt nudge block + query tool, host-side (thatch runtime.ts:~2670-2710, tool-defs.ts:1802-1850) | server priming fire -> system-role block (D2) |
| 3 | embeddings | SQLite BLOB via passageEmbed, no backfill | pgvector(2048) via localEmbed + claim-based backfill registry |
| 4 | confidence math | k=5, p0=0.5, soft=0.25 posterior, atomic SQLite UPDATE (scoring-engine.ts:14-16, 343-366) | same posterior in one Postgres RPC; no `soft` wire op (D4) |
| 5 | creation dedup | raw-cosine 0.85 rule + matcher checks (tool-defs.ts:1893-1930) | centered cosine 0.50, single check, skips below the center floor (D5, D12) |
| 6 | fire scoring | matcher-cosine x edge-weight x confidence | samskara fire formula minus the health term (M1) |
| 7 | maintenance | none: no decay, no hygiene pass | none in v1 (parity, D4) |
| 8 | history | provenance rows, read via CLI list | `rules_changelog` + panel history surface (D7) |
| 9 | toggle | `locutus.enabled` config, default true | `rulesEnabled` settings JSONB, default on (D9) |
| 10 | writers | session agent via one update tool | chat model via `rules` combo tool + user panel; no other agents |

## M1 - Schema + data layer

- `supabase/schema.sql` (rules section, created BEFORE the
  trailing Data API grant block - architecture.md "Data API
  grant block"):
  - `rules` table: id, user_id, statement, situation, rationale,
    enabled bool default true, confidence real default 0.5,
    confirm_count real, disconfirm_count real, fire_count int,
    last_fired_at timestamptz, embedding vector(2048),
    embedding_model text, embedding claim pair, last_author
    check in ('user','assistant') default 'user', created_at,
    updated_at. RLS all four = auth.uid(). Index
    (user_id, created_at desc); partial (user_id) where
    embedding is null for the backfill claim.
  - Triggers: touch_updated_at; clear_rules_embedding_on_change
    (situation text change nulls the embedding + claim pair).
  - Realtime: publication membership + unique (id, user_id)
    replica-identity index (the memories DELETE gotcha,
    memory.md "Gotchas").
  - RPCs (all with the b-strict `p_user_id default null`
    overload, plus explicit `execute` grants to service_role
    following the house pattern at schema.sql:17747-17748 -
    nothing tests these, so a missing one fails only at
    runtime): `rules_fire_top_k` (centered cosine via
    `_rules_centering_mean` computed inline per D12, the
    samskara_fire_top_k shape - schema.sql:8835-8888 - minus
    the health term: score = ramp(centered/0.30) x
    sqrt(confidence) x (1 + 0.1 x ln(1 + confirm +
    disconfirm)), WHERE enabled AND embedding is not null, with
    the D12 cold-start branch), `rules_stamp_fires` (bump
    fire_count/last_fired_at), `rules_nearest_by_statement`
    (D5; skips below the D12 center floor),
    `rules_adjust_confidence` (D4 posterior formula, no soft
    term), and the embed-claim pair `claim_next_pending_rule` /
    `save_rule_embedding_if_claimed` (the EMBED_SOURCES
    contract: "one entry here plus its claim/save RPC pair" -
    embed-input.ts:163-176; a missing claim RPC fails silently
    in the backfill drain - backfill.ts:277-278 skips on claim
    failure, the same silent-skip class as the documented
    2026-08 registry omission).
  - `rules_changelog` table (D7, memory_changelog twin).
- `supabase/functions/_shared/embed-input.ts`: a `rules` entry
  in EMBED_SOURCES (claim/save RPC pair, buildInput = verbatim
  situation). The cron-driven backfill
  (supabase/functions/_shared/backfill.ts) drains any
  registered source - the registry entry is the only new code;
  no worker changes. This is what re-embeds panel edits after
  the trigger nulls them.
- `supabase/functions/_shared/rules-limits.ts`: statement 400 /
  situation 400 / rationale 1000 / message 200, mirrored in
  `src/lib/rules.ts` (the skills-limits island pattern, pinned
  by a parity test - skills-limits-parity.test.ts).
- Slice + facade: `src/lib/supabase/types/rules.ts`,
  `src/lib/supabase/rules.ts` (list page, get, ILIKE search,
  save, delete, confirm/disconfirm, changelog read), the
  semantic-search twin in a service-level `src/lib/rules.ts`
  OUTSIDE the slice (it needs the facade's embed proxy - the
  placement mirrors `src/lib/memories.ts`, whose
  `searchMemoriesSemantic` lives outside its slice for the
  same reason), facade delegates (supabase.ts banner group).
- Tests FIRST: slice test against a stubbed client; island
  parity test.

## M2 - Fire + injection (server)

- `venice/priming/rules.ts`: `fireRules` - embed via the shared
  embed promise (D3), run `rules_fire_top_k` with `K_RULES = 4`
  as the RPC's k_max, drop sub-floor rows ONLY when the corpus
  is at or above the D12 center floor (below it, no floor
  rejection: every embedded enabled rule up to k fires, per
  D12 and the injection matrix), stamp fires.
  Swallow-everything contract like the other priming pipelines.
- `venice/priming/rules-format.ts`: pure block formatter (the
  samskara-format.ts pattern, self-contained): provenance
  comment, framing line, one flattened line per rule
  (oneLine - the skills-index injection defense), per-BLOCK
  budget `RULES_CHAR_BUDGET = 800` chars (~200 tokens; samskara
  gets 2400 for its two blocks together, and rules are
  one-liners), overflow drops lowest-scored rules first (the
  samskara formatter's weakest-drop rule) - never mid-rule
  truncation and never exceeding the budget. The formatter is
  a self-contained server module (the samskara-format.ts:9-10
  precedent: no relative imports), so it re-implements the
  oneLine flatten INLINE rather than importing it from
  `src/lib/chat/system-prompt.ts`; a parity test pins the two
  against each other. Also owns
  `RULES_FIRE_SCORE_FLOOR = 0.15` (samskara's twin constant
  lives here too, FIRE_SCORE_FLOOR = 0.01 at
  samskara-format.ts:101; the rules floor sits above the
  ramp's loose-topical band so only confidence-bearing
  relevant rules render).
- `priming.ts`: hoist the userText embed as a promise STARTED
  at stage entry (D3); splice the block after the history and
  BEFORE the think chain and the trailing metadata system row.
  Splice-order determinism is a mechanism, not a wish: the
  think chain also inserts at `history.length - 1`
  (priming.ts:1022) and whichever splices second lands later -
  so the rules splice is sequenced FIRST (or folded into the
  think chain's assembly at index 0), and the M2 orchestration
  test asserts the FINAL arrangement (rules, then thinks, then
  metadata), not just that something was spliced. Stamp fires
  for exactly the RENDERED set (the formatter's survivors -
  samskara sizes k to the rendered set for the same reason,
  samskara.ts:197-213), never the pre-budget set. Gate on
  `rulesEnabled` with the D9 default-on polarity. Skip
  semantics per the injection matrix: quick-send skips
  entirely (the existing `skipPriming` path); the
  second-thoughts refinement fires rules on the probe's
  composite-query vector; on that path the rules block splices
  adjacent to the probe's doubt block, ahead of the trailing
  metadata row, and the orchestration test covers that
  arrangement too. Rules fired on the probe path DO stamp
  fire_count - unlike samskara's deliberately read-only probe,
  rules have no cohort machinery to protect.
  samskara.md Interactions ledger
  gains the embed-hoist note.
- Pill payload wire path (enumerated): PrimingEvent union in
  `supabase/functions/_shared/venice-stream.ts`; the client
  decode/guard lives in `src/lib/chat/stream-transport.ts`
  (the `isPrimingOp` unknown-op guard - unknown kinds are
  dropped silently, so pre-update clients tolerate the new
  event) and the consumer switch in
  `src/lib/chat/stream-events.ts`; then the callback plumbing
  through `src/lib/chat/loop.ts` + `src/lib/chat/types.ts` and
  the Chat.svelte handler into the pill context.
  (`src/lib/venice.ts` carries only the type union.)
- RULES_BLOCK in `src/lib/chat/system-prompt.ts` (static,
  cache-safe): what rules are, the injected-block framing, the
  yield rule (D2), announce-every-write.
- prompt-augmentation.md: new wire row, contributors row,
  ordering note, observability entry, and the rules rows under
  "Deliberate full skips" (quick-send = full skip; refinement
  = partial: samskara cohort skipped, rules fired).
- Tests FIRST: formatter unit tests; a NEW Deno unit test for
  the `fireSamskaras` / `queryFiredSamskaras` pair BEFORE the
  signature change (none exists today - the orchestration test
  stubs both; cover the null contracts: empty text, embed
  failure, RPC failure, dormant corpus, and embed-reuse
  semantics when the vector is passed in); orchestration test
  asserting the final splice arrangement (the
  priming-orchestration pattern).

## M3 - Capture tool

- `src/lib/tools/rules.schema.ts`: one combo tool, op enum
  list/get/search/save/confirm/disconfirm/delete (the skills
  combo pattern; op-conditional validation via the ArgErrors
  pass).
- `supabase/functions/venice/tools/rules.ts`: b-strict
  implementation; save embeds the situation via localEmbed for
  the DEDUP CHECK ONLY and runs the D5 dedup (no-op on a hit;
  the D5 embed-failure policy governs; the saved row ships a
  null embedding for the backfill), confirm/disconfirm route
  through `rules_adjust_confidence`; every MUTATING write op
  logs a changelog row with the D7 kind mapping (save ->
  create or update; confirm/disconfirm -> their kinds; the
  dedup-hit no-op and the read ops - list / get / search -
  log nothing) and stamps last_author='assistant' on content
  writes only (same rule as D11's panel side).
- SKILLS_BLOCK routing edit in `src/lib/chat/system-prompt.ts`
  (ships in the same milestone as RULES_BLOCK - the two blocks
  land together or not at all): SKILLS_BLOCK currently routes
  "when I ask for X, do it this way" statements to skill
  capture; that statement class now splits - task guidance
  stays skill material, "how Nak treats me" statements route
  to the rules tool. Without this edit the model receives
  contradictory routing from two blocks in the same system
  prompt and preference captures misroute to skills.
- RULES_BLOCK capture teaching (the 2026-10-30 skills lesson):
  name the concrete trigger (the user states a standing
  preference for Nak's behavior, or corrects it), the
  tie-breaker (a rule = how Nak treats the user; a skill = how
  to do a task; a memory = a fact about the user's world), the
  empty-store counter, and the closed write surfaces (not
  memory_save, not skills save, not wiki_save).
- Tests FIRST: Deno tool behavior test + barrel membership
  test; system-prompt block test.

## M4 - Browser surfaces

- `src/lib/rules-store.svelte.ts` (the memories-store pattern:
  browse/search regimes, supersede token, AbortController),
  `src/lib/rule-events.ts` bus, realtime relay in Chat.svelte.
- `RulesList.svelte` sidebar (search, 200ms debounce, rows with
  confidence chip), `src/screens/Rules.svelte` panel (detail
  with inline edit / confirm / disconfirm / enable / delete,
  create form with the D5 near-duplicate prompt),
  `RulesChangelogPanel.svelte` as the default no-selection
  surface (the MemoryChangelogPanel pattern). Panel writes are
  the D11 direct-RLS path: browser-inserted changelog rows,
  `last_author='user'`, embed proxy for the create-form check,
  null embedding left to the backfill.
- Routing: `?drawer=rules` + `?rule=<id>` (routing.svelte.ts).
- Settings plumbing for `rulesEnabled`: the settings type
  (src/lib/supabase/types/settings.ts), the validated-patch
  allowlist (src/lib/supabase/settings.ts), app-state default +
  reset (src/lib/app-state/root.svelte.ts, lifecycle.ts), the
  apply-on-unlock (src/lib/app-state/settings.ts), and the
  Settings.svelte row.
- Realtime: `subscribeToRuleChanges` in
  `src/lib/supabase/realtime.ts` (the `subscribeToMemoryChanges`
  twin) plus its facade delegate - the bus relay in Chat.svelte
  consumes it.
- Diagnostic pill: registry entry + modal listing this turn's
  fired rules (payload from the M2 priming event); present but
  DISABLED until a payload arrives (the recall-pill pattern -
  rendered, inert).
- Tests FIRST: ui primitives + store + registry test updates.

## M5 - Docs + QA

- `docs/dev/rules.md` (Role/Files/Entry points/Data
  model/Contracts/Interactions/Gotchas) + README index;
  Interactions-ledger updates in memory.md, skills.md,
  samskara.md, prompt-augmentation.md, diagnostic-pills.md,
  chat.md, tools.md, settings.md, embeddings.md (the
  EMBED_SOURCES registry it documents gains a source), and
  second-thoughts.md (the refinement turn's skip contract
  changes: rules now fire on the probe path).
- `docs/user/rules.md` (plain English, no samskara-style
  jargon) + user README index + Help smoke test.
- `docs/qa/use-cases/rules.md`: walkthrough covering save via
  chat, auto-fire injection, panel edit, history, pill;
  executed against the running stack with results rows.

## Gotchas and risks

- **Prompt-cache:** the rules block rides outside the cached
  prefix by design (D2); keep it byte-tight (budget) so the
  per-turn cost stays small.
- **Injection safety:** statements are model-authored text
  rendered into a prompt surface - every rendering goes through
  oneLine (the skills index defense; pinned by test).
- **Mixed-version window:** additive tables/columns only; the
  old frontend never reads `rules` (deploy-pipeline memory).
- **Grants block ordering:** the new tables must be created
  before schema.sql's trailing Data API grant block
  (architecture.md); tests/schema-grants.test.ts enforces.
- **Realtime DELETEs:** the replica-identity index is
  load-bearing (M1's realtime bullet; memory.md Gotchas).
- **Small corpora are permanent, not a phase:** the centering
  posture (D12) is the steady-state design, not a cold-start
  workaround to rip out once the corpus grows.
- **A situation edit blanks the rule until the backfill
  cycle:** the trigger nulls the embedding, the fire skips the
  row, and the backfill's drain cadence owns the re-embed - a
  rule can silently stop firing for up to one drain cycle
  after an edit. Inherent to the shared backfill design
  (memories behave the same way); accepted. Companion window:
  while the embedding is null the row is invisible to
  `rules_nearest_by_statement`, so a duplicate can be minted
  until the backfill lands - same accepted-cost class as D5's
  embed-failure policy.
- **Samskara coupling:** the embed hoist (D3) touches the
  samskara fire path; the new fire-pair unit test plus the
  orchestration test pin both fires' behavior across the
  change.
