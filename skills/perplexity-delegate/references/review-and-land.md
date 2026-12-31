# Review and land

Perplexity did the typing; you own the judgment. This is where delegation earns its keep or quietly
ships a mistake. The discipline is simple to state and easy to skip under time pressure: **verify
against reality, never against the self-report — and read the diff as generated code, which fails in
ways a green gate can't see.**

Two Perplexity-specific checks belong at the top of every review. First, `perplexity computer exec`
has no per-dispatch sandbox and no read-only mode, so whether it stayed inside the brief's scope is
something you verify from `touchedFiles` and `git diff`, not something the tool guaranteed. Second,
the relay passes `--on-interaction deny`, so approvals are declined automatically — work can be
partial even when exit code is `0` and `status` is `"completed"`.

## Check the tests before trusting the gates

If the diff touches existing tests, review those edits *first* — before the gate re-run means
anything. A weakened assertion, an added skip, or a deleted test makes the gate measure less than it
did before the run; green is only meaningful if the yardstick wasn't shortened.

- **Unbriefed edits to existing tests are a contract change, not part of the fix.** Flag them, don't
  absorb them.
- **Skipped, disabled, or commented-out tests added in this diff:** treat the underlying test as
  failing until proven otherwise, whatever the comment claims.
- **Loosened assertions** (exact match relaxed to contains/truthy, error checks broadened, tolerance
  widened): same treatment.

## Re-run the gates yourself

Perplexity may have had commands declined under `--on-interaction deny`, or its self-report may be
incomplete. Re-run the project's actual test, lint, and build commands yourself in the working tree
and read their output directly. Keep the result in proportion: **passing is necessary, not
sufficient.**

For changes with their own verification shape, go further:

- **Migrations / schema:** round-trip them on a scratch target and check for drift.
- **Removals / renames:** grep the codebase for dangling references.
- **Anything stateful:** exercise the real behavior, don't just check that it compiles.

## Read the diff against the brief

Inspect `result.json`, `git status`, and `git diff` (including untracked files) and hold the changes
against the brief:

- **Out-of-scope writes and deletions** — check ` D` and `??` entries in `touchedFiles` as carefully
  as ` M`. Remember `touchedFiles` is a `git status` aid, not containment proof: it misses ignored
  files and writes outside the repository.
- **Declined or unfinished steps** — check `finalMessage` and `eventsPath` for steps that were
  declined under `--on-interaction deny`, and verify nothing was left half-implemented.
- **Scope creep** — unasked refactors, renames, formatting churn, or "while I was here" edits.
- **Scope shortfall** — edge cases or cleanup requested in the brief that were skipped.
- **Edits on a diagnosis brief** — an empty `touchedFiles` does not prove no files changed: it
  misses ignored files, writes outside the repository, and committed edits. Compare `HEAD` with
  your recorded pre-dispatch baseline and inspect the paths in scope before accepting the run.
- **A commit it made itself** — compare `HEAD` with your pre-dispatch baseline. If `HEAD` moved,
  inspect status, diffs, and `git log`; once confirmed the range belongs to the run, use
  `git reset --soft <recorded-head>` to review it as a diff.

## The implementer sweep

Generated code fails in systematic ways that passing tests can miss. Walk these against every diff
before landing:

- **Hardcoded success or fixture data** on a path that should do real work.
- **Catch-all error handling** that swallows failures and returns a default.
- **Unverified imports or API calls** — confirm every new method, flag, or dependency exists in the
  installed versions.
- **Dead weight** — unused imports, unreachable branches, comment scaffolding that restates the code.
- **Duplicated mechanisms** — a second client, helper, or pattern introduced beside an existing one.
- **Brittle tests asserting internals** instead of observable behavior.
- **Speculative surface** — extra flags, parameters, or abstractions with no caller in this diff.
- **Guards for impossible cases** — checks for states the code's own contract already rules out.

Anything the sweep catches goes back to Perplexity as a delta brief (below) or gets fixed directly
before commit — and either way is reported to the user.

## The commit boundary

When the gates pass and the diff holds, **you commit** — the orchestrator, never Perplexity. Write a
clear commit message describing what landed.

From dispatch until commit, the uncommitted working tree is the authoritative copy of the work.
Never reflexively run `git checkout`, `reset`, `clean`, or switch branches before inspecting
`git status`, `git diff`, `git diff --cached`, and any untracked files — especially after a timeout
or abort, when Perplexity may have left partial edits on disk.

## Reworking: send the delta, not the whole task

If review finds problems, continue the same session with only the correction:

```bash
echo "The fix handles empty inputs, but the test mocks the store instead of using the real fixture. Switch to the fixture and remove the unused helper." \
  | node "<skill-dir>/scripts/relay.mjs" --session <sessionId> --cd /path/to/repo
```

Use `sessionId` (or `sessionUrl`) from the prior `result.json`, or `--resume-last` to target the
most recent session for `--cd`. Do not pass `--model` or `--effort` with `--session` /
`--resume-last`: the session keeps its original model, device, and folder. Always pass the
session's actual repository as `--cd`; if `session.started` reports a different device or folder (or
an unverified resumed run emits diff paths outside `--cd`), the relay fails closed and reports the
actual location. Because `perplexity computer exec --resume` currently omits device and folder from
`session.started`, expect `placementVerified: false`, `workdir: null`, and `touchedFiles: null` on
resumed runs unless reported — inspect `git status` and `git diff` directly in the session's target
repository. Run one turn at a time and apply the same review and gate checks to every rework pass.

## Surface, don't absorb

Keep the user informed about anything that affects the shape of the work:

- **Report design decisions** Perplexity made and any unrequested changes you kept or reverted.
- **Note declined actions** under `--on-interaction deny` and confirm you ran the gates yourself.
- **Report any write outside the brief's scope**, even if harmless.
- **Stop and ask** if completing the task requires expanding scope or spending significantly more
  credits (or if the run hit exit 6 or 9).

For multi-task queues, record these findings in the progress file — see
[multi-task-queues.md](multi-task-queues.md).
