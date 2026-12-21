# Amendment 3 to the frozen plan 2026-12-05-codex-isolation-out-dir.md

Date: 2026-12-22. Covered by the user's standing approval for amendments that only strengthen tests or fixtures.
The frozen plan and amendments 1 and 2 are unchanged. This amendment only adds to the Windows `%` sub-case of
section 5.3, as already amended by A1.2. No relay or delegate-setup behaviour changes.

## Why

The tests lane left the `%` sub-case out. Its failure signal is a real overwrite of a file outside the literal
`--out-dir`, and the lane would not run that against the unchanged relay. The overwrite can be confined: the test
creates the target itself, and the expansion can only reach a directory inside the harness's own temporary directory.
Two things were missing: the test did not prove that confinement, and nothing proved that the seeded file can be
overwritten at all, so a green result could also mean that the fixture never reaches it.

## Additions to section 5.3, Windows path, `%` sub-case

**A3.1 — Confinement, checked before any process starts.** The value of `SMOKE_PCT` is a fixed plain directory name
(`control` or `other`), set only in the environment of the one process the test spawns. The test creates
`<scratch>/pct/control/run` and `<scratch>/pct/other/run`, resolves both with `realpathSync`, and requires each to be
inside the resolved `h.scratch`. If either is not, the test records every check of this sub-case as failed and starts
no process.

**A3.2 — Control.** Seed `<scratch>/pct/control/run/final.txt` = `other bytes\n`. Without the relay, start the fake
through the shell in the way the relay does on Windows: one command string, `shell: true`, `codex exec -o
"<scratch>\pct\%SMOKE_PCT%\run\final.txt" -`, with `SMOKE_MODE=codex-gated-final`, `SMOKE_FINAL_TEXT=overwritten` and
`SMOKE_PCT=control`. Assert: exit 0, the control file equals `overwritten\n`, and the `other` file is still
`other bytes\n`. This shows that the shell expansion reaches a seeded file, so the byte assertion in A1.2 can fail.

**A3.3 — The relay case.** As A1.2 says, unchanged, with `SMOKE_PCT=other`.

**A3.4 — Who runs what.** The tests lane writes the case and runs it against its scratch reference. The orchestrator
runs it against the unchanged relay, where the relay case must fail, and against the implementation.

## Not changed

Every assertion of A1.2, the never-started rule, D1 to D4, and every other acceptance criterion.
