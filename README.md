# ![delegate-skills](docs/delegation.svg)

<p align="center"><strong>One coding agent writes the patch. The other reviews it.</strong></p>

<p align="center">
  <a href="https://www.skills.sh/amElnagdy/delegate-skills"><img src="https://www.skills.sh/b/amElnagdy/delegate-skills?label=skills.sh%20installs&amp;style=for-the-badge&amp;labelColor=211d39&amp;color=88f3ce" alt="Install count on skills.sh"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#the-missing-cent">Try a bug fix</a> ·
  <a href="#choose-an-implementer">23 CLIs</a> ·
  <a href="#set-up-a-fleet">Fleet setup</a> ·
  <a href="#permissions-and-trust">Permissions</a>
</p>

You've worked out an API migration in Claude Code. With `delegate-skills`, you can ask
Codex for the first patch without leaving that conversation.

> Have Codex migrate one caller to the new API. Review the diff, run the tests,
> and show me what changed before we touch the rest.

Claude Code turns your plan into a **brief** and starts Codex in your working tree.
Codex edits the files. Claude Code reads the diff and reruns the tests.
You stay in the same conversation and decide what to commit.

## Quickstart

Install the skill for the CLI that will **do the work**. Pass the agent you're already using
as `--agent`. Run one of these commands in your project.

**From Claude Code to Codex**

```bash
npx skills add amElnagdy/delegate-skills --skill codex-delegate --agent claude-code
```

**From Codex to Claude Code**

```bash
npx skills add amElnagdy/delegate-skills --skill claude-delegate --agent codex
```

You'll need Git, Node.js 18 or later, and both CLIs installed and signed in.
The [Skills CLI](https://github.com/vercel-labs/skills) installs the delegation skill.

<details>
<summary>Choose another pairing, install globally, or pin a release</summary>

Run the interactive installer to choose from the [full list](#choose-an-implementer).

```bash
npx skills add amElnagdy/delegate-skills
```

- Add `--list` to browse without installing.
- Add `--global` to use the skill across projects.
- To pin a [release tag](https://github.com/amElnagdy/delegate-skills/tags), append
  `@vMAJOR.MINOR.PATCH` to `amElnagdy/delegate-skills`.

The **orchestrator** is the agent you talk to. It needs shell access and the ability to read files.
The **implementer** is the separate CLI it starts. See [verification status](#verification-status)
for the combinations tested so far.

</details>

### Try it in your project

Open your agent in a repo that has at least one commit. If you chose the second command,
replace `codex-delegate` with `claude-delegate`.

> Use `codex-delegate` with `--read-only` to trace the last commit. Which behavior changed?
> Find the most relevant test and explain what it misses. Cite file paths.

You should get an answer in the same conversation and an unchanged working tree.
If there's a gap worth covering, follow up.

> Start a fresh session with the same CLI to add that regression test. Change only the test file.
> Review the diff yourself, rerun the test, and stop before committing.

<details>
<summary><strong>Delegate a sequence of changes</strong></summary>

For a migration, use a [queue](skills/codex-delegate/references/multi-task-queues.md) to keep
the patches small enough to review independently.

> Use `codex-delegate` to migrate the remaining callers one module at a time.
> After each patch, review the diff, run the gates, and commit only if they pass.
> Stop if the public API needs to change.

Each new brief can refer to the previous task's committed code.

</details>

## The missing cent

Here's a bug from a real delegation. A function split bills in whole cents and dropped the
remainder. For example, split a dollar three ways.

```diff
- [33, 33, 33]   99 cents
+ [34, 33, 33]  100 cents
```

In the [recorded run](https://github.com/amElnagdy/delegate-skills/blob/262ac6f3a3311bc8f39e6da3c37d204774bf996b/README.md#L350-L371),
Command Code fixed the bug and added three tests. Then the CLI dropped the end of its
output, including the final result.

The orchestrator could still inspect both files and rerun the tests directly.
**All five passed. The patch was still uncommitted.**

<details>
<summary><strong>Try the same bug in a disposable repo</strong> with Claude Code and Codex</summary>

This exercise recreates the bug with a small Node.js example. It uses the Codex
`workspace-write` sandbox. The original Command Code run required `--yolo` for edits.

Run this in Bash or Zsh. It creates a fresh Git repo, writes the example, and runs two passing tests.
The tests miss the bug because both amounts divide evenly.

```bash
workdir=$(mktemp -d) && cd "$workdir" && git init -q && (
	cat > split.cjs <<'JS'
module.exports = (cents, people) =>
	Array(people).fill(Math.floor(cents / people))
JS
	cat > split.test.cjs <<'JS'
const test = require('node:test')
const assert = require('node:assert/strict')
const split = require('./split.cjs')

test('even split', () => assert.deepEqual(split(100, 2), [50, 50]))
test('one person', () => assert.deepEqual(split(99, 1), [99]))
JS
	git add split.cjs split.test.cjs
	node --test split.test.cjs
)
```

The example stages both files so `git diff` will show the fix against the original code.
Install `codex-delegate` in this directory using the [quickstart](#quickstart).
Open Claude Code here and ask it to delegate the fix.

> Use `codex-delegate` to fix `split.cjs`. Give leftover cents to the first people in order.
> Add tests for 100 and 101 cents split three ways, plus one cent split four ways.
> Review the diff and rerun `node --test split.test.cjs`. Leave the changes uncommitted.

You should see five passing tests. Inspect the changes to both files and confirm that the
three new cases return `[34, 33, 33]`, `[34, 34, 33]`, and `[1, 0, 0, 0]`.
Giving every leftover cent to the first person would fail the second case.

</details>

<details>
<summary><strong>What comes back from the CLI?</strong></summary>

The patch is in your working tree. The skill's [`relay.mjs`](skills/codex-delegate/scripts/relay.mjs)
also writes `result.json` using `delegate-relay.result.v1`. Here's a shortened example for
the exercise above.

```json
{
	"status": "completed",
	"exitCode": 0,
	"signal": null,
	"touchedFiles": ["AM split.cjs", "AM split.test.cjs"]
}
```

`AM` means Git staged a new file and someone then modified it. The list comes from `git status`
after the run, so it can include earlier changes. A clean tree gives `[]`. If Git can't report
the state, the relay returns `null`.

- Read `finalMessage` for the implementer's report. Even with `status: "completed"`, review
  the actual diff and rerun the project's **gates** (tests, lint, and build).
- To continue the exact Codex session, pass `--session <threadId>` using the `threadId` from
  that run. That avoids picking up another task with `--resume-last`.
- A usage error before dispatch exits with code 2 and writes no result file. A missing CLI
  exits with code 127 and writes a result file.

Read the Codex guides for [writing a brief](skills/codex-delegate/references/writing-the-brief.md),
[dispatch and polling](skills/codex-delegate/references/dispatch-and-poll.md), and
[review](skills/codex-delegate/references/review-and-land.md).

</details>

## Choose an implementer

Pick the CLI you want to do the work. Each guide includes setup instructions and examples.

[Aider](skills/aider-delegate/SKILL.md) ·
[Claude Code](skills/claude-delegate/SKILL.md) ·
[Cline](skills/cline-delegate/SKILL.md) ·
[CodeNeter](skills/codeneter-delegate/SKILL.md) ·
[Command Code](skills/commandcode-delegate/SKILL.md) ·
[Cursor Agent](skills/cursor-delegate/SKILL.md) ·
[Devin CLI](skills/devin-delegate/SKILL.md) ·
[GitHub Copilot CLI](skills/copilot-delegate/SKILL.md) ·
[Google Antigravity](skills/agy-delegate/SKILL.md) ·
[Grok Build](skills/grok-delegate/SKILL.md) ·
[Kimi Code](skills/kimi-delegate/SKILL.md) ·
[MiniMax Code](skills/mcode-delegate/SKILL.md) ·
[Mistral Vibe](skills/vibe-delegate/SKILL.md) ·
[Muse Code](skills/muse-delegate/SKILL.md) ·
[Oh My Pi](skills/omp-delegate/SKILL.md) ·
[OpenAI Codex](skills/codex-delegate/SKILL.md) ·
[OpenCode](skills/opencode-delegate/SKILL.md) ·
[Perplexity](skills/perplexity-delegate/SKILL.md) ·
[Pi](skills/pi-delegate/SKILL.md) ·
[Qoder CLI](skills/qoder-delegate/SKILL.md) ·
[TRAE CLI](skills/trae-delegate/SKILL.md) ·
[Warp Agent CLI](skills/warp-delegate/SKILL.md) ·
[Z.AI ZCode](skills/zcode-delegate/SKILL.md)

<details>
<summary><strong>Compare default access, read-only options, and resume flags</strong></summary>

Use the skill name with `--skill` during installation. The review and resume flags belong to
the skill's `relay.mjs`. Read the [permission limits](#permissions-and-trust) before dispatch.

| Implementer and skill | Default access, review, and resume |
| --- | --- |
| Aider<br>[`aider-delegate`](skills/aider-delegate/SKILL.md) | Accepts edits. Disables automatic commits, including for existing changes.<br>`--read-only` uses `--dry-run`.<br>`--resume-last` restores chat history. |
| Claude Code<br>[`claude-delegate`](skills/claude-delegate/SKILL.md) | Uses `acceptEdits` with an explicit tool list.<br>`--read-only` uses plan mode.<br>Resume with `--session <id>` or `--resume-last`. |
| Cline<br>[`cline-delegate`](skills/cline-delegate/SKILL.md) | Uses act mode with `--auto-approve true`.<br>`--plan` forces `--auto-approve false`.<br>No resume option. |
| CodeNeter<br>[`codeneter-delegate`](skills/codeneter-delegate/SKILL.md) | Can edit files even outside the workspace. Refuses commands and deletions without `--auto`.<br>No read-only option.<br>Resume with `--session <id>`. |
| Command Code<br>[`commandcode-delegate`](skills/commandcode-delegate/SKILL.md) | Uses `--yolo` for edits. All tools can reach any path the process can access.<br>`--read-only` withholds write, edit, and shell tools.<br>Resume with `--session <id>` or `--continue-last`. |
| Cursor Agent<br>[`cursor-delegate`](skills/cursor-delegate/SKILL.md) | Uses `--force`. Pass `--no-force` to withhold command approval.<br>`--read-only` uses ask mode.<br>Resume with `--session <id>` or `--resume-last`. |
| Devin CLI<br>[`devin-delegate`](skills/devin-delegate/SKILL.md) | Uses `smart` permission mode. The sandbox is opt-in.<br>`--read-only` selects `normal`.<br>Resume with `--session <id>` or `--resume-last`. |
| GitHub Copilot CLI<br>[`copilot-delegate`](skills/copilot-delegate/SKILL.md) | Denies tools that need approval. Edits may require `--allow-all-tools`.<br>`--read-only` uses plan mode.<br>Resume with `--session <id>` or `--resume-last`. |
| Google Antigravity<br>[`agy-delegate`](skills/agy-delegate/SKILL.md) | Requests Auto for this session. Antigravity's permissions apply.<br>`--read-only` limits the terminal.<br>Resume with `--conversation <id>` or `--resume-last`. |
| Grok Build<br>[`grok-delegate`](skills/grok-delegate/SKILL.md) | Uses the `workspace` sandbox.<br>`--read-only` requests the read-only sandbox.<br>Resume with `--session <id>` or `--resume-last`. |
| Kimi Code<br>[`kimi-delegate`](skills/kimi-delegate/SKILL.md) | Uses auto permission mode.<br>No read-only option.<br>Resume with `--session <id>` or `--resume-last`. |
| MiniMax Code<br>[`mcode-delegate`](skills/mcode-delegate/SKILL.md) | `--permission smart` approves writes and deletes without asking.<br>`--read-only` asks the model to avoid edits.<br>Resume with `--session <id>`. |
| Mistral Vibe<br>[`vibe-delegate`](skills/vibe-delegate/SKILL.md) | Uses the `accept-edits` agent.<br>`--plan-only`.<br>Resume with `--session <id>` or `--resume-last`. |
| Muse Code<br>[`muse-delegate`](skills/muse-delegate/SKILL.md) | Passes `--disable-approval` with the sandbox on.<br>`--read-only` disables writes and shell commands.<br>Resume with `--session <id>`. |
| Oh My Pi<br>[`omp-delegate`](skills/omp-delegate/SKILL.md) | Uses `--yolo`. Project extensions, skills, and rules are off by default.<br>`--read-only` limits tools to `read,grep,glob`.<br>Resume with `--session <id>` or `--resume-last`. |
| OpenAI Codex<br>[`codex-delegate`](skills/codex-delegate/SKILL.md) | Starts a session in the `workspace-write` sandbox.<br>`--read-only` selects the read-only sandbox.<br>Resume with `--session <id>` or `--resume-last`. |
| OpenCode<br>[`opencode-delegate`](skills/opencode-delegate/SKILL.md) | Uses the `build` agent with `--auto`. Supply a model for a fresh run.<br>`--read-only` uses the `plan` agent without `--auto`.<br>Resume with `--session <id>` or `--resume-last`. |
| Perplexity<br>[`perplexity-delegate`](skills/perplexity-delegate/SKILL.md) | Runs tools on this device (`--device here`) and declines approval prompts (`--on-interaction deny`). No per-dispatch sandbox.<br>No read-only option.<br>Resume with `--session <id>` or `--resume-last`. |
| Pi<br>[`pi-delegate`](skills/pi-delegate/SKILL.md) | Has full local tools. Project trust is opt-in.<br>`--read-only` limits tools to `read,grep,find,ls`.<br>Resume with `--session <id>` or `--resume-last`. |
| Qoder CLI<br>[`qoder-delegate`](skills/qoder-delegate/SKILL.md) | Uses `auto` permission mode.<br>`--permission-mode plan`.<br>Resume with `--resume <id>` or `--resume-last`. |
| TRAE CLI<br>[`trae-delegate`](skills/trae-delegate/SKILL.md) | Starts a session in the `workspace-write` sandbox.<br>`--read-only` selects the read-only sandbox.<br>Resume with `--session <id>` or `--resume-last`. |
| Warp Agent CLI<br>[`warp-delegate`](skills/warp-delegate/SKILL.md) | Runs `oz agent run` with full local tools. Use absolute paths in the brief.<br>No read-only option.<br>Resume with `--conversation <id>`. |
| Z.AI ZCode<br>[`zcode-delegate`](skills/zcode-delegate/SKILL.md) | Uses `--mode yolo` for edits. Can use the desktop app's bundled CLI.<br>`--read-only` uses `plan` mode.<br>Resume with `--session <id>` or `--resume-last`. |

</details>

## Set up a fleet

If you keep choosing Codex for tests and Cursor for UI work, save those choices as **lanes**.
Each lane names an implementer and optional settings like a model or timeout.
Together, your lanes form a **fleet**.

Install [`delegate-setup`](skills/delegate-setup/SKILL.md) alongside the implementer skills.
For example, add it to the same Claude Code project as `codex-delegate`.

```bash
npx skills add amElnagdy/delegate-skills --skill delegate-setup --agent claude-code
```

Ask Claude Code to propose a lane.

> Use `delegate-setup` to discover my installed CLIs. Propose a `tests` lane
> for this repo using Codex with a 20-minute timeout. Show me the full
> configuration before writing it.

Setup saves the configuration only after you approve. It never dispatches work.
To try the lane on [the missing cent](#the-missing-cent), name the matching skill.

> Use `codex-delegate` with `--lane tests` to add coverage for splitting
> zero cents. Change only `split.test.cjs` and show me the diff.

<details>
<summary>How lane selection and approval work</summary>

- Explicit flags override lane settings. If the lane names another implementer, dispatch stops.
- An approved project lane in `.delegate/config.json` replaces the entire global lane of the
  same name. After cloning the project or editing its configuration, approve it again through
  `delegate-setup`.
- Global config can define different lanes per orchestrator under `agents`. Set
  `DELEGATE_ORCHESTRATOR` separately for each orchestrator. If an orchestrator overrides a
  shared lane, select an identity or set `DELEGATE_ORCHESTRATOR=__shared__` to use the shared
  lane. An unknown identity stops dispatch. Update all installed delegation skills before using
  per-orchestrator fleets.

See the [fleet schema](skills/delegate-setup/references/schema.md) for paths, supported settings,
and examples.

</details>

## Permissions and trust

**Listing files in a brief doesn't restrict what the CLI can access.**
Start with a clean working tree so you can spot unrelated edits. A separate Git worktree isolates
the checkout. Use a container or an OS sandbox if writes outside it would be unacceptable.

The bundled scripts use only Node built-ins. They make no network requests of their own,
collect no credentials, and send no telemetry. Relays launch the implementer CLI, Git, and
platform utilities to start or stop processes. The CLIs use their own authentication and may
contact their providers, even during setup discovery.

The relay never commits. Some implementers can run Git commands, so inspect the working tree
and commit history before you land a change.

### When can a read-only run still edit files?

CodeNeter, Kimi Code, Perplexity, and Warp Agent CLI have no read-only option. Antigravity's Edit tool
can still write, MiniMax Code relies on instructions, and Devin's local rules can preapprove
writes. Grok's enforcement depends on the installed CLI, platform, and workspace path.

Where available, `readOnlyViolation` reports changes Git can detect after a run. Git can miss
ignored files, edits that were undone, and writes outside the repository.

## Verification status

[![relay smoke](https://img.shields.io/github/actions/workflow/status/amElnagdy/delegate-skills/relays.yml?branch=master&label=relay%20smoke)](https://github.com/amElnagdy/delegate-skills/actions/workflows/relays.yml)

The full delegation, review, and commit workflow has been tested with Claude Code as
orchestrator. Other orchestrators remain unverified end to end.
The [smoke suite](test/relay-smoke.mjs) uses fake CLIs to test the relay contract. A live run
exercises an installed CLI. Coverage varies by platform and by feature.

<details>
<summary>View recorded runs by skill and platform</summary>

The [original run notes](https://github.com/amElnagdy/delegate-skills/blob/262ac6f3a3311bc8f39e6da3c37d204774bf996b/README.md#trust-and-validation)
include the individual failure cases and test conditions. Earlier runs cover the versions and
launch methods listed here.

- `aider-delegate` on Windows, `aider` 0.86.2. A local stub endpoint exercised edits, dry runs,
  authentication errors, and preservation of uncommitted work. No live model run.
- `agy-delegate` on macOS, `agy` 1.0.16, 1.5.10, and 1.5.11. Runs covered edits, Auto, resume,
  and read-only behavior across those versions. Windows 10, 1.1.12 covered edits, read-only
  behavior, and resume before the current `--settings` launch. Only a fake tested stall detection.
- `claude-delegate` on macOS, `claude` 2.1.220. Runs covered edits, plan mode, resume, deny rules,
  and sandbox restrictions. Version 2.1.271 covered `--autocompact` argument parsing only.
  Windows 11, 2.1.274 covered edits, resume, plan mode, commit denial, and timeout through
  `claude.cmd`. Direct `claude.exe` launch remains unverified. Native Windows lacks the shell sandbox.
- `cline-delegate` on macOS, `cline` 3.0.52. An unauthenticated plan run exercised stdin delivery
  and failure reporting. The contributor's Windows 3.0.51 edit used earlier brief delivery.
- `codeneter-delegate` on macOS, `codeneter` 0.18.1. Runs covered edits, refused commands, resume
  with `--auto`, and invalid model and session errors. Windows shim tests used a fake.
- `codex-delegate` on macOS, `codex-cli` 0.150.1. Runs covered edits, read-only dispatch, and
  session recall. Windows 11, 0.153.4 covered edits and sandbox command execution with the
  WindowsApps PATH filter, launched from Git Bash. No Linux run recorded.
- `commandcode-delegate` on macOS, `cmd` 1.26.0. The implementer fixed a missing remainder and added
  three tests. The orchestrator reran all five. Resume and read-only runs also passed. The CLI
  truncated stdout during edits, so reports can be incomplete. Windows shim tests used a fake.
- `copilot-delegate` on Windows, `copilot` 1.0.78. Runs covered plan mode, edits, tool denial,
  and both resume options. A contributor reported custom output directory access on 1.0.83.
- `cursor-delegate` on Windows, `cursor-agent` 2026.07.23-e383d2b. Runs covered edits, plan mode,
  and resume. macOS covered plan mode on the same version. These runs don't cover ask mode.
  Linux 2026.10.01-e373342 reproduced a hang. Stall detection has contract coverage.
- `devin-delegate` on Linux under WSL2, `devin` 3000.14.30821 and 3000.15.14. Runs covered edits
  and read-only refusal. Sandbox, resume, and native Windows have contract coverage only.
- `grok-delegate` on macOS, `grok` 0.2.101. Runs covered report capture, brief delivery, and resume.
  A contributor reported a Windows 1.0.13 no-edit run with `--trust-git-root` and consistent path spelling.
- `kimi-delegate` on macOS, `kimi` 0.24.0. Runs covered edits, stream parsing, and both resume options.
- `mcode-delegate` on macOS, `mcode` 0.6.13. Runs covered read-only diagnosis, a resumed edit,
  and invalid effort and model settings. Windows shim tests used a fake.
- `muse-delegate` on macOS, Muse Code 1.4.7. Runs covered edits, resume, read-only dispatch, and
  the echo provider. The upstream launcher targets macOS and Linux. No Linux run recorded.
- `omp-delegate` has contract coverage only, including a compiled fake on Windows.
- `opencode-delegate` has contract coverage only, including stall detection.
- `perplexity-delegate` on Windows, `perplexity` 2026.12.30.1798646418+3d754ba. Runs covered
  edits with `--model light`, stdin brief delivery, session resume (`--session <id>`),
  unreachable-API failure reporting (exit 7), and `delegate-setup` discovery (account status and
  model catalog). `--resume-last`, `--lane`, exit 5/9/124 paths, and macOS/Linux have contract
  coverage only.
- `pi-delegate` on macOS. A read-only run covered stdin delivery, provider and model selection,
  and session capture. A contributor reported edits and both resume options.
- `qoder-delegate` on macOS, `qodercli` 1.0.47. A contributor reported an edit with `accept_edits`,
  an explicit model and context window, and no commit.
- `trae-delegate` with `traecli` 0.213.1. A live read-only run succeeded. The platform wasn't recorded.
- `vibe-delegate` has contract coverage only.
- `warp-delegate` on macOS, `oz` 0.2026.05.27.15.44.stable_01. Runs covered edits, resume, reports,
  and failure handling. The file tool resolved bare relative paths against `$HOME` despite `--cwd`.
- `zcode-delegate` on Windows, `zcode` 0.16.1. Runs covered plan and yolo modes, resume, bundled CLI
  discovery, and authentication. No macOS or Linux run recorded.
- `delegate-setup` has contract coverage for validation, approval, lane selection, overrides, and
  orchestrator identity. The suite also probes installed CLIs. Native Windows discovery remains unverified.

</details>

## Contribute

To add an implementer, [check open claims](https://github.com/amElnagdy/delegate-skills/issues?q=is%3Aissue+label%3Aimplementer)
and [open pull requests](https://github.com/amElnagdy/delegate-skills/pulls) first.
[CONTRIBUTING.md](CONTRIBUTING.md) covers the skill structure and local gates.
[AGENTS.md](AGENTS.md) covers terminology and platform requirements.

## License

[MIT](LICENSE)
