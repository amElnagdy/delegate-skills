# Writing the brief

A brief is the entire task as Perplexity will see it. It runs in a fresh session with **no memory of
your conversation, no access to your prior notes, and no shared context** — only the text you send
and whatever it can read from the working tree. If a constraint isn't in the brief or discoverable
in the repo, it doesn't exist for Perplexity. The single most common failure is a brief that assumes
context it doesn't have.

## What the session loads by itself

Perplexity Computer may read checkout instruction files (such as `.cursorrules` or `.cursor/rules`),
but you should never rely on ambient rules to enforce task-specific boundaries:

1. Read the project's instruction files yourself (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, the
   `Makefile`, `package.json` scripts).
2. Copy every rule whose violation would invalidate the work into the brief: scope limits, forbidden
   patterns, required commands, generated-file policy, commit policy.
3. Name the real gate commands. "Run the tests" is not one.

## The shape that works

A compact, block-structured prompt with XML tags works better than long prose. State the task, what
"done" looks like, how to behave by default, and the few constraints that actually matter. Add a
block only when the task needs it — don't ship empty ceremony.

```xml
<task>
One or two sentences: the concrete job and where it lives. Then the specifics — current state, what
to change, and explicitly what to leave untouched. The "leave untouched" list is what keeps
Perplexity from wandering into unrelated refactors.
</task>

<verification_loop>
Run these before finishing and fix anything they surface, don't just report it:
  <the project's real test command>
  <the project's real lint/format command>
  <the project's real build/typecheck command>
If any command is declined or cannot run, say so in the report instead of claiming it passed.
</verification_loop>

<action_safety>
Keep changes scoped to the task. No unrelated refactors, renames, or cleanup unless required for
correctness. Do not write outside <the paths in scope>. Do NOT run git add, git commit, or git push
— the orchestrator commits after reviewing. Leave the work uncommitted in the working tree. Do not
install global packages or delegate to another agent.
</action_safety>

<structured_output_contract>
End with a report in this exact shape:
  1. What changed and why
  2. Files touched
  3. Gate outcomes (paste test/lint counts, or note which commands were declined)
  4. Anything you deviated on, left open, or want a decision on
</structured_output_contract>
```

That four-block skeleton covers most implementation tasks. Reach for extra blocks when the task
profile calls for them:

- **Debugging / open-ended fixes** — add `<completeness_contract>` (resolve fully, don't stop at the
  first plausible fix) and `<missing_context_gating>` (don't guess missing repo facts; inspect files
  or state what's unknown).
- **Diagnosis without edits** — add `<grounding_rules>` (ground every claim in evidence; label
  inferences) and say plainly: *"Do not edit, create, or delete any file. Report findings only."*
  Remember that is an instruction, not an enforced mode: `perplexity computer exec` has no
  per-dispatch read-only mode. Check `touchedFiles` and `git status` afterward.
- **Research / trade-off analysis** — add `<research_mode>` (separate observed facts, inferences,
  and open questions).

## Secrets and cloud egress

Because Perplexity's agent loop runs in Perplexity's cloud while reading files on `--device here`,
anything in the brief or read from the workspace can leave the machine. Never paste API keys,
tokens, private keys, or `.env` contents into the brief — refer to secrets by environment variable
name only, and avoid pointing `--cd` at folders containing sensitive credentials.

## Path discipline is scope guidance

The relay passes `--on-interaction deny`, which declines approval prompts and connector sign-ins,
not a filesystem sandbox. Name the exact files or directories Perplexity may change, state clearly
what is off limits, and keep `<action_safety>` in every brief. A git worktree isolates the checkout
but does not contain the process; if hard filesystem isolation is required, configure device-level
sandboxing (`perplexity device connect --with-sandbox`) or run inside a container. `touchedFiles` is
a `git status` review aid, not containment proof — it misses ignored files and writes outside the
repo.

## `git commit` is not blocked, only forbidden

Nothing in `perplexity computer exec` stops the agent from running `git commit` if shell commands
succeed, so the brief must forbid it. Record `HEAD` before dispatch and keep the *"do NOT run git
add or git commit"* rule. If `HEAD` moved, inspect status, staged/unstaged diffs, and `git log`
first; only after confirming the commits belong to the run, use `git reset --soft <recorded-head>`
to review them as a working-tree diff.

## One task per brief

Keep each brief to a single, bounded job. One brief → one run → one commit keeps diffs reviewable,
credit spend predictable, and rollbacks clean, and lets later tasks build on committed code.

## Premises freeze at dispatch

Perplexity starts from the brief's facts and there is no mid-turn steering channel in `exec`. Audit
the fact block before dispatching — ownership, target branch, constraints, and gate commands. If a
premise turns out wrong mid-run, stop the run, check the session on the web (`sessionUrl`), inspect
the working tree, and reconcile any partial edits before dispatching a corrected brief.

## Delta briefs

Rework continues the same session with `--session <sessionId>` (or `--resume-last`), which keeps the
session's conversation, model, device, and working directory. Send only what changed: the review
findings and the paths they concern. See [review-and-land.md](review-and-land.md).

## A worked example

```xml
<task>
In the billing service at services/billing/, the refund path double-charges when a refund is retried
after a network timeout (the idempotency key isn't checked before re-submitting). Make refund
submission idempotent: check for an existing refund by idempotency key before creating a new one.
Touch only services/billing/refund.py and its tests. Leave the charge path, API routes, and data
models untouched, and do not write outside services/billing/.
</task>

<verification_loop>
Run and make green before finishing:
  pytest tests/billing/ -q
  ruff check services/billing/
If either command is declined, say so in the report.
</verification_loop>

<action_safety>
Scope strictly to the refund idempotency fix. No unrelated refactors. Do NOT git add, commit, or
push; leave changes in the working tree for review. Do not install global packages or delegate to
another agent.
</action_safety>

<structured_output_contract>
Report: (1) root cause and fix, (2) files touched, (3) pytest + ruff outcomes with counts or
"declined", (4) anything left open or needing a decision.
</structured_output_contract>
```

Send this with `relay.mjs` (see [dispatch-and-poll.md](dispatch-and-poll.md)); review the result and
commit it yourself (see [review-and-land.md](review-and-land.md)).
