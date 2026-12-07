---
id: SDB-61
title: Unify durable state directory resolution and atomic JSON store helper
status: done
priority: high
labels: [architecture, reliability]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/d41021924b1c7a99331c37e51257aaffaa19903b"
created: 2026-12-07T17:20:34Z
updated: 2026-12-07T17:53:18Z
---

State persistence is currently duplicated across seven modules (`ConversationStore`, `ScheduleService`, `AutomationService`, `AbuseGate`, `EventDeduplicator`, `SlackCatchUpStore`, `ThreadReplyStore`) with inconsistent durability and failure handling:

1. **Linux tmpfs data loss**: `scheduleStorePath()` in `src/application.ts:95-104` moves `schedules.json` and `automations.json` (via a fragile `replace(/schedules\.json$/, ...)`) out of `$XDG_RUNTIME_DIR` into `~/.local/state/slack-desk-bot/`. However, `abuse-state.json` (permanent user blocks!), `slack-denials.json`, `slack-thread-replies.json`, and `slack-catch-up.json` remain in `dirname(config.socketPath)` (`$XDG_RUNTIME_DIR` tmpfs), so permanent blocks and catch-up/thread state vanish on Linux reboot.
2. **Non-durable atomic writes**: `writeJsonAtomic()` in `src/json-file.ts` does not ensure parent directories exist (callers like `AbuseGate` and `SlackCatchUpStore` omit `mkdirSync`), reuses a predictable `.pid.tmp` name without exclusive creation or `0o600` guarantee on pre-existing temp files, and never calls `fsync` before `renameSync` (leaving 0-byte files possible on sudden power loss).
3. **Inconsistent corruption handling**: Some stores quarantine silently without structured logging (`EventDeduplicator`, `SlackCatchUpStore`, `ThreadReplyStore`), some log quarantine, and `AbuseGate` fails closed.

Affected files: `src/json-file.ts`, `src/application.ts`, `src/conversation-store.ts`, `src/schedules.ts`, `src/automations.ts`, `src/abuse-gate.ts`, `src/event-deduplicator.ts`, `src/slack-catch-up-store.ts`, `src/thread-reply-store.ts`, and corresponding test files.

Scope:

- Introduce a single `resolveStateDir(socketPath, env, platform)` helper and route all durable service state files (`abuse-state.json`, `schedules.json`, `automations.json`, `slack-denials.json`, `slack-thread-replies.json`, `slack-catch-up.json`) through it.
- Harden `writeJsonAtomic()` to create missing parent directories (`0o700`), write to an exclusive unique temp file (`0o600`), `fsync` the file descriptor before `renameSync`, and clean up the temp file on failure.
- Extract a small reusable `JsonStateStore<T>` helper supporting explicit `onCorrupt: "quarantine" | "throw"` and structured operator logging, and migrate the existing stores to it without changing on-disk JSON schemas or breaking existing backups.

## Acceptance criteria

- [x] On Linux when socketPath is inside XDG_RUNTIME_DIR, abuse-state.json, schedules.json, automations.json, slack-denials.json, slack-thread-replies.json, and slack-catch-up.json all resolve under ~/.local/state/slack-desk-bot/.
      Evidence: Implemented resolveStateDir() and resolveServiceStatePaths() in src/application.ts routing abuse-state.json, schedules.json, automations.json, slack-denials.json, slack-thread-replies.json, and slack-catch-up.json to ~/.local/state/slack-desk-bot/ on Linux when socketPath is inside XDG_RUNTIME_DIR; verified by test/application.test.ts (commit 1f2f57f).
- [x] writeJsonAtomic() creates missing parent directories (0o700), writes atomically via a unique 0o600 temp file with fsync before rename, and leaves no orphan temp files on write errors.
      Evidence: Hardened writeJsonAtomic() in src/json-file.ts with mkdirSync(0o700), exclusive random temp file via openSync('wx', 0o600), full writeSync loop + fsyncSync before renameSync, and guaranteed fd close + temp unlink on error; verified by test/json-file.test.ts (commit 1f2f57f).
- [x] All seven state stores use the shared JsonStateStore helper while preserving existing v1 JSON schemas and fail-closed semantics for AbuseGate.
      Evidence: Added JsonStateStore<T> in src/json-file.ts and migrated ConversationStore, ScheduleService, AutomationService, AbuseGate (onCorrupt: 'throw'), EventDeduplicator, SlackCatchUpStore, and ThreadReplyStore while preserving existing JSON schemas and AbuseGate fail-closed behavior; verified across all store unit tests (commit 1f2f57f).
- [x] Quarantined corrupt files always emit a structured operator_error log with moved_to, and existing + new unit tests pass with task check and task test.
      Evidence: JsonStateStore quarantine path always emits structured operator_error with moved_to across all quarantine stores; verified by new/updated tests in test/json-file.test.ts, test/conversation-store.test.ts, test/event-deduplicator.test.ts, test/thread-reply-store.test.ts plus full task check and task test (377/377 pass, commit 1f2f57f).
