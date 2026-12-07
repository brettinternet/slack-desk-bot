---
id: SDB-70
title: Add streaming output budgets for Codex/Claude and rolling token/cost budgets
status: in-progress
priority: medium
labels: [product, reliability]
created: 2026-12-07T17:22:07Z
updated: 2026-12-07T18:04:32Z
---

Per-turn budget enforcement (`src/agent.ts:575-597`) has two cost-control blind spots:

1. **Post-hoc output budgeting on CLI backends**: `CodexBackend` (`src/codex-backend.ts:244-261`) and `ClaudeBackend` (`src/claude-backend.ts:276-288`) only invoke `observer.onOutput()` when a full assistant message completes, not while streaming. A runaway turn can generate hundreds of thousands of characters before `maxOutputCharacters` ever fires.
2. **No token or USD cost budgets**: `TurnBudget` limits tool calls, research calls, output characters, and wall time, but has no token or USD spend cap—neither per turn nor rolling hourly/daily per user—even though Pi already computes session cost (`session.getSessionStats().cost`) and CLI streams report token/cost usage. An allowed user can repeatedly run 60 large-file reads every minute indefinitely.

Affected files: `src/agent.ts`, `src/config.ts`, `src/abuse-gate.ts`, `src/pi-backend.ts`, `src/claude-backend.ts`, `src/codex-backend.ts`, `test/agent.test.ts`, `test/abuse-gate.test.ts`, `test/claude-backend.test.ts`, `test/codex-backend.test.ts`.

Scope:

- Enable incremental streaming output reporting for Claude (e.g. `--include-partial-messages` parsing `stream_event` text deltas) and Codex (incremental delta events where supported by the CLI) so `observer.onOutput()` aborts runaway generation mid-stream.
- Extend `AgentRunObserver` / `TurnBudget` with optional token/cost tracking (`onUsage`), feeding reported token/USD usage from Pi, Claude, and Codex into per-turn budget checks and a rolling per-user budget window in `AbuseGate` (with standard vs elevated tiers and operator exemption).
- Surface clear, non-sensitive budget-exceeded messages and reason codes without leaking prompts or internal thresholds.

## Acceptance criteria

- [x] ClaudeBackend (and CodexBackend where supported) reports incremental streamed output deltas to observer.onOutput() so output_budget aborts mid-response.
      Evidence: ClaudeBackend passes --include-partial-messages and reports stream_event text_delta chunks to observer.onOutput(); CodexBackend reports incremental item.updated/item.delta chunks without double-counting on completion; verified mid-response output_budget aborts in test/claude-backend.test.ts and test/codex-backend.test.ts (commit 8cc499b).
- [x] TurnBudget and AbuseGate enforce per-turn and rolling per-user token/cost limits for non-operator users, with elevated grants raising limits cleanly.
      Evidence: TurnBudget enforces optional maxTokens/maxCostUsd via budgetedObserver (token_budget/cost_budget) and AbuseGate enforces rolling hourly/daily per-user token/USD limits with remaining-budget clamping, usage_budget rejection, operator exemption, and elevated grants raising limits cleanly; verified in test/agent.test.ts and test/abuse-gate.test.ts (commit 8cc499b).
- [x] Pi, Claude, and Codex backends report available token/cost usage into the shared observer without breaking backends or providers that omit cost fields.
      Evidence: PiBackend (message_end), ClaudeBackend (assistant deduped by message.id + result delta), and CodexBackend (turn.completed) report available token/USD usage to observer.onUsage(), omitting costUsd cleanly when absent; wired into AbuseGate via SlackAgent and verified in test/pi-backend.test.ts, test/claude-backend.test.ts, and test/codex-backend.test.ts (commit 8cc499b).
- [x] Unit tests in agent, abuse-gate, claude-backend, and codex-backend pass alongside task check and task test.
      Evidence: Focused tests in agent, abuse-gate, claude-backend, codex-backend, and pi-backend (90/90 pass), task check (tsc, prettier, config-documents), task check:staged, and full task test (496/496 pass across 34 files) all passed on commit 8cc499b.
