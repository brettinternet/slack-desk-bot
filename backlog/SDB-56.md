---
id: SDB-56
title: Harden Seatbelt confinement for Codex and Claude backends
status: done
priority: urgent
labels: [security, sandbox]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/dda999d9ccd0dd1cea45de87589d395fdc6377f2"
created: 2026-12-07T17:16:40Z
updated: 2026-12-07T17:53:24Z
---

Codex and Claude backends currently rely on `src/seatbelt.ts` as their host isolation boundary, but four defects undermine confinement:

1. **Self-modifiable policy and store files**: `sandbox.sb`, `settings.json`, and `conversations.json` are written once in the backend constructors (`src/claude-backend.ts`, `src/codex-backend.ts`) inside `this.home`, while Seatbelt grants `(allow file-write* (subpath home))`. Because `CLAUDE_CONFIG_DIR`/`CODEX_HOME`/`HOME` expose `this.home` to the child, a write to `sandbox.sb` or `settings.json` (e.g. Claude in `read-write` mode or a compromised CLI/tool) persists across turns and achieves full sandbox escape on the next spawn.
2. **Local control socket & IPC escalation**: `(allow network*)` permits `AF_UNIX` `connect()` (which Seatbelt gates on `network-outbound`, not `file-read-data`). Because `control.sock` sits at a predictable path under the same UID and `LocalControlServer` trusts any same-UID peer as `local-operator`, a sandboxed CLI can connect to `control.sock` to DM anyone as the bot, run prompts in other sessions, leave channels, modify schedules, or unblock/grant itself budgets. Broad `(allow network*)`, `(allow mach-lookup)`, and `(allow process*)` also expose localhost services, Docker/SSH sockets, launchd/Keychain Mach services, and host process signaling.
3. **Fragile `executableRoot` read allowance**: `src/seatbelt.ts` computes `dirname(dirname(realpathSync(options.executable)))` and excludes it from `confidentialRoots`. If `codex` or `claude` is installed directly in `~/bin/codex`, `executableRoot` resolves to `$HOME`, punching a hole straight through home-directory read isolation.
4. **Case-sensitive deny patterns on APFS**: `isSensitiveRelativePath` lowercases segments, but `sensitiveSeatbeltRegex` and `claudeSensitiveReadPermissions` in `src/sensitive-paths.ts` emit lowercase-only patterns, allowing mixed/uppercase filenames on disk or newly created `.ENV` / `Foo.KEY` files in `read-write` mode to bypass denies.

Affected files: `src/seatbelt.ts`, `src/sensitive-paths.ts`, `src/claude-backend.ts`, `src/codex-backend.ts`, `src/doctor.ts`, `test/seatbelt.test.ts`, `test/sensitive-paths.test.ts`, `test/claude-backend.test.ts`, `test/codex-backend.test.ts`.

Scope:

- Move `sandbox.sb`, `settings.json`, and `conversations.json` into a service-owned directory outside `this.home` (not writable by the sandboxed CLI), and regenerate/verify policy files before each spawn rather than once at startup.
- Deny `network-outbound` to Unix domain sockets outside explicitly required Claude runtime socket paths (specifically blocking `control.sock` and general user sockets); restrict localhost/LAN egress and tighten `mach-lookup`/`process*` to the minimal set Codex and Claude require without breaking real CLI execution.
- Restrict `executableRoot` to the resolved binary or validated install root and fail closed if it would broaden to `$HOME`, `/Users`, or `/`.
- Make `sensitiveSeatbeltRegex` and `claudeSensitiveReadPermissions` match case-insensitively across all sensitive rules.

## Acceptance criteria

- [x] sandbox.sb, settings.json, and conversations.json live outside the sandbox-writable backend home (or are write-denied in Seatbelt) and policy files are regenerated/verified before each run.
      Evidence: Moved sandbox.sb, settings.json, and conversations.json to service-owned backendServiceDir(home) outside sandbox-writable home; preparePolicyFiles() atomically regenerates and verifies policy files before every run. Verified by test/claude-backend.test.ts, test/codex-backend.test.ts, and test/doctor.test.ts (commit 449f004).
- [x] macOS Seatbelt tests prove a sandboxed process cannot overwrite its own profile/settings and cannot connect() to a same-UID Unix socket such as control.sock.
      Evidence: Real macOS sandbox-exec tests in test/seatbelt.test.ts prove sandboxed processes cannot overwrite sandbox.sb, settings.json, or conversations.json (while settings.json remains readable), cannot connect() to same-UID control.sock or 127.0.0.1, and can connect to explicit extraUnixSocketPaths (commit 449f004).
- [x] seatbeltProfile rejects or narrows executable paths whose derived install root would open $HOME, /Users, or /, verified by unit tests.
      Evidence: seatbeltProfile narrows executable paths whose derived install root would equal or enclose /Users/brett, /Users, /, dirname(workspace), or /private/tmp to (literal <resolved>) and rejects non-file executables; verified by unit and macOS sandbox-exec tests in test/seatbelt.test.ts (commit 449f004).
- [x] macOS Seatbelt and sensitive-path tests prove mixed/uppercase sensitive files (existing and newly created, e.g. .ENV, Server.KEY, Auth.json) are blocked for read and write.
      Evidence: sensitiveSeatbeltRegex/sensitiveSeatbeltRegexes and claudeSensitiveReadPermissions match case-insensitively via [aA] character classes; verified by test/sensitive-paths.test.ts and real macOS sandbox-exec read/write/create tests for .ENV, Server.KEY, Auth.json, .ENV.LOCAL, Fresh.KEY, and nested/AUTH.JSON in test/seatbelt.test.ts (commit 449f004).
- [x] Real Codex/Claude --version readiness checks and task check + task test continue to pass on macOS.
      Evidence: Real macOS sandbox-exec codex --version and claude --version tests pass under codexSandboxProfile/claudeSandboxProfile; task check and task test pass (406/406 tests, 0 failures) on macOS (commit 449f004).
