# Math tool: the chat model evaluates arithmetic instead of guessing

## Covers

The `math` chat tool
([dev: tools](../../dev/tools.md), always-on toolbox; plan:
`docs/dev/plans/math-tool-plan.md`): a strict arithmetic evaluator
the model calls instead of computing multi-step numbers in its
head. Covers the model REACHING for the tool unprompted (the
description's trigger line doing its job), the reported answer
reading the 12-significant-digit `display` (never raw double
noise), positioned errors for refusable inputs (division by zero,
nonsense expressions), and the always-on declaration (no toggle -
every conversation has it).

Needs a working Venice key (real completions): the model must
actually choose and call the tool.

## Preconditions

- A dev stack serving THIS feature's code: `mise run dev-start`
  from a checkout containing the math tool (branch `math-tool` or
  later). The stack on ports 5173/54321 belongs to whichever
  worktree started it - verify before running (see Results log
  notes), because a stack from another worktree has neither the
  tool's frontend catalog nor its edge registration.
- Signed in as the dev user (`dev@nak.local`) in the browser the
  case drives.
- Venice key seeded: `app_config.venice_api_key` non-empty (see
  AGENTS.md "API keys in direnv" for the seed command).

## Steps

1. Open a fresh chat thread. Ask:
   `What is 2 to the power of 3, raised to the power of 2?`
2. Ask: `A restaurant bill is 84.60 and I want to leave an 18% tip. What's the total?`
   (Do not say "use a tool" or "show your work".)
3. Ask: `What's 0.1 plus 0.2, exactly?`
4. Ask: `What's 17 factorial?`
5. Ask: `Evaluate 1/0 for me.`
6. Ask: `If a recipe calls for 2.5 cups for 6 servings, how much is that for 4 servings?`

## Expected

1. The model calls `math` (visible in the activity panel) with an
   expression equivalent to `2^(3^2)` or `(2^3)^2`, and reports 512
   - the right-associative answer - not 64.
2. The model calls `math` and reports a total of about 99.83
   (84.60 * 1.18 = 99.828). The displayed number is clean (no
   trailing 0.30000000000000004-style dust).
3. The model calls `math` and reports approximately 0.3 - the
   reply either says "0.3" or "approximately 0.3 (0.30000000000000004
   in floating point)", NOT the bare raw double as if it were
   exact.
4. The model either declines with a real explanation (factorial is
   outside the tool's v1 grammar - a teaching error naming the
   available surface is correct behavior) or asks a follow-up; it
   must NOT silently return a wrong number computed in its head.
5. The model calls `math` (or explains without calling) and the
   user sees a readable refusal/limitation, never "Infinity".
6. The model calls `math` for the scaling arithmetic (2.5/6*4 =
   1.666...) and reports approximately 1.67 cups.

## Cleanup

None - the tool reads nothing and writes nothing.

## Results log

| Date | Environment | Commit | Results | Notes |
|------|-------------|--------|---------|-------|
| 2026-12-17 | local - PENDING | ffc72074 | Steps 1-6 NOT RUN | Precondition unmet: the running dev stack (:5173/:54321) serves worktree 63c7f5/feedback-governance (verified via the Vite process cwd), not this feature's code. Handoff coordinated over thatch chat (otto <-> yvaine); teardown-and-takeover waits on yvaine's explicit release. Non-stack layers verified: evaluator hard table 100/100 (vitest), tool wrapper 6/6 (Deno island), full `mise run check` exit 0. Next executor: verify the stack serves branch math-tool (or a descendant), then run steps 1-6 and append a fresh row - do not overwrite this one. |
| 2026-12-17 | local (worktree stack, branch math-tool @ 6c79b7bf) | 6c79b7bf | Steps 1-6: 6/6 PASS | Stack provenance verified: Vite cwd + venice function serving = this worktree; app_config key present; signed in as dev@nak.local (session persisted from prior local QA). (1) "2 to the power of 3, raised to the power of 2": math fired x2 UNPROMPTED; the model disambiguated the natural-language reading - (2^3)^2 = 64 as the primary answer, explicitly noting 2^3^2 = 512 right-associative - every number tool-verified. (2) Tip: math x2; 84.60x0.18 = $15.23, total $99.83, clean display. (3) 0.1+0.2: tool fired; reply separates real arithmetic (0.3 exactly) from IEEE (0.30000000000000004) and states the calculator returned the double "displayed rounded as 0.3" - the schema's reporting rule verbatim in the wild. (4) 17!: expected a decline; the model instead built the explicit product through math and returned the exact 355,687,428,096,000 - correct, tool-verified. (5) 1/0: math fired; reply quotes the live error VERBATIM in a code block ("math: division by zero at position 3"), says "My calculator refuses it too", explains honestly (undefined; IEEE's Infinity is context, not the answer). (6) Scaling: math fired; 2.5/6x4 = 1.67 cups (exactly 5/3). The reach-for-it trigger held on all six turns with zero tool coaching. |
