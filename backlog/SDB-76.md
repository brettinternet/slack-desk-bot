---
id: SDB-76
title: Decompose src/slack.ts and src/brokered-commands.ts monoliths
status: in-progress
priority: medium
labels: [architecture]
blocked_by: [SDB-59, SDB-64, SDB-65, SDB-66, SDB-68, SDB-71]
created: 2026-12-07T17:23:00Z
updated: 2026-12-07T18:14:49Z
---

Two files—`src/slack.ts` (1,893 lines) and `src/brokered-commands.ts` (1,972 lines)—account for ~28% of the entire `src/` tree and mix unrelated responsibilities, making security audits, targeted changes, and unit testing harder than necessary.

Depends on `SDB-59`, `SDB-64`, `SDB-65`, `SDB-66`, `SDB-68`, and `SDB-71` so behavioral and security fixes land cleanly before splitting modules.

Affected files: `src/slack.ts`, `src/brokered-commands.ts`, new focused submodules under `src/`, `test/slack.test.ts`, `test/brokered-commands.test.ts`.

Scope:

- Decompose `src/slack.ts` while keeping `SlackAgent` as a thin coordinator facade and keeping Slack transport independent from agent backends: separate catch-up reconciliation, reply formatting/mention-allowlist/upload delivery, DM sending + DM audit, and conversation/thread inspection into focused modules.
- Decompose `src/brokered-commands.ts` into focused modules: bounded subprocess executor, core `git_inspect` operations, host `system_info` (macOS + Linux), optional `repo_fun` (if retained), and Pi tool registration.
- Preserve existing public exports and test behavior without introducing unnecessary abstraction layers or indirection.

## Acceptance criteria

- [ ] src/slack.ts is split into focused submodules (catch-up, delivery/publishing, DM/audit, conversation inspection) with SlackAgent acting as a concise facade under ~500 lines.
- [ ] src/brokered-commands.ts is split into focused submodules (command runner, git inspection, system info, tool registration) with no single file exceeding ~500 lines.
- [ ] All existing public interfaces, exports, and Slack transport independence from agent backends are preserved.
- [ ] task check and the full task test suite pass with zero behavioral regressions.
