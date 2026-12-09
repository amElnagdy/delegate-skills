# Dispatch and poll

`scripts/relay.mjs` is the dispatch layer. It wraps `devin --print`, feeds it the brief on
`--prompt-file`, captures Devin's plain-stdout final report and its ATIF `--export` (for the session
id), and writes a structured `result.json`. Your job collapses to: run one command, then read one
file. Everything Devin-specific lives in the helper, which is what keeps the loop portable across
orchestrators.

## Before the first run: check the binary

```bash
command -v devin     # empty? ~/.local/bin is only on PATH via a login shell's profile
devin --version      # the relay records this in result.json
devin auth status    # "Logged in" is required
```

Sign-in is `devin auth login` (or `devin auth login --force-manual-token-flow` over SSH). A signed-out
run fails and the relay's summary points at it.

When `devin` is not on the relay's PATH, pass `--devin-path <file>` or set `DEVIN_CLI`. The relay never
guesses an install directory. `devin` is a native binary on every platform, so the launch never needs a
shell; on Windows `--devin-path` / `DEVIN_CLI` must be an absolute path.

## Dispatching

```bash
node "<skill-dir>/scripts/relay.mjs" --brief brief.txt --cd /path/to/repo
```

(`<skill-dir>` is wherever this skill is installed — the folder containing its `SKILL.md`. On Claude
Code it's the printed "Base directory for this skill"; on other orchestrators substitute that install
path. See [`SKILL.md`](../SKILL.md) if you need to locate it.)

Options:

| Flag | Effect |
| --- | --- |
| `--brief <file>` | The brief. Omit it to read the brief from stdin (`node relay.mjs … < brief.txt`). |
| `--cd <dir>` | Working root for Devin (default: current directory). It is the child's working directory, which Devin uses as its workspace; with no sandbox it is a starting point, not a boundary. |
| `--lane <name>` | Fleet lane from `delegate-setup` config. Applies that lane's dials (`model`, `permissionMode`, `timeout`, `readOnly`); fails if the lane's `implementer` is not this relay. Explicit flags win. |
| `--model <name>` | Model for this run, one of Devin's fuzzy names (`opus`, `claude-opus-4.6`, `codex`, …; default: Devin's own configured model). |
| `--permission-mode <mode>` | `normal`/`auto`, `accept-edits`, `smart` (default), `dangerous`/`yolo`/`bypass`. See `SKILL.md` for what each auto-approves. |
| `--sandbox` | Devin's Research Preview OS-level exec sandbox (selects `autonomous`). On Linux it needs `bwrap`+`socat`. Cannot be combined with `--read-only`. |
| `--read-only` | Read-only posture: `--permission-mode normal` plus a read-only instruction in the brief, checked afterwards by a Git-visible `readOnlyViolation` tripwire. Cannot be combined with `--sandbox` or a non-`normal` `--permission-mode`. |
| `--session <id>` | Continue one specific session by id (the `sessionId` from a prior `result.json`); send only the delta brief. |
| `--resume-last` | Continue the most recent session in the working directory. Mutually exclusive with `--session`. |
| `--devin-path <file>` | The `devin` executable to launch; overrides PATH. `DEVIN_CLI` does the same. |
| `--clean-env` | Pass only runtime basics (`PATH`, home, locale, temp, `DEVIN_CLI`, and Windows equivalents) to Devin and its version preflight. This changes inherited variables only; it does not protect files or other same-user secrets. |
| `--keep-env <name>` | Keep one additional variable under `--clean-env`; repeat for each — environment-backed auth, proxies, certificates, MCP settings. The name must be set and use portable environment-variable syntax. |
| `--timeout <dur>` | Relay-side watchdog (e.g. `30m`, `2h`); on expiry the child is killed and `result.json` gets `status: "timeout"`. Off by default. Devin has no timeout flag of its own. |
| `--out-dir <dir>` | Where artifacts go (default: a fresh private dir under the system temp dir). |

Artifacts default to the system temp dir so relay-created files stay out of the target repository. On
POSIX, that directory is mode `0700` and its files are created as `0600`. The touched-files report
then shows Devin's Git-visible edits without the helper's artifacts.

`--clean-env` is not a security boundary: Devin still reaches files and other same-user secrets through
`HOME` (its config lives in `~/.config/devin`, its credentials in `~/.local/share/devin`) and OS
facilities. Its sign-in is file-backed, so a `--clean-env` run stays signed in; an API-key or
custom-provider setup that reads a stripped variable needs it named with `--keep-env`. The same
filtered environment is used for preflight and dispatch.

One variable is removed even without `--clean-env`: inherited `WINDSURF_API_KEY`. Windsurf terminals
inject it, and Devin's agent prefers it over the stored `devin auth` login and fails with
"failed to start ACP agent session" — so the relay strips it (and only it) from the environment used
for the version preflight and the dispatch alike. Run `devin` by hand if you need the injected-key
path.

## What the helper is doing

```bash
devin --print --process-model in-process --respect-workspace-trust false \
    --permission-mode smart --export <out-dir>/session.atif.json \
    --prompt-file <out-dir>/brief.txt                                    # implementation run
devin --print --process-model in-process --respect-workspace-trust false \
    --permission-mode normal --export <out-dir>/session.atif.json \
    --prompt-file <out-dir>/brief.txt                                    # --read-only
```

The relay always passes `--respect-workspace-trust false` so Devin runs in any `--cd` directory
without its folder trust check and honours that repository's own hooks and agent configuration —
point `--cd` only at repositories you trust.

The brief goes in on `--prompt-file`, never argv, and the workspace is the child's working directory,
so no free text or repository path reaches a command line. `--process-model in-process` pins the agent
inside the `devin` child rather than a shared background daemon — that is what lets the relay's
watchdog and abort teardown fell the whole process tree instead of orphaning the agent.

## The result

`<out-dir>/result.json` is the contract. Fields:

- `schema` — the result-format version (currently `delegate-relay.result.v1`)
- `status` — `completed` | `failed` | `timeout` | `aborted` | `devin_unavailable`
- `exitCode` — preserves `devin`'s exit code on failure; `128` plus the signal number if the child was
  killed; `127` if the binary isn't found; on a `timeout` the relay forces a non-zero code even when the
  child exited `0` after the watchdog's SIGTERM
- `signal` — the signal that killed the child, otherwise `null`
- `devinVersion` — the binary that actually ran
- `sessionId` — from the ATIF `--export`; feed this to a later `--session <id>` for rework in the same
  session
- `permissionMode` / `sandbox` / `autonomy` — the permission state the run actually got, in Devin's own
  terms (`autonomous` when `--sandbox` was passed)
- `finalMessage` — Devin's own final report (the `<structured_output_contract>` you asked for), taken
  from its plain stdout and written to `finalPath`
- `touchedFiles` — `git status --porcelain` lines in the working root: your review starting point.
  `null` (not `[]`) when git can't report — `git` missing, or a non-repo working root; `[]` means git
  ran and the tree is clean
- `readOnlyViolation` — only meaningful under `--read-only`: `false` when the Git-visible detector
  saw no change beyond the relay's own artifacts; it does not cover ignored or outside-repository
  paths. `true` when the detector saw a change, `null` when git couldn't snapshot either side.
  `null` on write-capable runs, where the question doesn't apply
- `briefPath` / `finalPath` / `exportPath` — the exact brief the relay sent (with the read-only
  instruction appended under `--read-only`), the final-message file, and the ATIF export. `finalPath`
  is `null` unless the relay itself created `final.txt` (never for a pre-existing or colliding
  endpoint)
- `workdir`, `readOnly`, `model`, `session`, `resumeLast`, `cleanEnv`, `keepEnv`, `startedAt`,
  `finishedAt` — `model` is what you asked for; `keepEnv` records names only, never values
- `stderrTail` — last ~20 stderr lines; present on every run that did not complete (`failed`,
  `timeout`, `aborted`), absent on `completed`, `devin_unavailable`, and launch failures
- `error` — present on a launch failure, on `timeout` and `aborted` runs, and on a non-zero `devin` exit

`status: "completed"` requires exit 0 (and the watchdog not having fired). The helper also prints a
summary to stdout and exits with that exit code, so a wrapping script can branch on success/failure
directly.

## Waiting for completion

The helper blocks until Devin finishes. Back it with whatever your orchestrator offers:

- **Claude Code:** run the `Bash` call with `run_in_background: true`; you're notified on completion,
  then read `result.json`.
- **Plain shell / other agents:** foreground for short tasks, or background and poll — `node relay.mjs
  … &` in bash/zsh, or your shell's equivalent (`Start-Job` in PowerShell). A run is done when
  `result.json` exists with a `status`. **But** a pre-run usage error (bad args, empty brief) exits with
  code 2 *before* writing any file — so check the exit code too, don't only watch for the file. (A
  missing binary exits 127 but *does* write a `result.json` with status `devin_unavailable`.)

## When a run misbehaves

- **`status: devin_unavailable` (exit 127):** the binary wasn't found. Install Devin
  (`https://cli.devin.ai/install.sh`), or pass `--devin-path` / set `DEVIN_CLI` when it is installed
  but off the relay's PATH, then re-dispatch.
- **an `error` mentioning `version preflight` (`failed`, or `timeout` at exit 124):** the bounded
  `devin --version` probe exited non-zero or hung past its cap (10s, or `--timeout` when shorter), so
  Devin was never dispatched; only the relay's own artifacts may already exist under `--out-dir`.
  Check the install by running `devin --version` yourself.
- **`status: failed` with an authentication hint:** the summary says "run `devin auth login`" when
  stderr looks like a sign-in problem. Do that at a terminal, then re-dispatch.
- **`status: failed` with a quota hint:** the summary says "quota or rate-limit" when stderr matches.
  Check your Devin plan limits and retry later.
- **`status: failed` at a non-zero exit:** Devin failed; `stderrTail` names the cause — an unavailable
  `--model`, an unknown `--session`, or an agent error. Read the working tree before deciding.
- **`status: timeout`:** the `--timeout` watchdog killed the run. The working tree may hold a
  half-applied change — inspect it before deciding between a longer `--timeout`, a smaller brief,
  or a resume.
- **`status: aborted`:** the relay itself was killed (its parent's timeout, a stopped task, a closed
  terminal) and forwarded the kill to `devin`. The result is written before the relay exits; the
  shutdown grace window then refreshes it, so the final report and the ATIF session id that devin
  flushed while dying still reach the result, alongside the re-sampled `touchedFiles`. `final.txt` is
  created only in that refresh, exactly once and exclusively: if the path is already occupied (a file
  the implementer renamed there, a symlink, or one placed during shutdown) the existing file is left
  untouched, `finalPath` is `null`, and the collision is reported in `error` while the late report
  still appears in `finalMessage`. Inspect the working tree before re-dispatching. On native Windows a
  hard kill of the relay is uncatchable (Node supports no `SIGTERM` handler there), so this status may
  never get written — a relay process that is gone without a `result.json` is an aborted run; inspect
  the working tree directly.
- **`status: failed` with `signal: "SIGKILL"`:** the host ended the child — commonly the OOM killer or
  a supervisor timeout, not an implementer error. Free up host memory or split the task into smaller
  briefs, then re-dispatch.
- **`readOnlyViolation: true`:** the tripwire detected a Git-visible change during a `--read-only`
  run. The read-only state is `--permission-mode normal`, which a config `allow` rule can pre-approve
  past. Review the diff and report the warning before doing anything else.

## Recovering lost work

The ATIF export (`exportPath`, `session.atif.json`) records Devin's conversation — the messages and
tool calls that made up the run — and carries the `sessionId`. If finished work is lost — the run
killed late, or the tree damaged afterward — read the export before re-dispatching: it is the map of
what the run did. It contains whatever the run read or wrote, so treat it as sensitive as the repo
itself.

## The commit boundary

The helper never commits — by design, not omission. In a write-capable mode Devin *can* write `.git`
(its default `smart` mode refuses mutating `git` commands, but `dangerous` does not), which is the
reason: a run that commits itself is a run you must unpick before you can review it. The robust
contract is: Devin edits the working tree, the orchestrator reviews and commits. See
[review-and-land.md](review-and-land.md).