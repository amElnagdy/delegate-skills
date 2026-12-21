# Amendment 1 to the frozen plan 2026-12-05-codex-isolation-out-dir.md

Date: 2026-12-05. Approved by the user. The frozen plan is unchanged. This amendment overrides only the text of
section 5.3 named below. Every other line of the plan stands.

## Why

The tests lane found two problems in section 5.3, and the orchestrator confirmed both:

1. **The Windows `%` sub-case cannot fail on an overwrite.** It seeds `<scratch>/pct/other/run/final.txt` and
   requires those bytes to survive. Under the never-started rule, every refusal case uses `SMOKE_MODE=capture`.
   That mode records argv and exits without writing the `-o` file (`test/fixtures/fake-cli.cjs:84-88`). If the
   relay stopped rejecting `%`, the shell would expand the path to the seeded directory, but the capture fake
   would still never write there. The byte comparison would pass anyway.
2. **The rule contradicts the claim race.** The never-started rule says every refusal case uses `capture`. The
   claim race (G3) requires both contenders, the loser included, to use `codex-gated-final`.

## Changes to section 5.3

**A1.1 — Never-started rule, first sentence.** It now reads:

> Each refusal case uses `SMOKE_MODE=capture` unless the case names another mode (the claim race and the Windows
> `%` sub-case use `codex-gated-final`), and sets two paths in a per-case directory outside `--out-dir`:

The two paths, the two absence assertions, and the positive control are unchanged.

**A1.2 — Windows path, `%` sub-case.** Run it with `SMOKE_MODE=codex-gated-final` and no gate. That means no gate
preload, and `SMOKE_RELEASE_FILE` and `SMOKE_READY_FILE` are unset, so the fake writes its `-o` file and finishes
at once. Set `SMOKE_FINAL_TEXT=overwritten`. Everything else in the sub-case is unchanged: the seeded
`other/run/final.txt`, `--out-dir <scratch>\pct\%SMOKE_PCT%\run` with `SMOKE_PCT=other`, exit 2, stderr includes
`percent signs`, the seeded file is byte-identical, `<scratch>/pct/%SMOKE_PCT%` does not exist, and never
started (both marker files absent).

With this mode, a relay that accepts the `%` path dispatches the fake. The fake overwrites the seeded file with
`overwritten\n` through the shell-expanded `-o` path. That fails the byte assertion as well as both
never-started assertions.

## Not changed

The `!`, `"` and unsafe-default sub-cases keep `capture`. Their assertions concern directories that the relay itself
would create, not files the fake writes. D1 to D4 and every other acceptance criterion are unchanged.
