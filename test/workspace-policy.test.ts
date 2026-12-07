import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createWorkspaceTools,
  filterSensitiveToolOutput,
  isPathInWorkspace,
  isSensitiveWorkspacePath,
  workspacePolicy,
} from "../src/workspace-policy.ts";

const workspace = process.cwd();
const temporaryDirectories: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("workspace policy", () => {
  test("blocks every tool outside the service allowlist", async () => {
    let toolCall: ((event: { toolName: string; input: unknown }) => unknown) | undefined;
    const policy = workspacePolicy(workspace, ["read"]);
    if (typeof policy === "function") throw new Error("Expected a named policy extension");
    await policy.factory({
      on: (eventName: string, handler: typeof toolCall) => {
        if (eventName === "tool_call") toolCall = handler;
      },
    } as never);

    expect(toolCall?.({ toolName: "read", input: { path: "README.md" } })).toBeUndefined();
    expect(toolCall?.({ toolName: "write", input: { path: "output.txt" } })).toEqual({
      block: true,
      reason: "Tool is not allowed for the Slack service: write",
    });
    expect(toolCall?.({ toolName: "extension_shell", input: {} })).toEqual({
      block: true,
      reason: "Tool is not allowed for the Slack service: extension_shell",
    });
  });

  test("allows existing and prospective paths inside the workspace", () => {
    expect(isPathInWorkspace("package.json", workspace)).toBe(true);
    expect(isPathInWorkspace("future/directory/file.ts", workspace)).toBe(true);
    expect(isPathInWorkspace(resolve(workspace, "src/index.ts"), workspace)).toBe(true);
  });

  test("blocks relative and absolute paths outside the workspace", () => {
    expect(isPathInWorkspace("../outside.txt", workspace)).toBe(false);
    expect(isPathInWorkspace("/etc/passwd", workspace)).toBe(false);
  });

  test("normalizes paths the same way Pi's tools do before checking them", () => {
    for (const path of ["~", "~/.ssh/id_rsa", "@~/.ssh/id_rsa", "file:///etc/passwd"]) {
      expect(isPathInWorkspace(path, workspace), path).toBe(false);
    }
    expect(isPathInWorkspace(`file://${resolve(workspace, "package.json")}`, workspace)).toBe(true);
    expect(isPathInWorkspace("@package.json", workspace)).toBe(true);
    expect(isSensitiveWorkspacePath("secrets\u00A0dir/.env", workspace)).toBe(true);
  });

  test("blocks documented sensitive paths and allows near-matches", () => {
    const sensitivePaths = [
      ".env",
      ".env.local",
      "nested/.env.production",
      "server.key",
      "certificates/client.pem",
      "identity.p12",
      ".ssh/config",
      ".git/config",
      ".git/hooks/pre-commit",
      ".aws/credentials",
      ".config/gcloud/application_default_credentials.json",
      ".docker/config.json",
      ".npmrc",
      "auth.json",
      ".codex/config.toml",
      ".claude/settings.json",
      ".pi/agent/auth.json",
      "Library/Keychains/login.keychain-db",
      "id_ed25519",
    ];
    for (const path of sensitivePaths) {
      expect(isSensitiveWorkspacePath(path, workspace), path).toBe(true);
      expect(isSensitiveWorkspacePath(resolve(workspace, path), workspace), path).toBe(true);
    }

    for (const path of [
      ".environment",
      "src/environment.ts",
      "server.key.test.ts",
      "id_ed25519.pub",
      "credentials.ts",
      ".gitignore",
      ".github/workflows/ci.yaml",
    ]) {
      expect(isSensitiveWorkspacePath(path, workspace), path).toBe(false);
    }
  });

  test("filters sensitive entries from recursive discovery tool results", () => {
    expect(
      filterSensitiveToolOutput(
        "grep",
        { path: "." },
        ".env:1: SECRET=:2: value\nsrc/index.ts:2: safe\nserver.key-2- private",
        workspace,
      ),
    ).toEqual({ text: "src/index.ts:2: safe", blocked: true });
    expect(
      filterSensitiveToolOutput(
        "find",
        { path: "." },
        ".env\nsrc/index.ts\ncertificates/client.pem",
        workspace,
      ),
    ).toEqual({ text: "src/index.ts", blocked: true });
    expect(
      filterSensitiveToolOutput("ls", { path: "." }, ".ssh/\nsrc/\n.env.example", workspace),
    ).toEqual({ text: "src/", blocked: true });
  });

  test("filters grep output reached through a benign symlink name", () => {
    const temporaryWorkspace = createTempDir("slack-agent-result-policy-");
    const secret = join(temporaryWorkspace, ".env");
    const alias = join(temporaryWorkspace, "settings");
    writeFileSync(secret, "SECRET=value");
    symlinkSync(secret, alias);

    expect(
      filterSensitiveToolOutput(
        "grep",
        { path: temporaryWorkspace },
        "settings:1: SECRET=value",
        temporaryWorkspace,
      ),
    ).toEqual({ text: "No matches found", blocked: true });
  });

  test("blocks aliases and prospective descendants of sensitive paths", () => {
    const temporaryWorkspace = createTempDir("slack-agent-sensitive-policy-");
    const nested = join(temporaryWorkspace, "nested");
    const secret = join(nested, ".env");
    const alias = join(temporaryWorkspace, "settings");
    mkdirSync(nested);
    writeFileSync(secret, "SECRET=value");
    symlinkSync(secret, alias);

    expect(isSensitiveWorkspacePath(alias, temporaryWorkspace)).toBe(true);
    expect(isSensitiveWorkspacePath(".ssh/future-key", temporaryWorkspace)).toBe(true);
  });

  test("blocks broken symlinks that point outside the workspace", () => {
    const temporaryWorkspace = createTempDir("slack-agent-policy-");
    const symlink = join(temporaryWorkspace, "escape");
    symlinkSync(join(tmpdir(), `slack-agent-missing-${randomUUID()}`), symlink);

    expect(isPathInWorkspace(symlink, temporaryWorkspace)).toBe(false);
  });

  test("blocks out-of-workspace symlinks in filterSensitiveToolOutput across grep, find, and ls", () => {
    const temporaryWorkspace = createTempDir("slack-agent-symlink-ws-");
    const outsideDir = createTempDir("slack-agent-symlink-outside-");
    const outsideFile = join(outsideDir, "outside.txt");
    writeFileSync(outsideFile, "OUTSIDE_SECRET=1\n");
    symlinkSync(outsideFile, join(temporaryWorkspace, "escape.txt"));
    symlinkSync(outsideDir, join(temporaryWorkspace, "escape-dir"));

    expect(
      filterSensitiveToolOutput(
        "grep",
        { path: "." },
        "escape.txt:1: OUTSIDE_SECRET=1",
        temporaryWorkspace,
      ),
    ).toEqual({ text: "No matches found", blocked: true });
    expect(
      filterSensitiveToolOutput(
        "find",
        { path: "." },
        "escape.txt\nescape-dir/",
        temporaryWorkspace,
      ),
    ).toEqual({ text: "No files found matching pattern", blocked: true });
    expect(
      filterSensitiveToolOutput("ls", { path: "." }, "escape.txt\nescape-dir/", temporaryWorkspace),
    ).toEqual({ text: "(empty directory)", blocked: true });
  });

  test("blocks sensitive filenames starting with '[', 'No ', or containing ':1: ' / '-1- '", async () => {
    const temporaryWorkspace = createTempDir("slack-agent-tricky-names-");
    writeFileSync(join(temporaryWorkspace, "[secret].key"), "SECRET_KEY=1\n");
    writeFileSync(join(temporaryWorkspace, "No secrets.pem"), "SECRET_PEM=1\n");
    writeFileSync(join(temporaryWorkspace, "a:1: b.key"), "SECRET_COLON=1\n");
    writeFileSync(join(temporaryWorkspace, "a-1- b.pem"), "SECRET_DASH=1\n");
    writeFileSync(join(temporaryWorkspace, "[notes].txt"), "PUBLIC_BRACKET=1\n");
    writeFileSync(join(temporaryWorkspace, "No issues.md"), "PUBLIC_NO=1\n");

    expect(
      filterSensitiveToolOutput(
        "find",
        { path: "." },
        "[secret].key\nNo secrets.pem\na:1: b.key\na-1- b.pem\n[notes].txt\nNo issues.md",
        temporaryWorkspace,
      ),
    ).toEqual({ text: "[notes].txt\nNo issues.md", blocked: true });
    expect(
      filterSensitiveToolOutput(
        "ls",
        { path: "." },
        "[secret].key\nNo secrets.pem\n[notes].txt\nNo issues.md",
        temporaryWorkspace,
      ),
    ).toEqual({ text: "[notes].txt\nNo issues.md", blocked: true });
    expect(
      filterSensitiveToolOutput(
        "grep",
        { path: "." },
        "a:1: b.key:1: SECRET_COLON=1\na-1- b.pem-1- SECRET_DASH=1\n[secret].key:1: SECRET_KEY=1\nNo secrets.pem:1: SECRET_PEM=1\n[notes].txt:1: PUBLIC_BRACKET=1",
        temporaryWorkspace,
      ),
    ).toEqual({ text: "[notes].txt:1: PUBLIC_BRACKET=1", blocked: true });

    const tools = new Map(
      createWorkspaceTools(temporaryWorkspace).map((tool) => [tool.name, tool]),
    );
    const grepResult = await tools
      .get("grep")!
      .execute("1", { pattern: "SECRET_" }, undefined, undefined, {
        cwd: temporaryWorkspace,
      } as never);
    expect((grepResult.content[0] as { text: string }).text).toBe("No matches found");

    const findResult = await tools
      .get("find")!
      .execute("2", { pattern: "*" }, undefined, undefined, { cwd: temporaryWorkspace } as never);
    const findLines = (findResult.content[0] as { text: string }).text.split("\n").sort();
    expect(findLines).toEqual(["No issues.md", "[notes].txt"]);

    const lsResult = await tools
      .get("ls")!
      .execute("3", {}, undefined, undefined, { cwd: temporaryWorkspace } as never);
    const lsLines = (lsResult.content[0] as { text: string }).text.split("\n").sort();
    expect(lsLines).toEqual(["No issues.md", "[notes].txt"]);
  });

  test("wrapped grep and find exclude sensitive files before reading without emitting an oracle", async () => {
    const temporaryWorkspace = createTempDir("slack-agent-no-oracle-");
    const outsideDir = createTempDir("slack-agent-no-oracle-outside-");
    const envPath = join(temporaryWorkspace, ".env");
    const unreadableEnv = join(temporaryWorkspace, ".env.unreadable");
    const awsDir = join(temporaryWorkspace, ".aws");
    mkdirSync(awsDir);
    writeFileSync(envPath, "TOP_SECRET=alpha123\n");
    writeFileSync(unreadableEnv, "UNREADABLE_SECRET=1\n");
    chmodSync(unreadableEnv, 0o000);
    writeFileSync(join(awsDir, "credentials"), "aws_secret_access_key=abc\n");
    writeFileSync(join(outsideDir, "outside.txt"), "OUTSIDE_TOKEN=xyz\n");
    symlinkSync(join(outsideDir, "outside.txt"), join(temporaryWorkspace, "escape.txt"));
    symlinkSync(envPath, join(temporaryWorkspace, "env-alias.txt"));
    writeFileSync(join(temporaryWorkspace, "public.txt"), "hello world\n");

    try {
      const tools = new Map(
        createWorkspaceTools(temporaryWorkspace).map((tool) => [tool.name, tool]),
      );
      const grep = tools.get("grep")!;
      const find = tools.get("find")!;
      const ls = tools.get("ls")!;
      const ctx = { cwd: temporaryWorkspace } as never;

      // Matching a sensitive file (even with glob: ".env") is indistinguishable from no match,
      // and .env.unreadable (0o000) is never opened so rg emits no permission error.
      const secretMatch = await grep.execute(
        "1",
        { pattern: "TOP_SECRET" },
        undefined,
        undefined,
        ctx,
      );
      const globProbe = await grep.execute(
        "2",
        { pattern: "TOP_SECRET", glob: ".env" },
        undefined,
        undefined,
        ctx,
      );
      const missMatch = await grep.execute(
        "3",
        { pattern: "DOES_NOT_EXIST" },
        undefined,
        undefined,
        ctx,
      );
      const awsMatch = await grep.execute(
        "4",
        { path: ".aws", pattern: "aws_secret_access_key" },
        undefined,
        undefined,
        ctx,
      );
      expect((secretMatch.content[0] as { text: string }).text).toBe("No matches found");
      expect((globProbe.content[0] as { text: string }).text).toBe("No matches found");
      expect((missMatch.content[0] as { text: string }).text).toBe("No matches found");
      expect((awsMatch.content[0] as { text: string }).text).toBe("No matches found");

      const findEnv = await find.execute("5", { pattern: ".env" }, undefined, undefined, ctx);
      const findMiss = await find.execute(
        "6",
        { pattern: "missing.xyz" },
        undefined,
        undefined,
        ctx,
      );
      const findAws = await find.execute(
        "7",
        { path: ".aws", pattern: "*" },
        undefined,
        undefined,
        ctx,
      );
      const findAll = await find.execute("8", { pattern: "*" }, undefined, undefined, ctx);
      expect((findEnv.content[0] as { text: string }).text).toBe("No files found matching pattern");
      expect((findMiss.content[0] as { text: string }).text).toBe(
        "No files found matching pattern",
      );
      expect((findAws.content[0] as { text: string }).text).toBe("No files found matching pattern");
      expect((findAll.content[0] as { text: string }).text).not.toContain(".env");
      expect((findAll.content[0] as { text: string }).text).not.toContain("escape.txt");
      expect((findAll.content[0] as { text: string }).text).not.toContain("env-alias.txt");
      expect((findAll.content[0] as { text: string }).text).toContain("public.txt");

      const lsRoot = await ls.execute("9", {}, undefined, undefined, ctx);
      expect((lsRoot.content[0] as { text: string }).text).not.toContain(".env");
      expect((lsRoot.content[0] as { text: string }).text).not.toContain("escape.txt");
      expect((lsRoot.content[0] as { text: string }).text).not.toContain("env-alias.txt");
      expect((lsRoot.content[0] as { text: string }).text).toContain("public.txt");
    } finally {
      chmodSync(unreadableEnv, 0o600);
    }
  });

  test("blocks macOS resolveReadPathAsync fallback variants for sensitive files and out-of-workspace symlinks", async () => {
    const temporaryWorkspace = createTempDir("slack-agent-macos-variants-");
    const outsideDir = createTempDir("slack-agent-macos-outside-");
    const secretFile = join(temporaryWorkspace, ".env");
    const outsideFile = join(outsideDir, "secret.txt");
    writeFileSync(secretFile, "SECRET=1\n");
    writeFileSync(outsideFile, "OUTSIDE=1\n");

    // 1. AM/PM narrow no-break space
    symlinkSync(outsideFile, join(temporaryWorkspace, "Screenshot 1\u202FAM.txt"));
    symlinkSync(secretFile, join(temporaryWorkspace, "Screenshot 1\u202FPM.txt"));
    // 2. Curly apostrophe
    symlinkSync(outsideFile, join(temporaryWorkspace, "d\u2019ecran.txt"));
    symlinkSync(secretFile, join(temporaryWorkspace, "o\u2019clock.txt"));
    // 3. NFD decomposed characters
    symlinkSync(outsideFile, join(temporaryWorkspace, "cafe\u0301.txt"));
    symlinkSync(secretFile, join(temporaryWorkspace, "re\u0301sume\u0301.txt"));
    // 4. Combined NFD + curly apostrophe
    symlinkSync(outsideFile, join(temporaryWorkspace, "d\u2019e\u0301cran.txt"));
    symlinkSync(secretFile, join(temporaryWorkspace, "l\u2019e\u0301tude.txt"));
    // Benign file reachable via fallback variant
    writeFileSync(join(temporaryWorkspace, "Screenshot 2\u202FAM.txt"), "safe screenshot\n");

    for (const outPath of [
      "Screenshot 1 AM.txt",
      "d'ecran.txt",
      "caf\u00E9.txt",
      "d'\u00E9cran.txt",
    ]) {
      expect(isPathInWorkspace(outPath, temporaryWorkspace), outPath).toBe(false);
    }
    for (const sensitivePath of [
      "Screenshot 1 PM.txt",
      "o'clock.txt",
      "r\u00E9sum\u00E9.txt",
      "l'\u00E9tude.txt",
    ]) {
      expect(isSensitiveWorkspacePath(sensitivePath, temporaryWorkspace), sensitivePath).toBe(true);
    }

    const readTool = createWorkspaceTools(temporaryWorkspace, ["read"])[0]!;
    const ctx = { cwd: temporaryWorkspace } as never;

    for (const blockedPath of [
      "Screenshot 1 AM.txt",
      "Screenshot 1 PM.txt",
      "d'ecran.txt",
      "o'clock.txt",
      "caf\u00E9.txt",
      "r\u00E9sum\u00E9.txt",
      "d'\u00E9cran.txt",
      "l'\u00E9tude.txt",
    ]) {
      await expect(
        readTool.execute("1", { path: blockedPath }, undefined, undefined, ctx),
      ).rejects.toThrow();
    }

    const allowed = await readTool.execute(
      "2",
      { path: "Screenshot 2 AM.txt" },
      undefined,
      undefined,
      ctx,
    );
    expect((allowed.content[0] as { text: string }).text).toBe("safe screenshot\n");
  });
});
