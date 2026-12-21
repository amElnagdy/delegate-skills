# Amendment 5 to the frozen plan 2026-12-05-codex-isolation-out-dir.md

Date: 2026-12-22. Covered by the user's standing approval for amendments that only strengthen tests or fixtures.
The frozen plan and amendments 1 to 4 are unchanged. This amendment only adds to sections 5.1 to 5.4. No relay or
delegate-setup behaviour changes.

## Why

The review found one check that cannot fail and four rules of the plan with no direct test.

## Additions

**A5.1 — Pre-claim plant (5.3).** The check that stderr names the planted file must match the list itself:
`(found: <planted name>)`. The bare name also occurs in the case's own directory path, so the present check always passes.

**A5.2 — New `claim-gate.cjs` hook (5.1): directory read failure.** `SMOKE_READDIR_FAIL=<n>`, `n` being 1 or 2. It wraps
`fs.readdirSync` and counts only calls whose path resolves to `SMOKE_READDIR_FAIL_DIR`. The `n`-th such call throws
`Object.assign(new Error("EACCES: permission denied, scandir '" + path + "'"), {code: "EACCES"})`; every other call goes
through. No test combines it with another hook.

**A5.3 — Failing directory read (5.3; steps 3, 5 and 7 of 2.2).** One relay per case, `SMOKE_MODE=capture`, an empty
`--out-dir`, both never-started paths set.

- `n` = 1: exit 2; stderr starts with `relay:` and includes the directory path and `EACCES`; no stack trace; the
  directory is still empty; never started.
- `n` = 2: the same, except that the directory holds exactly `brief.txt`, equal to this invocation's brief, and stderr
  includes `left in place`.

**A5.4 — Directory of a running relay (5.3; "Folder another relay holds" in 2.4).** In the descriptor-ownership case,
after readiness and before the rotation, start a second relay on the same `--out-dir` with `--session thread-abc`, a
different brief and its own never-started paths. Assert: exit 2; stderr includes `not empty`; the directory snapshot is
unchanged; never started. This also covers a resume into the directory of its first dispatch.

**A5.5 — A Codex that rejects a flag (5.2; "Old Codex" in section 6).** New `fake-cli.cjs` mode `codex-rejects-flag`:
the version probe succeeds; a dispatch writes `error: unexpected argument '--disable' found\n` to stderr and exits 2.
Run it with `--isolated`. Assert: exit 2; `result.json` exists with `status` `failed` and `exitCode` 2; `stderrTail`
holds that line; `isolated` is true. An exit 2 that comes from Codex has a result; a relay refusal has none.

**A5.6 — Isolated lane on resume (5.4).** With the lane `{readOnly: true, isolated: true}` and `--session thread-abc`:
`--ignore-user-config` is before `resume`, `-s read-only` is before `resume`, and the single `--disable apps` is after
`thread-abc`. The same with `--no-isolated`: neither flag is present and `-s read-only` stays before `resume`.

**A5.7 — Help (5.2).** `--isolated`, `--no-isolated` and `--windows-sandbox` must each start their own option line in the
help text, not only occur somewhere in it. A line ends at LF, CRLF or a lone CR: in a CRLF checkout the relays'
`--help` prints lone CRs, which is existing behaviour of every relay here and not part of this change.

## Not changed

D1 to D4 and every other fixture, case and acceptance criterion.
