---
id: SDB-50
title: Run approved project tasks in a command sandbox
status: draft
created: 2026-12-07T16:18:17Z
updated: 2026-12-07T16:18:42Z
---

Fixed Git and host-inspection operations answer questions but cannot run the repository's own checks. The agent should be able to validate work through operator-approved project entrypoints without receiving a general shell, arbitrary executable selection, or access to service credentials.

Depends on SDB-049 brokered inspection commands.

Scope:

- Add an explicit configuration allowlist of project task names, initially supporting exact Task targets such as `check`, `test`, and `lint`; do not accept free-form arguments, environment assignments, shell operators, or executable paths.
- Execute each target in a separate macOS Seatbelt child process with no inherited service environment, no backend/session home access, no network by default, a dedicated temporary `HOME`/`TMPDIR`, bounded output, a deadline, and cancellation that terminates the process tree.
- In read-only mode, deny workspace writes and document that tasks requiring build artifacts or caches may fail. In read-write mode, permit non-sensitive workspace writes while continuing to deny `.git`, credentials, keys, and out-of-workspace paths.
- Treat project task definitions and everything they launch as untrusted code. The process sandbox, not command spelling or prompt instructions, is the security boundary.
- Start with Pi. Add backend parity only where the same effective policy can be independently enforced; unsupported combinations must fail readiness rather than silently broaden access.

## Acceptance criteria

- [ ] Configuration and doctor output show the effective approved targets and reject malformed, duplicate, or unsupported entries.
- [ ] Integration tests demonstrate an approved target succeeding and an unapproved target being rejected before process creation.
- [ ] macOS security tests prove that task code cannot read service/backend credentials, sensitive workspace paths, or outside files; cannot use the network; and cannot write the workspace in read-only mode.
- [ ] Timeout, cancellation, output-flood, symlink, subprocess, and attempted environment-leak tests pass, and logs contain no command output or secrets.
- [ ] README explains the trust model, read-only limitations, and how to enable the smallest useful target set.
