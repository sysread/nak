# QA hygiene

Use when running browser-driven QA or verification against the nak
local dev stack - before the first Playwright interaction, during
the run, and at teardown. This skill exists because three separate
failure classes recurred: orphaned browsers, orphaned dev stacks,
and parallel QA runs colliding in a shared browser.

## The dev stack is shared

The local stack (Vite :5173 + the Supabase containers) is SHARED
across nak sessions. When multiple nak sessions are open in tabs,
route every stack claim through the coordinator session - never
start or stop the stack unilaterally. One session's teardown kills
every other session's QA mid-run (observed 2026-12-28: a teardown
killed a parallel delegate's Vite child, and dev-local's close
contract took the whole stack down with it).

Before claiming the stack: check the ports (`lsof -nP -iTCP:5173
-iTCP:54321 -sTCP:LISTEN`) and the thatch chat roster for live
sessions. If a stack is already up and you don't know whose it is,
ask the coordinator - do not restart it (a restart destroys the
other run's edge-runtime connection and any in-flight work).

## Teardown: verify by observation, never by return string

`browser_close` reports "closed" while the browser relaunches on the
next tool call. Tools' success strings are not evidence. At the end
of every QA run:

1. Kill the Playwright browser by profile and verify zero survivors:
   the Chrome process name embeds a per-session suffix
   (`mcp-chrome-890e2d6`), so a plain `pgrep -fl mcp-chrome` on the
   binary path can miss it. Use
   `pkill -f 'mcp-chrome-<suffix>'` then
   `pgrep -f 'mcp-chrome-<suffix>' | wc -l` and expect 0.
2. Stop the dev stack only if you started it (see the shared-stack
   rule): `mise run dev-stop` stops containers AND the native
   Vite/functions children.
3. Verify by process table and ports, never tool strings:
   `pgrep -fl vite`, `lsof -nP -iTCP:5173 -iTCP:54321
   -iTCP:54322 -sTCP:LISTEN`, `docker ps` for supabase containers -
   expect 0 / silent / 0.
4. Never kill a pid you did not spawn. If a pid looks leftover, ask
   the coordinator whose it is first (observed 2026-12-28: a
   teardown killed another session's Vite child and took the whole
   stack down).

## The shared Playwright browser

Parallel QA runs share one browser instance and one "current tab"
pointer. `playwright_browser_click/type/evaluate` act on the current
tab, which another agent can flip at any moment - and a select
immediately before your action is a race you will lose some of.

- Drive your own tab explicitly: `playwright_browser_run_code_unsafe`
  gets `page`; use `page.context().pages()` to enumerate tabs and
  pick yours by URL, then act on that handle. Verify the URL in the
  same call that performs the action.
- Batch whole steps into one call (fill + send + wait + DB read) -
  fewer round-trips, fewer races.
- Distinct holders for two tabs on the same origin: load tab A first
  (it captures a holder), then set
  `localStorage['nak:holder:id'] = crypto.randomUUID()` in tab B and
  reload B. Or use `http://[::1]:5173` for your tabs - a separate
  origin gets its own localStorage (127.0.0.1 is REFUSED; Vite binds
  IPv6 loopback).
- Give your threads a distinctive prefix; delete only ids you
  created. If you contaminate another run's thread mid-turn, do NOT
  delete its rows while a turn is in flight - report it instead.

## Artifacts never land in the repo

Playwright writes screenshots and accessibility-tree snapshots to the
repo root (and `~/.playwright-mcp/` accumulates console logs). Park
everything in `scratch/qa-artifacts/` (gitignored) or
`~/.local/share/opencode/tool-output/qa-<name>/` - the repo keeps
only the results row in the use-case doc. The repo-hygiene gate
(`tests/repo-hygiene.test.ts`) fails the build on root debris, but
the habit is to never create it there in the first place.
