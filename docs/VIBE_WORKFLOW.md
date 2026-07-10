# Vibe Coding Workflow

The harness is designed to keep AI-assisted implementation small, testable, and aligned with the fixed product boundary.

## One-slice loop

1. Ask the coding agent to read `AGENTS.md` and implement exactly one unchecked task from `TASKS.md`.
2. Require it to name the acceptance criterion being implemented.
3. Convert only the corresponding `test.todo` into an executable failing test.
4. Implement the smallest end-to-end behavior needed by that test.
5. Run `npm run check` and inspect the diff.
6. Mark the task complete only when the test and acceptance criterion both pass.

## Suggested prompt

```text
Read AGENTS.md and the source-of-truth documents it lists. Implement only TASKS.md item S1. Convert the matching TODO contract into an executable test first. Preserve the zero-copy and read-only constraints. Run npm run check and report changed files, verification, and remaining limitations.
```

Change `S1` to the desired slice. Avoid prompts such as “finish the whole app,” because they weaken the harness and make review difficult.

## Review questions

- Did this change write anywhere under the Claude data directory?
- Did it introduce a persistent copy or index of conversation content?
- Can malformed or unknown source records break the full session?
- Can a browser request select an arbitrary local path?
- Does the server make any non-loopback or external request?
- Is the new behavior proven with synthetic fixtures?
- Does `npm run check` pass?
