---
id: SDB-66
title: Bound Slack caches, unify user directory lookups, and optimize dm audit
status: in-progress
priority: medium
labels: [performance, reliability]
created: 2026-12-07T17:22:05Z
updated: 2026-12-07T18:10:46Z
---

Slack directory caching and history lookups have unbounded memory growth, cache poisoning, duplicate API calls, and unnecessary full-history scans:

1. **Duplicate user caches & permanent failure poisoning**: `src/application.ts:174-187` (`findPeople`) and `src/backend-table.ts:34-37` (`GitSlackIdentityResolver`) each maintain separate 5-minute `loadSlackUsers()` caches. Meanwhile, `SlackAgent.userCache` (`src/slack.ts:288, 992-1007`) has no TTL or size bound and caches `{ id, name: id }` permanently if a single transient `users.info` call fails. `sendDirectMessage()` (`src/slack.ts:735, 744`) also calls `users.info` twice for an uncached recipient and forgets to reject `user.is_app_user` (unlike `loadSlackUsers`).
2. **Unbounded thread sets & mention pagination**: `SlackAgent.ownedChannelThreads` (`src/slack.ts:284`) grows without eviction for the lifetime of the process, and `explicitThreadUserMentions()` (`src/slack.ts:1657-1684`) paginates an entire thread with no page cap whenever an output contains an unapproved `<@U...>` mention.
3. **Full-epoch `dm audit` scan**: Running `slack-desk dm audit` without `--since` (`src/local-cli.ts:520-585`) paginates every DM channel and every DM thread all the way back to `oldest: "0"` just to retain the 100 most recent messages.

Affected files: `src/slack.ts`, `src/application.ts`, `src/backend-table.ts`, `src/git-slack-identities.ts`, `src/people-lookup.ts`, `src/local-cli.ts`, `test/slack.test.ts`, `test/local-cli.test.ts`.

Scope:

- Extract one shared, TTL-cached, size-bounded Slack user directory service injected into `SlackAgent`, `findPeople`, and `GitSlackIdentityResolver`.
- Never cache failed `users.info` fallbacks permanently, reuse the fetched user object in `sendDirectMessage()` (eliminating the double call), and reject `user.is_app_user` alongside `user.is_bot`.
- Bound `ownedChannelThreads` with a fixed-size LRU/FIFO cap and cap `explicitThreadUserMentions()` pagination (e.g. max 10 pages / 1,000 messages) so replies cannot trigger unbounded API loops.
- Optimize `auditDms()` in `recentOnly` mode to maintain a 100th-newest timestamp watermark and stop paginating a DM channel or thread once `latest` is older than that watermark.

## Acceptance criteria

- [x] A single shared Slack user directory/cache serves SlackAgent, findPeople, and GitSlackIdentityResolver with bounded size and TTL eviction.
      Evidence: Added SlackUserDirectory in src/slack-user-directory.ts with bounded LRU and TTL eviction, wired in src/application.ts into SlackAgent, findPeople, and GitSlackIdentityResolver (src/backend-table.ts, src/git-slack-identities.ts); verified by test/application.test.ts and test/git-slack-identities.test.ts
- [x] Transient users.info failures do not permanently poison userCache with raw user IDs; sendDirectMessage() performs at most one users.info call per recipient and rejects is_app_user accounts.
      Evidence: SlackAgent.resolveUser skips caching transient users.info failures; sendDirectMessage reuses cached/fetched user info (at most one users.info call per recipient) and rejects user.is_app_user alongside user.is_bot; verified in test/slack.test.ts
- [x] ownedChannelThreads is size-bounded and explicitThreadUserMentions() stops after a bounded page cap.
      Evidence: SlackAgent.ownedChannelThreads is LRU-bounded (default 1,000, configurable via maxOwnedChannelThreads) and explicitThreadUserMentions stops after MAX_EXPLICIT_MENTION_PAGES (10 pages); verified in test/slack.test.ts
- [x] auditDms() without --since stops paginating DM channels and threads once history is older than the 100th newest collected message, verified by unit tests.
      Evidence: auditDms() in src/local-cli.ts tracks the 100th-newest timestamp watermark in recentOnly mode, passes it as oldest to DM channel and thread requests, and stops channel/thread pagination once history is older than the watermark; verified in test/local-cli.test.ts
- [x] task check and task test pass.
      Evidence: task check (tsc --noEmit + prettier) and task test (499 pass, 0 fail across 34 files) and task check:staged all pass
