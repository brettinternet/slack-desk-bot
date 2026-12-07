---
id: SDB-75
title: Replace brute-force schedule nextOccurrence() loop and add retention and cancellation to schedules and automations
status: in-progress
priority: medium
labels: [performance, reliability]
blocked_by: [SDB-61]
created: 2026-12-07T17:22:59Z
updated: 2026-12-07T17:39:30Z
---

`ScheduleService` and `AutomationService` have synchronous event-loop stalls, unbounded state growth, excessive disk writes, and shutdown timeouts:

1. **11,520-iteration synchronous loop in `nextOccurrence()` (`src/schedules.ts:47-84`)**: Computes the next recurring timestamp by iterating minute-by-minute across 8 days, calling `Intl.DateTimeFormat.formatToParts()` and `Object.fromEntries()` up to 11,520 times synchronously on the main thread for weekly schedules.
2. **Unbounded retention in `schedules.json` and `automations.json`**: The 100-item per-creator caps only count active/non-completed items; `completed` and `failed` entries remain in the JSON files forever and are rewritten on every tick.
3. **Multi-write ticks and uncancellable 30s polls in `AutomationService` (`src/automations.ts:138, 250-321`)**: `dispatch()` performs 2–3 synchronous atomic file writes per due watch and polls watches sequentially without passing an `AbortSignal` into `AutomationSource.read()`. An in-flight 30s Linear MCP or `gh` poll blocks `automations.stop()` beyond `SHUTDOWN_TIMEOUT_MS` (15s in `src/index.ts`), forcing a timeout exit code 1. Also `create()` stores untrimmed `condition.equals` even though it validates `condition.equals.trim()`.

Depends on `SDB-61` for the unified JSON state store.

Affected files: `src/schedules.ts`, `src/automations.ts`, `src/automation-tool.ts`, `src/linear-automation-source.ts`, `src/github-automation-source.ts`, `src/github-client.ts`, `test/schedules.test.ts`, `test/automations.test.ts`, `test/github-automations.test.ts`.

Scope:

- Rewrite `nextOccurrence()` to advance day-by-day (at most 8 iterations) and solve the target local `HH:mm` via UTC offset calculation, verifying round-trip local wall-clock parts so spring-forward nonexistent DST times are skipped and fall-back repeated times behave deterministically.
- Add bounded retention pruning for completed/failed schedules and completed automations (e.g. retain recent terminal entries for a bounded window/count and prune older ones during save/dispatch).
- Pass `AbortSignal` from `AutomationService` (cancelled on `stop()`) and `slackAutomationTool` into `AutomationSource.read(id, signal)`, `McpContextProvider.callJson`, and `GitHubLookup.get`; coalesce redundant per-tick disk saves where safe while preserving at-most-once delivery claim semantics; trim `condition.equals` before persisting.

## Acceptance criteria

- [ ] nextOccurrence() computes daily and weekly occurrences (including spring-forward and fall-back DST transitions across IANA time zones) in O(days) (<=8 date evaluations) rather than iterating minute-by-minute.
- [ ] Completed/failed schedules and completed automations are pruned under a bounded retention policy so state files do not grow without limit.
- [ ] AutomationSource.read() accepts an AbortSignal and AutomationService.stop() aborts in-flight Linear/GitHub polls so shutdown completes well within SHUTDOWN_TIMEOUT_MS (15s).
- [ ] AutomationService trims condition.equals before persisting and avoids redundant synchronous disk writes per tick while preserving crash-safe at-most-once notification claims.
- [ ] Unit tests in schedules, automations, and github-automations pass alongside task check and task test.
