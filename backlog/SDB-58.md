---
id: SDB-58
title: Remove untrusted workspace auto-discovery for MCP config
status: in-progress
priority: urgent
labels: [security, mcp]
created: 2026-12-07T17:20:14Z
updated: 2026-12-07T17:22:16Z
---

`pi-backend.ts` explicitly marks the repository workspace as untrusted (`projectTrusted: false`) and blocks `.pi/` extensions, settings, and prompts. However, `loadMcpConfig()` in `src/mcp-context.ts` still auto-discovers `$SLACK_AGENT_CWD/.slack-desk-bot/mcp.json` ahead of `~/.config/slack-desk-bot/mcp.json` whenever `SLACK_AGENT_MCP_CONFIG_FILE` is unset.

Because `mcp.json` controls arbitrary HTTPS/loopback `url` endpoints and an arbitrary `tokenFile` path outside `SLACK_AGENT_CWD`, checking out an untrusted repository or branch containing `.slack-desk-bot/mcp.json` lets it inject untrusted MCP tools and exfiltrate any single-line host secret file outside the workspace via the `Authorization: Bearer` header on startup or `task doctor`.

Affected files: `src/mcp-context.ts`, `src/config.ts`, `README.md`, `docs/mcp-linear.md`, `.env.example`, `test/mcp-context.test.ts`, `test/config.test.ts`.

Scope:

- Remove `$SLACK_AGENT_CWD/.slack-desk-bot/mcp.json` auto-discovery from `loadMcpConfig()`; load MCP config only from explicit `SLACK_AGENT_MCP_CONFIG_FILE` (still rejected if inside `SLACK_AGENT_CWD`) or `~/.config/slack-desk-bot/mcp.json`.
- Validate tokens read from `tokenFile` to reject embedded CR/LF/control characters and bound token size before attaching them to HTTP headers.
- Update `README.md`, `docs/mcp-linear.md`, and `.env.example` to document the operator-owned config locations and remove references to workspace `.slack-desk-bot/mcp.json`.

## Acceptance criteria

- [ ] loadMcpConfig() ignores .slack-desk-bot/mcp.json inside SLACK_AGENT_CWD and rejects any SLACK_AGENT_MCP_CONFIG_FILE path that resolves inside SLACK_AGENT_CWD.
- [ ] MCP token files containing newlines/control characters or exceeding a reasonable byte limit fail validation before making outbound HTTP requests.
- [ ] README.md, docs/mcp-linear.md, and .env.example reflect only SLACK_AGENT_MCP_CONFIG_FILE and ~/.config/slack-desk-bot/mcp.json.
- [ ] Unit tests in test/mcp-context.test.ts and test/config.test.ts verify untrusted workspace mcp.json is never loaded, and task check + task test pass.
