# Dev Workflow

Use when starting and carrying ANY non-trivial change in this repo -
new features, multi-file changes, anything with real design decisions.
Trivial fixes (typos, one-line corrections, docs tweaks) skip the
planning phases but never skip the completion check (step 7), the
self-review (step 9), or the cleanup (step 15).

This skill is the orchestrating procedure. The detailed contracts it
points at live in `AGENTS.md` / `CLAUDE.md` (completion sweep, testing
rules, git rules) and `docs/dev/` (architecture, per-feature docs,
QA use-case format). When this skill and those contracts overlap, both
apply - this skill supplies the ORDER.

## The loop

1. **Research the ask and the change surfaces.** Read the relevant
   `docs/dev/` doc first (and the Interactions ledgers it names).
   Recall project memory before re-deriving history. For unfamiliar
   or historical areas, use the `thatch-code-archaeology` skill. Every
   factual premise gets a `file:line` citation you personally
   verified.

2. **Get general consensus from Jeff on the overall plan shape** -
   before drafting the full plan. One short exchange: the approach,
   the surfaces it touches, the shape of the change. Kill wrong
   directions here, where they cost nothing.

3. **Refine the plan.** Run the `thatch-refine` loop (fresh-context
   reviewers, premise verification, user journeys walked as narrative,
   section-vs-section consistency). Never build on an unrefined plan.

4. **Brief Jeff on the plan at a high level** - what changes, why,
   what he'll see. Not the whole document; the shape of it.

5. **Cut a worktree and save the plan doc.**
   `tools.opencode.worktree_create`, then move the session to the
   worktree (`opencode session_move`). The main checkout stays on
   main.
   - Trivial stuff: plan lives in `./scratch/` (git-ignored).
   - Significant feature changes: `docs/dev/plans/<name>-plan.md`,
     committed to the feature branch before any code.

6. **Implement the changes.** Follow the plan; tests first per the
   testing rule in CLAUDE.md; `mise run check` green before any
   commit (exit code read unpiped, warnings read, not just the exit).

7. **CHECK the periphery before calling it done:**
   - QA use cases: executed as appropriate for the change, results
     rows appended to `docs/qa/use-cases/`.
   - Dev docs updated (`docs/dev/`, including Interactions ledgers of
     coupled features) AND user docs (`docs/user/`) for any observable
     behavior change.
   - Strong unit test coverage of the new behavior.
   - A pass for orphaned references: grep for every retired name
     (components, functions, flags) across src, tests, AND docs -
     dead exports and stale doc mentions both count. Knip is necessary
     but not sufficient (tests and docs can keep dead things alive).

8. **QA the changes** - if possible and appropriate: live browser
   pass against the dev stack, phone and desktop viewports, the
   affected use-case walkthroughs.

9. **Go through self-review** - your own adversarial pass over the
   diff: slop-grep the added lines (narration, typographic dashes,
   first person), straggler scan for retired names, mutation-test any
   "without X this would Y" comment claim, count-check any count or
   shape claim.

10. **Repeat 8 and 9 until no meaningful findings are produced.**
    One clean pass each is the floor, not the target.

11. **Let Jeff know it's ready to merge.** Summary: what changed,
    gate status, QA results, any accepted trade-offs.

12. **<user intercept point>** - STOP. Do not merge without Jeff's
    explicit approval. Silence is not approval; "looks good" in
    another thread is not approval.

13. **If approved: squash merge directly to main, locally. No PR.**
    In the main checkout: `git merge --squash <branch>`, one commit
    covering the change (short imperative summary, why-paragraph, no
    AI attribution). No PR is opened for this repo's flow.

14. **Push to prod and watch CI.** `git push origin main`, then watch
    the Tests workflow and the Deploy chain it triggers through to
    green (a `thatch_watch_branch_create` watch on main; verify the
    deploy actually landed, not just that CI exited). A real failure
    gets diagnosed and reported, not silently retried.

15. **Clean up the worktree and local artifacts.** Remove the
    worktree (`tools.opencode.worktree_remove`), delete the feature
    branch, clear scratch files and stray screenshot artifacts from
    the repo root. Close the playwright browser and shut down any
    dev stack the session started (supabase stop; kill the dev
    server). Verify each is actually DOWN by observing the system -
    `pgrep` for the browser binary, `lsof` on the server ports,
    `docker ps` for containers - never by a tool's return string
    (`browser_close` reports "closed" while the browser is alive,
    and a later tool call resurrects it). If required, sing the
    clean up song, but we don't leave our mess for the maid.

16. **Let Jeff know LOUDLY about follow-ups** - any future wake-up
    timers, armed watches, or prod-validation windows the change
    created. A follow-up Jeff doesn't know about is a timer that
    fires into a dead session. Lead the completion report with them
    when they exist.
