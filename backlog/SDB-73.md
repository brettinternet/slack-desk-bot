---
id: SDB-73
title: Expand macOS CI test coverage, reconcile README drift, and track patch debt
status: in-progress
priority: medium
labels: [ci, docs]
created: 2026-12-07T17:22:08Z
updated: 2026-12-07T18:10:01Z
---

Three maintenance and verification gaps leave macOS regressions and documentation contradictions undetected:

1. **Narrow macOS CI job (`.github/workflows/ci.yaml`)**: The `macos-latest` job runs only `bun test test/seatbelt.test.ts`. APFS case-sensitivity, macOS `system_info` commands, and macOS Seatbelt-backed CLI backend tests (`test/workspace-policy.test.ts`, `test/sensitive-paths.test.ts`, `test/codex-backend.test.ts`, `test/claude-backend.test.ts`, `test/brokered-commands.test.ts`) are never exercised on macOS in CI.
2. **Contradictory `README.md` documentation**:
    - Line 55 states Pi's extensions, skills, and prompt templates are not loaded (`noExtensions: true`), while line 397 states "User-level Pi extensions in `~/.pi/agent` run as trusted code."
    - Line 392 states "Blocked paths: `.env*` (not templates)", while `isSensitiveRelativePath` blocks `.env.*` including `.env.example` (explicitly asserted in `test/workspace-policy.test.ts:110`).
    - Line 411 tells contributors to wire new backends in `src/application.ts` instead of `src/backend-table.ts`.
3. **Undocumented `@slack/socket-mode` patch debt**: `package.json` pins `patches/@slack%2Fsocket-mode@3.2.0.patch` + `undici-real` to work around a Bun WebSocket/undici compatibility issue without a recorded removal condition or smoke check.

Affected files: `.github/workflows/ci.yaml`, `README.md`, `test/config-documents.test.ts`, `package.json`, `patches/@slack%2Fsocket-mode@3.2.0.patch`.

Scope:

- Expand the `macos-latest` CI job in `.github/workflows/ci.yaml` (and its assertion in `test/config-documents.test.ts`) to run `test/seatbelt.test.ts`, `test/workspace-policy.test.ts`, `test/sensitive-paths.test.ts`, `test/codex-backend.test.ts`, `test/claude-backend.test.ts`, and `test/brokered-commands.test.ts`.
- Reconcile the three `README.md` contradictions against actual code behavior and verify every durable state path documented in `README.md`.
- Test whether current Bun + `@slack/socket-mode` still requires `patches/@slack%2Fsocket-mode@3.2.0.patch` + `undici-real`; remove the patch if resolved upstream, or document the exact Bun/SocketMode removal criterion in code/docs.

## Acceptance criteria

- [x] .github/workflows/ci.yaml runs seatbelt, workspace-policy, sensitive-paths, codex-backend, claude-backend, and brokered-commands tests on macos-latest, verified by test/config-documents.test.ts.
      Evidence: Commit a36797b expands .github/workflows/ci.yaml macos-latest job to run test/seatbelt.test.ts, test/workspace-policy.test.ts, test/sensitive-paths.test.ts, test/codex-backend.test.ts, test/claude-backend.test.ts, and test/brokered-commands.test.ts (169/169 passing locally on macOS), verified by test/config-documents.test.ts.
- [x] README.md accurately matches code for Pi extension loading (noExtensions: true), .env* blocking (including templates unless explicitly changed), backend registration (src/backend-table.ts), and state file locations.
      Evidence: Commit a36797b reconciles README.md against code: Security notes noExtensions: true (matching src/pi-backend.ts) and .env/.env.* including templates (matching src/sensitive-paths.ts), Development points backend registration to src/backend-table.ts, and Abuse/Backup sections document resolveStateDir paths (socket dir or ~/.local/state/slack-desk-bot/ on Linux with XDG_RUNTIME_DIR) and Codex/Claude <home>.service/conversations.json.
- [x] @slack/socket-mode patch + undici-real necessity is verified on the pinned Bun version and either cleanly removed or documented with an explicit upstream removal condition.
      Evidence: Verified on pinned Bun 1.4.4 via test/config-documents.test.ts: Bun built-in undici now handles ping/pong diagnostics channels but still ignores custom WebSocket { dispatcher } Agent({ connect }) hooks (capturedSocket: false vs true on undici-real), which SlackWebSocket uses to capture and destroy stalled peer sockets. Patch + undici-real retained and explicit removal condition documented in README.md and asserted in test/config-documents.test.ts.
- [x] task check and task test pass.
      Evidence: task check:staged, task check (tsc --noEmit, prettier --check, test/config-documents.test.ts), and task test (504 pass, 0 fail across 34 files) all passed on commit a36797b.
