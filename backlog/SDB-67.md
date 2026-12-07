---
id: SDB-67
title: Preinstall ripgrep and fd in the Docker image and clean up container config
status: done
priority: medium
labels: [performance, ops]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/4918dfefd583a8187c532a40a075f47c8ef5019a"
created: 2026-12-07T17:22:05Z
updated: 2026-12-07T17:53:19Z
---

The container image in `Dockerfile` installs `ca-certificates`, `git`, and `gh`, but omits `ripgrep` (`rg`) and `fd-find` (`fd`). On the first Pi `grep` or `find` tool call inside a container, Pi's `ensureTool()` downloads `rg`/`fd` binaries from GitHub Releases at runtime into `/config/pi-agent/bin`, adding cold-start latency, mutating the mounted config volume, and failing in restricted-egress environments.

Additionally, `Dockerfile:33` runs `RUN bun -e "await import('./src/index.ts')"` as `root` before switching to `USER bun`, and `compose.yaml` does not pass through several documented optional settings from `.env.example` (such as `SLACK_AGENT_INSTRUCTIONS`, `SLACK_AGENT_INSTRUCTIONS_FILE`, and `SLACK_AGENT_TIMEOUT_MS`).

Affected files: `Dockerfile`, `compose.yaml`, `test/config-documents.test.ts`.

Scope:

- Install `ripgrep` and `fd-find` in `Dockerfile` (symlinking `/usr/bin/fdfind` to `/usr/local/bin/fd` so `fd` resolves on `PATH`).
- Move the `bun -e "await import('./src/index.ts')"` import check below `USER bun` so the smoke test runs with runtime user permissions.
- Pass documented optional settings cleanly in `compose.yaml` (without introducing non-empty defaults that break unset optional vars like `SLACK_AGENT_INSTRUCTIONS_FILE`) and update `test/config-documents.test.ts`.

## Acceptance criteria

- [x] Dockerfile installs ripgrep and fd-find and exposes both rg and fd on PATH for the bun user.
      Evidence: Dockerfile installs ripgrep and fd-find and symlinks /usr/bin/fdfind to /usr/local/bin/fd; verified with docker build + docker run as uid=1000(bun) resolving /usr/bin/rg (ripgrep 14.1.1) and /usr/local/bin/fd (fdfind 10.2.0)
- [x] The Dockerfile module-import smoke test executes after USER bun.
      Evidence: Moved RUN bun -e "await import('./src/index.ts')" below USER bun in Dockerfile; verified via docker build and test/config-documents.test.ts
- [x] compose.yaml passes optional documented runtime settings cleanly without breaking default startup when unset.
      Evidence: compose.yaml passes optional documented runtime settings with ${VAR:-} empty defaults; verified with docker compose config -q and loadConfig() test in test/config-documents.test.ts
- [x] test/config-documents.test.ts and task check + task test pass.
      Evidence: bun test test/config-documents.test.ts (7/7 pass), task check (tsc, prettier, check:config), task test (377/377 pass across 32 files), and task check:staged all pass
