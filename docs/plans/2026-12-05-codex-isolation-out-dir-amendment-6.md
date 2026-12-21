# Amendment 6 to the frozen plan 2026-12-05-codex-isolation-out-dir.md

Date: 2026-12-22. Covered by the user's standing approval for amendments that only strengthen tests or fixtures.
The frozen plan and amendments 1 to 5 are unchanged. This amendment only adds two checks.

## Why

The second review pass found one promise of section 6 without an assertion, and one way past the allowlist of section 3:
only the last `--windows-sandbox` value was validated, so an earlier one could swallow the flag after it unnoticed.

## Additions

**A6.1 — Lane without the dial (5.4; "Argv and stderr unchanged" in section 6).** In the `existing lane` case, stderr does
not include `--isolated` or `--windows-sandbox`.

**A6.2 — Every `--windows-sandbox` value is validated (5.2; section 3).** With
`--windows-sandbox --read-only --windows-sandbox elevated`: exit 2; stderr includes
`invalid --windows-sandbox "--read-only" (expected: elevated, unelevated)`; the out-dir was not created; no argv was
captured.

## Not changed

D1 to D4 and every other fixture, case and acceptance criterion.
