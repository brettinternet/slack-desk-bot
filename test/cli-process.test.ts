import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DEFAULT_MAX_JSONL_LINE_BYTES, runSandboxedJsonl } from "../src/cli-process.ts";

const temporaryDirectories: string[] = [];
const cleanupPids = new Set<number>();

afterEach(() => {
  for (const pid of cleanupPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  cleanupPids.clear();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitForPidFile(pidFile: string, timeoutMs = 2_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const parsed = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        cleanupPids.add(parsed);
        return parsed;
      }
    } catch {}
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for PID file ${pidFile}`);
}

async function waitForProcessExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await Bun.sleep(10);
  }
  return !isPidAlive(pid);
}

describe("runSandboxedJsonl", () => {
  test("terminates both the child and its spawned descendant on abort", async () => {
    const dir = mkdtempSync(join(tmpdir(), "slack-cli-tree-"));
    temporaryDirectories.push(dir);
    const pidFile = join(dir, "descendant.pid");
    const controller = new AbortController();
    const reason = new Error("aborted");

    const pending = runSandboxedJsonl({
      profile: "/dev/null",
      executable: "/bin/sh",
      arguments: [],
      cwd: dir,
      env: process.env,
      prompt: "",
      signal: controller.signal,
      spawnProcess: ((_command, _args, options) =>
        spawn("/bin/sh", ["-c", '/bin/sleep 30 & echo $! > "$1"; wait', "--", pidFile], {
          cwd: dir,
          stdio: ["pipe", "pipe", "pipe"],
          detached: options?.detached,
        })) as typeof spawn,
      onEvent: () => {},
      malformedOutputError: () => new Error("malformed"),
    });

    const descendantPid = await waitForPidFile(pidFile);
    expect(isPidAlive(descendantPid)).toBe(true);

    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(await waitForProcessExit(descendantPid)).toBe(true);
  });

  test("immediately terminates the spawned process when the signal is already aborted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "slack-cli-preabort-"));
    temporaryDirectories.push(dir);
    const controller = new AbortController();
    const reason = new Error("already-aborted");
    controller.abort(reason);

    let spawnedPid: number | undefined;
    const pending = runSandboxedJsonl({
      profile: "/dev/null",
      executable: "/bin/sleep",
      arguments: [],
      cwd: dir,
      env: process.env,
      prompt: "",
      signal: controller.signal,
      spawnProcess: ((_command, _args, options) =>
        spawn("/bin/sleep", ["30"], {
          cwd: dir,
          stdio: ["pipe", "pipe", "pipe"],
          detached: options?.detached,
        })) as typeof spawn,
      onSpawn: (child) => {
        spawnedPid = child.pid;
        if (spawnedPid) cleanupPids.add(spawnedPid);
      },
      onEvent: () => {},
      malformedOutputError: () => new Error("malformed"),
    });

    await expect(pending).rejects.toBe(reason);
    expect(spawnedPid).toBeGreaterThan(0);
    expect(await waitForProcessExit(spawnedPid!)).toBe(true);
  });

  test("parses lines up to the byte cap and rejects oversized JSONL lines while terminating the child", async () => {
    const events: Array<Record<string, unknown>> = [];
    const exactPayload = JSON.stringify({ type: "ok", value: "a".repeat(20) });

    // Exact cap across split chunks succeeds.
    await runSandboxedJsonl({
      profile: "/dev/null",
      executable: "/usr/bin/true",
      arguments: [],
      cwd: process.cwd(),
      env: {},
      prompt: "",
      maxLineBytes: Buffer.byteLength(exactPayload, "utf8"),
      spawnProcess: (() => {
        const child = new EventEmitter() as EventEmitter & {
          stdin: PassThrough;
          stdout: PassThrough;
          stderr: PassThrough;
          kill: () => boolean;
        };
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        child.stdin.once("finish", () => {
          queueMicrotask(() => {
            child.stdout.write(exactPayload.slice(0, 10));
            child.stdout.write(`${exactPayload.slice(10)}\r\n`);
            child.stdout.end();
            child.stderr.end();
            child.emit("close", 0, null);
          });
        });
        return child;
      }) as never,
      onEvent: (event) => events.push(event),
      malformedOutputError: () => new Error("oversized"),
    });
    expect(events).toEqual([{ type: "ok", value: "a".repeat(20) }]);

    // Line exceeding cap by 1 byte terminates the child and rejects with malformedOutputError.
    let killed = false;
    await expect(
      runSandboxedJsonl({
        profile: "/dev/null",
        executable: "/usr/bin/true",
        arguments: [],
        cwd: process.cwd(),
        env: {},
        prompt: "",
        maxLineBytes: 128,
        spawnProcess: (() => {
          const child = new EventEmitter() as EventEmitter & {
            stdin: PassThrough;
            stdout: PassThrough;
            stderr: PassThrough;
            kill: () => boolean;
          };
          child.stdin = new PassThrough();
          child.stdout = new PassThrough();
          child.stderr = new PassThrough();
          child.kill = () => {
            killed = true;
            queueMicrotask(() => {
              child.stdout.end();
              child.stderr.end();
              child.emit("close", null, "SIGTERM");
            });
            return true;
          };
          child.stdin.once("finish", () => {
            queueMicrotask(() => {
              // Stream chunks without a newline past the cap.
              child.stdout.write("x".repeat(64));
              child.stdout.write("x".repeat(65));
            });
          });
          return child;
        }) as never,
        onEvent: () => {},
        malformedOutputError: () => new Error("line too large"),
      }),
    ).rejects.toThrow("line too large");
    expect(killed).toBe(true);
  });

  test("enforces the default byte cap on unbounded stdout streams", async () => {
    let killed = false;
    await expect(
      runSandboxedJsonl({
        profile: "/dev/null",
        executable: "/usr/bin/true",
        arguments: [],
        cwd: process.cwd(),
        env: {},
        prompt: "",
        spawnProcess: (() => {
          const child = new EventEmitter() as EventEmitter & {
            stdin: PassThrough;
            stdout: PassThrough;
            stderr: PassThrough;
            kill: () => boolean;
          };
          child.stdin = new PassThrough();
          child.stdout = new PassThrough();
          child.stderr = new PassThrough();
          child.kill = () => {
            killed = true;
            queueMicrotask(() => {
              child.stdout.end();
              child.stderr.end();
              child.emit("close", null, "SIGTERM");
            });
            return true;
          };
          child.stdin.once("finish", () => {
            queueMicrotask(() => {
              const chunk = Buffer.alloc(64 * 1024, 0x61);
              let written = 0;
              while (!killed && written <= DEFAULT_MAX_JSONL_LINE_BYTES) {
                child.stdout.write(chunk);
                written += chunk.length;
              }
            });
          });
          return child;
        }) as never,
        onEvent: () => {},
        malformedOutputError: () => new Error("default cap exceeded"),
      }),
    ).rejects.toThrow("default cap exceeded");
    expect(killed).toBe(true);
  });
});
