# Local stack lifecycle: dev-start up, dev-stop kills everything it started

> Backfilled 2026-12-21 after a QA delegate observed the bug live
> (2026-12-20): `mise run dev-stop` stopped the Docker containers but
> left the natively-spawned Vite and `supabase functions serve`
> processes running, holding their ports until killed by hand.

## Covers

The dev-stack lifecycle ([local-stack](../../dev/local-stack.md)):
`mise run dev-start` brings up the containers, the functions server,
the backfill shim, and Vite; every exit path tears ALL of it down -
the normal Ctrl-C path, and the crash-cleanup fallback
`mise run dev-stop` after a dev-start died without teardown.

## Preconditions

+ Worktree with the branch under test; Docker running.
+ Stack window free: ports 5173/54321/54322/54323 silent
  (`lsof -i :5173 -i :54321 -i :54322 -i :54323` returns nothing),
  zero supabase containers (`docker ps`), no leftover dev processes
  (`pgrep -f 'dev-local|dev-backfill-cron|functions serve|vite'`).
+ A scratch log path for the backgrounded dev-start output
  (bounded: delete it after the run).

## Steps

1. `mise run dev-start > <scratch>/dev-start.log 2>&1 &` (Vite key
   prompt is skipped non-interactively; placeholder is fine - this
   use case never sends a request). Wait for readiness: Vite's
   "ready" line in the log and all three natives present. Record the
   BEFORE table: pids of `scripts/dev-local.mjs`, the vite process,
   `supabase functions serve`, `dev-backfill-cron.mjs` (pgrep -f),
   plus `lsof -i :5173 -i :54321` holders.
2. Crash simulation: `kill -9` the `scripts/dev-local.mjs` pid.
   Expect (the leak the bug report describes): vite, functions serve,
   and the shim still alive, ports still held, docker containers
   still up - the supervisor is gone and nothing tore anything down.
3. `mise run dev-stop`. Record the AFTER table. Expect: ALL of it
   gone - vite, functions serve, backfill shim dead (pgrep empty),
   ports 5173/54321/54322 silent, zero supabase containers.
4. `mise run dev-start` again, then with dev-start STILL ALIVE run
   `mise run dev-stop` from another shell. Expect: same AFTER table
   (nothing survives) AND the dev-local script itself exits (its
   child-close + health watches see the teardown).
5. Normal exit: `mise run dev-start` again, then SIGINT the
   `scripts/dev-local.mjs` pid (what Ctrl-C delivers). Expect: full
   teardown as in step 3, and the pidfile + `.env.local` (when
   dev-start wrote it) removed from the worktree root.

## Expected

+ Every path that ends a dev session leaves NOTHING running: no
  vite, no functions serve, no backfill shim, no supabase containers.
+ `dev-stop` is safe to run with no stack at all (clean no-op) and
  forwards extra args (`--no-backup`) to `supabase stop`.
+ A stale pidfile (pid reuse after reboot) is never killed blindly:
  the recorded command identity is verified before any signal.

## Cleanup

+ Scratch dev-start logs deleted.
+ `docker ps` shows no supabase containers; ports silent.

## Results log

| Date | Environment | Commit | Result |
| --- | --- | --- | --- |
| 2026-12-21 | scratch copy of the worktree (isolated stack: project nak-qa-isolated, ports 54421-54424) + real worktree stack (project nak, default ports) | pre-fix base 806db669 | BASELINE (bug reproduced): direct-node dev-start (orphan shape, supervisor ppid 1) -> SIGKILL of the dev-local process left 4 survivors (functions serve, pnpm, vite, esbuild) reparented to init, holding :5173; bare `supabase stop` (the pre-fix dev-stop task) stopped the containers and left ALL FOUR natives running - the reported bug, byte for byte. (The backfill shim self-terminated via its own orphan watch; the CLI's `docker logs -f` helper died with its container.) Also baseline: SIGINT to a LIVE dev-local tore everything down cleanly pre-fix (pnpm forwarded TERM) - the leak is specific to crash/stop paths where no supervisor lives. Repro note: a dev-start launched from an opencode background tool call does NOT leak on crash - the harness kills the whole process group when the task ends; the leak shape needs the supervisor outside the launcher's group (double-fork/detached launch, or a dead terminal pane). |
| 2026-12-21 | real worktree stack (project nak, default ports; window free after the sibling session released it) | 06b3ce8d | Steps 1-5 PASS. (1) up: pidfile written per child, each supervised child in its OWN process group (verified: functions serve 79573, shim 79577, vite tree 79580 - previously all shared the supervisor's group). (2) crash: SIGKILL of dev-local left the vite tree + functions serve orphaned as designed; (3) `mise run dev-stop`: "stopped functions serve (process group 79573)", "stopped vite (pnpm dev) (process group 79580)", shim detected already-stopped, containers stopped, EXIT 0; AFTER by process/port checks: 0 matching pids, pgrep silent, 0 vite processes, lsof 5173/54321/54322/54323 empty, 0 supabase containers, pidfile cleared. (4) dev-start alive + dev-stop from a second shell: vite group killed, containers stopped, dev-local's own teardown then finished it (process gone, task exit 0), nothing survived. (5) SIGINT normal exit: full teardown, pidfile AND the dev-start-written .env.local removed; (5b) cold `dev-stop` with nothing running: "nothing native to stop", exit 0. Gate `mise run check` exit 0 unpiped at 06b3ce8d. |
