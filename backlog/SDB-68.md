---
id: SDB-68
title: Add immediate Slack working acknowledgement reaction for active requests
status: in-progress
priority: medium
labels: [product, ux]
created: 2026-12-07T17:22:06Z
updated: 2026-12-07T17:47:46Z
---

`createRequestStatus()` in `src/slack.ts:1441-1451` currently has no-op `onQueued` and `onStarted` callbacks, leaving Slack users with complete silence for 1–5 minutes until the final answer posts. `docs/slack-agent-status-research.md` already identified a temporary reaction (such as `:eyes:` or `:hourglass_flowing_sand:`) as the zero-manifest-risk acknowledgement option because `reactions:write` is already granted.

Affected files: `src/slack.ts`, `test/slack.test.ts`, `README.md`.

Scope:

- Add a best-effort temporary acknowledgement reaction (e.g. `eyes`) on the inbound user message when an admitted agent turn begins (`onStarted`, or on admission before attachment ingestion), and remove it in a `finally` block on every exit path (success, error, cancellation, timeout, budget abort).
- Ensure reaction failures never block or fail request execution or delivery, and do not conflict with the failure `:x:` reaction or playful random workspace reaction added after completion.
- Document the active-request reaction briefly in `README.md`.

## Acceptance criteria

- [ ] Admitted agent requests add a best-effort working reaction (e.g. eyes) to the triggering Slack message and remove it on success, failure, cancellation, and timeout.
- [ ] Errors from reactions.add or reactions.remove never fail or delay request execution or reply delivery.
- [ ] Denied, abuse-rejected, and capacity-dropped requests do not add or leave behind a working reaction.
- [ ] Unit tests in test/slack.test.ts cover all exit paths and task check + task test pass.
