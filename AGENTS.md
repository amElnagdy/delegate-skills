# Working on delegate-skills

This repo is a [Skills CLI](https://github.com/vercel-labs/skills) package of **delegation skills** —
skills that let an orchestrating agent drive a separate CLI coding agent as an implementer, then review
and land the result. Twenty-three implementer skills ship today: `claude-delegate` (Claude Code),
`cline-delegate` (Cline CLI), `codex-delegate` (OpenAI Codex), `opencode-delegate` (OpenCode),
`agy-delegate` (Google Antigravity), `grok-delegate` (Grok Build), `kimi-delegate` (Kimi Code),
`muse-delegate` (Muse Code),
`qoder-delegate` (Qoder CLI), `vibe-delegate` (Mistral Vibe), `cursor-delegate` (Cursor Agent CLI),
`pi-delegate` (Pi CLI), `omp-delegate` (Oh My Pi), `aider-delegate` (Aider), `copilot-delegate` (GitHub Copilot CLI),
`warp-delegate` (Warp Agent CLI), `zcode-delegate` (Z.AI ZCode), `commandcode-delegate` (Command Code),
`mcode-delegate` (MiniMax Code), `devin-delegate` (Devin CLI), `trae-delegate` (TRAE CLI),
`codeneter-delegate` (CodeNeter), and `perplexity-delegate` (Perplexity CLI); siblings like
`gemini-delegate` can be added
later without renaming the repo. One **utility** skill
ships alongside them: `delegate-setup` (configure fleet lanes — setup only, never dispatches).

## Vocabulary

One controlled vocabulary keeps the docs from drifting and stops edits (human or AI) from coining new
jargon. Use these terms; don't invent synonyms.

| Use | For | Not |
| --- | --- | --- |
| **delegate** / **delegation** | the activity, and this skill family | "relay" (as the activity), "hand-off", "offload" |
| **orchestrator** | the driving agent (Claude Code, …) | "controller", "driver" |
| **implementer** | the separate agent (Claude, Cline, Codex, OpenCode, Antigravity, Grok, Kimi, Muse, Qoder, Vibe, Cursor, Pi, Oh My Pi, Aider, Copilot, Warp, ZCode, Command Code, MiniMax Code, Devin CLI, TRAE, CodeNeter, Perplexity) | "worker", "sub-agent", "executor" |
| **brief** | the self-contained task spec sent to the implementer | "task file", "the prompt", "the spec" |
| **gates** | the project's test/lint/build commands | "checks", "CI" |
| **dispatch** | sending the brief to the implementer | "fire off", "kick off" |
| **land** | commit the verified work yourself | — |
| **relay** / `relay.mjs` | the dispatch **script** only | never a *category* of skills |
| **lane** | a named fleet binding: implementer + optional dials (`model`, `effort` / `variant`, …) | "route", "profile" |
| **fleet** | the user's set of lanes (which CLI handles which kind of work) | — |
| **orchestrator identity** / agent selector (`--agent`, `DELEGATE_ORCHESTRATOR`) | names which orchestrator seat a global `agents` lane map belongs to; selects it at load/resolve, never guessed from the implementer key | implementer key |
| **setup skill** / `delegate-setup` | utility that discovers CLIs and writes the lane map after approval | a `*-delegate` skill |
| `exec`, `sandbox`, `resume`, `session`, `subagents` | Codex's own terms — use verbatim | don't paraphrase them; never use `subagents` as a generic synonym for implementer |
| `-p` / `--print`, `--yolo` (`--dangerously-skip-permissions`), `--permission-mode` (`standard`/`plan`/`auto-accept`), `--tools-all`, `--resume`, `--continue`, `--effort`, `--max-turns` | Command Code's own terms — use verbatim when discussing `cmd` | never say Command Code has a sandbox, or a write-capable mode between withheld-tools and `--yolo`: `--permission-mode auto-accept` and `--tools-all` do not enable edits headlessly. Never call the binary "the cmd shell" |
| `run`, `agent` (`build`/`plan`), `session` | OpenCode's own terms — use verbatim | "sandbox" (OpenCode has no sandbox enum; autonomy is the agent) |
| `exec`, `sandbox`, `--json`, `--prompt-file`, `--session-id`, `--disable-approval`, `--disable-write`, `--disable-shell`, `--trust-workspace`, `--user-input-auto-resolve`, `--reasoning-effort`, `--provider` (`echo`/`meta`) | Muse's own terms — use verbatim when discussing `muse` | never call `--yolo` the default or a permission mode; `muse resume` is TUI-only and is never invoked; `--provider` is relay-only, not a fleet dial |
| `project`, `conversation`, `model`, `permissions`, `sandbox`, `TUI`, `tasks`, `subagents` | Antigravity's own terms — use verbatim when discussing `agy` | don't use `subagents` as a generic synonym for implementer |
| `session`, `sandbox` (`workspace`/`read-only`/`off`), `permission-mode`, `effort`, `streaming-json` | Grok Build's own terms — use verbatim when discussing `grok` | don't paraphrase them |
| `session`, `--continue`, `model alias`, `auto permission mode`, `plan mode`, `--yolo` | Kimi Code's own terms — use verbatim when discussing `kimi` | don't paraphrase them |
| `session`, `--continue`, `--resume`, `plan mode`, `ask mode`, `--force`, `--sandbox` (`enabled`/`disabled`), `--trust`, `models` | Cursor Agent's own terms — use verbatim when discussing `cursor-agent` | don't paraphrase them |
| `session`, `--continue`, `--resume`, `permission mode` (`acceptEdits`/`plan`/`bypassPermissions`), `sandbox`, `subagents`, `agent teams`, `background sessions` | Claude Code's own terms — use verbatim when discussing Claude | never use `subagents` as a generic synonym for implementer |
| `session`, `--json`, `-v` (verbose), `--auto-approve`, `--cwd`, `--model`, `--provider`, `--id` (unsupported by the JSON relay), `--plan`, `--data-dir` / `CLINE_SANDBOX` (sandbox), `-t`/`--timeout` (CLI's own flag) | Cline's own terms — use verbatim when discussing `cline`. The relay's `--timeout` watchdog is a different flag with the same spelling | don't invent a Cline permission-mode enum |
| `session`, `-c`, `--resume`, `permission mode` (`default`/`accept_edits`/`auto`/`bypass_permissions`/`dont_ask`/`plan`), `print mode`, `stream-json`, `model`, `context window` | Qoder CLI's own terms — use verbatim when discussing Qoder | don't paraphrase them |
| `agent run`, `conversation` / `--conversation`, `run_id`, `run_url`, `--cwd`, `--output-format ndjson`, `--profile`, `--skill`, `--no-snapshot`, `run-cloud` | Warp Agent CLI's own terms — use verbatim when discussing `oz` | never call `oz` "the warp CLI" in a launch context — `warp` is the interactive TUI and cannot be relayed; don't invent a Warp sandbox or permission-mode enum (`oz agent run` has neither) |
| `--prompt`, `--output` (`streaming`/`json`/`text`), `--agent` (`ask`/`accept-edits`/`auto-approve`; `plan` before Vibe 3.0), `--max-turns`, `--max-price`, `--max-tokens`, `--trust`, `--resume`, `--continue`, `--enabled-tools`, `--disabled-tools` | Mistral Vibe's own terms — use verbatim when discussing `vibe` | don't invent a Vibe sandbox enum; `--trust` is not a permission mode; never pass `--agent plan` on Vibe 3.x |
| `session`, `--continue`, `--session`, `print mode`, `--mode json`, `tools`, `context files`, `project trust` | Pi's own terms — use verbatim when discussing `pi` | don't paraphrase them |
| `session`, `--continue`, `--resume` / `--session`, `--print`, `--mode json`, `omp models`, `--thinking`, `approvalMode` (`always-ask`/`write`/`yolo`), `--yolo` / `--auto-approve`, `--tools`, `--no-extensions` / `--no-skills` / `--no-rules`, `--max-time`, `--profile` | Oh My Pi's own terms — use verbatim when discussing `omp` | never call `omp` "pi" in a launch context — `pi` is a different CLI (`pi-delegate`); don't invent an omp sandbox enum; `--yolo` is `tools.approvalMode: yolo`, not a permission-mode enum |
| `--message-file`, `--yes-always`, `--suggest-shell-commands`, `--auto-commits`/`--dirty-commits`, `--dry-run`, `--edit-format`, `--architect`, `--file`/`--read`, `chat history` | Aider's own terms — use verbatim when discussing `aider` | Aider has no sandbox, no permission modes, and no session ids; don't imply any. `--file`/`--read` scope the chat context — never call them a boundary |
| `session`, `-p`/`--prompt`, `--output-format json` (JSONL), `tools`, `--allow-all-tools`, `mode plan`, `--resume`/`--continue`, `--model`, `--effort`, `copilot login` / env tokens, `sandbox` (experimental, MXC) | GitHub Copilot CLI's own terms — use verbatim when discussing `copilot` | don't paraphrase them |
| `exec`, `--input -`, `--output-format stream-json`, `--permission` (`smart`/`full`/`off`), `session` / `--session`, `--model` (`provider/model#variant`), `--effort`, `--append-system-prompt-file`, `exec.completed` | MiniMax Code's own terms — use verbatim when discussing `mcode` | never say `mcode exec` has a sandbox or a read-only/plan mode: the relay's `--read-only` is a prompt plus the tripwire, and `smart` already approves writes and deletes headlessly. `ask` is TUI/ACP-only |
| `--print` (`-p`), `--prompt-file`, `--export` (ATIF), `--permission-mode` (`normal`/`auto`/`accept-edits`/`smart`/`dangerous`/`yolo`/`bypass`), `--sandbox` (Research Preview), `--process-model` (`daemon`/`in-process`), `--respect-workspace-trust`, `--continue` (`-c`), `--resume` (`-r`), `session` / `session_id`, `permission mode`, `autonomous` | Devin CLI's own terms — use verbatim when discussing `devin` | don't call `--sandbox` a permission mode (it selects `autonomous`), and don't imply `normal` is a hard read-only guarantee — it is a tool boundary a config `allow` rule can pre-approve past, hence the tripwire |
| `run`, `--output-format stream-json`, `--auto`, `--mode` (`agent`/`plan`/`ask`), `--workspace`, `--resume <sessionId>`, `session`, `models`, `whoami`, `autoApprove`, `approvalPolicy` | CodeNeter's own terms — use verbatim when discussing `codeneter` | never say `codeneter run` has a sandbox or a read-only mode: edits run in every `--mode`, and `plan`/`ask` only guide the agent. Approvals off refuses commands and deletions; it is not read-only |
| `mode` (`build`/`edit`/`plan`/`yolo`), `session` (`sess_…`), `goal` (`--target`), `--attach`, `app-server`, `plugins`, `skills` | ZCode's own terms — use verbatim when discussing `zcode` | don't call `mode` a sandbox or a permission mode; never present `build`/`edit` as usable headlessly |
| `exec`, `--json`, `-o`/`--output-last-message`, `-C`/`--cd`, `-s`/`--sandbox` (`read-only`/`workspace-write`/`danger-full-access`), `--permission-mode` (`default`/`bypass_permissions`/`auto`), `--ephemeral`, `exec resume`, `login status` | TRAE CLI's own terms — use verbatim when discussing `traecli` (a fork of the OpenAI Codex CLI) | don't paraphrase them |
| `computer exec`, `--json`, `--on-interaction` (`fail`/`deny`), `--device`, `-C`/`--cwd`, `--no-project`, `--no-save-assets`, `--timeout`, `--resume`, `session`, `account status`, `computer status`, `computer models`, `Perplexity Computer` | Perplexity CLI's own terms — use verbatim when discussing `perplexity` | never say `computer exec` has a per-dispatch sandbox or read-only mode (device sandboxing is configured on the device connection / `config.toml`, default `off`); `pplx` is a different tool |

Banned on sight: coined umbrella terms in user-facing surfaces (README headings, `skills.sh.json`
titles); any reference to the author's local machine or config; model/version pins (`GPT-5.x` →
version-neutral) everywhere except the README's "Verification status" list, where the exact CLI
version a run was made against is what makes the claim checkable; and claims that can't be verified
("verified" without a run → hedge or cut). Every
CLI flag, field, and command in the docs must match the installed implementer CLI (`claude` /
`cline` / `codex` / `opencode` / `agy` / `grok` / `kimi` / `muse` / `qodercli` / `vibe` / `cursor-agent` / `pi` /
`aider` / `copilot` / `oz` / `omp` / `zcode` / `cmd` / `mcode` / `devin` / `traecli` /
`codeneter` / `perplexity`) and the skill's `relay.mjs`.

## Conventions

- **One skill per directory** under `skills/<name>/`, each with a `SKILL.md` plus optional
  `references/` and `scripts/`. Implementer skills are named `<cli>-delegate` (the verb is the repo;
  the target agent is the skill name), mirroring `guard-skills` → `clean-code-guard`.
- **Utility skills** (today: `delegate-setup`) are the exception to the implementer shape: they are
  not `<cli>-delegate`, they do not ship `scripts/relay.mjs` or the four brief/dispatch/review/queue
  references, and they never dispatch coding work. They still use Node built-ins only, no network of
  their own, no credentials, no telemetry. Document any new utility in `CONTRIBUTING.md` and register
  it in `skills.sh.json` and the smoke suite's utility carve-out.
- **`SKILL.md` frontmatter:** `name` (must equal the directory), `description`, and optionally
  `license`, `compatibility`, `metadata.version`, `allowed-tools`. The **`description` is the only
  triggering signal** — keep it to what the skill does and when to use it, phrased to trigger reliably.
  Provenance, status caveats, and how-it-works detail go in the body or here, never in the description.
  Keep `description` **under 1024 characters** — some orchestrators (e.g. ZCode) hard-cap it and reject
  the skill otherwise.
- **Package versioning:** release with an annotated git tag `vMAJOR.MINOR.PATCH` on `master`. Bump
  every skill's `metadata.version` to the same semver in that release (informational only — installers
  pin via `@v…`, not frontmatter). Wire/schema ids (`delegate-fleet.v1`, `delegate-relay.result.v1`)
  are separate; bump those only when the JSON contract breaks.
- **Progressive disclosure:** keep `SKILL.md` lean; push depth into `references/*.md` that load only
  when needed.
- **Executables:** keep them minimal and inspectable. Each `*-delegate` skill has one
  `scripts/relay.mjs`. Utility skills may ship other scripts (e.g. `discover.mjs`, `config.mjs`) under
  the same trust line: Node built-ins only, no dependencies, no network calls of their own, no
  credentials, no telemetry. The README's trust section must stay accurate.

## Before publishing a change

- Validate the package locally: `npx skills add . --list`.
- Smoke-test any changed script directly (e.g. `node skills/<skill>/scripts/relay.mjs --help`, and a
  no-write or read-only run against a throwaway repo) before relying on it.
- If you touch how a `relay.mjs` launches its implementer CLI, smoke-test on Windows too (native
  PowerShell/cmd, not just Git Bash/WSL): the `codex`, `opencode`, `grok`, `pi`, `cline`, `copilot`, `commandcode`, `mcode`, and `codeneter` launches
  need `shell:true` on win32 to resolve the `.cmd` shim. Cline streams its brief on stdin and uses the
  child process cwd; Command Code also streams its brief on stdin; `mcode` streams its brief on stdin
  (`--input -`), uses the child process cwd, and quotes its one path value (the read-only prompt file); `codeneter`
  streams its brief on stdin, uses the child process cwd, and quotes its one path value (`--workspace`). The other launches quote spaceable
  args, and all value flags are token-validated.
  The `claude` and `cursor-agent` launches serialize a pre-joined
  command string through the shell on win32 for the same shim reason; `agy`, `kimi`, `devin`,
  `perplexity`, current
  `qodercli`, `vibe`, `aider`, `oz`, and `omp` installs use native binaries (pip puts a real `aider.exe` in
  Scripts, so that launch needs no `shell:true`). `muse` is a bash launcher that execs a native
  binary (upstream's launcher is Darwin/Linux only) and is still registered in the Windows contract
  matrix as a compiled fake; never give `muse exec` a shell — the brief is `--prompt-file` and
  `--workspace` is an argv value. The `oz` launch must never gain a shell on any
  platform: `oz agent run` takes the brief as its `--prompt` argv value (its `-f/--file` config path
  does not satisfy the required prompt group), and a shell would reinterpret that text. `zcode` is resolved rather than assumed — `--zcode-path`/`ZCODE_CLI`, then PATH, then the
  desktop app's bundled `zcode.cjs` — so it takes `shell:true` only when it resolved to a
  `.cmd`/`.bat` shim, never for a `node <bundle>` launch. Each changed
  launch still needs its own Windows smoke before claiming support. Upstream Vibe works on Windows
  but officially supports and targets UNIX; this repository's native Windows Cline stdin launch and
  Vibe relay launch are unverified. Muse's upstream launcher is UNIX-only.
- Keep the README's "Verification status" honest — claim only what's been run.

## Local Claude Code config

Claude Code reads `CLAUDE.md`, not `AGENTS.md`. If you want this file active while working here in
Claude Code, symlink it (it's gitignored): `ln -s AGENTS.md CLAUDE.md` (macOS/Linux, or Windows Git
Bash/WSL). On native Windows PowerShell use `New-Item -ItemType SymbolicLink -Target AGENTS.md -Path
CLAUDE.md`, or just copy it with `cp`/`copy` if you don't need a live link.
