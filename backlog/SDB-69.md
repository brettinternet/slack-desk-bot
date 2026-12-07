---
id: SDB-69
title: Kill full child process trees and bound CLI JSONL stdout buffering
status: done
priority: high
labels: [reliability, security]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/460a6033f19c4418ab3beb965619ebc0607b886b"
created: 2026-12-07T17:22:06Z
updated: 2026-12-07T17:53:31Z
---

Subprocess management in `src/cli-process.ts` and `src/brokered-commands.ts` has three process-lifecycle and memory-safety bugs:

1. **Orphaned child process trees**: Both `runSandboxedJsonl()` (`src/cli-process.ts:69-77`) and `executeBrokeredCommand()` (`src/brokered-commands.ts:154-195`) spawn children without `detached: true` and call `child.kill("SIGTERM")` / `child.kill("SIGKILL")`. On abort, timeout, or `dispose()`, only the direct PID receives the signal; descendant subprocesses started by Codex, Claude, or brokered tools can survive as orphans.
2. **Abort registration race**: In `src/cli-process.ts:69-77`, if `signal` aborts between the caller's pre-check and `signal?.addEventListener("abort", abort)`, `abort` never fires.
3. **Unbounded JSONL line buffering**: `src/cli-process.ts:81-91` feeds `child.stdout` into `readline.createInterface` with no line-length cap. A single huge JSONL line from a CLI (e.g. massive tool output) buffers without limit in memory and can OOM the service.

Affected files: `src/cli-process.ts`, `src/brokered-commands.ts`, `src/codex-backend.ts`, `src/claude-backend.ts`, `test/codex-backend.test.ts`, `test/claude-backend.test.ts`, `test/brokered-commands.test.ts`.

Scope:

- Spawn subprocesses in their own process group (`detached: true`) and terminate the whole group via `process.kill(-child.pid, "SIGTERM")` followed by `SIGKILL` after the grace period (falling back to `child.kill()` on platforms/mocks without a numeric PID or ESRCH). Apply the same process-group termination in `CodexBackend.dispose()` and `ClaudeBackend.dispose()`.
- Check `if (signal?.aborted) abort()` immediately after registering the abort listener in `runSandboxedJsonl()` and `executeBrokeredCommand()`.
- Replace unbounded `readline` buffering in `src/cli-process.ts` with a bounded newline-delimited reader (e.g. 4–8 MiB per JSONL line cap) that terminates the child process group and rejects with `malformedOutputError()` when exceeded.

## Acceptance criteria

- [x] Aborting, timing out, or disposing a running sandboxed CLI or brokered command terminates both the child and its spawned descendant processes.
      Evidence: Spawned runSandboxedJsonl() and executeBrokeredCommand() with detached: true and added shared signalProcessTree()/terminateProcessTree() (process.kill(-pid, SIGTERM) -> SIGKILL fallback) used across runSandboxedJsonl, executeBrokeredCommand, CodexBackend.dispose(), and ClaudeBackend.dispose(). Verified with real child+descendant tests in test/cli-process.test.ts, test/brokered-commands.test.ts, test/codex-backend.test.ts, and test/claude-backend.test.ts (commit f202ece).
- [x] An AbortSignal that is already aborted when runSandboxedJsonl() attaches its listener immediately terminates the spawned process instead of hanging.
      Evidence: Added immediate if (signal?.aborted) terminate() right after registering the abort listener in runSandboxedJsonl() (and if (signal?.aborted) abort() in executeBrokeredCommand()), with exitPromise attached before termination so early closes are never missed. Verified with pre-aborted AbortSignal test in test/cli-process.test.ts (commit f202ece).
- [x] Oversized single JSONL lines on child stdout are rejected at the configured byte cap without unbounded memory growth and terminate the child.
      Evidence: Replaced unbounded readline buffering in src/cli-process.ts with a bounded newline-delimited Buffer reader (DEFAULT_MAX_JSONL_LINE_BYTES = 8 MiB, configurable via maxLineBytes) that drops buffered chunks, terminates the child process tree, and rejects with malformedOutputError() once exceeded. Verified with exact-cap, cap+1, and default 8 MiB tests in test/cli-process.test.ts (commit f202ece).
- [x] Tests cover process-tree cleanup, pre-aborted signals, and oversized stdout lines, and task check + task test pass.
      Evidence: Added tests in test/cli-process.test.ts, test/brokered-commands.test.ts, test/codex-backend.test.ts, and test/claude-backend.test.ts covering process-tree cleanup on abort/timeout/dispose, pre-aborted signals, and oversized stdout lines; task check (tsc, prettier, config-documents) and task test (434 pass, 0 fail across 34 files) and task check:staged all pass (commit f202ece).
