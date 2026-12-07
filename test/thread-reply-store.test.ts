import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StructuredLog } from "../src/log.ts";
import { ThreadReplyStore } from "../src/thread-reply-store.ts";

describe("ThreadReplyStore", () => {
  test("persists addressed turns across restarts and expires them after a day", () => {
    const directory = mkdtempSync(join(tmpdir(), "slack-thread-replies-"));
    try {
      const path = join(directory, "pending.json");
      let now = 100_000;
      const store = new ThreadReplyStore(path, () => now);
      store.setOwner("C1:1", "U_BRETT");
      store.set("C1:1", "U_BRETT");
      expect(store.isOwner("C1:1", "U_CFB")).toBe(false);
      expect(store.expects("C1:1", "U_CFB")).toBe(false);
      const restarted = new ThreadReplyStore(path, () => now);
      expect(restarted.isOwner("C1:1", "U_BRETT")).toBe(true);
      expect(restarted.expects("C1:1", "U_BRETT")).toBe(true);
      now += 24 * 60 * 60 * 1_000;
      expect(new ThreadReplyStore(path, () => now).isOwner("C1:1", "U_BRETT")).toBe(false);
      expect(new ThreadReplyStore(path, () => now).expects("C1:1", "U_BRETT")).toBe(false);
      store.clear("C1:1");
      expect(new ThreadReplyStore(path, () => now).expects("C1:1", "U_BRETT")).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("keeps routing in memory when the state file cannot be written", () => {
    const directory = mkdtempSync(join(tmpdir(), "slack-thread-replies-"));
    try {
      const blocker = join(directory, "not-a-directory");
      writeFileSync(blocker, "occupied");
      const store = new ThreadReplyStore(join(blocker, "pending.json"));
      store.set("C1:1", "U_BRETT");
      expect(store.expects("C1:1", "U_BRETT")).toBe(true);
      store.clear("C1:1");
      expect(store.expects("C1:1", "U_BRETT")).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("quarantines corrupt persisted state and emits an operator_error log", () => {
    const directory = mkdtempSync(join(tmpdir(), "slack-thread-replies-"));
    const logs: StructuredLog[] = [];
    try {
      const path = join(directory, "pending.json");
      writeFileSync(path, "invalid json");
      const store = new ThreadReplyStore(path, Date.now, (entry) => logs.push(entry));
      expect(store.expects("C1:1", "U_BRETT")).toBe(false);
      expect(readdirSync(directory).some((name) => name.includes(".corrupt-"))).toBe(true);
      expect(logs).toEqual([
        expect.objectContaining({
          event: "operator_error",
          component: "slack",
          error_type: "CorruptThreadReplyStore",
          moved_to: expect.stringContaining(".corrupt-"),
        }),
      ]);
      store.set("C1:1", "U_BRETT");
      expect(new ThreadReplyStore(path).expects("C1:1", "U_BRETT")).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
