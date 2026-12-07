---
id: SDB-71
title: Fix Slack catch-up missed-message bugs, thread reply heuristics, and DM denial handling
status: done
priority: high
labels: [reliability, slack]
refs:
    - "https://github.com/brettinternet/slack-desk-bot/commit/2f1fe146afadc3ea42385bc66a6b629d636d4a09"
created: 2026-12-07T17:22:07Z
updated: 2026-12-07T17:53:28Z
---

Several edge cases in Slack event handling, catch-up reconciliation, and Pi session listing cause dropped messages, false auto-replies, or silent auth failures:

1. **Catch-up silently drops messages (`src/slack.ts:448-596`)**:
    - When `uniqueTargets.length > maxHistoryRequests` (25), targets beyond #25 are skipped while `complete` remains `true`, advancing `store.markReconciled()` permanently past them.
    - For DMs and threads, `.slice(0, 1)` keeps only the very last raw message _before_ filtering with `catchUpCandidate()`, so a trailing unauthorized message or casual reply hides an unanswered request right above it.
    - `(message.reply_count ?? 0) > 0` skips missed channel `@bot` mentions if a colleague replied in the thread while the bot was offline.
    - `await this.respondWithinLimit()` runs sequentially in a loop, stalling catch-up and `markReconciled` for up to 30+ minutes when multiple messages were missed.
2. **`awaitsThreadReply` false positives (`src/messages.ts:103-110`)**: Testing raw `/\?/` on the last paragraph matches URL query strings (`https://example.com?foo=bar`) and code syntax (`foo?: string`, ternary `a ? b : c`), falsely enabling 24h no-mention auto-replies.
3. **Unauthorized DMs silently dropped (`src/slack.ts:369`)**: `registerMessageHandler()` returns silently for non-allowed DM senders with no denial reply, no `:no_entry:` reaction, and no `unauthorized` structured log—contradicting `app_mention` and `README.md`.
4. **Uncapped `chatOperation` retry sleep (`src/slack.ts:1084-1092`)**: `retryAfter` has no upper bound and ignores `this.stopping`, risking hung shutdowns on huge `Retry-After` values.
5. **Pi session listing & reset edge cases (`src/pi-backend.ts:306-314, 552-562`)**: One failed `entry.ready` promise fails `listConversations()` for all conversations (breaking catch-up and `slack-desk sessions`), and `reset()` leaks a freshly created `AgentSession` if archiving an uncached deleted session file throws.

Affected files: `src/slack.ts`, `src/messages.ts`, `src/pi-backend.ts`, `test/slack.test.ts`, `test/messages.test.ts`, `test/pi-backend.test.ts`.

Scope:

- Fix catch-up to filter candidate requests before taking the latest unanswered message per DM/thread, avoid advancing `markReconciled` past uninspected targets when hitting `maxHistoryRequests`, inspect threaded `@bot` mentions where the bot has not yet replied, and dispatch caught-up requests concurrently through the existing queue/concurrency limits.
- Strip URLs, inline code, and fenced code blocks before evaluating `awaitsThreadReply()` for `?`.
- Call `this.deny()` (with deduplication and `unauthorized` log) when an unauthorized user sends a direct message, while keeping shared-channel thread chatter from unauthorized users silent.
- Cap `chatOperation` retry-after sleep (e.g. 60s max) and abort early when `this.stopping` is set.
- Make `PiBackend.listConversations()` tolerate individual failed `entry.ready` entries and dispose `fresh` on error inside `PiBackend.reset()`.

## Acceptance criteria

- [x] Catch-up does not advance markReconciled past uninspected targets beyond maxHistoryRequests, catches unanswered DM/thread requests followed by non-request chatter, catches @bot channel mentions that received human thread replies while offline, and dispatches missed turns without blocking sequentially on each full LLM run.
      Evidence: Updated reconcileMissedMessages/catchUpCandidate in src/slack.ts to stop advancing markReconciled when maxHistoryRequests is reached, filter DM/thread candidates before picking the latest unanswered message, inspect threaded @bot mentions for bot replies, and dispatch caught-up turns concurrently. Verified by test/slack.test.ts catch-up tests.
- [x] awaitsThreadReply() returns false for trailing paragraphs whose only '?' appears inside a URL query string or inline/fenced code block, while still matching real questions.
      Evidence: Updated awaitsThreadReply() in src/messages.ts to strip fenced code blocks, inline code, and URLs before testing for '?' or reply-handing phrases. Verified in test/messages.test.ts.
- [x] Unauthorized DM senders receive the standard one-time denial + :no_entry: reaction + unauthorized structured log, while unauthorized non-mention channel thread messages remain silent.
      Evidence: Updated registerMessageHandler() in src/slack.ts to call acceptEvent() + deny() for unauthorized DMs while keeping unauthorized non-mention channel thread messages silent. Verified in test/slack.test.ts.
- [x] chatOperation caps retry-after delays and stops cleanly during shutdown.
      Evidence: Updated chatOperation() and stop() in src/slack.ts to cap retry-after sleep at 60s and abort retry timers cleanly on shutdown via stopController. Verified in test/slack.test.ts.
- [x] PiBackend.listConversations() skips failed cached session promises without failing all conversations, and PiBackend.reset() does not leak fresh sessions if archiving the previous file fails; task check + task test pass.
      Evidence: Updated PiBackend.listConversations() to skip rejected entry.ready promises and PiBackend.reset() to dispose fresh on archive/index errors in src/pi-backend.ts. Verified in test/pi-backend.test.ts; task check and task test (395 pass, 0 fail) pass.
