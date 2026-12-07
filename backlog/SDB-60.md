---
id: SDB-60
title: Enforce startup credential-isolation checks, expand sensitive path rules, and harden LaunchAgent env loading
status: in-progress
priority: high
labels: [security, config]
created: 2026-12-07T17:20:34Z
updated: 2026-12-07T17:45:00Z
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

- [ ] startApplication() fails closed if SLACK_AGENT_CWD contains $HOME, backend credential dirs, default ~/.config/gh (when GitHub is enabled), socket dir, or service.env.
- [ ] loadConfig() rejects malformed Slack token prefixes and invalid SLACK_ALLOWED_USER_IDS entries, and doctor checks port availability against config.healthHost.
- [ ] SENSITIVE_PATH_RULES blocks gh/hosts.yml, service.env, .git-credentials, .kube/config, .pgpass, .my.cnf, .terraform.d, *.tfstate, *.p8, *.jks, and *.keystore across Pi, Seatbelt, and Claude rules.
- [ ] launchAgentPlist() does not invoke /bin/zsh -lc or shell-source service.env; characters like $(...) or backticks in SLACK_AGENT_INSTRUCTIONS are loaded literally without shell evaluation.
- [ ] Updated unit tests in config, doctor, sensitive-paths, and config-documents pass with task check and task test.
