# Multi-task queues

For a sequence of related changes (such as migrating callers module by module), break the work into
small, independent briefs and run them **one at a time** in one working tree.

## Before starting a queue

- **Tell the user the queue length first:** every dispatch starts a Perplexity Computer turn and
  spends account credits. Confirm the task list before running a multi-step queue.
- **Keep a lightweight progress checklist** (outside the repo or untracked and excluded from
  commits) recording each task, its `sessionId` / `sessionUrl`, commit SHA once landed, and any
  open notes.

## Per-task rhythm

For each task in the queue:

1. **Confirm a clean tree** (`git status`) and record `HEAD`.
2. **Write a fresh, self-contained brief** naming the exact files in scope and the real gate
   commands. Refer to earlier tasks by what is already committed in the repo, not by prior chat
   memory.
3. **Dispatch a new session** for unrelated tasks (`relay.mjs --brief … --cd …`). Reserve
   `--session <id>` / `--resume-last` strictly for rework on the *same* task.
4. **Review, run gates yourself, and commit** before moving to the next task. Each task gets its own
   commit so rollback is clean and the next brief starts from a verified baseline.

## Stop conditions

Stop the queue immediately and report to the user if:

- **Exit 9 (credits or spending limit)** or **exit 6 (CLI access not enabled)** occurs.
- **A timeout (exit 124) or abort** occurs — check `sessionUrl` first, because the turn may still be
  running in Perplexity's cloud, and inspect the working tree before touching git.
- **Exit 5 (`interaction_required`)** occurs and requires a user decision or connector sign-in.
- **A task fails review twice** or requires expanding the public API / brief scope.
- **Unexplained out-of-scope edits** appear in `git status`.

Never loop blind retries or spawn parallel Perplexity sessions in the same working tree — parallel
writes scramble diffs and waste credits.
