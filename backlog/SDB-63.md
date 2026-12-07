---
id: SDB-63
title: Pool MCP context sessions and share one McpContextProvider instance
status: in-progress
priority: medium
labels: [performance, mcp]
created: 2026-12-07T17:20:36Z
updated: 2026-12-07T18:00:07Z
---

`McpContextProvider` in `src/mcp-context.ts` currently has heavy per-call and startup overhead:

1. **Triple instantiation**: `src/backend-table.ts` creates one `McpContextProvider` in `checkReady()` (calling `catalog()`), a second in `create()` for `PiBackend` (which runs `catalog()` again on first session creation), and `src/application.ts:149` creates a third for `linearIssueSource`.
2. **No connection/session reuse**: `McpContextProvider.invoke()` calls `connect()` (new `StreamableHTTPClientTransport` + MCP `initialize` handshake), executes one `callTool`, and immediately closes the connection on every single tool call, while calling synchronous `readFileSync(server.tokenFile)` on the event loop every time.

Affected files: `src/mcp-context.ts`, `src/backend-table.ts`, `src/application.ts`, `test/mcp-context.test.ts`, `test/application.test.ts`.

Scope:

- Create one shared `McpContextProvider` instance in `startApplication()` (when `config.mcp` is configured) and pass it into readiness checking, `PiBackend`, and `linearIssueSource`, closing pooled connections during `disposeRuntime()`.
- Reuse one active Streamable HTTP MCP connection per configured server with idle timeout eviction and automatic reconnect-once on closed/stale transport errors (never blindly retrying non-read-only calls if unsure—reconnecting only before/on transport setup or when safely retryable).
- Cache `tokenFile` contents asynchronously keyed by mtime/size (or reload cleanly when changed) instead of blocking the event loop with `readFileSync` on every call.

## Acceptance criteria

- [x] startApplication() constructs at most one McpContextProvider and reuses its discovered catalog across readiness check, PiBackend, and Linear automations.
      Evidence: startApplication() creates at most one McpContextProvider and passes it to BACKENDS.checkReady, PiBackend via createBackend/defaultBackend, and linearIssueSource (src/application.ts, src/backend-table.ts); verified by test/application.test.ts.
- [ ] Consecutive MCP tool calls against the same server reuse the existing Streamable HTTP client session instead of running connect/initialize/close per call, and recover cleanly after an idle close or broken connection.
- [ ] Token file reading does not synchronously block on every tool invocation, and pooled MCP clients are closed cleanly during application shutdown.
- [ ] Unit tests in test/mcp-context.test.ts and test/application.test.ts verify session reuse, reconnect, and shutdown cleanup, and task check + task test pass.
