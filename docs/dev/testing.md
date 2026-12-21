# Testing

How the test suites are wired, what each one exists to catch, and
the setup details that are easy to trip over.

## Role in the app

There are **three independent test islands**, and they do not see
each other:

1. **vitest** (`tests/*.test.ts`) - the suite for the app's
   main-thread code (everything the browser runs, tested in
   Node): pure
   logic, UI-behavior primitives, and component mounts.
2. **Deno** (`supabase/functions/tests/`) - the edge functions have
   their own toolchain and are invisible to vitest.
3. **Playwright** (`e2e/*.spec.ts`) - browser-driven end-to-end
   specs, run on demand rather than in the gate (`mise run
   check`, the local + CI check suite; see Contracts).

The vitest suite also carries **guardrail tests** that are not
really unit tests: a postcss parse of every stylesheet, a
markdownlint pass over the doc tree, two scanners over
`supabase/schema.sql` - `tests/schema-dml-columns.test.ts` (every
DML column reference names a column the table declares) and
`tests/schema-grants.test.ts` (every table and view is created
above the Data API grant block) - and `tests/repo-hygiene.test.ts`
(a scanner over `git ls-files` and `git status`: QA debris -
screenshots, playwright snapshots - never sits tracked in git or
untracked at the repo root). They exist because their failure
modes otherwise surface only at deploy time, at first runtime
call, as a silently-wrong render, or - for the debris - weeks
later when a human finally notices.

### The repo-hygiene guard

`tests/repo-hygiene.test.ts` exists because QA sessions once
committed 21 playwright snapshot yamls and 10 screenshots into
main via `git add -A`, and they sat unnoticed for weeks (cleaned
2026-12-21). It makes three checks, each failing with a message
that names the fix:

1. **Root allowlist** - every tracked file at the repo root must
   appear in an explicit allowlist in the test. A new root file is
   either allowed on purpose or deleted; a floor assertion keeps
   the allowlist from being gutted into vacuity.
2. **Debris patterns** - no tracked file may be a raster image
   outside `docs/assets/`, a yaml outside `.github/`
   (`pnpm-lock.yaml` excepted), a `step*`/`qa-*`/`snap-*`-style
   basename at the root, or anything under `.playwright-mcp/` /
   `dist/`.
3. **Untracked at the root** (local runs only, skipped on CI - a
   fresh checkout has no untracked files, so the assertion is
   meaningful only on a working tree) - stray root files fail with
   the parking instruction: `scratch/qa-artifacts` or
   `tool-output/`, both gitignored.

## Files

- `vite.config.ts` - the `test` block: environment split, setup
  file, include/exclude globs.
- `tests/setup.ts` - `setupFiles` for **every** vitest file, node
  and jsdom alike.
- `tests/styles.test.ts` - postcss parse of every stylesheet under
  `src/`.
- `tests/markdownlint.test.ts` - markdownlint over the tracked
  markdown.
- `tests/repo-hygiene.test.ts` - the QA-debris guard (see "The
  repo-hygiene guard" below).
- `playwright.config.ts`, `e2e/` - the browser specs.
- `.mise.toml` - the gate task graph (`check` and its parallel
  dependencies).
- `supabase/functions/deno.json` - import map the Deno tasks point
  at.

## The vitest environment split

**`environment: 'node'` is the default. jsdom is opt-in, per file,
by name.**

```ts
environment: 'node',
environmentMatchGlobs: [
  ['tests/ascii-spinner.test.ts', 'jsdom'],
  // ...
],
```

Most test files are pure logic with no DOM dependency, and jsdom
costs roughly **350ms of bootstrap per file**. With ~128 test
files that was tens of seconds of aggregate environment time
(128 x 350ms) - spread across parallel vitest workers, 4-5s of
wall clock on every run. Listing the dozen files that genuinely need
a DOM buys that back.

**When you add a test that mounts a component or touches a DOM
global, add it to `environmentMatchGlobs` in the same change.**
Things that need jsdom: component mounts (`@testing-library/svelte`),
`localStorage` / `sessionStorage`, the history API, DOMPurify,
`fake-indexeddb`.

### Why this bites on a branch that forked before the split

The list enumerates files **by name**, so it cannot know about a
file that did not exist when it was written. That makes the failure
invisible to every signal a branch normally trusts:

- the test passes locally if the branch forked while jsdom was still
  the default;
- the rebase is clean, because the two changes touch different
  files;
- the gate is green before the rebase, and `git` reports no
  conflict after it.

It then fails in CI with `ReferenceError: document is not defined`.

The inline comment in `vite.config.ts` tells you to add the file
*once you see that error*, which is the right instruction for a
fresh branch and useless for a rebased one. Treat "did I add a DOM
test?" as a rebase checklist item, not something the tooling will
remind you about.

To confirm an entry is actually load-bearing rather than
cargo-culted, delete it and run the file. (A CLI
`--environment node` flag will **not** override
`environmentMatchGlobs`, so that shortcut proves nothing.)

## `tests/setup.ts`

Runs for every file in both environments, so everything in it is
either environment-agnostic or guarded:

- **`@testing-library/jest-dom/vitest`** is imported here rather
  than per file, so any component test gets
  `expect(el).toBeInTheDocument()` without a local import.
- **`globalThis.crypto`** is polyfilled from `node:crypto` if absent
  or missing `subtle`.
- **`Element.prototype.animate`** is shimmed because jsdom does not
  implement it and Svelte's `slide` / `fade` transitions call it.
  Guarded on `typeof Element !== 'undefined'` so the node
  environment skips it. The shim only needs `cancel()` for Svelte's
  lifecycle to clean up; the animation is a no-op, which is fine
  because tests assert on state, not interpolated styles.

## Guardrail tests

Neither of these tests a feature (the two schema scanners in the
intro list are guardrail tests as well; this section covers the
render guardrails). Both exist because a green Tests
job used to be compatible with a broken deploy.

- **`tests/styles.test.ts`** runs postcss over every stylesheet
  under `src/`. A stray `}` in `src/styles.css` once got through:
  Vite's dev server kept rendering, `pnpm check` and `pnpm test`
  do not parse CSS, and the error surfaced only at `pnpm build` - in the deploy workflow, after Tests had gone green.
- **`tests/markdownlint.test.ts`** runs markdownlint-cli2's
  programmatic `main()` (not a child process) over the tracked
  markdown. Docs render in three places - GitHub, the in-app Help
  modal, and Claude sessions reading `CLAUDE.md` - and a broken
  code-fence ladder (an unclosed or mismatched triple-backtick
  fence) shows up as a wrong render rather than a loud
  failure.

**Consequence: run the suite for CSS-only and markdown-only
changes too.** There is no such thing as a change too cosmetic for
the gate.

## Integration tests

There are none today. The default `pnpm test` is hermetic by
contract - CI never depends on outbound network or a credential - so
any future live-network test must exclude itself from the default
run (a self-gating filename or its own task) rather than relying on
a config-level gate.

## Scratch Postgres for schema-section validation

Nothing in the gate executes `supabase/schema.sql` - vitest never
sees SQL, functions-check only type-checks Deno, and the file's
first real execution is the deploy's sync job. For a non-trivial
schema change (a new function, a backfill, a trigger), exercise it
against a live scratch Postgres BEFORE the PR. This is how the
messages position backfill, the `thread_transcript` resolver
(see `./forking.md`), and the fork GC
were validated; each run caught behavior a read-through would have
missed.

The recipe, with the traps already hit so they aren't rediscovered:

1. Postgres refuses to run as root, and the `postgres` user
   cannot traverse the parent directories above the agent
   session's scratch directory. Use a dedicated user and /tmp:
   `useradd -m nakpg; mkdir /tmp/nakpg; chown nakpg /tmp/nakpg`.
2. `su nakpg` does not inherit PATH - call the binaries by full
   path: `/usr/lib/postgresql/16/bin/initdb -D /tmp/nakpg/data -A
   trust`, then `pg_ctl` with `-k /tmp/nakpg -c listen_addresses=`
   (unix socket only), and `psql -h /tmp/nakpg`.
3. pgvector and pg_cron are not installed, so the FULL schema.sql
   cannot apply. Extract just the section under test by its banner
   comments (`sed -n '/^-- Section start .../,/^-- Next section/p'`)
   and create minimal stub tables for what it references. The
   pg_cron `do` blocks in schema.sql are already guarded on
   `pg_available_extensions` and no-op cleanly.
4. Sections that `revoke`/`grant` need the Supabase roles to exist:
   create `anon`, `authenticated`, and `service_role` as plain roles
   first, or the apply dies mid-section.
5. Run tests with `\set ON_ERROR_STOP on`, assert idempotence by
   re-applying the extracted section over live data, and probe
   constraint behavior inside `do $$ begin ... exception when ... $$`
   blocks so an expected failure doesn't abort the script.

The extraction step is also the honesty check: if the section can't
be applied standalone against stubs, its coupling to the rest of the
file is worth understanding before it ships.

## The Deno island

The edge functions run on their own toolchain and are invisible to
vitest. Two tasks cover them, and the gate runs both:

- **`mise run functions-test`** - offline unit tests (fake fetch, no
  network, no Supabase) over the pure logic across the functions
  tree: `_shared`, the `venice/agents/` modules, and the GC
  entrypoints. Handler glue is exercised via `dev-start`'s
  `functions serve`, not here. (The task's own description says
  "pure logic in `_shared`", which undersells it - the suite has
  grown well past that.)
- **`mise run functions-check`** - `deno check` over every function
  **entrypoint**.

`functions-check` is the one that is easy to think redundant and
is not. `deno test` only type-checks the graph its tests import,
and `supabase functions deploy` bundles with esbuild and never
type-checks at all. Without the entrypoint check, a type error in a
handler-graph corner no test imports surfaces **nowhere** and ships
latent.

It `depends = ["bundle-docs"]` because the venice function imports
the gitignored research-docs corpus, which does not exist on a
fresh clone until the bundler runs.

### The orchestrator harness

`tests/orchestrator.test.ts` drives `getStreamingResponse` end-to-end
with **no network and no Supabase**. Two seams make it work, both
following the injectable-seam pattern `runHeadlessAgent` established:

- **`OrchestratorOpts.complete`** - the per-round Venice completion.
  Tests script rounds as async generators yielding the normal
  completion-event vocabulary (`tool_call_request`, `response_text`,
  `usage`, `DONE`), so the round loop runs exactly as it does in
  production - real dispatch, real persistence order, the turn's
  final write - with the model's behavior under test control.
- **The stubbed adminClient** (`tests/tool-batch.test.ts`'s pattern,
  extended) - per-table FIFO response queues with side-effect hooks
  fired when a response is consumed, minted row ids for `.single()`
  inserts, name-keyed scripted RPC responses, and fake realtime
  channels whose `send` log doubles as the published-event record.

What the harness can assert that unit-level exports cannot: the
aborted-regenerate rollback (via `runRowIds` registration), the
catch guard assigning a terminal status when an abort and a throw
land together, a graceful wall-timeout during dispatch, the
deferred-drain loop that waits out the model's re-issued call,
ask_user suspend plus sibling cancel, the reroll ladder for empty
completions, and a runaway turn stopped by the round limit.

Two harness conventions matter when extending it: the response
queue **repeats its last entry when exhausted** (script an explicit
`undefined` slot when a later chain must get the default response - the catch-guard test needs this for the `finally`'s marker-row
insert), and the turn calls RPCs beyond the commit
(`bias_clear_thread` at turn start, `move_message_to_tail` at tool
rounds) - script RPC responses **by name** or the main commit
step's scripted response gets consumed by the wrong caller.

## Playwright

`playwright.config.ts` plus `e2e/` (`setup.spec.ts`,
`setup-hash.spec.ts`), run with `pnpm test:e2e`. **Not in the
gate** - they drive a real browser against a running stack.

Cloud agent sessions cannot run these, or verify anything visual;
see the "Verifying UI changes" section of `CLAUDE.md` for the
approach that replaces them there.

## Test-only exports

Production modules expose internals to tests through a single
`__test = { ... }` namespace export at the bottom of the file
rather than widening their real API one symbol at a time. See
`src/lib/session.ts`, `src/lib/routing.svelte.ts`,
`src/lib/offline-sync.svelte.ts`, `src/lib/pdf-pages.ts`.

Knip runs in the gate, so an export with no external consumer is a
gate failure, not a lint suggestion.

## Contracts

- **The gate is `mise run check`**, and it is what
  `.github/workflows/tests.yml` runs, so green locally means green
  CI. Its components are parallel `depends`, not a serial `run`
  list, so all of them report even when one fails.
- **Every gate task `depends = ["deps"]`**, which runs `pnpm
  install --frozen-lockfile`. A fresh clone or worktree needs no
  separate install step.
- **UI-behavior primitives are tested as plain vitest cases** - no
  mount, no harness. That is the point of extracting them out of
  `.svelte` files; see `./frontend-organization.md`.
- **New DOM-touching test files register in
  `environmentMatchGlobs`.**

## Interactions with other features

- **Build & deploy** - the gate exists to keep a green Tests job
  from landing a change that breaks the deploy. `pnpm build` is in
  the gate for exactly that reason, and the two guardrail tests
  close the CSS and markdown versions of the same hole. See
  `./build-deploy.md`.
- **Frontend organization** - the extract-primitives-to-
  `src/lib/ui/` rule is what keeps most of the suite in the fast
  node environment; logic that stays in a `.svelte` file can only
  be tested by a jsdom mount. See `./frontend-organization.md`.
- **Help** - `tests/markdownlint.test.ts` guards the docs the Help
  modal renders. See `./help.md`.
- **Local dev stack** - edge-function handler glue is exercised
  against `dev-start`'s `functions serve`, not by
  `functions-test`. See `./local-stack.md`.
- **Every feature with a QA walkthrough** - `docs/qa/use-cases/`
  covers the seams these suites cannot reach. See
  `docs/qa/README.md`.

## Gotchas

- **A CLI `--environment` flag does not override
  `environmentMatchGlobs`.** Passing
  `--environment node` to a file that is on the jsdom list still
  gets jsdom. To test what an unlisted file would do, remove the
  entry.
- **`[tools]` in `.mise.toml` is the gate's dependency list, so only
  tools the gate needs belong there.** mise resolves the entire
  `[tools]` set before dispatching any task, so every entry is a
  network fetch `mise run check` must survive - including entries the
  gate never invokes. A tool used by one setup task is declared on
  that task instead:

  ```toml
  [tasks.pages-enable]
  tools = { "aqua:cli/cli" = "2.74.0" }
  run = "node scripts/setup-pages.mjs"
  ```

  (aqua is the tool-fetching backend mise delegates to;
  `aqua:cli/cli` is its registry id for GitHub's `cli/cli` repo.)
  `gh` and `gum` are scoped this way. `supabase` stays global because
  eight tasks need it.

  This is not stylistic. In a restricted sandbox (a cloud agent
  session) the sandbox's HTTP proxy 403s `api.github.com` for
  repos outside that session's allowlist, and aqua
  fetches `gh` through the API's release-asset endpoint rather
  than a plain download URL. The denial is intermittent, which is the bad
  kind: a global `gh` entry makes the gate fail at random on a tool it
  does not use.

- **Every version spec must be an exact pin, and the error a floating
  spec prints is a red herring.** A `latest` spec makes aqua call the
  releases-list API (`api.github.com/repos/<x>/releases`), 403'd in the
  same sandboxes. mise renders the empty list as `no versions found for
  aqua:<tool> matching date filter` - **there is no date filter**;
  `mise settings` has none. Do not go looking for a cutoff setting. An
  exact pin skips the list call.

  Pinning alone does not rescue a tool whose asset download also goes
  through the API - that is what per-task scoping is for. The two rules
  are complementary, not alternatives.

  If mise itself is unavailable, the fallback is the raw pnpm
  sequence (`pnpm install && pnpm test && pnpm check && pnpm lint
  && pnpm build && pnpm knip`) - note it must include `knip`, which
  is part of the gate. That sequence skips the Deno island, so a
  change touching `supabase/functions/` is not fully covered by it.
- **Piping a gate command replaces its exit code** with the pipe
  tail's, so a failed gate reads as success and a chained `git
  commit` runs anyway. Capture the status explicitly or run the
  gate un-piped. See the `CLAUDE.md` section on this - it has
  shipped broken commits twice.
- **Exit 0 is necessary but not sufficient.** `pnpm build` emits
  Rollup warnings that do not fail the gate but do signal real
  problems - grep the output for `(!)` when doing bundle-shape
  work.
- **A script-less `.svelte` file has no inferable component type.**
  svelte-check fails its importers with "Could not find a
  declaration file for module ... implicitly has an 'any' type".
  A component that needs no props still needs an empty
  `<script lang="ts">` block; `src/components/SleepSpinner.svelte`
  carries one with a comment against deletion.
- **Rollup chunk-size warnings are not pre-existing.** The threshold
  is `chunkSizeWarningLimit: 750` in `vite.config.ts`; since the
  vendor-chunk split (see `./build-deploy.md`), a clean tree builds
  with no chunk over the limit and no `(!)` warnings at all.
  Treat ANY `(!)` warning in your build output as introduced by your
  change and grep for it per CLAUDE.md before declaring victory.

## Where to go next

- [`./build-deploy.md`](./build-deploy.md) - what the gate is
  protecting.
- [`./frontend-organization.md`](./frontend-organization.md) - why
  most logic is testable without a mount.
- [`./local-stack.md`](./local-stack.md) - running the edge
  functions for real.
- [`../qa/README.md`](../qa/README.md) - the manual walkthroughs
  that cover what these suites cannot.
