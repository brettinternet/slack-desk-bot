---
id: SDB-57
title: Eliminate Pi workspace-policy secret oracle, symlink leak, and path-normalization drift
status: in-progress
priority: urgent
labels: [security, pi]
created: 2026-12-07T17:19:11Z
updated: 2026-12-07T17:59:41Z
---

Pi's workspace policy in `src/workspace-policy.ts` relies on post-hoc output filtering and incomplete path mirroring, leaving four concrete bypasses:

1. **Character-by-character secret oracle in `grep` and `find`**: `workspacePolicy` allows `rg --hidden` and `fd --hidden` to read sensitive files and then strips matching lines in `filterSensitiveToolOutput`. When all matches come from sensitive files, it returns `"Sensitive path results were blocked."` instead of `"No matches found"` / `"No files found matching pattern"`. Combined with unchecked `input.glob` (e.g. `glob: ".env"`), an attacker can probe non-gitignored sensitive files character-by-character via regex.
2. **Out-of-workspace symlink leak in `filterSensitiveToolOutput`**: Line 113 checks only `isSensitiveWorkspacePath(resolve(resultRoot, reportedPath), workspace)`, which returns `false` when `canonicalRelativePath` starts with `..` (outside workspace). It never calls `isPathInWorkspace`, so symlinks inside the workspace pointing outside (e.g. to `service.env` or `~/.ssh/id_rsa`) pass through `grep`/`find`/`ls` filtering.
3. **Brittle stdout parsing**: `grep` filtering uses `/^(.*?)(?::\d+: |-\d+- )/`, which extracts the wrong prefix if a filename or directory contains `:1: ` or `-1- `; `find`/`ls` filtering skips any line starting with `[` or `No `, letting sensitive filenames like `[secret].key` or `No secrets.pem` slip through.
4. **Path-normalization drift vs Pi's `read` tool**: Pi's `resolveReadPathAsync` retries four macOS fallback variants (narrow no-break space before `AM.`/`PM.`, NFD normalization, straight-to-curly apostrophe `'→’`, and NFD+curly) when the literal path does not exist. `toolPath()`/`canonicalTarget()` in `src/workspace-policy.ts` does not mirror those variants, so a symlink or sensitive file resolved only by a fallback escapes `lstatSync`/`realpathSync`.

Affected files: `src/workspace-policy.ts`, `src/pi-backend.ts`, `src/sensitive-paths.ts`, `test/workspace-policy.test.ts`, `test/pi-backend.test.ts`.

Scope:

- Enforce workspace containment and sensitive-path exclusions _before_ reading files by wrapping Pi's `read`, `grep`, `find`, and `ls` operations (or injecting ignore globs / custom `operations` that check `isPathInWorkspace(p) && !isSensitiveWorkspacePath(p)` on canonicalized paths without following out-of-workspace symlinks).
- Validate or reject `grep` `glob` / `find` `pattern` inputs where needed and ensure sensitive files are excluded from `rg`/`fd` traversal so sensitive files are never opened.
- Remove the `"Sensitive path results were blocked."` oracle message in favor of indistinguishable empty-result output (`"No matches found"` / `"No files found matching pattern"` / `"(empty directory)"`) and eliminate prefix-based line-skipping heuristics.
- Mirror all four `resolveReadPathAsync` macOS variants in `workspace-policy.ts` (or perform the policy check on the resolved path inside a wrapped `read` operation immediately before open).

## Acceptance criteria

- [x] grep and find exclude sensitive paths before reading and never emit a distinct oracle message distinguishing a match in a sensitive file from no matches.
      Evidence: Commit d983ce0: wrapped grep/find in src/workspace-policy.ts pass sensitivePathGlobs() exclusions after user globs (including partial suffix exclusions for subpaths like .aws) so rg/fd never open sensitive files, and return indistinguishable 'No matches found' / 'No files found matching pattern' output. Verified by chmod 000 .env.unreadable and glob: '.env' tests in test/workspace-policy.test.ts and test/pi-backend.test.ts.
- [x] filterSensitiveToolOutput (and wrapped grep/find/ls operations) block symlinks inside the workspace that resolve outside the workspace.
      Evidence: Commit d983ce0: filterSensitiveToolOutput and wrapped grep/find/ls operations check isAllowedWorkspacePath (isPathInWorkspace && !isSensitiveWorkspacePath) on canonicalized paths, blocking workspace symlinks resolving outside the workspace. Verified in test/workspace-policy.test.ts and test/pi-backend.test.ts.
- [x] Sensitive filenames starting with '[' or 'No ' or containing ':1: ' / '-1- ' are blocked across grep, find, and ls.
      Evidence: Commit d983ce0: filterSensitiveToolOutput removes prefix-based '[' and 'No ' skipping (stripping only exact trailing Pi notices) and checks all grep delimiter candidate prefixes against the filesystem/policy; wrapped grep/find/ls check exact paths before formatting. Verified for '[secret].key', 'No secrets.pem', 'a:1: b.key', and 'a-1- b.pem' across grep, find, and ls in test/workspace-policy.test.ts and test/pi-backend.test.ts.
- [x] Paths matching Pi's macOS resolveReadPathAsync fallback variants (AM/PM space, NFD, curly quote) cannot read sensitive files or out-of-workspace symlinks.
      Evidence: Commit d983ce0: src/workspace-policy.ts mirrors all four Pi resolveReadPathAsync macOS fallback variants (AM/PM narrow no-break space, NFD, curly apostrophe, NFD+curly) in isPathInWorkspace/isSensitiveWorkspacePath and enforces assertAllowedWorkspacePath inside wrapped read operations immediately before open. Verified for all four variants against sensitive targets and out-of-workspace symlinks in test/workspace-policy.test.ts and test/pi-backend.test.ts.
- [x] Regression tests in test/workspace-policy.test.ts and test/pi-backend.test.ts pass alongside task check and task test.
      Evidence: Commit d983ce0: bun test test/workspace-policy.test.ts (13 pass), bun test test/pi-backend.test.ts (32 pass), task check:staged, task check (tsc --noEmit + prettier), and task test (451 pass, 0 fail across 33 files) all pass.
