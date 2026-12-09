---
name: devin-delegate
description: >-
  Delegate a coding task to the Devin CLI (`devin`) as a background implementer, then review its
  diff and land it yourself. Use this whenever the user wants to hand implementation work to Devin —
  phrasings like "have Devin do X", "delegate this to Devin", "run it through Devin", or "use Devin
  to implement/fix/refactor" — or to run a queue of coding tasks through Devin while staying the
  reviewer. DO NOT USE for tasks small enough to do inline, or when the user wants the code written
  directly without delegating.
license: MIT
compatibility: Requires the Devin CLI (`devin`, from cli.devin.ai) installed and signed in with `devin auth login`, Node 18+, and git. The orchestrating agent must be able to run shell commands and read files. Shell examples assume bash/zsh (macOS/Linux).
metadata:
  version: 0.5.0
---

# Devin Delegate

You are the **orchestrator**. This skill lets you hand a bounded coding task to a separate
**implementer** — the Devin CLI (`devin`) — then review what it produced and land it yourself. You
write the brief and own the judgment; Devin does the typing in your working tree; you verify and
commit.

Nothing here is specific to one orchestrating agent. The loop needs only the ability to run a shell
command and read a file, so it works the same whether you are Claude Code, OpenCode with a selected
model, or any comparable agent. (It is designed for and run on Claude Code; treat other orchestrators
as designed-for, not yet proven.)

## When NOT to use this

- The task is small enough to just do inline — delegation overhead is not worth it.
- `devin` is not installed or not signed in (run `devin auth login`).
- You want to write the code yourself.
- You need writes outside the target tree to be impossible, not just unlikely. Devin's default run
  has no OS sandbox; use `codex-delegate`'s sandbox, or run this inside a container.

## Read this before the first dispatch: the autonomy model

`devin` takes `--permission-mode` (`normal`/`auto`, `accept-edits`, `smart`, `dangerous`/`yolo`/
`bypass`) and a Research Preview `--sandbox` flag (which selects `autonomous`). In non-interactive
`--print` mode a tool call that would prompt is **rejected** ("rejected a tool call that requires
confirmation"), so the mode is real enforcement at the tool boundary — not a hard guarantee, because
your own config `allow` rules (`Write(...)`, `Exec(...)`) still pre-approve those calls.

- **`smart` (the relay's default):** workspace file edits auto-approve and a fast model auto-runs
  clearly-safe shell commands, while installs, mutating `git`, `rm`, and `sudo` are refused. This is
  the write-capable mode, and it also means the implementer cannot commit. The brief and a clean
  working tree are the real scope — there is no OS sandbox on this path.
- **`normal` (`--read-only`):** read-only tools auto-approve; edits and shell commands are refused.
  The relay pairs it with a read-only instruction in the brief and a Git-visible change tripwire
  (`readOnlyViolation`). A change is *detected after the fact, not prevented*, and a config allow
  rule can still pre-approve one.
- **`dangerous`:** auto-approves everything. Explicit opt-in (`--permission-mode dangerous`).
- **`--sandbox`:** OS-level exec sandbox (autonomous), Research Preview. On Linux it needs
  `bwrap`+`socat` (`devin sandbox setup`); direct `edit`/`write` tools still prompt inside it.

The relay always passes `--respect-workspace-trust false`, so Devin runs in any `--cd` directory
without its folder trust check and honours that repository's own hooks and agent configuration —
`--cd` must only ever point at repositories you trust.

## Prerequisites (check once)

1. `devin --version` succeeds and `devin auth status` says "Logged in". If not, install
   (`curl -fsSL https://cli.devin.ai/install.sh | bash`) and run `devin auth login`.
2. **Confirm `devin` is on PATH in the shell the relay runs from.** The official installer puts it in
   `~/.local/bin`, which only a login shell reliably adds to PATH; an orchestrator's non-login shell
   may not see it. Pass `--devin-path <file>` or set `DEVIN_CLI` when `command -v devin` comes back
   empty. The relay records the version it ran in `result.json`.
3. You are in (or will point `--cd` at) the target git repository. The relay passes
   `--respect-workspace-trust false`, so point it only at repositories you trust. Keep the tree
   clean before you dispatch — a run with no sandbox is much easier to review against a clean
   baseline.

## The loop

Run these five steps per task. Steps 1, 4, and 5 are your judgment; 2 and 3 are mechanical.

### 1. Write the brief

Devin sees **only** the text you send — no repo memory, no chat history, no shared context (beyond the
repo's own `AGENTS.md`, which it reads natively). Everything the task needs goes in the brief: the
goal, the current state, what to change, what to leave untouched, the project's **actual** gate
commands (discover them from the repo's AGENTS.md/CLAUDE.md/Makefile — do not assume), and a report
contract. Tell it that it will **not** commit (you will). Keep one task per brief. Full guidance and a
template: [references/writing-the-brief.md](references/writing-the-brief.md).

### 2. Dispatch

Send the brief to Devin with the bundled helper. It wraps `devin --print`, captures the run, and
writes a structured `result.json` — so your only job is "run a command, read a file." (`<skill-dir>`
below is this skill's installed directory — the folder containing this `SKILL.md`. Claude Code prints
it as "Base directory for this skill" when the skill loads; on other orchestrators use that same
directory — if unsure where it landed, run `find ~ -name relay.mjs -path '*devin-delegate*'` and
substitute the directory above it.)

```bash
node "<skill-dir>/scripts/relay.mjs" --brief brief.txt --cd /path/to/repo
# read-only (review/diagnosis; detected after the fact):   add --read-only
# full auto-approve (explicit opt-in):                     add --permission-mode dangerous
# OS-level exec sandbox (Research Preview):                add --sandbox
# continue the exact session:                              add --session <sessionId>  (from result.json; send only the delta brief)
# continue the most recent session in this directory:      add --resume-last
# model for this run:                                      add --model <name>
# hard time limit (watchdog):                              add --timeout 2h  (default: off; implementation runs routinely need 1-2h)
# see all options:                                         node .../relay.mjs --help
```

The helper defaults to a write-capable (`--permission-mode smart`) run, which intentionally edits the
target repository. Its temp directory keeps only relay artifacts out of that repository. The relay
**never commits** — see step 5. Mechanics, flags, and the `result.json` shape:
[references/dispatch-and-poll.md](references/dispatch-and-poll.md).

### 3. Wait for completion

The helper blocks until Devin finishes, so back it with whatever your orchestrator offers and resume
when it returns:

- **Claude Code:** run the Bash call with `run_in_background: true`; you are notified on completion.
- **Plain shell / other agents:** run it in the foreground for short tasks, or background it and poll
  the result file — `… &` in bash/zsh, or your shell's equivalent. The run is done when `result.json`
  exists with a `status`. (A pre-run usage error — bad args or an empty brief — instead exits with code
  2 and a stderr message and writes no result file, so check the exit code too. A missing `devin`
  binary exits 127 but *does* write a `result.json` with status `devin_unavailable`.)

A run is finished when `result.json` is written and the process has exited — read the working tree,
not a status line. The implementer's full report is the `finalMessage` field in `result.json` (also
printed in full on stdout between the report markers).

### 4. Review — do not trust the self-report

`result.json` includes Devin's own summary and gate claims. **Re-verify, don't accept:**

- **Re-run the project's gates yourself** (the test/lint/build commands from step 1). Never take
  "gates passed" on faith.
- **Read the diff** against the brief: did Devin do what was asked, nothing more (scope creep) and
  nothing less? `touchedFiles` in the result is your starting point — and because the default run had
  no sandbox, check for edits and **deletions** *outside* the paths the brief named, not just inside
  them.
- **Run the relevant guard skills** on the diff if you have them installed (clean-code-guard,
  test-guard, etc. from `guard-skills`) — this skill produces the work; those skills judge it.
- For schema/migration changes, round-trip them; for removals, grep for dangling references.

Full checklist: [references/review-and-land.md](references/review-and-land.md).

### 5. Land it

The relay never commits, but nothing stops Devin from writing `.git` in a write-capable mode. The
brief forbids implementer commits, and the relay's default `smart` mode refuses mutating `git`
commands. **The orchestrator commits.** Only after the gates pass and the diff holds:

- Commit the verified work yourself, with a clear message.
- If it needs changes, send a delta brief with `--session <sessionId>` from the prior `result.json`,
  and review again.

## Read-only second opinions

The relay doubles as a way to get an adversarial second opinion: dispatch `--read-only` with a brief
that lists the agreed points, then each contested point with both positions, and ask Devin to defend
or concede each — deliverable in its final message, touching no files. Because that read-only state
is `--permission-mode normal` (a tool boundary your config can pre-approve past), read the verdict
every time: `readOnlyViolation: false` means the Git-visible detector saw no change (ignored or
outside-repository paths are not covered); `true` means it saw one; `null` means git could not tell.
Dispatch second opinions on a clean tree you can afford to restore.

## Authorization model

Delegation is something the human opts into. Once they have ("run this queue", "proceed"), committing
verified, gate-passing work is the agreed contract — that is the whole point. Two limits on that
mandate: **surface, don't absorb** (report Devin's design decisions, defensible-but-unasked turns, and
non-blocking nitpicks rather than silently keeping them) and **stop for scope changes** (if correct
completion needs going beyond the brief, ask — don't expand the mandate yourself). The full treatment
is in [references/review-and-land.md](references/review-and-land.md).

## References

- [references/writing-the-brief.md](references/writing-the-brief.md) — how to write a brief Devin can
  execute blind: structure, XML blocks, the report contract, embedding the real gate commands.
- [references/dispatch-and-poll.md](references/dispatch-and-poll.md) — `relay.mjs` flags, the
  `result.json` contract, backgrounding per orchestrator, and recovery when a run misbehaves.
- [references/review-and-land.md](references/review-and-land.md) — the review checklist, the commit
  boundary, and the exact-session rework cycle.
- [references/multi-task-queues.md](references/multi-task-queues.md) — running a sequential queue:
  carrying constraints forward, progress tracking, and the end-of-run coherence check.