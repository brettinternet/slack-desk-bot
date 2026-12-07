---
id: SDB-78
title: Expose request-scoped bot tools via internal MCP bridge for Claude and Codex feature parity
status: in-progress
priority: low
labels: [architecture, product]
blocked_by: [SDB-56, SDB-77]
created: 2026-12-07T17:23:01Z
updated: 2026-12-07T18:17:11Z
---

Today thread history, direct messaging, schedules, watches, GitHub PR reviews, brokered commands, and MCP context are all Pi-only because they are wired through Pi's `InlineExtension` API (`src/pi-backend.ts`). Both Claude Code (`--strict-mcp-config`) and Codex natively speak MCP, and this repository already depends on `@modelcontextprotocol/sdk`.

Depends on `SDB-56` (Seatbelt confinement hardening, especially Unix-socket isolation so sandboxed CLIs cannot reach `control.sock`) and `SDB-77` (shared CLI backend scaffolding).

Affected files: `src/backend-table.ts`, `src/pi-backend.ts`, `src/claude-backend.ts`, `src/codex-backend.ts`, `src/application.ts`, `src/config.ts`, `README.md`.

Scope:

- Design and implement an internal, per-request scoped MCP capability bridge hosted by the service (e.g. a per-run ephemeral Unix socket or per-turn authenticated loopback/stdio bridge explicitly allowlisted in that turn's Seatbelt profile, strictly isolated from `control.sock`).
- Expose the existing requester-scoped tool handlers (thread history, DM, schedules, automations, GitHub PRs, brokered inspection, MCP context) through that bridge so Claude Code and Codex can use the same policy-enforced capabilities as Pi without receiving raw Slack, GitHub, or upstream MCP credentials.
- Lift the Pi-only config restrictions in `src/config.ts` only for backend+feature combinations that enforce identical security boundaries and pass readiness checks; update `README.md` feature matrix.

## Acceptance criteria

- [ ] An ephemeral, turn-scoped internal MCP bridge exposes requester-scoped tools to Claude Code (and Codex where supported) without granting access to control.sock or service credentials.
- [ ] Per-request limits (DM count, schedule/automation caps, requester identity, repo allowlist, research/tool budget counting) are enforced identically across Pi and bridged CLI backends.
- [ ] macOS Seatbelt tests verify a bridged CLI can reach only its own turn-scoped capability endpoint and still cannot reach control.sock or other sessions' endpoints.
- [ ] README.md capability matrix, doctor readiness checks, and integration tests reflect the supported backend parity, and task check + task test pass.
