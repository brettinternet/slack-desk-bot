---
id: SDB-62
title: Cache GitHub PR reads, eliminate redundant gh subprocesses, and fix proxy/redirect parsing
status: done
priority: high
labels: [performance, reliability, github]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/8de45e9a63642b4a79ff14c06efa0df77c8268bb"
created: 2026-12-07T17:20:35Z
updated: 2026-12-07T17:53:16Z
---

GitHub PR reviews and watches have three high-impact efficiency, reliability, and capability defects:

1. **Redundant subprocesses & multi-MB re-downloads**: In `src/github-pr-tool.ts`, `action=files` and `action=diff` spawn 3 `gh` subprocesses per page (`pulls/{n}`, content, then `pulls/{n}` again for `assertUnchanged`). Paging a 6,000-line diff downloads the entire up-to-10 MB diff 4 times (12 subprocesses), and `action=file` re-fetches and base64-decodes up to 3 MB on every `startLine` page. In `src/github-automation-source.ts:26`, every 15-minute PR watch poll spawns an extra `repos/{o}/{r}` subprocess even though `pulls/{n}` already includes `base.repo`.
2. **Broken HTTP header parsing behind proxies/redirects**: `parseIncludedResponse()` in `src/github-client.ts:104-121` splits on the _first_ `\r\n\r\n`. Behind an `HTTPS_PROXY` (which emits `HTTP/1.1 200 Connection established\r\n\r\nHTTP/2 200 ...\r\n\r\n<body>`) or a 100/3xx preamble, it treats subsequent headers as the JSON body and fails with `invalid_response`.
3. **Missing CI diagnosis & commit context**: `github_pr` has no `commits` listing and does not fetch check-run annotations (`check-runs/{id}/annotations`), so reviewers only see generic check titles (e.g. `"Process completed with exit code 1"`) without failure locations/messages.

Affected files: `src/github-client.ts`, `src/github-pr-tool.ts`, `src/github-automation-source.ts`, `test/github-pr-tool.test.ts`, `test/github-automations.test.ts`.

Scope:

- Add a small, memory-bounded LRU cache inside `githubPrReader` keyed by immutable `(repo, headSha, ...)` for downloaded PR diffs and SHA-pinned file contents so subsequent `offset` / `startLine` pages serve from cache without extra `gh` calls (still enforcing `expectedHeadSha` / repository allowlist checks).
- Skip redundant `pulls/{n}` verification where the endpoint is already commit-SHA-pinned and `expectedHeadSha` is verified, and validate PR org ownership directly from `pulls/{n}` `base.repo` in `src/github-automation-source.ts`.
- Fix `parseIncludedResponse()` to skip proxy/informational `HTTP/...` header blocks cleanly and parse the final HTTP response block, while preserving fail-closed rejection on renamed/transferred repositories via `assertOrganizationRepository`.
- Add `commits` action and check-run annotation summaries (bounded and paginated) to `github_pr`.

## Acceptance criteria

- [x] Paging through a multi-page PR diff (action=diff with offset) or file (action=file with startLine) for the same headSha fetches the underlying GitHub diff/file once and serves subsequent pages from a bounded LRU cache.
      Evidence: Added BoundedLruCache (16MB/32 entries) in src/github-pr-tool.ts keyed by (repo, number, baseSha, headSha) for diffs and (repo, ref, path) for files; verified in test/github-pr-tool.test.ts that multi-page diff/file reads fetch once, skip assertUnchanged on diff cache hit, enforce expectedHeadSha, and evict LRU entries.
- [x] github-automation-source PR watches execute one gh api call per poll instead of two while still enforcing assertOrganizationRepository on base.repo.
      Evidence: Updated src/github-automation-source.ts so PR watches fetch repos/{owner}/{repo}/pulls/{number} in a single call and enforce assertOrganizationRepository(object(value.base).repo, fullName); verified in test/github-automations.test.ts.
- [x] parseIncludedResponse() correctly parses responses preceded by HTTPS proxy 'HTTP/1.1 200 Connection established' or 1xx/redirect header blocks, verified by unit tests.
      Evidence: Updated and exported parseIncludedResponse() in src/github-client.ts to skip HTTPS proxy 200 Connection established, 1xx, and 3xx preamble blocks without stripping HTTP-like bodies; verified by unit tests in test/github-automations.test.ts.
- [x] github_pr supports listing PR commits and retrieving bounded check-run annotations for failing checks, with input validation and completeness metadata.
      Evidence: Added action=commits and bounded failing check-run annotations (inline summaries in action=checks plus paginated checkRunId reads) with input validation and completeness metadata in src/github-pr-tool.ts; verified in test/github-pr-tool.test.ts.
- [x] test/github-pr-tool.test.ts, test/github-automations.test.ts, task check, and task test pass.
      Evidence: Verified bun test test/github-pr-tool.test.ts test/github-automations.test.ts (20 pass), task check (tsc + prettier), task check:staged, and task test (375 pass across 32 files) on commit bd3024d058daeb501ad62cbd8a67e87b65f94594.
