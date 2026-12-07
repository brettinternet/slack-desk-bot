---
id: SDB-72
title: Fix operator CLI/IPC ergonomics, add automation CLI commands, and remove 256 KiB listing ceiling
status: done
priority: medium
labels: [product, cli]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/2dafdf26f18f5123efae55f23885116a0906d6fd"
created: 2026-12-07T17:22:08Z
updated: 2026-12-07T17:53:26Z
---

Local operator workflows across `slack-desk`, `LocalControlServer`, `ConversationCoordinator`, and `slack-desk-mcp` have several missing commands and friction bugs:

1. **No CLI management for watches/automations**: Schedules and abuse controls have full CLI commands, but operators cannot list, pause, resume, or cancel watches from `slack-desk` without editing `automations.json` on disk.
2. **Operator rate-limiting & exchange feedback (`src/conversation-coordinator.ts:103-119`, `src/agent.ts`)**: `LOCAL_OPERATOR_ID` goes through `QueuedAgentBackend` user rate limits, throttling an operator in `slack-desk attach`; cancelling an operator turn posts `"The local operator request failed."` to Slack; and `publishOperatorExchange()` silently swallows Slack posting failures with `Promise.allSettled`.
3. **256 KiB single-frame ceiling & client bugs (`src/local-client.ts:31, 58`, `src/local-control.ts`, `src/local-cli.ts:664`)**: `LocalClient` destroys the socket if any single response line exceeds 256 KiB (which breaks `slack-desk sessions` or `attach --history 100` as conversation history grows); `LocalClient.connect` hardcodes `"30 seconds"` regardless of `timeoutMs`; `slack-desk --socket <path> identities ...` fails to route; `src/local-cli.ts` duplicates `--socket` parsing across five functions; and `src/mcp-server.ts` `find_people` lacks the structured `isError` handling used by `send_dm`.

Affected files: `src/local-cli.ts`, `src/local-client.ts`, `src/local-control.ts`, `src/local-protocol.ts`, `src/conversation-coordinator.ts`, `src/agent.ts`, `src/mcp-server.ts`, `src/application.ts`, `test/local-cli.test.ts`, `test/local-control.test.ts`, `test/mcp-server.test.ts`, `README.md`.

Scope:

- Add `slack-desk automation list | pause <id> | resume <id> | cancel <id>` commands and corresponding `automation-*` local protocol requests wired to `AutomationService`.
- Exempt `LOCAL_OPERATOR_ID` from per-user rate limits in `QueuedAgentBackend`, distinguish operator cancellation from failure when publishing to Slack, and report Slack delivery failures back to the attached terminal.
- Support paginated/bounded `list` responses or raised/negotiated frame limits so `slack-desk sessions` and `attach --history 100` never abort with a frame-size error, format `LocalClient` timeout errors using the actual `timeoutMs`, consolidate `src/local-cli.ts` argument parsing into one subcommand router (fixing `--socket <path> identities ...`), and wrap `find_people` socket errors as MCP `isError` responses in `src/mcp-server.ts`.

## Acceptance criteria

- [x] slack-desk automation list, pause <id>, resume <id>, and cancel <id> work end-to-end over control.sock and are documented in --help and README.md.
      Evidence: Added automation-list/pause/resume/cancel protocol requests in src/local-protocol.ts, LocalControlServer dispatch in src/local-control.ts, Application wiring in src/application.ts, CLI commands and --help in src/local-cli.ts, README.md docs, and end-to-end tests in test/local-cli.test.ts and test/local-control.test.ts (commit 8916199).
- [x] LOCAL_OPERATOR_ID turns are exempt from user rate-limit errors, cancelled operator turns do not post a failure message to Slack, and failed Slack publication surfaces a warning to the operator.
      Evidence: Exempted LOCAL_OPERATOR_ID from rate limits in QueuedAgentBackend.consumeRateLimit (src/agent.ts), skipped Slack failure post on AgentCancelledError in ConversationCoordinator.runOperator, and emitted warning events on failed Slack publication in ConversationCoordinator.publishOperatorExchange rendered by ConversationEventFormatter (src/local-cli.ts); verified in test/agent.test.ts and test/local-control.test.ts (commit 8916199).
- [x] slack-desk sessions and attach --history 100 succeed cleanly even when total conversation metadata exceeds 256 KiB, LocalClient timeout errors reflect the configured timeoutMs, and slack-desk --socket <path> identities ... works through a single CLI parser.
      Evidence: Raised response frame/buffer limit to MAX_LOCAL_RESPONSE_BYTES (8 MiB) across src/local-protocol.ts, src/local-control.ts, and src/local-client.ts, formatted LocalClient timeout errors with configured timeoutMs, and consolidated src/local-cli.ts into a single parseArguments router supporting --socket <path> identities ...; verified in test/local-control.test.ts and test/local-cli.test.ts (commit 8916199).
- [x] mcp-server.ts find_people returns structured MCP isError tool results on socket failure instead of throwing raw JSON-RPC errors.
      Evidence: Wrapped find_people in src/mcp-server.ts to return structured MCP isError tool results on socket failure; verified in test/mcp-server.test.ts (commit 8916199).
- [x] Updated tests in local-cli, local-control, mcp-server, agent, and task check + task test pass.
      Evidence: Updated tests in test/local-cli.test.ts, test/local-control.test.ts, test/mcp-server.test.ts, and test/agent.test.ts; task check (tsc --noEmit + prettier --check), task check:staged, and task test (388 pass, 0 fail across 33 files) all pass (commit 8916199).
