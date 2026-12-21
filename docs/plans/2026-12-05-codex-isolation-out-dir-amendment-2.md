# Amendment 2 to the frozen plan 2026-12-05-codex-isolation-out-dir.md

Date: 2026-12-05. Approved by the user, who also gave standing approval for later amendments that only strengthen
tests or fixtures. The frozen plan and amendment 1 are unchanged. This amendment overrides only the text of
sections 5.1 and 5.3 named below. Every other line of the plan and of amendment 1 stands. No relay or
delegate-setup behaviour changes.

## Why

The tests lane found two checks that cannot catch a real bug, and the orchestrator confirmed both against the plan:

1. **The per-line event writer is not covered.** In 5.1, `codex-gated-final` writes the `thread.started` line in
   step 3, before it writes the ready file in step 4. The descriptor-ownership check in 5.3 renames
   `events.jsonl` only after readiness. So the relay may already have recorded `thread.started` before the rename.
   A writer at the per-line site (`relay.mjs:656`) that appends by path would still put that line into the
   original file, which then becomes `events.moved`, and the check would pass. Only the close-handler flush
   (`:758`) is really exercised.
2. **Only the second log open is made to fail.** In 5.3, "Partial claim (G4b, step 6)" fails the `stderr.txt` open.
   Nothing fails the first open (`events.jsonl`), so a wrong message, a stack trace, a rollback, or a launch after
   that failure would go unnoticed.

## Changes to section 5.1

**A2.1 — `codex-gated-final` order.** Step 3 now writes only to stderr, and the `thread.started` line moves to
after the release:

3. `fs.writeSync(2, "gated: before release\n")`.
4. Write the pid to `SMOKE_READY_FILE` if set. (unchanged)
5. If `SMOKE_RELEASE_FILE` is set, poll every 50 ms until it exists; after 10 s, `fs.writeSync(2, "fake: release
   timed out\n")` and exit 9. (unchanged)
6. `fs.writeSync(1, '{"type":"thread.started","thread_id":"thread-gated"}\n')`, then
   `fs.writeSync(1, '{"type":"turn.completed"}')` with **no trailing newline**. Then
   `fs.writeSync(2, "gated: after release\n")`, exit 0.

Steps 1 and 2 are unchanged. The expected `events.jsonl` content in "Finished run" and in "Descriptor ownership"
is unchanged: the same two lines in the same order. With no release file set, the fake still finishes at once.

**A2.2 — new `claim-gate.cjs` hook.** The preload has four independent, env-gated hooks; no test sets more than one.
The new one:

- **Events open failure** (`SMOKE_EVENTS_OPEN_FAIL=1`). In the `openSync` wrapper, checked before the plant hook.
  When `basename(String(path)) === "events.jsonl"` and the flags argument is `"ax"`: do **not** call through;
  `throw Object.assign(new Error("EACCES: permission denied, open '" + path + "'"), {code: "EACCES"})`.

## Changes to section 5.3

**A2.3 — new case, directly before "Partial claim (G4b, step 6)":**

- **First log open fails (G4b, step 6).** One relay, `SMOKE_EVENTS_OPEN_FAIL=1`, `SMOKE_MODE=capture`, an empty
  directory, both never-started paths set.
  - Assert: exit 2; stderr includes `could not create events.jsonl`, `EACCES`, `already created (brief.txt)` and
    `left in place`; stderr does not include `stderr.txt`; `/\n\s+at /` does not match; the directory holds
    exactly `brief.txt`, equal to this invocation's brief; never started.

**A2.4 — "Partial claim (G4b, step 6)" gains one assertion:** stderr includes
`already created (brief.txt, events.jsonl)`. Its other assertions are unchanged.

## Not changed

The descriptor-ownership steps and assertions, D1 to D4, the readiness rule, and every other acceptance criterion
are unchanged. Section 4's file list already covers `fake-cli.cjs`, `claim-gate.cjs` and `codex-out-dir.mjs`.
