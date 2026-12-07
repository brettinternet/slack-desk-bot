---
id: SDB-65
title: Eliminate Pi narration concatenation and summarize long channel replies out-of-band
status: done
priority: high
labels: [performance, product]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/ea307a2dfd5aa53a6799ca57842e6259cb82ca7b"
created: 2026-12-07T17:22:05Z
updated: 2026-12-07T17:53:21Z
---

Two interacting behaviors inflate latency, token spend, and session context pollution on shared-channel replies:

1. **Intermediate narration concatenation**: `PiBackend.createResponseCollector()` (`src/pi-backend.ts:138-163`) appends every assistant `message_end` text block into an array and joins them with `\n\n`. When the model narrates intermediate tool calls, that narration leaks into Slack (contradicting `CHANNEL_REPLY_GUIDANCE`) and pushes replies over the 1,000-character `CHANNEL_REPLY_LIMIT`. Codex and Claude already return only the final assistant text.
2. **In-session revision turns**: When a shared-channel reply exceeds 1,000 characters, `QueuedAgentBackend.runWithRevisions()` (`src/agent.ts:302-329`) runs up to 2 extra full-context turns _inside the conversation session_ asking the model to summarize its own answer. Each revision re-sends the full thread history + tool outputs, keeps workspace/MCP/GitHub tools attached (only `request.context` is omitted), and permanently pollutes the session transcript with meta-prompts and summary turns.

Affected files: `src/pi-backend.ts`, `src/agent.ts`, `src/slack.ts`, `src/messages.ts`, `test/pi-backend.test.ts`, `test/agent.test.ts`, `test/slack.test.ts`, `test/messages.test.ts`.

Scope:

- Update `createResponseCollector()` in `src/pi-backend.ts` so intermediate tool-call narration is not concatenated into the final Slack reply (keeping the final non-empty assistant response, while preserving fallback text if the final step only called a side-effect tool and returned empty text).
- Replace in-session revision turns for channel overflow summarization with a single out-of-band, zero-tool summarization helper (passing only the overflowing response text, never appending meta-prompts to the conversation session and never exposing file/write/MCP tools during summarization).
- Preserve all existing `planChannelReply` fallback guarantees (`full-response.md` attachment, escape/mention validation, and honest fallback text if summarization or file upload fails).

## Acceptance criteria

- [x] Pi multi-step tool turns do not concatenate intermediate narration messages before tool calls into the final Slack reply; if the final turn after a side-effect tool is empty, the last non-empty assistant text is preserved.
      Evidence: Updated createResponseCollector() in src/pi-backend.ts to keep only the last non-empty assistant message (preserving fallback text when a final post-tool turn is empty); verified by test/pi-backend.test.ts.
- [x] Summarizing an over-1,000-character channel reply does not append revision prompts or summaries to the conversation's persisted session transcript and cannot invoke any tools.
      Evidence: Removed in-session revision turns from QueuedAgentBackend and ConversationCoordinator; added PiBackend.summarize() using SessionManager.inMemory() with noTools:'all', tools:[], and workspacePolicy(workspace, []); verified by test/pi-backend.test.ts and test/agent.test.ts.
- [x] Long channel replies still attach full-response.md with a <=1,000-char validated summary and fall back cleanly when summarization or upload fails.
      Evidence: SlackAgent.invokeAgent() calls summarizeChannelReply() out-of-band when needsChannelSummary() is true and feeds planChannelReply() with full detail so full-response.md attaches with a <=1,000-char escaped summary or falls back cleanly when summarization or upload fails; verified by test/messages.test.ts and test/slack.test.ts.
- [x] Updated unit tests in pi-backend, agent, slack, and messages pass alongside task check and task test.
      Evidence: Updated unit tests in test/pi-backend.test.ts, test/agent.test.ts, test/slack.test.ts, and test/messages.test.ts pass; task check (tsc + prettier), task check:staged (secret scan + prettier), and task test (378 pass, 0 fail across 32 files) all pass.
