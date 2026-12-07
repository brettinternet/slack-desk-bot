---
id: SDB-60
title: Enforce startup credential-isolation checks, expand sensitive path rules, and harden LaunchAgent env loading
status: done
priority: high
labels: [security, config]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/cc267c5cc921a72d9d6fe3be2fd6029ceca7f7af"
created: 2026-12-07T17:20:34Z
updated: 2026-12-07T17:53:32Z
---

Three configuration and deployment safety checks are either doctor-only, incomplete, or execute configuration as shell code:

1. **Doctor-only credential overlap check**: `workspaceCredentialOverlap()` runs only in `src/doctor.ts`, never in `loadConfig()` or `startApplication()`. Skipping `task doctor` allows the service to start with `SLACK_AGENT_CWD` pointing at `$HOME` or containing service credentials. Additionally, `config.ts` checks `GH_CONFIG_DIR` only when explicitly set (missing default `~/.config/gh`), does not validate `SLACK_BOT_TOKEN` (`xoxb-`), `SLACK_APP_TOKEN` (`xapp-`), or `SLACK_ALLOWED_USER_IDS` (`^[UW][A-Z0-9]+$`) formats, and `doctor.ts` `isPortAvailable` hardcodes `127.0.0.1` instead of `config.healthHost`.
2. **Incomplete `SENSITIVE_PATH_RULES` (`src/sensitive-paths.ts`)**: Omits several high-value credential paths, including `gh/hosts.yml` / `.config/gh` (the app's own GitHub auth), `service.env`, `.git-credentials`, `.kube/config`, `.pgpass`, `.my.cnf`, `.terraform.d`, `*.tfstate`, `*.p8`, `*.jks`, and `*.keystore`.
3. **Shell execution of `service.env` in LaunchAgent (`scripts/install-launch-agent.ts:21`)**: The plist runs `/bin/zsh -lc "set -a; source service.env; set +a; exec mise exec -- hum ..."`, which sources user shell startup files (`~/.zprofile`/`~/.zshrc`) and executes `service.env` as arbitrary zsh code (breaking or executing unquoted `$`, backticks, or `;` in `SLACK_AGENT_INSTRUCTIONS`).

Affected files: `src/config.ts`, `src/application.ts`, `src/doctor.ts`, `src/sensitive-paths.ts`, `scripts/install-launch-agent.ts`, `test/config.test.ts`, `test/doctor.test.ts`, `test/sensitive-paths.test.ts`, `test/config-documents.test.ts`.

Scope:

- Move `workspaceCredentialOverlap()` (including default `~/.config/gh` when `SLACK_GITHUB_REPOS` is set) into shared validation called by both `startApplication()` (fail closed on startup) and `runDoctor()`.
- Validate Slack token prefixes (`xoxb-` / `xapp-`) and `SLACK_ALLOWED_USER_IDS` member ID format in `loadConfig()`, and make `isPortAvailable()` respect `config.healthHost`.
- Add the missing secret directories, basenames, suffixes, and extensions to `SENSITIVE_PATH_RULES`.
- Replace `/bin/zsh -lc "source service.env ..."` in `scripts/install-launch-agent.ts` with a non-shell-evaluating env loader (e.g. a small Bun entrypoint using `--env-file` or strict dotenv parser that execs `mise exec -- hum` directly) and configure LaunchAgent stdout/stderr log paths so pre-Hum startup failures are visible.

## Acceptance criteria

- [x] startApplication() fails closed if SLACK_AGENT_CWD contains $HOME, backend credential dirs, default ~/.config/gh (when GitHub is enabled), socket dir, or service.env.
      Evidence: startApplication() calls shared workspaceCredentialOverlap() before backend readiness/resource creation, failing closed on /Users/brett, backend credential dirs, default ~/.config/gh (when GitHub is enabled), socket dir, and service.env (verified by test/application.test.ts and test/doctor.test.ts).
- [x] loadConfig() rejects malformed Slack token prefixes and invalid SLACK_ALLOWED_USER_IDS entries, and doctor checks port availability against config.healthHost.
      Evidence: loadConfig() rejects malformed SLACK_BOT_TOKEN (xoxb-), SLACK_APP_TOKEN (xapp-), and invalid SLACK_ALLOWED_USER_IDS (^[UW][A-Z0-9]+$); runDoctor() and isPortAvailable()/probeRunningHealthServer() check config.healthHost (verified by test/config.test.ts and test/doctor.test.ts).
- [x] SENSITIVE_PATH_RULES blocks gh/hosts.yml, service.env, .git-credentials, .kube/config, .pgpass, .my.cnf, .terraform.d, *.tfstate, *.p8, *.jks, and *.keystore across Pi, Seatbelt, and Claude rules.
      Evidence: SENSITIVE_PATH_RULES blocks .config/gh, gh/hosts.yml, service.env, .git-credentials, .kube/config, .pgpass, .my.cnf, .terraform.d, *.tfstate, *.p8, *.jks, and *.keystore consistently across Pi, Seatbelt, and Claude formatters (verified by test/sensitive-paths.test.ts and test/seatbelt.test.ts).
- [x] launchAgentPlist() does not invoke /bin/zsh -lc or shell-source service.env; characters like $(...) or backticks in SLACK_AGENT_INSTRUCTIONS are loaded literally without shell evaluation.
      Evidence: launchAgentPlist() invokes scripts/launch-agent.ts via mise exec bun without /bin/zsh -lc or shell sourcing, configures StandardOutPath/StandardErrorPath, and loads service.env literally so $(...), backticks, and $VAR in SLACK_AGENT_INSTRUCTIONS are not evaluated (verified by test/config-documents.test.ts).
- [x] Updated unit tests in config, doctor, sensitive-paths, and config-documents pass with task check and task test.
      Evidence: task check (tsc --noEmit, prettier --check, test/config-documents.test.ts), task check:staged, and task test (466/466 tests across 33 files) all pass on commit 01282250572c607392b80c274d598e801fe4f348.
