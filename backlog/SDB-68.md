---
id: SDB-68
title: Add immediate Slack working acknowledgement reaction for active requests
status: done
priority: medium
labels: [product, ux]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/a05d8103af7a6128bb5f79a315034378f08d5084"
created: 2026-12-07T17:22:06Z
updated: 2026-12-07T17:54:25Z
---

`createRequestStatus()` in `src/slack.ts:1441-1451` currently has no-op `onQueued` and `onStarted` callbacks, leaving Slack users with complete silence for 1–5 minutes until the final answer posts. `docs/slack-agent-status-research.md` already identified a temporary reaction (such as `:eyes:` or `:hourglass_flowing_sand:`) as the zero-manifest-risk acknowledgement option because `reactions:write` is already granted.

Affected files: `src/slack.ts`, `test/slack.test.ts`, `README.md`.

Scope:

- Add a best-effort temporary acknowledgement reaction (e.g. `eyes`) on the inbound user message when an admitted agent turn begins (`onStarted`, or on admission before attachment ingestion), and remove it in a `finally` block on every exit path (success, error, cancellation, timeout, budget abort).
- Ensure reaction failures never block or fail request execution or delivery, and do not conflict with the failure `:x:` reaction or playful random workspace reaction added after completion.
- Document the active-request reaction briefly in `README.md`.

## Acceptance criteria

- [x] Admitted agent requests add a best-effort working reaction (e.g. eyes) to the triggering Slack message and remove it on success, failure, cancellation, and timeout.
      Evidence: Added startWorkingReaction() in src/slack.ts (4c52710) to add best-effort :eyes: on admitted requests and remove it in finally across success, failure, cancellation, timeout, budget abort, and delivery failure; verified by test/slack.test.ts.
- [x] Errors from reactions.add or reactions.remove never fail or delay request execution or reply delivery.
      Evidence: startWorkingReaction() invokes reactions.add and reactions.remove without awaiting them on the execution/delivery path via thunk-safe bestEffortSlackOperation(), and cleans up if a slow add resolves after completion; verified by 'never fails or delays execution or delivery when working reaction calls fail or hang' in test/slack.test.ts.
- [x] Denied, abuse-rejected, and capacity-dropped requests do not add or leave behind a working reaction.
      Evidence: Working reaction starts only in respondAdmitted() for admitted requests (excluding !status and !cancel); denied, abuse-rejected, capacity-dropped, and admission-rejected requests never enter respondAdmitted() and are verified in test/slack.test.ts.
- [x] Unit tests in test/slack.test.ts cover all exit paths and task check + task test pass.
      Evidence: test/slack.test.ts (73 pass) covers all exit paths, error/hang isolation, and non-admitted paths; task check (tsc --noEmit + prettier) and task test (442 pass across 33 files) and task check:staged all pass.
