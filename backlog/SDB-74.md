---
id: SDB-74
title: Enforce allowlist/block checks in schedules and harden AbuseGate rules
status: done
priority: high
labels: [security, reliability]
blocked_by: [SDB-61]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/428cc3f305d3d67b51bcd600c37502ad14b5ea01"
created: 2026-12-07T17:22:59Z
updated: 2026-12-07T17:53:22Z
---

Two authorization and abuse-protection gaps allow removed/blocked users to keep messaging colleagues and let trivial formatting bypass or falsely trip `AbuseGate`:

1. **Unchecked schedule delivery (`src/application.ts:139-142`, `src/schedules.ts`)**: Unlike `AutomationService` (which verifies `config.allowedUserIds.has(creatorId)` and pauses watches for removed users), `ScheduleService` never checks `allowedUserIds` or `AbuseGate` blocks before dispatching a user-created scheduled DM. A user removed from `SLACK_ALLOWED_USER_IDS` or blocked via `slack-desk abuse block` can keep sending up to 100 recurring daily DMs to colleagues indefinitely. Delivery errors on recurring schedules are also stored only in `item.lastError` without emitting a structured `operator_error` log.
2. **`AbuseGate` fenced-code bypass and false positives (`src/abuse-gate.ts:406-445`)**: Stripping `FENCED_CODE` before repetition, fan-out, and `isHighBudget` checks lets anyone wrap `research everything exhaustively and DM everyone` in triple backticks to bypass all prose/high-budget rules. Conversely, `MAX_LINKS` (12) and `MAX_MENTIONS` (5) scan inside fenced code blocks, causing false spam rejections + cooldown strikes on pasted logs, changelogs, or `package.json` snippets. Additionally, `/\bevery\s+(?:single\s+)?(?:source|...)\b/i` (`src/abuse-gate.ts:432`) rejects ordinary engineering prompts like `"check every source file"` as `high_budget` abuse.

Depends on `SDB-61` so `abuse-state.json` and `schedules.json` already reside in durable state storage outside Linux `XDG_RUNTIME_DIR` tmpfs.

Affected files: `src/abuse-gate.ts`, `src/schedules.ts`, `src/application.ts`, `test/abuse-gate.test.ts`, `test/schedules.test.ts`, `test/application.test.ts`.

Scope:

- Pass a `canRun(creatorId)` predicate into `ScheduleService` (mirroring `AutomationService`, always allowing `LOCAL_OPERATOR_ID`) that rejects dispatch for creators removed from `allowedUserIds` or currently blocked in `AbuseGate`, and emit a structured `operator_error` log when scheduled DM delivery fails.
- Update `AbuseGate`: exempt fenced code blocks from `MAX_LINKS`/`MAX_MENTIONS` while ensuring code-block-only or code-wrapped directive prompts cannot bypass fan-out and `isHighBudget` enforcement.
- Narrow the `every source` regex in `HIGH_BUDGET_PHRASES` so normal code-search requests (`"check every source file"`, `"audit every source module"`) are not falsely flagged as high-budget research.

## Acceptance criteria

- [x] ScheduleService skips/fails user-created scheduled DMs when the creator is no longer in allowedUserIds or is blocked in AbuseGate, while local-operator schedules continue firing.
      Evidence: Added canRun predicate to ScheduleService (src/schedules.ts), AbuseGate.isBlocked (src/abuse-gate.ts), and application wiring (src/application.ts); verified in test/schedules.test.ts and test/application.test.ts
- [x] Scheduled DM delivery failures emit a structured operator_error log (component: schedules) without leaking message text.
      Evidence: ScheduleService.dispatch emits structured operator_error log (component: schedules, error_type only) on delivery failure without leaking message text; verified in test/schedules.test.ts
- [x] Prompts wrapped in triple backticks cannot bypass AbuseGate fan-out or isHighBudget checks, while pasted fenced code blocks containing >12 URLs or >5 mentions do not falsely trigger spam rejections.
      Evidence: Updated isSpam and isHighBudget in src/abuse-gate.ts so LINK/MENTION scan prose (exempting fenced code blocks) while fan-out and isHighBudget scan the full prompt; verified in test/abuse-gate.test.ts
- [x] Ordinary engineering prompts such as 'check every source file for X' pass AbuseGate without triggering high_budget or a cooldown strike.
      Evidence: Narrowed every-source regex in HIGH_BUDGET_PHRASES (src/abuse-gate.ts) to exclude code nouns (source file/module/directory/etc.); verified in test/abuse-gate.test.ts with AbuseGate.check confirming no high_budget rejection or strikes
- [x] Unit tests in test/abuse-gate.test.ts, test/schedules.test.ts, and test/application.test.ts pass alongside task check and task test.
      Evidence: bun test test/abuse-gate.test.ts test/schedules.test.ts test/application.test.ts (32 pass), task check (tsc --noEmit pass), task test (387 pass across 33 files), task check:staged (prettier + gitleaks pass)
