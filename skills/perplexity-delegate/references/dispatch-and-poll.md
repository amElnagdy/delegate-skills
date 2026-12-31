# Dispatch and poll

`scripts/relay.mjs` is the dispatch layer. It wraps `perplexity computer exec`, pipes the brief on
stdin, captures the `--json` NDJSON event stream, and publishes a structured `result.json`. Your job
collapses to: run one command, then read one file. Everything Perplexity-specific lives in the
helper, keeping the loop portable across orchestrators.

## Before the first run: check the binary and device

```bash
perplexity --version                 # the relay records this in result.json
perplexity account status --json     # local check: {"signed_in": true, ...}
perplexity computer status           # verifies Computer access, credits, and device connection
perplexity computer models --efforts # exact mode names, model ids, and supported effort levels
```

If sign-in is missing, ask the user to run `perplexity login`. If this device is not connected to
Perplexity Computer, ask the user to run `perplexity connect`. Never read or handle the user's
credentials.

`perplexity` is a native binary on macOS, Linux, and Windows (`perplexity.exe`), so the relay spawns
it directly without a shell on every platform.

## Dispatching

```bash
node "<skill-dir>/scripts/relay.mjs" --brief brief.txt --cd /path/to/repo
```

(`<skill-dir>` is wherever this skill is installed — the folder containing its `SKILL.md`.)

Options:

| Flag | Effect |
| --- | --- |
| `--brief <file>` | Path to the brief. Omit to pipe the brief on stdin (`node relay.mjs … < brief.txt`). |
| `--cd <dir>` | Working root for Perplexity (default: current directory). Passed as `-C` on new sessions and used as the child's cwd; must be an existing project directory (Perplexity refuses your home directory unless `binding.allow_home = true`). |
| `--lane <name>` | Fleet lane from `delegate-setup` config (`model`, `effort`, `timeout`). Explicit flags win; fails if the lane names another implementer. When combined with `--session` or `--resume-last`, lane `model` and `effort` are dropped automatically because `--resume` rejects them. |
| `--model <name>` | Mode (`light`, `standard`, `high`, `ultra`) or model id from `perplexity computer models` for a new session (default: the CLI's configured default). Token-validated; refused with `--session` / `--resume-last`. |
| `--effort <level>` | Reasoning effort for a new session (values listed by `perplexity computer models --efforts`). Token-validated; refused with `--session` / `--resume-last`. |
| `--session <id>` | Continue an existing session by thread id or Perplexity session link (`sessionId` / `sessionUrl` from a prior `result.json`); send only the delta brief. Mutually exclusive with `--resume-last`. |
| `--resume-last` | Continue the most recent session for `--cd` (`--resume last`). Mutually exclusive with `--session`. |
| `--timeout <dur>` | Positive `h`/`m`/`s` duration (default: `30m`, ceiling ~24.8 days). Passed to `perplexity computer exec --timeout` and enforced by the relay watchdog. |
| `--out-dir <dir>` | Where artifacts go (default: a fresh private dir under the system temp dir). An existing directory may hold only a prior `delegate-relay.result.v1` run's artifacts; foreign files or differently cased collisions (`Result.json`) are refused. |

Artifacts default to the system temp dir so relay-created files stay out of the target repository.
On POSIX, artifact files are created with mode `0600`.

## What the helper is doing

For a fresh session:

```bash
perplexity computer exec --json --on-interaction deny --timeout <dur> --no-save-assets \
    --device here -C <cd> --no-project [--model <name>] [--effort <level>] - < brief.txt
```

For a resumed session (`--session <id>` or `--resume-last`):

```bash
perplexity computer exec --json --on-interaction deny --timeout <dur> --no-save-assets \
    --resume <id|last> - < brief.txt
```

The brief goes in on stdin (`-`), never in argv. `--no-save-assets` prevents the CLI from copying
turn assets into Downloads automatically, and `--no-project` keeps fresh delegated runs out of an
auto-assigned Perplexity Project. Before dispatching, the relay runs a bounded
`perplexity --version` preflight (capped at 60s or `--timeout` when shorter). The environment is
inherited unchanged so `perplexity login` works as it does at the terminal.

## The result

`<out-dir>/result.json` is the contract. Fields:

- `schema` — `delegate-relay.result.v1`
- `status` — `completed` | `failed` | `timeout` | `aborted` | `perplexity_unavailable`
- `exitCode` — preserves Perplexity's exit code (`0` completed, `2` CLI invalid arguments, `3`/`4`
  sign-in required/rejected, `5` interaction required, `6` CLI access not enabled, `7` temporarily
  unavailable / rate-limited, `8` CLI too old, `9` out of credits / spending limit, `124` timeout,
  `127` binary not found); a zero exit without `turn.completed` (or with an `error` event) becomes
  `1`; a signal kill becomes `128 + signal`
- `signal` — the signal that killed the child, otherwise `null`
- `perplexityVersion` — the version reported by `perplexity --version`
- `sessionId` — thread id from `session.started` (`thread_id`); feed to `--session <id>` for rework
- `sessionUrl` — web link from `session.started` (`web_url`); open if a run timed out or asked for
  input
- `turnStatus` — terminal turn status parsed from the stream (`"completed"`, `"failed"`,
  `"cancelled"`, `"awaiting_reply"`, or `null` if no terminal turn event arrived)
- `errorCode` — machine-readable `code` from a CLI `error` or `turn.failed` event (e.g.
  `auth_unavailable`, `invalid_arguments`, `interaction_required`), otherwise `null`
- `finalMessage` — joined `answer_markdown` items from `item.completed` events; also written to
  `final.txt` when non-empty
- `touchedFiles` — `git status --porcelain` lines (unquoted, renames/copies formatted as
  `XY origin -> path`), `[]` when clean, `null` when git cannot report, when the session ran on
  Cloud or another connected device, or when a resumed session did not confirm `--cd`
- `workdir` — confirmed local working directory on matching runs, the session's reported actual
  folder when `session.started` disagrees with `--cd`, or `null` when Cloud or omitted on `--resume`
- `requestedWorkdir` — the `--cd` directory requested by the caller
- `placementVerified` — `true` when `session.started` confirmed `target: "here"` and a matching
  `working_directory`, `false` when placement mismatched or was omitted, `null` if Perplexity was
  not dispatched
- `sessionTarget` / `sessionTargetName` / `sessionDeviceId` — device placement fields parsed from
  `session.started` (`"here"`, `"cloud"`, `"machine"`, or `null`)
- `outsideDiffPaths` — present when `diff` items reported absolute paths outside `--cd`
- `autonomy` — plain-English summary of the launch posture (`--device here --on-interaction deny`)
- `briefPath` / `eventsPath` / `finalPath` / `stderrPath` — exact brief sent, raw stdout byte for
  byte, final report file (`null` when empty), and raw stderr
- `tool`, `model`, `effort`, `session`, `resumed`, `lane`, `laneSource`, `startedAt`, `finishedAt`
- `stderrTail` — last ~20 stderr lines; present on non-completed runs, absent on `completed`
- `error` — present on launch/preflight failures, timeouts, aborts, CLI errors, placement
  mismatches, or missing `turn.completed`

`status: "completed"` requires exit `0`, a parsed `turn.completed` event with `status: "completed"`,
no `error` event, and no placement mismatch (`session.started` device/folder disagreement, fresh
run without confirmed `"here"` + `working_directory`, or unverified resume with `diff` paths
outside `--cd`).

## Waiting for completion

The helper blocks until Perplexity finishes. Run it in the background if your shell tool has a short
command timeout, then read `result.json` once the process exits.

**Watch the exit code as well as `result.json`:** a pre-run usage error (bad flags, empty brief,
invalid `--cd`, unsafe `--out-dir`) exits `2` *before* writing any artifact. Once the brief and
arguments validate, every outcome (including `127` missing binary) writes `result.json` atomically.

## Exit codes and troubleshooting

| Exit | Meaning | Action |
| --- | --- | --- |
| `0` | Completed (`turnStatus: "completed"`) | Review `result.json`, `git diff`, and re-run gates |
| `2` | Usage / invalid arguments (no `result.json` if pre-run; `result.json` if from CLI, e.g. home dir or bad session) | Fix flags, `--cd`, or `--session` and re-dispatch |
| `3` / `4` | Sign-in required or rejected | Ask the user to run `perplexity login` |
| `5` | Session asked a question (`interaction_required`) | Open `sessionUrl`, inspect what it asked, follow up with `--session <id>` |
| `6` | Computer CLI access not enabled for this account/plan | Stop and inform the user |
| `7` | Temporarily unavailable or rate-limited (`auth_unavailable`, etc.) | Wait and retry once **only if `sessionId` is `null`** |
| `8` | Installed CLI is too old | Ask the user to run `perplexity update` |
| `9` | Credits or spending limit reached | Stop immediately and tell the user |
| `124` | Timed out (CLI `--timeout` or relay watchdog) | Open `sessionUrl` — the turn may still be running in Perplexity's cloud; inspect the tree before doing anything else |
| `127` | `perplexity` binary not found on PATH | Ask the user to install the official Perplexity CLI |

- **An `error` mentioning `version preflight` (`failed` or `timeout` at exit 124):** `perplexity
  --version` hung or exited non-zero, so Perplexity was never dispatched. Run `perplexity --version`
  directly.
- **`status: failed` with `without a turn.completed event`:** the CLI exited 0 without closing the
  turn (truncated stream or crash). Inspect `eventsPath`, `stderrTail`, and `git status`.
- **`status: aborted`:** the relay itself was killed and forwarded termination to `perplexity`. On
  native Windows a hard kill is uncatchable, so a vanished relay without `result.json` is an aborted
  run. Always check `sessionUrl` and `git status` before re-dispatching.
- **Once a `sessionId` exists, never re-send the same brief as a fresh session:** the prior run may
  still be executing in the cloud and applying local edits.

## Known limits

- No per-dispatch sandbox or read-only mode on `perplexity computer exec`.
- Approvals are declined (`--on-interaction deny`), so commands requiring approval can be skipped
  and must be run by the orchestrator during review.
- `--resume` cannot change model, effort, device, or folder; start a fresh session to change any of
  them. In current Perplexity CLI releases, `session.started` sets `target: null` and omits
  `working_directory` on `--resume`. The relay rejects any reported device/folder mismatch or
  out-of-tree `diff` path, and leaves `workdir` and `touchedFiles` `null` (`placementVerified: false`)
  whenever placement is omitted rather than claiming `--cd` is clean.
