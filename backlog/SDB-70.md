---
id: SDB-70
title: Add streaming output budgets for Codex/Claude and rolling token/cost budgets
status: in-progress
priority: medium
labels: [product, reliability]
created: 2026-12-07T17:22:07Z
updated: 2026-12-07T17:54:35Z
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

- [ ] ClaudeBackend (and CodexBackend where supported) reports incremental streamed output deltas to observer.onOutput() so output_budget aborts mid-response.
- [ ] TurnBudget and AbuseGate enforce per-turn and rolling per-user token/cost limits for non-operator users, with elevated grants raising limits cleanly.
- [ ] Pi, Claude, and Codex backends report available token/cost usage into the shared observer without breaking backends or providers that omit cost fields.
- [ ] Unit tests in agent, abuse-gate, claude-backend, and codex-backend pass alongside task check and task test.
