# Prompt augmentation layer

Several features independently shape what the model sees on a single
chat turn. Individually each is documented with its own feature doc;
together they form a layer with no single owner - the **prompt
augmentation layer**. This doc is that layer's contract: who may inject
what, in what order, when it counts as fresh, how it degrades on
failure, and where it is observable. The code that enforces the
contract lives in two places: the browser assembles the baseline system
prompt + conversation + metadata in `src/lib/chat/loop.ts`
(`runChatLoop` -> `requestMessages`), and the server's priming stage
(`supabase/functions/venice/priming.ts` `runServerPriming`, the opening
stage of `getStreamingResponse`) appends the bias appendix and splices
the `<think>` chain before the first round. Priming runs server-side so
the whole turn survives a browser disconnect; this doc is the spec both
halves implement.

Read this before adding a new turn-time injector, changing the order of
the existing ones, or touching the freshness fuses - a regression here
is behavioral (the model answers differently), not a crash, so the
gate won't catch it.

## The wire shape of one turn

`runChatLoop` assembles a `VeniceMessage[]` in this exact order:

```text
1. system   baseline prompt  - identity, voice, tool catalog, + bias appendix, + intents appendix
2. system   user-configured system prompts (Settings -> "you are a pirate")
3. ...       the conversation history (prior turns + the latest user message)
4. system    the matched rules block (the rules fire; nak:rules
             provenance comment)
5. assistant <think>  context-recall note      | the priming chain, spliced
6. assistant <think>  samskara compound summary | onto the tail of the
7. assistant <think>  samskara situational fire | conversation, AFTER the
8. assistant <think>  intuition synthesis       | latest user message
9. system   per-turn metadata block (LAST on the wire)
```

Three distinct injection surfaces:

- **The baseline system prompt (row 1)** carries the slowly-changing,
  always-on context: the tool catalog and the bias-profile appendix.
  The tool catalog is assembled by `buildSystemPrompt()` in
  `src/lib/chat/system-prompt.ts` (browser); the bias-profile appendix is
  rendered and appended server-side by `applyBiasPriming`
  (`supabase/functions/venice/priming.ts`) before the first round,
  joined with the same blank-line separator so the wire bytes match.
- **The rules block (row 4)** carries user-issued standing
  instructions matched per-turn (see `./rules.md`). Register is
  directive, not inner-life: rules are the user's standing
  instructions, so the block is a system-role message carrying a
  `nak:rules` provenance comment instead of a `<think>` row. Its
  wording self-identifies the source (rules the user stated or
  ratified, not inferred expectations) so the model can tell it
  apart from the `<think>` chain's learned patterns
  mid-conversation; see the Delineation sections of
  [`./rules.md`](./rules.md) and [`./samskara.md`](./samskara.md). It
  splices FIRST at the metadata row's index so the `<think>` chain
  (spliced at the same index) lands after it - the chain keeps its
  documented recency position.
- **The priming `<think>` chain (rows 5-8)** carries the volatile,
  per-turn context. These are synthetic `assistant` rows the model
  reads as its own immediately-prior thoughts, so they sit at the tail
  of the conversation, right before it generates. They are never
  persisted - they exist only in the in-memory `history` baton for this
  request.
- **The per-turn metadata block (row 9)** carries turn-volatile ambient
  state: wall-clock, the thread attachments inventory, the
  emphasis-markdown nudge, the title nudge, and - the final
  section, after the title nudge - the skills index: one
  `name: description` line per saved skill, flattened and entry-
  and byte-capped, the model's trigger surface for loading a
  matching skill's body on demand. It rides LAST for
  prompt-cache economics (see Gotchas).

## The contributors

| Injector | Surface | Source | Cache | Freshness gate |
| --- | --- | --- | --- | --- |
| Bias profile | system appendix (row 1) | `applyBiasPriming` (`supabase/functions/venice/priming.ts`) | `bias_summary` row | read once per turn; tier + render-cap filtered |
| Intents | system appendix (row 1, after bias) | `applyIntentPriming` (`supabase/functions/venice/priming.ts`) | active `intents` rows | gated on the toggle; bias-aware combined cap; off by default |
| Rules | system block (row 4) | `fireRules` (`venice/priming/rules.ts`) | computed per turn (no cache) | score floor applied only at/above the centering floor; `rulesEnabled` gate (default ON); shares the user-text embed with the samskara fire |
| Context recall | `<think>` (row 5) | `runContextRecallPipeline` (`venice/priming/context-recall.ts`) | `threads.context_recall_payload` | `isPayloadFreshForInjection` (STALE_FUSE_MS) |
| Samskara compound | `<think>` (row 6) | `getCompoundSummary` (`venice/priming/samskara.ts`) | cached prose row | always-on; no fuse |
| Samskara fire | `<think>` (row 7) | `fireSamskaras` (`venice/priming/samskara.ts`) | computed per turn | raced against the shared pregame window (`PRIME_WINDOW_MS`) |
| Intuition | `<think>` (row 8) | `runIntuitionPipeline` (`venice/priming/intuition.ts`) | `threads.intuition_payload` | `isPayloadFreshForInjection` (STALE_FUSE_MS) |
| Tool catalog | system (row 1) | `buildSystemPrompt` / `buildToolList` (`src/lib/tools`) | n/a | static + connected MCP toolboxes; byte-stable turn-to-turn (see `tools.md`) |
| Metadata block | system (row 9) | `buildMetadataSystemMessage` (`src/lib/chat/prompt-assembly`) | n/a | rebuilt every turn |

## Ordering

The order in the table is the contract, and it is load-bearing:

- **Bias leads** because it is a structural claim about the user, not
  turn weather - it belongs with identity/voice in the cached baseline,
  not in the volatile tail.
- **Intents follow bias** on the same row-1 surface. The two share one
  combined render budget (`COMBINED_APPENDIX_CEILING`) so two features
  cannot together crowd the instruction surface, and intents yield to
  bias when both are full. Because both mutate the row-0 system message,
  `applyBiasPriming` and `applyIntentPriming` run SEQUENCED (bias first),
  not concurrently - and intents render after bias so the intent block's
  stated precedence ("any compensation guidance above") resolves. The
  whole appendix pair runs concurrently with the `<think>` chain, which
  touches a different part of history. Intents are off by default behind
  a settings toggle; see [`in-progress/intents.md`](./in-progress/intents.md).
- **The `<think>` chain is recency-ordered**: context recall (what the
  stores hold) first, the samskara layers (predictive priors) next,
  intuition (the most-synthesized read) last, closest to the model's
  generation point. There is no conflict-resolution step - the blocks
  are independent and the model integrates them; "precedence" is just
  proximity to the generation point.
- **The rules block precedes the chain** (user's standing instructions
  before the model's own thoughts) - both splices target the metadata
  row's index, so the rules splice running first yields
  [..., user, RULES, thinks..., metadata] by construction.
- **Metadata trails** for cache economics, not reading order (Gotchas).

When you add an injector, decide which surface it belongs on by its
volatility: slowly-changing structural context -> baseline appendix;
per-turn synthesized context -> a `<think>` block at the appropriate
recency position; turn-volatile ambient state -> the metadata block.

## Provenance markers and fourth-wall framing

Every injected `<think>` block opens with an HTML comment that names
nak as its source and says what kind of thought it is (see
`INTUITION_THINK_MARKER`, `CONTEXT_RECALL_THINK_MARKER`, and the two
`SAMSKARA_*_THINK_MARKER` constants). The comment pairs with the
`SUBCONSCIOUS_BLOCK` section of the baseline system prompt
(`src/lib/chat/system-prompt.ts`), which lists the block kinds, vouches
for the marker as nak's provenance tag, frames the blocks as the
model's own inner life, and grants explicit permission to silently
override a thought that conflicts with the user's actual message.

This pairing is load-bearing, not decoration. An injection-hardened
model that meets an unexplained, instruction-shaped think block
classifies it as a prompt-injection attempt: GLM 5.3 spent nine turns
of one conversation flagging the intuition block in its reasoning as
"fake inner voice notes" and eventually told the user about the
"suspicious instruction blocks" attached to their message. The marker
gives the model a way to authenticate the block; the system-prompt
framing tells it what to do with an authenticated one (fold it in or
discard it, silently); and the override permission is what lets it
disagree with a stale prime without arguing about it out loud.

When you add a `<think>` injector: give it a marker comment in the
same shape, add its kind to the `SUBCONSCIOUS_BLOCK` list, and write
its body in first person. Second-person imperatives ("Your task
is...") inside a think block read as someone else's orders in the
model's head - the exact signature injection training teaches models
to flag - so the generating prompts must demand self-talk voice (see
`SYNTHESIS_PROMPT` in `venice/priming/intuition-prompts.ts` for the
canonical voice contract).

## Freshness

Per-turn `<think>` injectors do NOT recompute every turn - that would
burn an embed + LLM call on every chitchat message. Instead:

- **Context recall and intuition** cache their payload on the thread
  row with the round + mood snapshot they were computed against.
  `maybeRun*Pipeline` owns the fire decision (cold-start, mid-turn
  title shift, mood-band shift, stale fuse); between fires the cached
  payload is reused as-is. Injection is separately gated by
  `isPayloadFreshForInjection` (shares `STALE_FUSE_MS` with the refresh
  trigger so inject-vs-refresh stay in lockstep): a payload past the
  fuse is suppressed rather than injected, because a stale prime steers
  the model wrong - worse than no prime. The next triggering turn
  recomputes.
- **Samskara compound** is a cached prose row, always injected when
  present (it is a stable cross-turn summary, not turn-specific).
- **Samskara fire** is the one always-recomputed injector (top-k for
  THIS user text); every pipeline is bounded by the shared pregame
  window (below), so the always-recompute only sets its floor cost.

## Failure degradation

Every injector is best-effort and MUST NOT block or fail a turn:

- The samskara compound + fire, intuition, and context recall all
  race ONE shared pregame window (`PRIME_WINDOW_MS`, 12s, anchored
  where the gate and samskara bundle start): a pipeline that loses
  the window resolves null and is skipped this turn, while the
  underlying work keeps running detached (the samskara fire's cohort
  log still lands; intuition/recall land their payload for the next
  turn via a waitUntil-registered, round-guarded late persist). A
  slow Venice can delay the first token by at most the window.
- A timed-out
  intuition degrades one rung further: fresh cache if wall-fresh,
  else the content-free fallback pulse (see intuition.md) - the
  think chain's shape stays stable for the model either way. Recall
  degrades to cached-if-fresh, else nothing; its dedup suppression
  scan failing degrades to over-nomination (nothing suppressed for a
  turn).
- `runIntuitionPipeline` / `runContextRecallPipeline` swallow their own
  errors (the orchestrator wraps each in try/catch returning null) ->
  the block is skipped (intuition: or the fallback pulse, per the
  eligibility gate).
- **User choice is a fourth absence cause**: the `intuitionEnabled`
  settings toggle gates the browser-side model ids, and an id-absent
  turn skips the intuition trigger evaluation, the pipeline, the
  cached-payload splice, and the pulse alike (the cache branch keys
  on the model id). Intuition off = no intuition `<think>` block at
  all for that turn; context recall's think chain still injects.
- `applyBiasPriming` swallows errors -> the appendix is omitted (and
  its snapshot + clear writes are detached and swallowed too).
- Cold-start threads produce null for every `<think>` block and the
  conditional splice skips them entirely; a fresh thread's first turn
  ships with no priming chain at all (or with the fallback pulse when
  intuition is enabled and its pipeline outruns the window).

The invariant: a priming failure degrades to "less context this turn,"
never to a broken or delayed turn.

### Deliberate full skips

Two browser-side callers suppress the whole stage for a turn by
setting `skipPriming` and omitting the intuition/recall inputs (the
two pipelines gate on their own inputs, not on `skipPriming`):

- **The second-thoughts refinement turn** - the model reconsiders its
  own answer rather than opening a new user round, so round-keyed
  priming would double-fire samskara; it injects its own doubt block
  plus a targeted probe instead (see [`second-thoughts.md`](./second-thoughts.md)).
  This skip is PARTIAL for rules: the refinement still produces the
  answer the user reads, the original turn's rules block is never
  persisted, and a standing rule arguably bears on a reconsidered
  answer - so the refinement's probe path fires rules against the
  probe's composite query embed (one shared embed call) and splices
  the block next to the doubt think. Samskara's cohort bookkeeping
  stays skip-only; the rules fire stamps its own.
- **The user-requested quick send** (Chat.svelte lightning bolt) - a
  normal user round shipped unprimed so the first token lands sooner.
  Nothing is injected in priming's place; tools and the metadata block
  are unaffected. Rules included, for parity with samskara: the need
  for speed belongs to the message, and a toggle whose absence is
  invisible would silently degrade every turn left set. Per-send,
  never sticky.

See the "Quick send button" entry point in [`chat.md`](./chat.md)
and the "Skip-priming" section of
[`second-thoughts.md`](./second-thoughts.md) for the wire path.

## Observability

Priming runs server-side, so its feedback rides the stream Broadcast
channel as `PrimingEvent`s (defined in `_shared/venice-stream.ts`) rather
than the local callbacks it used to fire. `venice.ts` decodes them and
`consumeStreamEvents` routes them into the same UI handlers, so the
browser surface is unchanged:

- **`priming_start` / `priming_end` (carrying a `SubconsciousOp`:
  `'samskara' | 'intuition' | 'recall'`)** -> the browser's
  `onSubconsciousStart` / `onSubconsciousEnd`, rendered as per-pipeline
  throbbers. The server publishes the pair around each pipeline; every
  start gets exactly one end regardless of outcome.
- **`intuition_payload` / `context_recall_payload`** -> the browser's
  `onIntuitionUpdate` / `onContextRecallUpdate`, fired once per cache
  refresh so the UI patches the in-memory thread row without a refetch.
  The payload is coerced at decode, so a drifting wire shape is dropped.
- **`rules_fired`** -> the browser's `onRulesFired` (the rendered id +
  statement pairs, coercer-guarded at decode like the other payloads);
  the rules pill's per-turn payload (see `./rules.md`).
- **The edge logs** - the priming stage logs under five drawer sources
  (`samskara`, `intuition`, `context-recall`, `intent`, `rules`) plus `bias`,
  round-tripped to the drawer via the edge-log Broadcast relay.
  **The assembled prompt is NOT surfaced in any drawer wire dump.** The
  browser logs its own *pre-priming* view of the request under source
  `chat` ("venice request wire", in `chat/loop.ts`) before it POSTs;
  the server then appends the bias + intent appendices and splices the
  `<think>` chain server-side, so those additions never appear in that
  dump. The server-side `stream` source carries only operational lines
  (round index, `historyLen`, terminal kind), not prompt content. To
  confirm a server-appended block actually rendered, read its side
  effect, not a wire dump: the bias appendix snapshots into
  `threads.bias_active_at_turn`, the intent block into
  `threads.intent_active_at_turn` (the rendered ids), and the `<think>`
  chain's payloads cache on the thread row. Byte-level ordering (e.g.
  intent block after bias on row 0) is asserted in
  `supabase/functions/tests/priming-orchestration.test.ts`.

## Interactions

- [`chat.md`](./chat.md) - the turn lifecycle this layer rides inside.
- [`intuition.md`](./intuition.md),
  [`context-recall.md`](./context-recall.md),
  [`samskara.md`](./samskara.md),
  [`bias-profile.md`](./bias-profile.md) - the contributor features;
  each owns its own pipeline, cache, and trigger policy.
- [`tools.md`](./tools.md) - the tool catalog half of the system
  prompt.
- The baseline prompt + catalog are browser-side
  (`src/lib/chat/system-prompt.ts`); the bias appendix + `<think>`-chain
  assembly + ordering are server-side
  (`supabase/functions/venice/priming.ts`), with the trigger evaluator
  mirrored in `_shared/priming-triggers.ts`.

## Gotchas

- **Metadata rides last for prompt-cache stability, not reading order.**
  Venice (like every OpenAI-compatible backend) can only reuse a cached
  prefix that is byte-identical from token 0. The metadata block
  carries a wall-clock timestamp that changes every turn; positioned
  ahead of the conversation it would push the first-differing byte to
  the top and re-encode the whole transcript every turn. Pinned after
  the conversation, the stable baseline + history form a cacheable
  prefix and only the small trailing block falls outside the cache.
  The timestamp is minute-granular so multiple tool rounds inside one
  minute keep even that block byte-stable. The `<think>` priming chain
  is volatile turn-to-turn regardless, so its position does not affect
  cache reuse.
- **The `<think>` blocks are never persisted.** They live only in the
  request's `history` baton. They are not eligible
  `lastAssistantTimestamp` anchors and never appear in the stored
  transcript - the model "remembers" them only within the turn that
  injected them.
- **Freshness suppression is silent.** A payload past `STALE_FUSE_MS`
  is dropped, not injected - so "the model ignored its intuition" can
  mean "the intuition was stale and correctly suppressed," not a bug.
  The debug wire dump distinguishes the two.
