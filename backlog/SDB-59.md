---
id: SDB-59
title: Confine brokered Git execution against untrusted .git/config filters
status: in-progress
priority: high
labels: [security, brokered]
created: 2026-12-07T17:20:14Z
updated: 2026-12-07T17:58:15Z
---

`rawGit()` in `src/brokered-commands.ts` invokes `/usr/bin/git` unsandboxed as the service OS user with `-c safe.directory=<repo>`, which instructs Git to trust repo-local `.git/config`. Although `BASE_GIT_ARGUMENTS` disables `core.hooksPath`, `core.fsmonitor`, `diff.external`, and `credential.helper`, `git status` still executes repo-local `filter.<driver>.clean` and `filter.<driver>.process` commands declared in `.git/config` when referenced by `.gitattributes`. On an untrusted or nested checkout inside `SLACK_AGENT_CWD`, that grants arbitrary command execution as the service user with read access to `~/.pi/agent/auth.json`, `~/.config/slack-desk-bot/service.env`, and `control.sock`.

Additionally, `gitAuthors()` (`src/git-slack-identities.ts:192`) and `repositoryRoot()` (`src/identity-cli.ts:19`) invoke `/usr/bin/git -c safe.directory=*` without even the existing `BASE_GIT_ARGUMENTS` hardening, and `repo_health` (`src/brokered-commands.ts:1182`) passes an unvalidated upstream ref name to `rev-list` without a `--` separator.

Affected files: `src/brokered-commands.ts`, `src/seatbelt.ts`, `src/git-slack-identities.ts`, `src/identity-cli.ts`, `test/brokered-commands.test.ts`, `test/seatbelt.test.ts`, `test/git-slack-identities.test.ts`.

Scope:

- Neutralize or block executable `.git/config` filter/diff drivers cross-platform (e.g. inspect/override configured `filter.*`, `diff.*`, and `core.attributesFile` entries or refuse untrusted executable config keys before running Git commands; pass `--` before ref/path args in `repo_health`).
- On macOS, run brokered `/usr/bin/git` commands inside a minimal read-only, no-network Seatbelt sandbox that permits reading only the target repository (and git runtime binaries) and denies writes, network/Unix sockets, `$HOME`, and service credentials.
- Reuse the hardened Git invocation helper in `src/git-slack-identities.ts` and `src/identity-cli.ts` instead of raw `-c safe.directory=*`.

## Acceptance criteria

- [x] A test fixture repository with .gitattributes and a malicious [filter] clean/process command in .git/config cannot execute the filter command during git_inspect status or overview on both macOS and Linux.
      Evidence: Neutralized repo-local and included filter/diff/merge/credential/gpg/protocol config keys via git config --list --includes --null in src/brokered-commands.ts and verified with both macOS-sandboxed and unsandboxed (Linux-equivalent) executors in test/brokered-commands.test.ts (clean/process/included filters and '=' subsection refusal).
- [x] On macOS, brokered git subprocesses run under a read-only, no-network Seatbelt profile that blocks access to $HOME, service credentials, and control.sock.
      Evidence: Added gitSeatbeltProfile in src/seatbelt.ts and enforced it via /usr/bin/sandbox-exec for brokered git commands on macOS in executeBrokeredCommand; verified read-only repo confinement, write denial, and blocking of $HOME, service credentials, localhost TCP, and control.sock in test/seatbelt.test.ts.
- [x] git-slack-identities.ts and identity-cli.ts use hardened read-only Git arguments without safe.directory=* and repo_health validates or separates upstream ref arguments.
      Evidence: Reused runHardenedGit in src/git-slack-identities.ts (gitAuthors) and src/identity-cli.ts (repositoryRoot) without safe.directory=*, and validated/separated repo_health upstream refs with revision() and '--' in src/brokered-commands.ts; verified in test/git-slack-identities.test.ts and test/brokered-commands.test.ts.
- [x] All brokered-commands, seatbelt, and git-slack-identities tests pass alongside task check.
      Evidence: Passed bun test on test/brokered-commands.test.ts, test/seatbelt.test.ts, and test/git-slack-identities.test.ts (40 pass, 0 fail), task check (tsc + prettier), task check:staged, and full task test (457 pass, 0 fail across 34 files).
