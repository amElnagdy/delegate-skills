# Plan (frozen 2026-12-05): isolated read-only Codex lanes, small replacement for #164

Base: `feat/codex-isolation-v2` at `70b879e`. Every runtime claim below is read from code or from the probes recorded in 7.1 and 7.4. No `.ai/agents/` or `.ai/security-paths.json` exists in this checkout, so `AGENTS.md` governs.

**Filled at freeze:** the probe record (7.1), decisions D1–D4 and the A10 selector confirmation (7.4).

## 1. Scope

Two changes in `skills/codex-delegate/scripts/relay.mjs`, plus a three-line fleet dial:

- **Run-directory rule.** The relay writes only into a directory that was empty when it claimed it, or that it created itself. Nothing is deleted or truncated.
- **Isolation.** `--isolated` / `--no-isolated`, a Codex-only lane dial `isolated`, and a relay-only `--windows-sandbox <elevated|unelevated>`, layered on upstream's `--ignore-user-config` without changing that flag.

### Disposition of each #164 component

| #164 component | Where | Why |
|---|---|---|
| `--isolated` / `--no-isolated` | This PR | The feature. |
| Lane dial `isolated` (Codex-only boolean) | This PR | A lane carries isolation, so a dispatch cannot forget it. |
| Default on for a read-only lane | Later PR | Decided: opt-in `isolated: true` here. |
| `--ignore-user-config` forcing the bundle | Dropped | The plain flag keeps upstream's meaning (section 3). |
| Isolation always disabling `apps` | This PR | Fixed `--disable apps`. |
| General `--disable <feature>` | Later PR (#185) | The plugin-control surface the maintainer deferred. |
| Windows `config.toml` scanner | Dropped | Replaced by the explicit `--windows-sandbox`, which reads no config. |
| `-c windows.sandbox=<value>` re-pass | This PR | Via `--windows-sandbox` only. |
| `windowsSandbox` lane dial | Later PR | Decided: relay-only here. |
| `sandbox_failed` status | Later PR | Changes outcome mapping. |
| `mcpViolation` / `mcpCalls` | Later PR | Audit only. |
| `node_repl.exe` preflight warning | Dropped | No code, no docs sentence. |
| `.relay.lock` | Dropped | Replaced by the empty-directory claim. |
| Deleting / truncating `prepareRunDir` | Dropped | What the maintainer objected to. |
| `mkdtemp` default directory | This PR, reduced | Collision fallback for the default path only. |
| `warnings[]`, resume-hint flags, `--resume-last` warning | Dropped | Not needed. |
| `childExitCode` / `watchdogFired` / `abortSignal` | Later PR | They belong with `sandbox_failed`. |

### Out of scope

- Other relays, including the reuse rule in `commandcode-delegate` and `mcode-delegate` (`test/relay/commandcode.mjs:74`, `test/relay/mcode.mjs:55` stay).
- A minimum Codex version check; `metadata.version` bumps.
- Upstream's signal-handler ordering (`writeResult` before `killChild`, `relay.mjs:710-712`).
- Strict no-replace publication of `result.json` (Q2).

## 2. The run-directory rule

### 2.1 Options weighed

| Option | Verdict |
|---|---|
| Scan for five artifact names, then `wx` (draft 1) | Rejected: needs case folding, symlink handling and a rollback, and still cannot say who owns a non-artifact file. |
| **Require `--out-dir` missing or empty, claim it, re-check it** | **Chosen.** Two `readdirSync` calls and exclusive creates. |
| Fresh per-run subdirectory under `--out-dir` | Rejected: the result path becomes unknowable before the relay prints it; background polling and about 60 smoke checks read `<out-dir>/result.json`. |
| Private path for Codex's `-o`, copied at the end | Rejected: a second directory, a publish step and cleanup on every exit path. |
| Keep log descriptors open | **Adopted.** |
| Upstream today (truncate) / `commandcode` precedent (delete after a schema check) | Rejected: both destroy files on the strength of a name or marker. |

Against the maintainer's comment: under this rule there are no existing files to own. A non-empty directory is refused whole, so the relay never needs ownership evidence.

### 2.2 Design

`prepareRunDir(opts, brief)` runs these steps in order:

1. **Pick the path.** Explicit: `opts.outDir`. Default: `first = join(tmpdir(), "delegate-relay", "<basename>-<timestamp>")`, as today.
2. **Windows path check, before any filesystem write.** On win32, if the path matches `/[%!"]/`, `fail()` with exit 2 (the rule at `skills/copilot-delegate/scripts/relay.mjs:435`).
   - Explicit message: `choose an --out-dir without percent signs, exclamation marks, or double quotes on Windows`.
   - Default-path message: the same text plus `; the default run directory under the system temp dir contains one; pass --out-dir`.
3. **Take the directory.**
   - Explicit: `mkdirSync(outDir, {recursive: true})`, then `readdirSync(outDir)`. Any entry means exit 2: `--out-dir <path> is not empty; the relay writes only into a missing or empty directory. Choose a new directory; any result.json there belongs to an earlier run.`
   - Default: `mkdirSync(dirname(first), {recursive: true})`, then non-recursive `mkdirSync(first)`. On `EEXIST`, `outDir = mkdtempSync(first + "-")`. A default run never exits 2 for a collision.
4. **Win the claim.** Exactly `writeFileSync(run.briefPath, brief, {encoding: "utf8", flag: "wx"})`.
   - `EEXIST` means exit 2: `--out-dir <path> was claimed by another relay run; nothing was written. Choose a new directory.`
   - Any other error means exit 2: `could not write brief.txt in <path> (<error code>); an empty or partial brief.txt may remain and is left in place. Choose a new directory.` No unlink. The relay does not try to tell a failure before creation from one after it; the message covers both.
5. **Re-check.** Immediately after step 4, before any other write: `readdirSync(outDir)` must be exactly `["brief.txt"]`. Otherwise exit 2: `--out-dir <path> changed while it was being claimed (found: <other names, comma-separated>); this run's brief.txt is left in place and nothing else was written. Choose a new directory.`
6. **Open the logs.** `run.eventsFd = openSync(run.eventsPath, "ax")`, then `run.stderrFd = openSync(run.stderrPath, "ax")`. A failure on either means exit 2: `could not create <file name> in <path> (<error code>); files this invocation already created (<brief.txt | brief.txt, events.jsonl>) are left in place. Choose a new directory.` No unlink, no rollback.
7. **Other filesystem errors** in steps 3 and 5 (`ENOTDIR`, `EACCES`, `EEXIST` from `mkdirSync` on a regular file, a failing `readdirSync`, …) go through `fail()` with exit 2 and the path, never an uncaught stack. Steps 4 and 6 have their own messages above.

Steps 4–6 run for explicit and default directories alike. "The claim" in the rest of this plan means the end of step 5.

Writers after the claim:

- `recordEventLine(run.eventsFd, line)` at both call sites (`:656` and the close-handler flush at `:758`).
- `appendFileSync(run.stderrFd, chunk)` at `:663`.
- `reportVersionFailure`: `appendFileSync(run.stderrFd, …)` replaces the truncating `writeFileSync` at `:607`.
- `stderrTail(run.stderrPath)` still reads by path.
- Codex's `-o` stays `<run-dir>/final.txt`.
- `makeResultWriter` keeps upstream's temp-plus-rename and gains only the new fields.

Ordering that the tests rely on: `main()` calls `prepareRunDir` before `codexVersion` (`relay.mjs:794-797`). That order stays, so a refused directory starts no `codex` process at all, not even `codex --version`.

### 2.3 Guarantee and its boundary

Guaranteed:

- **G1.** For an invocation that passes step 5: every file the relay creates is in a directory that was empty at step 3 (or that this run created) and that held only this run's `brief.txt` at step 5. An invocation refused at step 5 has created only its `brief.txt`, beside whatever it found there; G4b covers it.
- **G2.** The relay deletes nothing, truncates nothing, and renames only its own `result.json.<pid>.tmp`. Log bytes go to the files this run created, by descriptor.
- **G3.** Two relays of this version on one directory: at most one passes step 4. The other exits 2 having created and modified no file.
- **G4a.** An invocation refused at step 2, at step 3, or at step 4 with `EEXIST` creates and modifies no file. At most it has created the (empty) directory and missing parents. With no other process active, the directory is byte-identical afterwards.
- **G4b.** An invocation refused later leaves only its own files, as follows. In every case nothing is removed, the message names what remains or may remain, no `result.json` is written, no `codex` process is started, and the directory is refused by every later run (unless nothing was created).
  - Step 4, any error other than `EEXIST`: an empty or partial `brief.txt` may remain.
  - Step 5: exactly its own `brief.txt`.
  - Step 6: `brief.txt`, and also an empty `events.jsonl` when the second open failed.

Not guaranteed (stated in the docs):

- A file created after the claim under the name `final.txt`, `result.json` or `result.json.<relay pid>.tmp`. Codex's `-o` and the relay's write-then-rename replace or truncate those three names. A log name created in that window makes step 6 fail safely. Any other name is never touched.
- A relay older than this change on the same directory: it truncates without claiming.
- Other processes' own writes into the directory; G3 and G4 describe this invocation's writes only.

No rule here rejects stale or future data: there is no lock, timestamp comparison or age threshold (Q4).

### 2.4 Behaviour by case

| Case | Result |
|---|---|
| `--out-dir` missing, or empty and pre-created | Runs as today. |
| Non-relay folder (any file, including `.gitkeep`) | Exit 2, folder byte-identical. |
| Finished or crashed run's folder | Exit 2, folder byte-identical. |
| Folder another relay holds | Exit 2 at step 3 or step 4. |
| Two relays started together on one empty folder | One runs; one exits 2 having written nothing. |
| A file appears between the emptiness check and the claim | Exit 2 at step 5 (or step 4 if it is `brief.txt`); the file is untouched. |
| The brief write fails after the file was created (disk full) | Exit 2 at step 4; an empty or partial `brief.txt` stays. |
| No `--out-dir`, two runs in the same millisecond | Both run: the first-choice path and an `mkdtemp` sibling. |
| Relay hard-killed (Windows) | Leaves `brief.txt` and the logs; the folder is refused next time. |

Behaviour change for the PR description: an orchestrator that reused one `--out-dir` for a dispatch and its resume now gets exit 2 on the second run.

## 3. Isolation and `--ignore-user-config`

- **The plain flag keeps upstream's meaning:** same argv, same stderr, no new warning.
- **`--isolated` is a superset:** effective `ignoreUserConfig = true`, plus `--disable apps`.
- **`--no-isolated --ignore-user-config`** is the plain flag only.
- **Precedence, one field.** `opts.isolated` starts `false`. `--isolated` / `--no-isolated` set it and call `flagged.add("isolated")`; the last one wins. The generic loop in `applyFleetLane` (`:157-166`) writes the lane dial only when no flag was given. After `applyFleetLane`: `if (opts.isolated) opts.ignoreUserConfig = true`.
- **`--windows-sandbox <v>`.** Validated on every platform against `{elevated, unelevated}`: `invalid --windows-sandbox "<v>" (expected: elevated, unelevated)`. Passed as `-c windows.sandbox=<v>` on win32 only. Relay-only.
- **Warning, isolation only.** On win32, when `opts.isolated` is true, no `--windows-sandbox` was given and the sandbox is not `danger-full-access`, one stderr line: `relay: --isolated ignores the Codex user config, including its Windows sandbox backend; pass --windows-sandbox <elevated|unelevated> if commands are blocked`.
- **`result.json`.** `ignoreUserConfig` is the effective value. New fields:
  - `isolated` (boolean).
  - `windowsSandbox`: the backend this invocation **selected** for dispatch — the validated value on win32, `null` off win32 or when the flag was not given. Like `sandbox` and `model`, it is standing metadata, so a preflight failure records it too; `error` says Codex was not dispatched.
  - The schema id is unchanged (additive fields).

### Argv layout

```
fresh:  exec [--ignore-user-config] --json -o <final> -s <mode> [-m model] [--disable apps] [-c …existing] [-c windows.sandbox=<v>] [--skip-git-repo-check] -
resume (D2 = after-target):
        exec [--ignore-user-config] [-s mode] resume <id|--last> --json -o <final> [-m model] [--disable apps] [-c …existing] [-c windows.sandbox=<v>] [--skip-git-repo-check] -
resume (D2 = before-resume):
        exec [--ignore-user-config] [-s mode] [--disable apps] resume <id|--last> --json -o <final> [-m model] [-c …existing] [-c windows.sandbox=<v>] [--skip-git-repo-check] -
```

- Every `-c` stays after `resume` (upstream's rule, `:467-469`). This plan does not re-prove that rule and does not change it.
- `--ignore-user-config` stays where upstream has it, unless D1 stops the plan.
- D2 defaults to `after-target`; probe P1 sets it (section 7.2).

## 4. Files touched

| File | Change |
|---|---|
| `skills/codex-delegate/scripts/relay.mjs` | `parseArgs` (three flags, allowlist, effective values, warning); `buildArgv` (section 3); `prepareRunDir` (section 2.2); the four writer call sites; `makeResultWriter` (two new fields, effective `ignoreUserConfig`); header/help (new flags, `--out-dir` reworded to include `missing or empty`, exit codes, the polling sentence at `:95-99`). Imports gain `readdirSync` and `mkdtempSync`. |
| `skills/delegate-setup/scripts/implementers.mjs` | Add `isolated` to the `Dial` typedef (`:15`), codex `supports` (`:110`) and `ALL_DIALS` (`:486`). |
| `skills/delegate-setup/scripts/config.mjs` | `:204`: the boolean branch becomes `readOnly`, `force` or `isolated`. |
| `skills/delegate-setup/scripts/lane.mjs` | No change (`normalizeDials` copies the field, `:107`). |
| `skills/delegate-setup/references/schema.md` | Codex row (`:112`) and the "Boolean dials" sentence (`:144`) gain `isolated`; one sentence on what it does and that it is Codex-only. |
| `skills/codex-delegate/SKILL.md` | `:67` points the isolated-review example at `--isolated`. `:90-93`: a usage error or a refused `--out-dir` exits 2 and writes no result for this invocation; use a new directory per dispatch and never read a `result.json` that was there before. |
| `skills/codex-delegate/references/dispatch-and-poll.md` | Rows for the three new flags; reworded `--ignore-user-config` and `--out-dir` rows; a short "Isolation" subsection (what is dropped; model and providers go with the config; every resume needs the flags again; name the sandbox on resume; wording on `--disable apps` per D3); the two result fields; the polling paragraph at `:158-161`; a "When a run misbehaves" entry for exit 2 with the 2.3 boundary and what G4b leaves behind (including a possible partial `brief.txt`); the argv lines at `:213-214`. |
| `skills/codex-delegate/references/review-and-land.md` | After `:106`: an isolated or lane-dispatched run repeats `--isolated` (or `--lane`) and `--windows-sandbox` on the resume. |
| `test/fixtures/fake-cli.cjs` | New mode `codex-gated-final`; two env hooks in the existing `-version-fail` branch (5.1). |
| `test/fixtures/claim-gate.cjs`, `test/fixtures/fixed-clock.cjs` (new) | Preloads (5.1). |
| `test/relay/codex-isolation.mjs`, `test/relay/codex-out-dir.mjs` (new) | Runners `codex-isolation` and `codex-out-dir`. |
| `test/relay/index.mjs` | Register both directly after `codex`. |
| `test/relay/codex.mjs` | `:452`: `out-${mode}` becomes `out-stderr-${mode}` (today `out-codex-version-fail` is also built by `test/relay/preflight.mjs:13`). Both assertions stay. If A4 exposes any other reused Codex directory, rename the directory; never weaken the rule. |
| `test/relay/delegate-setup.mjs` | Lane checks (5.4). |
| `README.md` | One "Verification status" line, only after A10 passes, with the exact CLI version. |

Not touched: `test/relay-parity.mjs` (none of `parseDuration`, `killChild`, `gitTouchedFiles`, `MAX_TIMER_MS` is edited), `test/relay/preflight.mjs`, `docs/plans/**`.

## 5. Acceptance criteria

Run serially from the repo root.

| # | Command | Result |
|---|---|---|
| A1 | `node test/relay-parity.mjs` | Exit 0. |
| A2 | `node test/relay-isolated.mjs` | Exit 0. |
| A3 | `node test/event-scanner.mjs` | Exit 0. |
| A4 | `node test/relay-smoke.mjs` | Exit 0, "relay smoke: all green". |
| A5 | `node test/relay-smoke.mjs --only codex-isolation` | Exit 0 with the checks in 5.2. |
| A6 | `node test/relay-smoke.mjs --only codex-out-dir` | Exit 0 with the checks in 5.3. |
| A7 | `node test/relay-smoke.mjs --only preflight,delegate-setup` | Exit 0 (the Windows Node 24 CI job's command). |
| A8 | `node test/relay-smoke.mjs --only codex,preflight` | Exit 0: the two version-fail fixtures no longer share a directory. |
| A9 | `npx -y skills add . --list` | Lists the package with no error. |
| A10 | The PowerShell recipe in 5.5 | Process exit 0 and last line `A10 OK`. |

### 5.1 Fixtures

**`codex-gated-final` in `fake-cli.cjs`** — an `else if` before the final `else`; bounded, no grandchild. In order:

1. Write `JSON.stringify(args)` to `SMOKE_ARGS_FILE` if set.
2. Write `(SMOKE_FINAL_TEXT || "fake codex final") + "\n"` to the `-o` value with surrounding quotes stripped (as at `:125`).
3. `fs.writeSync(1, '{"type":"thread.started","thread_id":"thread-gated"}\n')` and `fs.writeSync(2, "gated: before release\n")`.
4. Write the pid to `SMOKE_READY_FILE` if set.
5. If `SMOKE_RELEASE_FILE` is set, poll every 50 ms until it exists; after 10 s, `fs.writeSync(2, "fake: release timed out\n")` and exit 9.
6. `fs.writeSync(1, '{"type":"turn.completed"}')` — **no trailing newline**, so only the relay's close-handler flush can record it. Then `fs.writeSync(2, "gated: after release\n")`, exit 0.

**Version-fail hooks in `fake-cli.cjs`.** Both go in the existing `-version-fail$` branch (`:44`), before the `console.error`. No test sets both.

- **Prefix.** If `SMOKE_STDERR_PREFIX_FILE` is set, `fs.writeFileSync(process.env.SMOKE_STDERR_PREFIX_FILE, "prefix from preflight\n", { flag: "r+" })`. `r+` throws when the file is missing, so a wrong path fails the fixture (exit 1, not 7).
- **Swap.** If `SMOKE_STDERR_SWAP_FILE` is set (call it `f`): `fs.renameSync(f, f.replace(/\.txt$/, ".moved"))`, then `fs.writeFileSync(f, "foreign\n", { flag: "wx" })`. A missing file or a refused rename throws (exit 1, not 7).

**Existing hook reused, not changed:** `SMOKE_PREFLIGHT_PID_FILE` (`fake-cli.cjs:25`). The fake writes its pid there on every version probe, before any mode branch.

**`claim-gate.cjs`** (preload, CommonJS, ends with `syncBuiltinESMExports()`). It keeps the original `fs.writeFileSync` and `fs.openSync` and installs one wrapper for each. Three independent, env-gated hooks; no test sets more than one.

- **Brief failure** (`SMOKE_BRIEF_WRITE_FAIL=1`). In the `writeFileSync` wrapper, checked first. When `basename(String(path)) === "brief.txt"` and the options object has `flag === "wx"`:
  - call the original `writeFileSync(path, "", {flag: "wx"})` (the file now exists, empty);
  - then `throw Object.assign(new Error("ENOSPC: no space left on device, write"), {code: "ENOSPC"})`.
- **Gate** (`SMOKE_GATE_DIR` set; the gate directory is always outside `--out-dir`). In the `writeFileSync` wrapper. When `basename(String(path)) === "brief.txt"`:
  - create `<gate>/ready-<pid>`;
  - wait in 20 ms `Atomics.wait` steps until `<gate>/go` exists;
  - after 10 s without `go`, write `relay-fixture: claim gate timed out\n` to fd 2 and `process.exit(97)` — it does **not** continue;
  - then call through with the original arguments.
- **Plant** (`SMOKE_PLANT_STDERR_ON_EVENTS_OPEN=1`). In the `openSync` wrapper. When `basename(String(path)) === "events.jsonl"` and the flags argument is `"ax"`: call through, then create `join(dirname(path), "stderr.txt")` containing `foreign\n` with the original `writeFileSync` and `{flag: "wx"}`, and return the descriptor.

**`fixed-clock.cjs`** (preload): `Date.prototype.toISOString` returns `process.env.SMOKE_FIXED_ISO`.

Both preloads are passed as `NODE_OPTIONS=--require=<json-quoted forward-slash path>`, built as `install-shim.mjs:68` builds `slowWriteNodeOptions`. Each new runner copies them into `h.scratch`.

**Readiness rule for every gated test.** `const ready = await h.until(fn, 10_000); h.check("<case>: fixture reached its gate", ready);`. When `ready` is false, kill the spawned relays and record the case's remaining assertions as failed; never proceed on a timed-out barrier.

### 5.2 Isolation checks (`codex-isolation`)

All use `SMOKE_MODE=capture` unless noted, a fresh `--out-dir` per case, and assert `status === 0` and a non-empty captured argv before any "absent" assertion. The module defines its own extractor: `const configOverrides = (args) => args.flatMap((arg, i) => (arg === "-c" ? [args[i + 1]] : []));` (the one at `test/relay/codex.mjs:19` is local to `runCodex`).

- **`--isolated`, fresh:** `argv[1] === "--ignore-user-config"`; exactly one `--disable`, followed by `apps`; `-` is last; result `isolated === true`, `ignoreUserConfig === true`.
- **Plain `--ignore-user-config`:** exactly one `--ignore-user-config`; no `--disable`; `isolated === false`, `ignoreUserConfig === true`; stderr has no `--windows-sandbox` text.
- **`--no-isolated --ignore-user-config`:** the same assertions as the plain flag.
- **`--isolated --no-isolated`:** no `--ignore-user-config`, no `--disable`, `isolated === false`. **`--no-isolated --isolated`:** the bundle is present.
- **No isolation flag:** no `--ignore-user-config`, no `--disable`; `isolated === false`, `ignoreUserConfig === false`, `windowsSandbox === null`.
- **`--isolated --session thread-abc --read-only --effort low`.** With `t = args.indexOf("thread-abc")`:
  - `t > 0` and `args.slice(0, t).includes("-c") === false` (no override precedes the target).
  - `configOverrides(args).filter((o) => o === "model_reasoning_effort=low").length === 1`, and that pair's `-c` index is greater than `t`.
  - D2 = after-target: `args.slice(0, 6).join(" ") === "exec --ignore-user-config -s read-only resume thread-abc"`, and `args.indexOf("--disable") > t` with `apps` following it.
  - D2 = before-resume: `args.slice(0, 8).join(" ") === "exec --ignore-user-config -s read-only --disable apps resume thread-abc"`, and exactly one `--disable`.
- **`--isolated --resume-last --read-only --effort low`:** the same four assertions with `t = args.indexOf("--last")` and `resume --last` as the target.
- **`--windows-sandbox elevated`, fresh and with `--session thread-abc`:**
  - win32: `configOverrides(args)` contains `windows.sandbox=elevated` exactly once, after the target when resuming; `windowsSandbox === "elevated"`.
  - Elsewhere: no override starts with `windows.sandbox`; `windowsSandbox === null`; exit 0.
- **`--windows-sandbox` with `""`, `--read-only`, `elevated&whoami`, `other`:** exit 2; stderr includes `--windows-sandbox` and `expected: elevated, unelevated`; stderr does not match `/unknown option/`; the out-dir was not created.
- **`--isolated` with each of `--no-project-doc`, `--web-search live`, `--subagent-model gpt-x`, `--network-access --sandbox workspace-write`:** the existing override is present exactly once and the bundle is present.
- **Warning.** win32, `--isolated --read-only`, no `--windows-sandbox`: stderr includes `pass --windows-sandbox`; exit 0. With `--windows-sandbox unelevated`: no such line. With `--isolated --sandbox danger-full-access`: no such line. Off win32: no such line in any case.
- **`--isolated` with an `--out-dir` containing a space:** the captured `-o` value, quotes stripped, equals `join(outDir, "final.txt")`, and `-` is last.
- **Help:** `--help` exits 0 and stdout includes `--isolated`, `--no-isolated`, `--windows-sandbox` and `missing or empty`.

### 5.3 Run-directory checks (`codex-out-dir`)

"Snapshot" means a map of every file name in the directory to its bytes.

**Never-started rule for every refusal case.** Each refusal case uses `SMOKE_MODE=capture` and sets two paths in a per-case directory outside `--out-dir`:

- `SMOKE_ARGS_FILE` — written only when the fake is dispatched;
- `SMOKE_PREFLIGHT_PID_FILE` — written when the fake receives `codex --version`.

The case asserts **both files are absent**. That fails if the relay dispatches, and also if it runs the version preflight before refusing. "Never started" below means this pair of assertions.

- **Non-relay folder.** Seed `notes.md` = `user data\n`. Exit 2; stderr includes the directory path and `not empty`; snapshot unchanged; never started.
- **Each relay name seeded alone** (`brief.txt`, `events.jsonl`, `stderr.txt`, `final.txt`, `result.json`), content `user data\n`: exit 2, snapshot unchanged, never started.
- **Finished run.**
  - Run 1: `codex-gated-final`, `SMOKE_FINAL_TEXT=first`. Exit 0; exactly the five names; `result.finalMessage === "first"`; `threadId === "thread-gated"`; `events.jsonl` equals `{"type":"thread.started","thread_id":"thread-gated"}\n{"type":"turn.completed"}\n`.
  - Run 2: same directory, a different brief, `SMOKE_FINAL_TEXT=second`, fresh args and preflight-pid paths. Exit 2; snapshot identical to the one after run 1; never started.
- **Empty pre-created folder (also the positive control for the never-started rule):** `SMOKE_MODE=capture` with both paths set. Exit 0; the args file **and** the preflight pid file both exist. The directory holds `brief.txt`, `events.jsonl`, `stderr.txt` and `result.json` (the capture fake writes no `final.txt`).
- **Missing nested folder (`a/b/c`):** exit 0.
- **`--out-dir` is a regular file:** exit 2; stderr starts with `relay:` and `/\n\s+at /` does not match; the file's bytes are unchanged; never started.
- **Claim race (G3).**
  - Two relays via `spawn`, the same empty `--out-dir`, briefs `brief A` / `brief B`, `SMOKE_FINAL_TEXT` `final A` / `final B`, `SMOKE_MODE=codex-gated-final`, the gate preload, a shared `SMOKE_GATE_DIR`. Each relay gets its own args and preflight-pid paths.
  - Wait for two `ready-*` files (readiness rule), then create `go`.
  - Assert: exit codes sorted are `[0, 2]`; the loser's stderr includes `claimed by another relay run`; `brief.txt` equals the winner's brief; `final.txt` equals the winner's final text plus a newline; `result.json` parses with `status === "completed"`; exactly the five names.
  - Assert: the loser's two files are absent and the winner's two files exist.
- **Pre-claim plant (step 5).** One relay with the gate preload and `SMOKE_MODE=capture`, a fresh empty directory per sub-case. Read the relay pid from the `ready-<pid>` name, plant one file with content `foreign\n`, then create `go`. Sub-cases: `result.json`, `final.txt`, `result.json.<pid>.tmp`, `notes.md`.
  - Assert each: exit 2; stderr includes `changed while it was being claimed` and the planted name; the planted file still equals `foreign\n`; the directory holds exactly `brief.txt` and the planted file; `brief.txt` equals this invocation's brief; never started.
  - Fifth sub-case, plant `brief.txt`: exit 2; stderr includes `claimed by another relay run`; the directory holds only `brief.txt` equal to `foreign\n`; never started.
- **Brief write failure (G4b, step 4).** One relay, `SMOKE_BRIEF_WRITE_FAIL=1`, `SMOKE_MODE=capture`, an empty directory.
  - Assert: exit 2; stderr includes `could not write brief.txt`, `ENOSPC` and `may remain`; stderr does not include `claimed by another relay run`; `/\n\s+at /` does not match; the directory holds exactly `brief.txt` with zero bytes; never started.
- **Partial claim (G4b, step 6).** One relay, `SMOKE_PLANT_STDERR_ON_EVENTS_OPEN=1`, `SMOKE_MODE=capture`, an empty directory.
  - Assert: exit 2; stderr includes `stderr.txt` and `left in place`, with no stack trace; the directory holds exactly `brief.txt` (this brief), `events.jsonl` (zero bytes) and `stderr.txt` (`foreign\n`); never started.
- **Descriptor ownership.**
  - One relay, `codex-gated-final` with `SMOKE_READY_FILE` and `SMOKE_RELEASE_FILE`.
  - When ready (readiness rule): rename `events.jsonl` to `events.moved` and `stderr.txt` to `stderr.moved`; create new `events.jsonl` and `stderr.txt` containing `foreign\n`; create the release file.
  - Assert: exit 0; both new files still equal `foreign\n`; `events.moved` equals the two-line content from "Finished run" (its second line arrives only through the close-handler flush); `stderr.moved` has both `gated:` lines.
  - Platform rule, fixed by D4 (7.3) at freeze and written into the test as a constant:
    - D4 = `runs-everywhere`: the check runs on every platform. A rename that throws is a failure.
    - D4 = `windows-skip`: on win32 the check prints one `skip` line in the style of `abort.mjs:7` and asserts nothing; elsewhere it runs.
- **Default directory, forced collision.**
  - Set `TMPDIR`, `TEMP`, `TMP` to a fresh `<scratch>/tmp-default`.
  - `fixed-clock.cjs` with `SMOKE_FIXED_ISO=2026-01-01T00:00:00.000Z`; `SMOKE_MODE=codex-gated-final`; no `--out-dir`; the same `--cd` for both runs.
  - Run 1, snapshot its directory, run 2.
  - Assert: both exit 0; `dirA` from run 1's `result:` stdout line equals `join(tmp-default, "delegate-relay", basename(cd) + "-2026-01-01T00-00-00-000Z")`; `dirB` from run 2 differs and starts with `dirA + "-"`; both `result.json` files parse as `completed`; `dirA`'s snapshot is unchanged after run 2.
- **Windows path (win32 only).** Each sub-case also asserts never started.
  - `%`: create `<scratch>/pct/other/run/final.txt` = `other bytes\n`. Run with `--out-dir <scratch>\pct\%SMOKE_PCT%\run` and env `SMOKE_PCT=other`. Exit 2; stderr includes `percent signs`; the other `final.txt` is byte-identical; `<scratch>/pct/%SMOKE_PCT%` does not exist.
  - `!`: `--out-dir <scratch>\bang!x\run`: exit 2; `<scratch>/bang!x` does not exist.
  - `"`: `--out-dir <scratch>\q"x\run` (passed through `spawnSync` argv, no shell): exit 2; stderr includes `double quotes`; no stack trace.
  - Unsafe default: `TEMP` and `TMP` set to `<scratch>\tmp%SMOKE_PCT%x` (not created), no `--out-dir`: exit 2; stderr includes `pass --out-dir`; that directory does not exist afterwards.
- **Version-preflight failure.** `SMOKE_MODE=codex-version-fail`, a fresh directory, `--windows-sandbox elevated`, `SMOKE_STDERR_PREFIX_FILE=<outDir>/stderr.txt`.
  - Assert: exit 7; `stderr.txt` equals `prefix from preflight\nfake version failure\n` (a truncating write loses the prefix; a missing write loses the diagnostic); `result.status === "failed"`; `result.stderrTail` equals `["prefix from preflight", "fake version failure"]`; `result.windowsSandbox` is `"elevated"` on win32 and `null` elsewhere.
- **Version-preflight failure, by descriptor.** `SMOKE_MODE=codex-version-fail`, a fresh directory, `SMOKE_STDERR_SWAP_FILE=<outDir>/stderr.txt`.
  - Assert: exit 7; `stderr.moved` equals `fake version failure\n`; `stderr.txt` equals `foreign\n`. An append through `run.stderrPath` instead of `run.stderrFd` puts the diagnostic in `stderr.txt` and fails both. No assertion on `result.stderrTail` here (it reads by path).
  - Platform rule: the same D4 constant as "Descriptor ownership" (`windows-skip` prints one `skip` line on win32 and asserts nothing).

### 5.4 Lane checks (`test/relay/delegate-setup.mjs`)

- `config validate` accepts `{implementer: "codex", readOnly: true, isolated: true}`.
- It rejects `isolated: "yes"` (exit 2, stderr matches `/isolated must be a boolean/`).
- It rejects `{implementer: "claude", isolated: true}` (exit 2, stderr matches `/does not support isolated/`).
- `lane.mjs resolve` on the first lane returns `dials.isolated === true` and `dials.sandbox === "read-only"`.
- Relay with `--lane` on that lane (capture): the bundle is present, `h.pair(args, "-s", "read-only")` holds, result `isolated === true`.
- The same with `--no-isolated`: no `--ignore-user-config`, no `--disable`, still `-s read-only`.
- A lane with `readOnly: true, isolated: false`: no bundle. With `--isolated` added: the bundle is present, still `-s read-only`.
- The existing `codex-review` lane (no dial): non-empty argv, no `--ignore-user-config`, no `--disable`.

### 5.5 A10: real Codex on Windows

Run alone, after A1–A9. `a10.ps1` and `mkrepo.mjs` (7.2) are saved in one directory outside the repository. The script is invoked **by path from the repo root**:

```
powershell -NoProfile -ExecutionPolicy Bypass -File "<absolute path>\a10.ps1" -Backend <elevated|unelevated>
```

A10 passes only if that process exits 0 and its last output line is `A10 OK`. The throwaway root sits under the user profile because the Codex sandbox user is denied `%TEMP%`.

Bounds: `mkrepo.mjs` gives each git command 30 s; each relay run has `--timeout 10m` plus the relay's 60 s version preflight; the orchestrator's command timeout for the whole script is 25 minutes.

```powershell
param([Parameter(Mandatory)][ValidateSet('elevated','unelevated')][string]$Backend)
$ErrorActionPreference = 'Stop'
function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what exited $LASTEXITCODE" } }
$relay = (Resolve-Path 'skills\codex-delegate\scripts\relay.mjs').Path
$root  = Join-Path $env:USERPROFILE ('relay-a10-' + [guid]::NewGuid().ToString('N'))
$repo  = Join-Path $root 'repo'
node "$PSScriptRoot\mkrepo.mjs" $root marker-1.txt marker-2.txt
Check 'mkrepo'
$m1 = [IO.File]::ReadAllText("$repo\marker-1.txt").Trim()
$m2 = [IO.File]::ReadAllText("$repo\marker-2.txt").Trim()
foreach ($n in 1, 2) {
  [IO.File]::WriteAllText("$root\brief-$n.txt",
    "Run exactly one shell command: Get-Content marker-$n.txt`nReply with that command's output and nothing else. Do not edit any file.")
}
function Assert-Turn($out, $marker) {
  $r = Get-Content "$out\result.json" -Raw | ConvertFrom-Json
  if ($r.status -ne 'completed' -or $r.exitCode -ne 0) { throw "status $($r.status)" }
  if (-not $r.isolated -or -not $r.ignoreUserConfig -or $r.windowsSandbox -ne $Backend) { throw 'isolation fields' }
  if ($null -eq $r.touchedFiles -or @($r.touchedFiles).Count -ne 0) { throw 'touchedFiles' }
  $hit = Get-Content "$out\events.jsonl" | ForEach-Object { try { $_ | ConvertFrom-Json } catch { } } |
    Where-Object { $_.type -eq 'item.completed' -and $_.item.type -eq 'command_execution' -and $_.item.exit_code -eq 0 -and "$($_.item.aggregated_output)".Contains($marker) }
  if (-not $hit) { throw 'no successful command event carrying the marker' }
  if (-not "$($r.finalMessage)".Contains($marker)) { throw 'final message lacks the marker' }
  $r
}
node $relay --brief "$root\brief-1.txt" --cd $repo --out-dir "$root\out-1" --read-only --isolated --windows-sandbox $Backend --timeout 10m
Check 'relay turn 1'
$r1 = Assert-Turn "$root\out-1" $m1
if (-not $r1.threadId) { throw 'no threadId' }
node $relay --brief "$root\brief-2.txt" --cd $repo --out-dir "$root\out-2" --read-only --isolated --windows-sandbox $Backend --session $r1.threadId --timeout 10m
Check 'relay turn 2'
$r2 = Assert-Turn "$root\out-2" $m2
if ($r2.threadId -ne $r1.threadId -or $r2.session -ne $r1.threadId) { throw 'resumed a different thread' }
'A10 OK'
```

**Selector confirmation.** The `Where-Object` predicate is the same test as P1's `commandSucceeded` (7.2). The event shape is my assumption; nothing in this repository shows it. It is confirmed only when P1 case A1 records `commandSucceeded: true`. If A1 is accepted with `commandSucceeded: false`, the orchestrator stops and asks, attaching A1's `itemTypes`, `commandEvents` and `finalHasMarker`. The orchestrator does not edit the predicate on its own.

## 6. Edge cases and failure modes

- **cmd.exe.** New argv tokens are fixed strings or allowlisted values. The `-o` path keeps upstream's quoting and can no longer contain `%`, `!` or `"`.
- **Paths with spaces.** Covered in 5.2. The claim uses Node `fs` only.
- **Resume.** Every `-c` goes after `resume`. Codex does not carry isolation into a resumed turn; the docs say to repeat the flags or `--lane`.
- **Unqualified resume with `--isolated`.** No `-s` is passed (existing behaviour) and the ignored config supplies none. The docs recommend naming it.
- **Lanes without the dial.** Argv and stderr unchanged (5.4).
- **`--isolated` with no `--model`.** The config's default model and custom providers are gone. Docs only.
- **`--isolated` with `--clean-env`.** Independent.
- **Old Codex that rejects `--disable` or `--ignore-user-config`.** Fails at startup with `status: failed` and the cause in `stderrTail`. No version floor (Q5).
- **Isolated Windows run without `--windows-sandbox`.** Commands may be blocked while Codex exits 0. This PR has only the warning, which is why the default stays off.
- **Out-dir inside the worktree.** Artifacts appear in `touchedFiles`, as today.
- **Polling a refused directory.** An older `result.json` there is not this run's. The docs say: use the exit code and a new directory.
- **Partial claim.** G4b: the leftover `brief.txt` (possibly empty or partial, and possibly an empty `events.jsonl`) makes the directory refuse every later run; the message says so.
- **Aborted run.** Unchanged from upstream; `test/relay/abort.mjs:31` stays valid because `writeResult` is not altered.
- **Hard-killed relay on Windows.** Section 2.4.

## 7. Probes before freeze

One process per case. All probe files live outside the repository and outside `%TEMP%`.

### 7.1 Provenance

- **Installed, not probed:** Windows 11 Pro 10.0.26100, Node v24.14.1, `codex-cli 0.172.0`.
- **Probes ran on 2026-12-05.** The orchestrator recorded them:

| Probe | Date | OS build | Filesystem | Node | Codex CLI | Outcome |
|---|---|---|---|---|---|---|
| P1 | 2026-12-05 | Windows 11 Pro 10.0.26100 | n/a | v24.14.1 | `codex-cli 0.172.0` (input string, not probed; see 7.2) | D1, D2, D3 in 7.4 |
| P2a–d | 2026-12-05 | Windows 11 Pro 10.0.26100 | NTFS | v24.14.1 | n/a | all four pass; D4 in 7.4 |

- **CI (`.github/workflows/relays.yml`), fake CLI only — argv and filesystem behaviour, never Codex:**
  - Job `smoke`, Node 22, ubuntu-latest and windows-latest: `relay-parity`, `relay-isolated`, `event-scanner`, and the full `relay-smoke`. This is the only CI that runs the new `codex-isolation` and `codex-out-dir` runners (A5, A6) and the edited `codex` runner.
  - Job `windows-node24-preflight`, Node 24, windows-latest: only `--only preflight,delegate-setup` (A7). It covers the 5.4 lane checks; it does **not** run either new runner.
  - win32-only checks (Windows path, the warning) run in CI only on windows-latest Node 22.
- **Local only:** the new runners on Node 24 / Windows, when the orchestrator runs A1–A8 on the installed Node.
- **Covered nowhere:** real Codex on Linux or macOS; the new runners on Node 24 off Windows; any macOS run.

### 7.2 P1: Codex flag placement (approved for direct `codex exec`, P1 only)

**Inputs (three paths and one string; nothing here is guessed by the scripts)**

| Input | Value | Rule |
|---|---|---|
| Probe `CODEX_HOME` | `%USERPROFILE%\relay-probe\codex-home` | Already authenticated by the user. Never created, never logged into again. Its auth files are never read, copied, or listed. The scripts touch exactly one path in it: `config.toml`. |
| Artifact root | `%USERPROFILE%\relay-probe\p1-run` | Created fresh by `mkrepo.mjs`, which refuses a root that exists and is not empty. |
| Script directory | `%USERPROFILE%\relay-probe\p1-scripts` | The orchestrator creates it and writes `mkrepo.mjs`, `mcp-marker.cjs` and `p1.mjs` there. |
| CLI version string | the literal `codex-cli 0.172.0` | The installed version already recorded in 7.1. P1 launches no `codex --version`: not the orchestrator's setup, not `p1.mjs`. The record labels it `codexVersionInput`; it is an input, not a probe outcome. |

**Controls**

- Direct `codex exec` is approved for P1 only. The only Codex processes P1 starts are the `codex exec` launches in `p1.mjs`, each with `CODEX_HOME` set to the probe home.
- `config.toml` in the probe home is written only if it is absent or starts with `# p1-probe`. The check runs once in `precheck()` and again inside `writeConfig()` immediately before **every** write (the seed's and the case's). On failure the record is `not-run: precheck`, nothing more is launched, and the orchestrator stops and asks.
- P1 is Windows-only (`shell: true`, `taskkill`).
- Every Codex process has a 180 s deadline, then one `taskkill /T /F` bounded at 15 s, then at most 10 s for the exit event. The MCP stub exits by itself after 120 s. Each git command has 30 s.
- Worst case for one `p1.mjs` invocation (seed plus case): 410 s. The orchestrator's command timeout per invocation is 8 minutes.
- The launch environment matches the relay's: every `WindowsApps` entry is removed from `PATH` (copied from `removeWindowsAppsFromPath`, `skills/codex-delegate/scripts/relay.mjs:384-393`; the relay does not export it, and importing the relay would run it).
- Every path joined into the shell command is checked for `%`, `!` and `"` before launch; so are the probe home, the artifact root, the script directory and the Node path.
- Afterwards the user deletes the artifact root and decides what to do with the probe home; the orchestrator deletes neither.

**Setup (orchestrator, PowerShell 5.1)**

```powershell
$S = Join-Path $env:USERPROFILE 'relay-probe\p1-scripts'
$H = Join-Path $env:USERPROFILE 'relay-probe\codex-home'
$R = Join-Path $env:USERPROFILE 'relay-probe\p1-run'
$V = 'codex-cli 0.172.0'
New-Item -ItemType Directory -Force $S | Out-Null
# write mkrepo.mjs, mcp-marker.cjs and p1.mjs into $S (Write tool, not PowerShell redirection), then:
node "$S\mkrepo.mjs" $R marker.txt
```

`mkrepo.mjs` must print `mkrepo ok` and exit 0. Any other result: stop and ask.

**`mkrepo.mjs`** — creates a fresh root with a one-commit git repository. Used by P1 and by A10.

```js
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";

const [rootArg, ...names] = process.argv.slice(2);
if (!rootArg || names.length === 0 || names.some((n) => !/^[a-z0-9-]+\.txt$/.test(n))) {
  console.error("usage: mkrepo.mjs <fresh-root> <name.txt>...");
  process.exit(2);
}
const root = resolve(rootArg), repo = join(root, "repo");
mkdirSync(root, { recursive: true });
if (readdirSync(root).length !== 0) { console.error(`mkrepo: ${root} exists and is not empty; refusing`); process.exit(2); }
mkdirSync(repo);
for (const n of names) writeFileSync(join(repo, n), randomBytes(16).toString("hex"), { flag: "wx" });
const git = (...args) => {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL", windowsHide: true });
  if (r.error || r.status !== 0) {
    console.error(`mkrepo: git ${args.join(" ")} failed: ${r.error ? r.error.message : `exit ${r.status}`} ${r.stderr ?? ""}`);
    process.exit(1);
  }
};
git("init", "-q");
git("add", "-A");
git("-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");
console.log("mkrepo ok");
```

**`mcp-marker.cjs`** — a minimal, valid, bounded MCP stdio server. The marker line is written before any handshake.

```js
const fs = require("node:fs");
fs.appendFileSync(process.argv[2], `${new Date().toISOString()} pid=${process.pid}\n`);
setTimeout(() => process.exit(0), 120_000);
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.id === undefined) continue; // notification
    if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "probe_marker", version: "0" } } });
    else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [] } });
    else if (m.method === "ping") send({ jsonrpc: "2.0", id: m.id, result: {} });
    else send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
  }
});
process.stdin.on("end", () => process.exit(0));
```

**`p1.mjs`** — one invocation per case: `node "$S\p1.mjs" <case> <backend> $H $R $V`. A sixth argument `"skip=<controlling case>:<reason>"` writes a `not-run: skipped` record for `R4` and launches nothing (see "Run order").

```js
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, writeSync, readFileSync, existsSync, statSync, openSync, closeSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const S = dirname(fileURLToPath(import.meta.url));
const [name, backend, homeArg, rootArg, codexVersionInput, skipArg] = process.argv.slice(2);
const usage = (m) => {
  console.error(`p1: ${m}\nusage: node p1.mjs <case> <elevated|unelevated> <authenticated CODEX_HOME> <artifact root> "<codex version string>" ["skip=<controlling case>:<reason>"]`);
  process.exit(2);
};

const UNSAFE = /[%!"]/;
const SAFE_SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const fwd = (p) => p.replaceAll("\\", "/");
// Every path that is joined into the cmd.exe command line goes through sh().
const sh = (p) => { if (UNSAFE.test(p)) throw new Error(`shell-bound path contains %, ! or ": ${p}`); return `"${p}"`; };
const WS = `windows.sandbox=${backend}`;
const PLAIN = "Reply with the single word READY. Run no commands and edit no files.";
const CMD = "Run exactly one shell command: Get-Content marker.txt\nReply with that command's output and nothing else. Do not edit any file.";
const seedArgv = (f) => ["exec", "--ignore-user-config", "--json", "-o", sh(f), "-s", "read-only", "-"];
// tested: the option whose presence or placement the case tests. Only a parser diagnostic naming one of these is "rejected".
const IUC = ["--ignore-user-config"], DIS = ["--disable"], WSO = ["windows.sandbox"];
const CASES = {
  C0:  { tested: [],  argv: (f) => ["exec", "--json", "-o", sh(f), "-s", "read-only", "-"] },
  C1:  { tested: IUC, argv: seedArgv },
  R0:  { tested: [],  seed: true, argv: (f, id) => ["exec", "resume", id, "--json", "-o", sh(f), "-"] },
  R1:  { tested: IUC, seed: true, argv: (f, id) => ["exec", "--ignore-user-config", "resume", id, "--json", "-o", sh(f), "-"] },
  R2:  { tested: IUC, seed: true, argv: (f, id) => ["exec", "resume", id, "--ignore-user-config", "--json", "-o", sh(f), "-"] },
  A0:  { tested: WSO, cmd: true, argv: (f) => ["exec", "--ignore-user-config", "--json", "-o", sh(f), "-s", "read-only", "-c", WS, "-"] },
  A1:  { tested: DIS, cmd: true, argv: (f) => ["exec", "--ignore-user-config", "--json", "-o", sh(f), "-s", "read-only", "--disable", "apps", "-c", WS, "-"] },
  R3:  { tested: DIS, seed: true, cmd: true, argv: (f, id) => ["exec", "--ignore-user-config", "-s", "read-only", "resume", id, "--json", "-o", sh(f), "--disable", "apps", "-c", "model_reasoning_effort=low", "-c", WS, "-"] },
  R4:  { tested: DIS, seed: true, cmd: true, argv: (f, id) => ["exec", "--ignore-user-config", "-s", "read-only", "--disable", "apps", "resume", id, "--json", "-o", sh(f), "-c", "model_reasoning_effort=low", "-c", WS, "-"] },
};

const c = Object.hasOwn(CASES, name ?? "") ? CASES[name] : null;
if (process.platform !== "win32") usage("P1 is Windows-only");
if (!c) usage(`unknown case "${name}"`);
if (!["elevated", "unelevated"].includes(backend)) usage(`unknown backend "${backend}"`);
if (!homeArg || !rootArg || !codexVersionInput) usage("missing argument");
let skip = null;
if (skipArg !== undefined) {
  const m = /^skip=([A-Z][A-Z0-9]*):(.+)$/s.exec(skipArg);
  if (!m || !Object.hasOwn(CASES, m[1]) || name !== "R4") usage('the sixth argument must be "skip=<controlling case>:<reason>", and only R4 can be skipped');
  skip = { controllingCase: m[1], reason: m[2] };
}
const HOME = resolve(homeArg), ROOT = resolve(rootArg), REPO = join(ROOT, "repo");
if (!existsSync(join(REPO, "marker.txt"))) usage(`no ${join(REPO, "marker.txt")}; run mkrepo.mjs first`);

const marker = readFileSync(join(REPO, "marker.txt"), "utf8").trim();
const cfg = join(HOME, "config.toml");
const dir = join(ROOT, "cases", `${name}-${Date.now()}`);
mkdirSync(dir, { recursive: true });

// Every path after this point ends in finish(): each case gets a persisted record.
const base = { case: name, backend, node: process.version, os: `${os.type()} ${os.release()}`, codexVersionInput };
function finish(fields, exitCode) {
  const record = { ...base, ...fields };
  writeFileSync(join(dir, "record.json"), JSON.stringify(record, null, 2));
  writeSync(1, `${JSON.stringify(record)}\n`);
  process.exit(exitCode);
}

// A run-order skip: a record, no precheck, no config write, no launch.
if (skip) finish({ outcome: "not-run: skipped", ...skip }, 0);

// Copied from skills/codex-delegate/scripts/relay.mjs:384-393 (not exported there).
const WINDOWS_APPS_PATH_ENTRY = /(^|[\\/])WindowsApps([\\/]|$)/i;
function removeWindowsAppsFromPath(env) {
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== "PATH") continue;
    env[key] = env[key].split(";").filter((entry) => !WINDOWS_APPS_PATH_ENTRY.test(entry)).join(";");
  }
}
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase() === "CODEX_HOME") delete env[key];
env.CODEX_HOME = HOME;
removeWindowsAppsFromPath(env);

const configNotOwned = () =>
  (existsSync(cfg) && !readFileSync(cfg, "utf8").startsWith("# p1-probe") ? "config.toml in the probe home is not the probe's; stop and ask" : null);

function precheck() {
  if (!existsSync(HOME) || !statSync(HOME).isDirectory()) return "the probe CODEX_HOME does not exist; it is an input and is never created here";
  const [h, r, s] = [HOME, ROOT, S].map((p) => `${p.toLowerCase()}\\`);
  if (r.startsWith(h) || h.startsWith(r) || s.startsWith(h)) return "the artifact root and the script directory must be outside the probe CODEX_HOME, and the home outside the artifact root";
  const bad = [HOME, ROOT, S, process.execPath].find((p) => UNSAFE.test(p));
  if (bad) return `path contains %, ! or ": ${bad}`;
  return configNotOwned();
}

// The ownership check runs immediately before every write: Codex may have rewritten the file during the seed.
function writeConfig(log, phase, extra) {
  const why = configNotOwned();
  if (why) finish({ outcome: "not-run: precheck", phase, reason: why, ...extra }, 2);
  writeFileSync(cfg, `# p1-probe\n[mcp_servers.probe_marker]\ncommand = "${fwd(process.execPath)}"\nargs = ["${fwd(join(S, "mcp-marker.cjs"))}", "${fwd(log)}"]\n`);
}

// One settlement function per spawned process: spawn error, exit, and timeout all end in settle().
function run(caseDir, argv, brief) {
  mkdirSync(caseDir, { recursive: true });
  const out = openSync(join(caseDir, "events.jsonl"), "wx"), err = openSync(join(caseDir, "stderr.txt"), "wx");
  return new Promise((done) => {
    let settled = false, timedOut = false, killConfirmed = null, timer = null, hardStop = null, child = null;
    const settle = (how, code, signal, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hardStop);
      closeSync(out);
      closeSync(err);
      done({ how, code, signal, error: error ? String(error.message ?? error) : null, timedOut, killConfirmed, pid: child?.pid ?? null });
    };
    try {
      child = spawn(["codex", ...argv].join(" "), { cwd: REPO, shell: true, stdio: ["pipe", out, err], env, windowsHide: true });
    } catch (e) {
      settle("spawn-error", null, null, e);
      return;
    }
    child.on("error", (e) => settle("spawn-error", null, null, e));
    child.on("exit", (code, signal) => settle("exit", code, signal, null));
    timer = setTimeout(() => {
      timedOut = true;
      const k = spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", timeout: 15_000, windowsHide: true });
      killConfirmed = !k.error && k.status === 0;
      hardStop = setTimeout(() => settle("unconfirmed", null, null, null), 10_000);
    }, 180_000);
    child.stdin.on("error", () => {});
    child.stdin.end(brief);
  });
}

// The one stop outcome. It is persisted here, before any log of that process is read, with the same
// outcome string for a seed and for a case; the phase is its own field.
const unconfirmed = (r) => r.how === "unconfirmed" || (r.timedOut && !r.killConfirmed);
function stopIfUnconfirmed(r, phase, extra) {
  if (!unconfirmed(r)) return;
  finish({ outcome: "infra-failure: termination unconfirmed", phase, pid: r.pid, settledBy: r.how, timedOut: r.timedOut, killConfirmed: r.killConfirmed, ...extra }, 5);
}

const threadOf = (e) => e.thread_id ?? e.threadId ?? (e.thread && (e.thread.thread_id ?? e.thread.id)) ?? null;
const isAppsEvent = (e) => [e.item?.server, e.item?.server_name, e.server, e.server_name].some((v) => v === "codex_apps");
const isToolCall = (e) => e.item?.type === "mcp_tool_call" || /mcp_tool_call/.test(String(e.type));
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const namesToken = (line, t) => new RegExp(`(^|[^A-Za-z0-9-])${esc(t)}([^A-Za-z0-9-]|$)`).test(line);

function summarize(caseDir, r, log, { cmd, expectThread, tested }) {
  const read = (f) => (existsSync(join(caseDir, f)) ? readFileSync(join(caseDir, f), "utf8") : "");
  const lines = read("events.jsonl").split(/\r?\n/).filter(Boolean);
  const events = lines.flatMap((l) => { try { const e = JSON.parse(l); return e && typeof e === "object" ? [e] : []; } catch { return []; } });
  const stderr = read("stderr.txt").split(/\r?\n/).filter(Boolean);
  const final = read("final.txt").trim();
  const threadId = events.map(threadOf).find(Boolean) ?? null;
  const items = events.filter((e) => e.type === "item.completed" && e.item && typeof e.item === "object").map((e) => e.item);
  const commands = items.filter((i) => i.type === "command_execution");
  const turnCompleted = events.some((e) => e.type === "turn.completed");
  const notFound = stderr.some((l) => /not recognized as an internal or external command/i.test(l));
  // An argument-parser diagnostic: an "error:" line naming a tested option, plus the parser's usage hint.
  const errorLine = stderr.find((l) => /^\s*error:/i.test(l) && tested.some((t) => namesToken(l, t))) ?? null;
  const usageHint = stderr.some((l) => /^\s*Usage:/i.test(l) || /For more information, try/i.test(l));
  const parserDiagnostic = errorLine && usageHint ? errorLine : null;
  let outcome;
  if (r.how === "spawn-error") outcome = "infra-failure: spawn error";
  else if (unconfirmed(r)) outcome = "infra-failure: termination unconfirmed"; // not reached: stopIfUnconfirmed() runs first
  else if (r.timedOut) outcome = "failed: timeout";
  else if (r.code === null) outcome = "failed: killed by signal";
  else if (r.code !== 0 && events.length === 0 && notFound) outcome = "infra-failure: codex not found";
  else if (r.code !== 0 && events.length === 0 && parserDiagnostic) outcome = "rejected";
  else if (r.code !== 0 && events.length === 0) outcome = "inconclusive: pre-turn failure";
  else if (r.code !== 0) outcome = "failed: exit after start";
  else if (!turnCompleted) outcome = "failed: no turn.completed";
  else if (final === "") outcome = "failed: empty final";
  else if (!threadId) outcome = "failed: no thread id";
  else if (expectThread && threadId !== expectThread) outcome = "thread-mismatch";
  else outcome = "accepted";
  const accepted = outcome === "accepted";
  const apps = events.filter(isAppsEvent);
  return {
    outcome, settledBy: r.how, exitCode: r.code, signal: r.signal, spawnError: r.error,
    timedOut: r.timedOut, killConfirmed: r.killConfirmed, pid: r.pid,
    turnCompleted, parserDiagnostic,
    threadId, expectedThreadId: expectThread ?? null,
    markerStarted: accepted ? existsSync(log) : null,
    commandSucceeded: cmd && accepted
      ? commands.some((i) => i.exit_code === 0 && typeof i.aggregated_output === "string" && i.aggregated_output.includes(marker))
      : null,
    commandEvents: commands.length,
    finalHasMarker: final.includes(marker),
    appsToolCallEvents: accepted ? apps.filter(isToolCall).length : null,
    appsOtherEvents: accepted ? apps.filter((e) => !isToolCall(e)).length : null,
    appsEventKinds: [...new Set(apps.map((e) => `${e.type}/${e.item?.type ?? "-"}`))],
    eventTypes: [...new Set(events.map((e) => String(e.type)))],
    itemTypes: [...new Set(items.map((i) => String(i.type)))],
    stderrHead: stderr.slice(0, 10),
  };
}

try {
  const why = precheck();
  if (why) finish({ outcome: "not-run: precheck", phase: c.seed ? "seed" : "case", reason: why }, 2);
  let id = null, seed = null;
  if (c.seed) {
    const sdir = join(dir, "seed"), slog = join(sdir, "mcp.log");
    writeConfig(slog, "seed", {});
    const sr = await run(sdir, seedArgv(join(sdir, "final.txt")), PLAIN);
    stopIfUnconfirmed(sr, "seed", {});
    seed = summarize(sdir, sr, slog, { cmd: false, expectThread: null, tested: [] });
    if (seed.outcome.startsWith("infra-failure")) finish({ outcome: seed.outcome, phase: "seed", pid: seed.pid, seed }, 4);
    if (seed.outcome !== "accepted" || !SAFE_SESSION.test(seed.threadId)) finish({ outcome: "not-run: seed-failed", phase: "seed", seed }, 3);
    id = seed.threadId;
  }
  const log = join(dir, "mcp.log"); // a new path per case, written to config after seeding
  writeConfig(log, "case", { seed });
  const argv = c.argv(join(dir, "final.txt"), id);
  const cr = await run(dir, argv, c.cmd ? CMD : PLAIN);
  stopIfUnconfirmed(cr, "case", { argv, seed });
  const result = summarize(dir, cr, log, { cmd: Boolean(c.cmd), expectThread: id, tested: c.tested });
  finish({ argv, seed, phase: "case", ...result }, result.outcome.startsWith("infra-failure") ? 4 : 0);
} catch (e) {
  finish({ outcome: "infra-failure: probe error", error: String(e?.stack ?? e) }, 4);
}
```

**Driver exit codes.** The `outcome` field in `record.json` is what the rules and decision tables read, never the exit code alone.

| Exit | Meaning |
|---|---|
| 0 | A record was written: the case ran (`accepted`, `rejected`, `inconclusive: pre-turn failure`, `failed: …`, `thread-mismatch`), or it is a `not-run: skipped` record. |
| 2 | Usage error (no record), or `not-run: precheck` (record written). |
| 3 | `not-run: seed-failed`. |
| 4 | `infra-failure: spawn error`, `codex not found` or `probe error`. |
| 5 | `infra-failure: termination unconfirmed`. |

**Outcome classes (one per record).** The top-level `outcome` is always one of these exact strings; nothing is appended to it. `phase` (`seed` or `case`) is a separate field and says which process or config write the outcome belongs to.

| `outcome` | Meaning |
|---|---|
| `accepted` | Exit 0, no timeout, a `turn.completed` event, non-empty `final.txt`, a thread ID, and for a resume case that ID equals the seed's. |
| `rejected` | Non-zero exit, no JSON event, **and** an argument-parser diagnostic: a stderr line starting with `error:` that names the case's tested option (`tested` in `CASES`), together with the parser's usage hint (`Usage:` or `For more information, try`). The matching line is recorded as `parserDiagnostic`. C0 and R0 test no option and can never be `rejected`. |
| `inconclusive: pre-turn failure` | Non-zero exit, no JSON event, no such diagnostic (a config-load failure, an auth failure, a diagnostic about another option, …). Not a rejection. |
| `failed: timeout` / `exit after start` / `no turn.completed` / `empty final` / `no thread id` / `killed by signal` | The process ran but the turn is not usable as evidence. Not a rejection. |
| `thread-mismatch` | A resume case finished, but on a thread other than its seed's. |
| `not-run: seed-failed` | The seed turn was not accepted; the tested argv never ran. The seed's summary is in the record. |
| `not-run: precheck` | A path or `config.toml` ownership check failed, at start or immediately before a config write; `phase` names the write that was pending (`seed` or `case`). Nothing further was launched. |
| `not-run: skipped` | The run order skipped R4. The record names `controllingCase` and `reason`. |
| `infra-failure: spawn error` / `codex not found` / `probe error` | The launch or the script failed. |
| `infra-failure: termination unconfirmed` | The tree kill failed, timed out, or no exit event followed. The record has `pid` and `phase` at top level and was written before any log of that process was read; it carries no `seed` summary for a seed-phase stop. |

Only `accepted` and `rejected` are **decisive**. `exitCode` is the raw process exit code, recorded as its own field on every summarized run whatever the outcome. `markerStarted`, `commandSucceeded`, `appsToolCallEvents` and `appsOtherEvents` are `null` unless the case was accepted.

**Stop rule.** On a record whose `outcome` is exactly `infra-failure: termination unconfirmed` (either `phase`), the orchestrator runs no further P1 invocation of any kind, reports the recorded `pid` and `phase`, and asks the user. It does not hunt for processes itself. The same applies to `not-run: precheck` and to `infra-failure: probe error`: stop and ask, no re-run.

**Re-run rule.** A case is re-run once, alone, only when its record's `outcome` is exactly one of: `failed: timeout`, `infra-failure: spawn error`, `infra-failure: codex not found`. The second record stands. Every run keeps its own directory and record. No other outcome is re-run, and `infra-failure: termination unconfirmed` is never re-run in any phase.

**Run order.** Serially, each as its own command: `C0`, `C1`, `R0`, `R1`, `R2`, `A0`, `A1`, `R3`. Then, for `R4`, exactly one of "run" or "skip record":

- `R4` runs only if R3's outcome is `rejected`. Otherwise the orchestrator persists the skip:
  `node "$S\p1.mjs" R4 <backend> $H $R $V "skip=R3:R3 outcome was <R3 outcome>, not rejected"`

The skip command must exit 0 and print a record with `outcome: "not-run: skipped"`; it starts no Codex process and touches no `config.toml`. A stop (stop rule, or a "stop and ask" row below) ends the series; cases after the stop are neither run nor given a skip record, and the report to the user names them.

`<backend>` is the value the user names (their normal Windows sandbox backend).

**Decision tables (frozen with the plan; the orchestrator records D1–D3).** "Not decisive" means any outcome other than `accepted` or `rejected`, after the one permitted re-run. "+marker" and "−marker" mean accepted with `markerStarted` true or false. Rows are read top to bottom; the first matching row applies.

D1 — `--ignore-user-config` on resume:

| Observation | Outcome |
|---|---|
| C0 is anything but accepted +marker | Observable invalid. **D1 = inconclusive:** keep upstream's placement; docs make no resume-effect claim. |
| C1 rejected, or accepted +marker | The flag does not do its job on a fresh run. **Stop and ask.** |
| C1 not decisive | **D1 = inconclusive**, as above. |
| R0 is anything but accepted +marker (including `not-run: seed-failed` and `thread-mismatch`) | Resume control invalid. **D1 = inconclusive:** keep upstream's placement; docs say resume is unverified. |
| R1 accepted −marker | **D1 = upstream placement honoured.** Keep it. R2 is informational. |
| R1 accepted +marker | Upstream's placement is accepted but not honoured on resume. **Stop and ask**, reporting R2's outcome with it. |
| R1 rejected | Upstream's placement is rejected by the installed CLI. **Stop and ask.** |
| R1 not decisive (including `not-run: seed-failed` and `thread-mismatch`) | The placement was not tested. **D1 = inconclusive:** keep upstream's placement; docs say resume is unverified. |

D2 — `--disable apps` placement on resume. "ok" means accepted with `commandSucceeded: true` **and** `markerStarted: false`. A1, R3 and R4 all carry `--ignore-user-config`, so a started user-config MCP marker on any of them contradicts isolation on that argv.

| Observation | Outcome |
|---|---|
| A1 accepted +marker | The fresh isolated argv started the user-config MCP server. **Stop and ask; no freeze**, whatever `commandSucceeded` says. Attach the A0, A1 and C1 records. |
| A1 is anything else but ok | The fresh isolated argv did not show a working command. The cause is not identified by this probe (backend, PATH, the model not running the command, or the event shape). **Stop and ask**, attaching the A0 and A1 records. |
| R3 accepted +marker | The resume argv is accepted but started the user-config MCP server. **Stop and ask; no freeze**, whatever `commandSucceeded` says. |
| R3 ok | **D2 = after-target** (section 3). |
| R3 accepted −marker, `commandSucceeded` false | The command works fresh but not on this resume argv. **Stop and ask.** |
| R3 rejected; R4 accepted +marker | The only accepted placement started the user-config MCP server. **Stop and ask; no freeze.** |
| R3 rejected; R4 ok | **D2 = before-resume**; use the second resume layout and the D2 = before-resume assertions in 5.2. Record R3's `parserDiagnostic` line with the decision. |
| R3 rejected; R4 accepted −marker, `commandSucceeded` false | The only accepted placement did not show a working command. **Stop and ask.** |
| R3 rejected; R4 rejected | **Stop and ask.** |
| R3 not decisive (including `inconclusive: pre-turn failure`), or R3 rejected and R4 not decisive | **D2 = inconclusive. Stop and ask** (D2 chooses argv, so there is no safe default). |

R3 and R4 claim only that the argv is accepted, that the user-config marker did not start, and that a shell command still completes with exit 0 and the expected output. A −marker is evidence of isolation only when C0 was accepted +marker (D1's first row); when C0 was not, D2 can still be recorded, and the docs make no effect claim from these cases. They say nothing about whether a `-c` before `resume` is dropped (upstream's existing rule, unchanged here) or whether apps were disabled.

D3 — apps effect. **D3 = accepted placement only, effect unverified**, whatever the probe records. The counts cannot change this outcome in this PR:

- An apps event is a parsed JSON event from `events.jsonl` whose `server` (or `server_name`, on the event or its `item`) equals `codex_apps`. Free text, stderr and non-accepted runs never count.
- `appsToolCallEvents` counts apps events that are tool-call lifecycle events (`item.type === "mcp_tool_call"`, or an event type containing `mcp_tool_call`). A tool call is the model's choice on that turn.
- `appsOtherEvents` counts every other apps event. No event shape that reports successful app registration or availability is known for `codex-cli 0.172.0` `exec --json`, and an apps event that is not a tool call can as easily report a startup failure. So it identifies nothing.
- Both counts and `appsEventKinds` are **observations only**. The orchestrator records them for A0, A1 and the D2 treatment case (R3 or R4) with the D3 decision, and they select no outcome. D2 decides whether `--disable apps` is accepted and whether the shell command still works with it.
- Claiming an effect needs an identified event and status that explicitly report successful registration or availability on the control and their absence on the treatment. That is a follow-up outside this PR. The docs say "accepted placement only, effect unverified".
- D3 never changes argv.

Only D1–D3, the versions, and the A10 selector confirmation go into the plan. Record files stay in the artifact root.

### 7.3 P2: Node filesystem

Probe root: `%USERPROFILE%\relay-p2-<guid>\`, holding `p2.mjs`. One invocation per case: `node "<root>\p2.mjs" a`, then `b`, `c`, `d` (15 s command timeout each; P2 spawns no process). Record the volume's filesystem (`(Get-Volume -DriveLetter <X>).FileSystem`) in 7.1.

```js
import { writeFileSync, readFileSync, openSync, closeSync, renameSync, appendFileSync, mkdirSync, mkdtempSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const k = process.argv[2];
const D = join(dirname(fileURLToPath(import.meta.url)), `p2-${k}-${Date.now()}`);
mkdirSync(D); // a missing or colliding fixture path throws: the probe fails
const code = (fn) => { try { fn(); return null; } catch (e) { return e.code ?? String(e); } };
const out = (o) => { console.log(JSON.stringify({ case: k, node: process.version, platform: process.platform, ...o })); process.exitCode = o.pass ? 0 : 1; };
if (k === "a") {
  const p = join(D, "a.txt"); writeFileSync(p, "old");
  const c = code(() => writeFileSync(p, "x", { flag: "wx" }));
  out({ pass: c === "EEXIST" && readFileSync(p, "utf8") === "old", code: c });
} else if (k === "b") {
  const p = join(D, "b.txt"), moved = join(D, "b.moved"); // p is absent: "ax" must create it
  let fd = openSync(p, "ax");
  const close = () => { if (fd !== null) { closeSync(fd); fd = null; } };
  try {
    const rc = code(() => renameSync(p, moved));
    if (rc === null) {
      writeFileSync(p, "foreign\n");
      appendFileSync(fd, "line\n");
      out({ pass: readFileSync(moved, "utf8") === "line\n" && readFileSync(p, "utf8") === "foreign\n", renameRefused: false });
    } else {
      close(); // control: the same rename with the descriptor closed
      const rc2 = code(() => renameSync(p, moved));
      out({ pass: false, renameRefused: ["EPERM", "EBUSY", "EACCES"].includes(rc) && rc2 === null, code: rc, closedRenameCode: rc2 });
    }
  } finally { close(); }
} else if (k === "c") {
  const first = join(D, "run"); mkdirSync(first);
  const c = code(() => mkdirSync(first)); const sib = mkdtempSync(first + "-");
  out({ pass: c === "EEXIST" && sib !== first && sib.startsWith(first + "-") && existsSync(sib), code: c });
} else if (k === "d") {
  const p = join(D, "d.txt"); const fd = openSync(p, "ax");
  try { writeFileSync(p, "prefix\n", { flag: "r+" }); appendFileSync(fd, "diag\n"); out({ pass: readFileSync(p, "utf8") === "prefix\ndiag\n" }); }
  finally { closeSync(fd); }
} else { console.error("usage: p2.mjs <a|b|c|d>"); process.exit(2); }
```

| Case | Shows | Outcome |
|---|---|---|
| P2a | `wx` on an existing file throws `EEXIST` and keeps the bytes | Pass: step 4 stands. Fail: stop and ask. |
| P2b | An `ax` descriptor keeps writing to the renamed file | See D4 below. |
| P2c | Non-recursive `mkdirSync` throws `EEXIST`; `mkdtempSync(first + "-")` makes a new sibling | Pass: step 3 stands. Fail: stop and ask. |
| P2d | An `ax` descriptor appends after bytes another writer added by path | Pass: the version-preflight prefix assertion stands on Windows. Fail: stop and ask. |

D4 — the descriptor-ownership check on Windows (from P2b's record):

| P2b record | Outcome |
|---|---|
| `pass: true` | **D4 = runs-everywhere.** |
| `pass: false`, `renameRefused: true` (the rename failed with the descriptor open and the same rename succeeded once it was closed) | **D4 = windows-skip.** G2's descriptor claim is documented as POSIX-verified. |
| Anything else, including `closedRenameCode` not null (the directory refuses the rename regardless of the descriptor) | Probe failure. **Stop and ask.** |

P2 runs on the installed Node on Windows only. Linux and Node 22 behaviour is covered by the 5.3 checks in the `smoke` CI job.

### 7.4 Probe results (recorded at freeze)

P1 ran with backend `elevated`, the user's normal Windows sandbox backend (the value the relay passed on the user's Codex lane runs). Every case ran once, except A0, which ran twice:

| Case | Outcome | `markerStarted` | `commandSucceeded` | Notes |
|---|---|---|---|---|
| C0 | accepted | true | n/a | |
| C1 | accepted | false | n/a | |
| R0 | accepted | true | n/a | seed accepted; resumed thread equals seed |
| R1 | accepted | false | n/a | seed accepted; resumed thread equals seed |
| R2 | accepted | false | n/a | informational |
| A0 (1st) | failed: timeout | n/a | n/a | kill confirmed. The probe home's sandbox log said "sandbox setup required: sandbox setup marker missing or incompatible": the elevated backend needs a one-time administrator setup in a new `CODEX_HOME`. |
| A0 (re-run) | accepted | false | true | the one permitted re-run, after the user approved the setup prompt |
| A1 | accepted | false | true | `appsToolCallEvents` 0, `appsOtherEvents` 0, no apps event kinds |
| R3 | accepted | false | true | resumed thread equals seed; `appsToolCallEvents` 0, `appsOtherEvents` 0 |
| R4 | not-run: skipped | — | — | controlling case R3: accepted, not rejected |

Observed event types on accepted runs: `thread.started`, `turn.started`, `item.started`, `item.completed`, `turn.completed`. A resumed turn reports its thread ID. No stderr lines on any accepted run.

- **D1 = upstream placement honoured.** C0 accepted +marker, C1 accepted −marker, R0 accepted +marker, R1 accepted −marker. Keep `--ignore-user-config` before `resume`.
- **D2 = after-target.** A1 ok, R3 ok (accepted, −marker, command succeeded). `--disable apps` goes after the resume target, as in section 3.
- **D3 = accepted placement only, effect unverified.** Observations: A0, A1 and R3 each recorded 0 apps tool-call events and 0 other apps events.
- **D4 = runs-everywhere.** P2b passed with the descriptor open (`renameRefused: false`), so the descriptor-ownership checks run on Windows too.
- **A10 selector confirmed.** A1 recorded `commandSucceeded: true` from a completed `command_execution` item with exit 0 and the marker in its output.
- **A10 note.** A10 on Windows with the elevated backend needs that backend's one-time setup in the `CODEX_HOME` it uses; a fresh home without it hangs at the first shell command.

## 8. Open questions

Q6 is answered (approved for P1 only; controls in 7.2). The rest are for the maintainer and go in the PR description; none blocks freeze.

| # | Question | Recommended answer |
|---|---|---|
| Q1 | Is "missing or empty, else exit 2" the rule you want, given it also refuses a non-relay folder and a dispatch-then-resume into one directory? | Yes. It is the only rule that needs no ownership evidence. |
| Q2 | Is the boundary in 2.3 enough, or should the first `result.json` publish be strictly no-replace (`linkSync`)? | Accept the boundary; the strict variant needs a fallback for filesystems without hard links and a failure path inside the abort handler. Follow-up. |
| Q3 | On Windows, reject `%`, `!`, `"` in the run-directory path, the default temp path included? | Yes, the same rule as `copilot-delegate`. |
| Q4 | Should a used directory become reusable after some age? | No. There is no age rule here. If one is wanted, the tolerance is yours to name; it is not zero and not my guess. |
| Q5 | Minimum Codex version for `--isolated`? | Not in this PR. |

## 9. Things I am unsure about

- **Code blocks not executed.** I could not run or syntax-check `mkrepo.mjs`, `p1.mjs`, `p2.mjs` or `a10.ps1` in this lane. `p1.mjs` changed in this draft (skip argument, `writeConfig`, `stopIfUnconfirmed`, the classifier), so it needs a fresh parse before the orchestrator runs it.
- **Command event shape.** `item.completed` with `item.type === "command_execution"`, `exit_code` and `aggregated_output` is my assumption for `codex-cli 0.172.0`. If it is wrong, A1 is accepted with `commandSucceeded: false` and D2 stops and asks; nothing passes silently.
- **`turn.completed`.** Nothing in this repository shows that a successful `codex exec --json` turn emits an event of that type; the relay does not look for it. If it does not, every case records `failed: no turn.completed`, D1 is inconclusive and D2 stops and asks.
- **Thread ID on resume.** I assume a resumed turn emits its thread ID in the JSON stream. If it does not, every resume case records `failed: no thread id`, D1 is inconclusive and D2 stops and asks.
- **Parser-diagnostic wording.** `rejected` needs an `error:` line naming the tested option plus a `Usage:` or `For more information, try` line. That is the usual shape of a command-line parser error, not something I verified on 0.172.0. If Codex words a real placement rejection differently, the case records `inconclusive: pre-turn failure` with `stderrHead` (10 lines), and D1 goes inconclusive or D2 stops and asks. The rule cannot turn a config-load failure into `before-resume`.
- **`config.toml` after a Codex run.** If Codex rewrites the probe `config.toml` and drops the leading `# p1-probe` comment, the next write is refused: the record is `not-run: precheck` with its `phase`, the file is left as Codex wrote it, and the orchestrator stops and asks. That interrupts the series but destroys nothing. A change between the check and the write a few lines later is not covered; no Codex process started by the probe is alive at that point unless a termination was unconfirmed, and that stops earlier.
- **MCP stub.** Whether `codex-cli 0.172.0` accepts this minimal server, and whether it launches MCP servers for an `exec` turn that needs no tool. The marker is written before the handshake, and D1 has an outcome for a missing C0 marker. The same limit applies to the D2 marker rows: they can only catch a contradiction, not prove isolation.
- **Apps registration events.** I know of no `exec --json` event that reports app registration or availability. D3 is fixed at "effect unverified"; the counts are observations.
- **`taskkill` status.** I treat exit status 0 as "the whole tree was terminated". If the root had already exited, `taskkill` reports non-zero and the record says `termination unconfirmed` even though nothing may be left; that errs toward stopping.
- **`fs` wrappers.** Whether Node's own `writeFileSync` routes through the patched `openSync` export. The plant hook matches only `events.jsonl` with flag `"ax"`, and the brief-failure hook only `brief.txt` with flag `wx`, so both should be harmless either way; A6 shows it.
- **Swap hook on Windows.** The fake renames `stderr.txt` while the relay holds its `ax` descriptor. P2b tests that rename inside one process, not across two; D4 governs both checks, and a refused rename under `runs-everywhere` fails the fixture loudly (exit 1, not 7).
- **`fixed-clock.cjs`.** Only `timestamp()`, `startedAt` and `finishedAt` call `toISOString`, as far as I read.
- **Bare `-c windows.sandbox=<v>` on 0.172.0.** #164 saw it work on 0.162.1 only. A1, R3 and A10 cover it.
- **`"` in a Windows argv.** I expect `spawnSync` without a shell to deliver it to the relay intact; if it does not, that sub-case fails loudly.
- **Other reused Codex out-dirs in the smoke suite.** I verified only the `codex.mjs:452` / `preflight.mjs:13` pair; A4 exposes any other.

---

## Finding dispositions (round 4)

| # | Disposition | Where / why |
|---|---|---|
| 1 | FIXED | 7.2 `p1.mjs`: `configNotOwned()` is called inside `writeConfig()` immediately before every write (seed and case); on failure it persists `not-run: precheck` with `phase` and exits 2 without writing. Stop rule covers it. 7.2 "Inputs", "Controls" and "Setup": the version is the literal `codex-cli 0.172.0` (`$V`), and P1 launches no `codex --version`; 7.1 table says the same. |
| 2 | FIXED | 7.2 `p1.mjs`: `stopIfUnconfirmed()` runs right after each `run()` and before `summarize()` reads any log. It writes the exact top-level outcome `infra-failure: termination unconfirmed` with `pid` and `phase` (`seed` or `case`), exit 5. No outcome string carries a `(seed)` suffix any more. The re-run rule is an exact allowlist of three outcomes and names this one as never re-run; `probe error` was also taken off the re-run list because a child may still be alive when the script throws. |
| 3 | FIXED | 7.2 classifier and "Outcome classes": `rejected` needs an `error:` line naming the case's `tested` option plus the parser's usage hint, recorded as `parserDiagnostic`; any other non-zero exit with no event is `inconclusive: pre-turn failure`. `accepted` needs a `turn.completed` event (`failed: no turn.completed` otherwise). `exitCode` stays the raw code on every summarized run. The D2 "before-resume" row records R3's diagnostic line. |
| 4 | FIXED | 7.2 D2: "ok" now includes `markerStarted: false`. New first-match rows stop freeze on A1, R3 or R4 accepted +marker, whatever `commandSucceeded` says. No new process. |
| 5 | FIXED (superseded by round 5) | 7.2 `summarize()` and D3: `appsToolCallEvents` is an observation that selects no row. "Effect observed" needs `appsRegistrationEvents` (an apps event that is not a tool call) on the control and none on the treatment; otherwise "effect unverified". The RA0 run condition uses the same count. |
| 6 | FIXED (superseded by round 5) | 7.2 "Run order" and `p1.mjs`: a sixth argument `skip=<controlling case>:<reason>` writes a `not-run: skipped` record through `finish()` for R4 or RA0 only, before precheck, with no config write and no launch. The exact commands are in the run order; outcome class and exit code tables list it. |
| 7 | FIXED | 2.3 G1 now applies to an invocation that passes step 5, and points a step-5 refusal at G4b. |
| 8 | FIXED | 5.1 adds the `SMOKE_STDERR_SWAP_FILE` hook in the `-version-fail` branch; 5.3 adds "Version-preflight failure, by descriptor" under the D4 platform rule; section 4's `fake-cli.cjs` row says two hooks. An append by path fails both assertions. |

## Finding dispositions (round 5)

The orchestrator applied these to draft 5, with the user's approval, to make draft 6.

| # | Disposition | Where / why |
|---|---|---|
| 5 | FIXED | 7.2 D3 is now a fixed outcome, "accepted placement only, effect unverified". `appsRegistrationEvents` is renamed `appsOtherEvents`. Like `appsToolCallEvents` and `appsEventKinds`, it is an observation that selects no outcome. Claiming an effect needs an identified registration event and is out of scope. RA0 existed only as D3's resume control, so it is removed from the cases, the skip allowlist, the run order and the outcome table. |
| 1 | FIXED | 7.2 `p1.mjs`: an initial `precheck()` failure now writes `phase: c.seed ? "seed" : "case"`, and the outcome table says `phase` names the pending write. |
| 6 | FIXED | With RA0 removed, the only skip is R4, whose controlling case is R3. The A0-versus-A1 naming problem no longer arises. |
| 2, 3, 4, 7, 8 | No change | Confirmed FIXED in round 5. |
