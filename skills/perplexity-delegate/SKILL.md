---
name: perplexity-delegate
description: >-
  Delegate a coding task to the Perplexity CLI (`perplexity computer exec`) as a background
  implementer, then review its diff and land it yourself. Use this whenever the user wants to hand
  implementation work to Perplexity — phrasings like "have Perplexity implement X", "delegate this
  to Perplexity", "run it through Perplexity Computer", or "use perplexity to implement/fix/refactor"
  — or to run a queue of coding tasks through Perplexity while staying the reviewer. DO NOT USE for
  web search or research questions, for the `pplx` Search API, for tasks small enough to do inline,
  or when the user wants the code written directly without delegating.
license: MIT
compatibility: Requires the official Perplexity CLI (`perplexity`) on an account with Perplexity Computer access, signed in with `perplexity login` and connected with `perplexity connect` (or `--device here`), plus Node 18+ and git. The orchestrating agent must be able to run shell commands and read files.
metadata:
  version: 0.5.0
---

# Perplexity Delegate

You are the **orchestrator**. This skill lets you hand a bounded coding task to a separate
**implementer** — the Perplexity CLI (`perplexity computer exec`) — then review what it produced and
land it yourself. You write the brief and own the judgment; Perplexity does the typing in your
working tree; you verify and commit.

The loop needs only a shell command and file access, so any comparable orchestrator can drive it.

## When NOT to use this

- The task is small enough to just do inline — delegation overhead is not worth it.
- The user wants web search, research answers, or the `pplx` Search API — `pplx` is a different
  tool, not a working-tree implementer.
- `perplexity` is not installed or not signed in (`perplexity account status` / `perplexity computer
  status`).
- You need a read-only run. `perplexity computer exec` has no per-dispatch read-only mode; use a
  sibling with an enforced read-only mode for reviews and second opinions.
- You need writes outside the target tree to be impossible without pre-configuring device
  sandboxing. Use an OS-enforced sandboxed sibling (such as `codex-delegate`) or a container.

## Read this before the first dispatch: cloud agent, local tools, and autonomy

`perplexity computer exec` runs the agent loop in **Perplexity's cloud** using the user's account
and Computer credits, while `--device here` executes file and shell tools on **this device**. Tell
the user before the first dispatch that workspace content can leave the machine and each run spends
credits; keep secrets out of the brief and the workspace.

- **`--on-interaction deny` (always passed by the relay):** declines approval prompts and connector
  sign-ins instead of hanging or stopping with exit 5. Because approvals are declined, some actions
  can be refused and work can be partial even on exit 0.
- **No per-dispatch sandbox or read-only mode:** `--on-interaction deny` is **not** a sandbox and
  does not prevent file edits. Device sandboxing (`perplexity device connect --with-sandbox` and
  `[sandbox] mode` in `config.toml`) defaults to `off` and is configured on the device connection,
  not per `exec` call.
- **Home folder refusal:** Perplexity refuses to bind your home directory (`$HOME` / `%USERPROFILE%`)
  as `-C` unless explicitly enabled in `config.toml` (`binding.allow_home`). Point `--cd` at a
  project directory.

## Prerequisites (check once)

1. `perplexity --version` succeeds, `perplexity account status` shows a signed-in account, and
   `perplexity computer status` confirms Computer access and a connected device (run
   `perplexity login` / `perplexity connect` if needed — do not handle the user's credentials).
2. You are in (or will point `--cd` at) the target git repository, and its tree is clean before you
   dispatch — a run without a per-dispatch sandbox is much easier to review against a clean baseline.
3. If you will pin a model/mode or effort, check exact names with `perplexity computer models --efforts`.

## Choose the model and effort

Pass `--model <name>` with a mode (`light`, `standard`, `high`, `ultra`) or a model id from
`perplexity computer models --efforts`, and optionally `--effort <level>` with an effort level that
command lists for that model. Omit both to use the account's configured default.

`perplexity computer exec --resume` does not accept `--model` or `--effort` — a resumed session
keeps the model, device, and folder it started with.

## Fleet lane (optional)

If the user has configured fleet lanes via `delegate-setup`, pass `--lane <name>` to load that
lane's `model`, `effort`, and `timeout` dials (explicit flags win; a lane targeting another
implementer fails before dispatch). When `--lane` is combined with `--session` or `--resume-last`,
the relay drops the lane's `model` and `effort` dials automatically while keeping its `timeout`.

## The delegation loop

1. **Write a self-contained brief** — see [references/writing-the-brief.md](references/writing-the-brief.md).
   Perplexity starts with none of your chat history; every constraint, file scope, and gate command
   belongs in the brief.
2. **Dispatch and wait** — see [references/dispatch-and-poll.md](references/dispatch-and-poll.md).

   ```bash
   node "<skill-dir>/scripts/relay.mjs" --brief brief.txt --cd /path/to/repo
   ```

   (`<skill-dir>` is the directory containing this `SKILL.md`.) The relay feeds the brief on stdin,
   captures the `--json` event stream, and publishes `<out-dir>/result.json` atomically when done.
3. **Review, verify, and land** — see [references/review-and-land.md](references/review-and-land.md).
   Read `result.json`, inspect `git status` and `git diff`, check for declined steps or out-of-scope
   writes, re-run the project's gates yourself, and commit yourself.
4. **Rework via delta brief** — if review turns up issues, follow up in the same session with
   `--session <sessionId>` (from `result.json`) or `--resume-last` (most recent session in `--cd`).
   Send only the delta, not the full brief, and pass the session's actual repository as `--cd` (the
   relay rejects reported device/folder mismatches and leaves `workdir`/`touchedFiles` unverified
   when Perplexity omits placement on `--resume`, so check `git status` directly in the target repo).
5. **Multi-task queues** — see [references/multi-task-queues.md](references/multi-task-queues.md).
   Dispatch one task at a time in one working tree; land each verified change before starting the
   next.

## Account safety and retry discipline

- Use only the official `perplexity` CLI, one task at a time. Never loop blind retries, rotate
  accounts to bypass a limit, or automate the Perplexity website.
- **On exit 9 (credits or spending limit) or exit 6 (CLI access not enabled):** stop immediately
  and inform the user.
- **Once a `sessionId` exists** (from `session.started`), never resend the same brief as a fresh
  run — check `sessionUrl` first, because the turn may still be running in Perplexity's cloud.
