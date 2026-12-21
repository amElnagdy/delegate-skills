# Amendment 4 to the frozen plan 2026-12-05-codex-isolation-out-dir.md

Date: 2026-12-22. Covered by the user's standing approval for amendments that only strengthen tests or fixtures.
The frozen plan and amendments 1 to 3 are unchanged. This amendment changes only the two relay commands in the A10
recipe of section 5.5. No relay or delegate-setup behaviour changes.

## Why

The user's delegation rules now require every relay run to name a fleet lane. The A10 recipe was frozen before that
rule and names none.

## Change to section 5.5

**A4.1 — Both `node $relay` commands gain `--lane review`**, directly after `--cd $repo`. That lane is a read-only
Codex lane with no `isolated` dial, so `--isolated` and `--windows-sandbox` still come only from the flags under test.
Every flag, assertion, bound and output line of the recipe stays. A10 now also shows that a real lane resolves through
this checkout's delegate-setup scripts.

## Not changed

The pass rule (`A10 OK` as the last line and exit 0), the selector, D1 to D4, and every other acceptance criterion.
