---
id: SDB-64
title: Fix git_inspect history-dump failures on large repos, buffer concatenation, and Pi tool-schema bloat
status: in-progress
priority: medium
labels: [performance, brokered]
created: 2026-12-07T17:22:04Z
updated: 2026-12-07T18:00:43Z
---

Brokered Git tooling and Pi tool registration currently degrade on medium/large repositories and burn unnecessary system-prompt tokens on every turn:

1. **Full-history `--name-only` dumps exceed 1 MiB**: In `src/brokered-commands.ts`, `contributors`, `identities`, `code_age`, `oldest_files`, and `contributor_trivia` call `historyCommits()` with `days = undefined`, running `git log --name-only` across the entire repository history into `MAX_CAPTURE_BYTES` (1 MiB) and crashing with a capture-limit error on real repositories. `contributors` and `identities` do not even use the file paths—`git shortlog -sn -e` outputs kilobytes instead of megabytes.
2. **Quadratic buffer copying**: `executeBrokeredCommand()` (`src/brokered-commands.ts:183`) and `LocalControlServer.receive()` (`src/local-control.ts:127`) call `Buffer.concat([current, chunk])` on every incoming `data` chunk instead of accumulating a chunk array and concatenating once.
3. **Pi tool-schema bloat and dead tools**: `PiBackend.createSession()` (`src/pi-backend.ts:436-447`) constructs `toolsForMode` twice and unconditionally registers `slack_thread_history` (even in DMs, where it throws) and `slack_manage_schedules` (even when schedules are unavailable). Meanwhile, `brokered` mode attaches 57 enum actions across `git_inspect`, `repo_fun` (fortune/weather/constellation/trivia), and `system_info` to every Pi prompt.

Affected files: `src/brokered-commands.ts`, `src/pi-backend.ts`, `src/local-control.ts`, `test/brokered-commands.test.ts`, `test/pi-backend.test.ts`, `test/local-control.test.ts`.

Scope:

- Rewrite `git_inspect` `contributors` and `identities` to use `git shortlog --summary --numbered --email HEAD` (without dumping `--name-only`), and add explicit commit bounds (`--max-count`) to `historyCommits()`, `fileAges()`, and `formatContributorTrivia()` so large repositories return bounded results instead of failing.
- Replace per-chunk `Buffer.concat` loops in `executeBrokeredCommand()` and `LocalControlServer.receive()` with chunk arrays concatenated when needed (keeping exact byte-cap enforcement).
- Register only conversation-applicable tools in `PiBackend.createSession()` (omit `slack_thread_history` for `dm:` conversations and `slack_manage_schedules` when schedules are not provided) and deduplicate the `toolsForMode` list between `createPiResources` and `createSession`.
- Gate `repo_fun` behind an explicit opt-in or remove novelty trivia schemas from the default brokered tool set to reduce per-turn token overhead.

## Acceptance criteria

- [ ] git_inspect contributors and identities use git shortlog instead of git log --name-only, and history-scanning actions enforce bounded --max-count limits that note truncation cleanly instead of hitting the 1 MiB capture failure.
- [ ] executeBrokeredCommand() and LocalControlServer.receive() accumulate chunks without quadratic per-chunk Buffer.concat while preserving exact MAX_CAPTURE_BYTES and MAX_LOCAL_FRAME_BYTES limits.
- [ ] PiBackend does not expose slack_thread_history in DM sessions or slack_manage_schedules when schedules are disabled, using a single source of truth for allowedTools.
- [ ] repo_fun novelty actions are no longer injected into every default brokered-mode turn unless explicitly enabled (or trimmed cleanly), and README/tests are updated accordingly.
- [ ] task check and task test pass.
