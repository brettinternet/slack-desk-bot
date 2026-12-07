---
id: SDB-77
title: Deduplicate CLI backends and consolidate runtime schema validation
status: in-progress
priority: low
labels: [architecture]
blocked_by: [SDB-56, SDB-69, SDB-72]
created: 2026-12-07T17:23:00Z
updated: 2026-12-07T18:16:08Z
---

Two sources of maintenance drift have accumulated across the codebase:

1. **Duplicated CLI backend scaffolding**: `CodexBackend` (`src/codex-backend.ts`) and `ClaudeBackend` (`src/claude-backend.ts`) duplicate ~70% of their lifecycle logic (platform check, executable resolution, system-prompt capability detection, `ConversationStore` wiring, `hasConversation`, `listConversations`, `sessionCommand`, `dispose`), and `checkCodexReadiness` / `checkClaudeReadiness` in `src/doctor.ts` duplicate the same readiness pipeline.
2. **Dual schema libraries + hand-rolled validators**: `package.json` depends on both `typebox` (used by Pi tools) and `zod` (used in only one 94-line file, `src/mcp-server.ts`), while `local-protocol.ts`, `local-control.ts`, `mcp-context.ts`, `config.ts`, `schedules.ts`, `automations.ts`, and `abuse-gate.ts` contain hundreds of lines of manual `typeof` guards.

Depends on `SDB-56`, `SDB-69`, and `SDB-72` so Seatbelt, process-group cleanup, and protocol changes settle first.

Affected files: `src/codex-backend.ts`, `src/claude-backend.ts`, `src/doctor.ts`, `src/local-protocol.ts`, `src/local-control.ts`, `src/mcp-context.ts`, `src/mcp-server.ts`, `package.json`.

Scope:

- Extract a small shared helper/base for sandboxed CLI backends (executable lookup, store/mapping management, session commands, readiness probing, process disposal) shared by `CodexBackend`, `ClaudeBackend`, and `doctor.ts` without obscuring backend-specific flags or JSONL event parsing.
- Standardize runtime validation on one schema library (evaluate dropping `zod` if `@modelcontextprotocol/sdk` does not require it as a peer, or use one chosen library consistently for `local-protocol.ts` and config/store validation) to replace repetitive manual type guards.

## Acceptance criteria

- [x] Shared sandboxed CLI backend lifecycle and doctor readiness helpers eliminate duplicated boilerplate across codex-backend.ts, claude-backend.ts, and doctor.ts.
      Evidence: Extracted SandboxedCliBackend base class and helpers in src/cli-backend.ts (used by src/codex-backend.ts and src/claude-backend.ts) and shared checkCliReadiness helper in src/doctor.ts (commit e8c5b19).
- [x] Local protocol request/response validation and external config parsing use a consistent schema validator instead of ad-hoc hand-rolled typeof chains, with redundant schema dependency removed from package.json if not required by peer dependencies.
      Evidence: Standardized runtime validation on zod across src/local-protocol.ts, src/local-control.ts, src/mcp-context.ts, src/schedules.ts, src/automations.ts, src/abuse-gate.ts, and src/doctor.ts. Verified both zod (non-optional peer dep of @modelcontextprotocol/sdk) and typebox (used by 7 Pi tool definitions) are required in package.json (commit e8c5b19).
- [x] No behavior changes to Codex/Claude execution, error types, or local control protocol compatibility.
      Evidence: Preserved all Codex/Claude exports, error types, persisted store field schemas, flags, JSONL parsing, and local control protocol compatibility; verified via test/codex-backend.test.ts, test/claude-backend.test.ts, test/doctor.test.ts, and test/local-control.test.ts (commit e8c5b19).
- [x] task check and task test pass.
      Evidence: task check (tsc --noEmit, prettier --check, check:config) and task test (509 pass, 0 fail across 34 files) passed cleanly on commit e8c5b19.
