import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { prepareTextPrompt } from "./agent-prompt.ts";
import { runSandboxedJsonl, terminateProcessTree } from "./cli-process.ts";
import { ConversationStore } from "./conversation-store.ts";
import { resolveBackendServiceDir, seatbeltProfile, writeVerifiedPolicyFile } from "./seatbelt.ts";
import { claudeSensitiveReadPermissions } from "./sensitive-paths.ts";
import type {
  AgentAttachment,
  AgentBackend,
  AgentRequest,
  AgentRunObserver,
  ConversationSummary,
  SessionCommand,
  ToolUseKind,
} from "./agent.ts";
import type { AgentMode } from "./config.ts";

const STORE_FILE = "conversations.json";
const SETTINGS_FILE = "settings.json";
const SANDBOX_PROFILE = "sandbox.sb";

interface StoredConversation {
  sessionId: string;
  lastActiveAt: number;
}
interface ActiveRun {
  process: ChildProcessWithoutNullStreams;
}

export interface ClaudeBackendOptions {
  executable?: string;
  home?: string;
  serviceDir?: string;
  instructions?: string;
  mode?: AgentMode;
  now?: () => number;
  spawnProcess?: typeof spawn;
  platform?: NodeJS.Platform;
  systemPromptSupported?: boolean;
}

export class ClaudeCapabilityError extends Error {}
export class ClaudeOutputError extends Error {}
export class ClaudeProviderError extends Error {
  constructor() {
    super("The Claude provider request failed");
  }
}

/**
 * Claude Code keeps interrupt sockets and lock state under fixed `/tmp` paths,
 * so those two directories are writable in addition to the backend home.
 */
function claudeRuntimePaths(): string[] {
  const uid = process.getuid?.() ?? 0;
  return [`/private/tmp/claude-${uid}`, "/private/tmp/cc-socks"];
}

/** Independent Seatbelt boundary for Claude and every tool process it starts. */
export function claudeSandboxProfile(
  workspace: string,
  claudeHome: string,
  executable: string,
  mode: AgentMode = "read-only",
  settingsPath?: string,
): string {
  const runtimePaths = claudeRuntimePaths();
  return seatbeltProfile({
    workspace,
    home: claudeHome,
    executable,
    allowWorkspaceWrite: mode === "read-write",
    extraWritePaths: runtimePaths,
    extraReadFiles: settingsPath ? [settingsPath] : undefined,
    extraUnixSocketPaths: runtimePaths,
  });
}

export function prepareClaudePrompt(
  prompt: string,
  attachments: readonly AgentAttachment[] = [],
  instructions?: string,
): string {
  if (attachments.some((attachment) => attachment.kind === "image")) {
    throw new ClaudeCapabilityError(
      "The Claude backend does not support image attachments without writing them to disk.",
    );
  }
  return prepareTextPrompt([instructions, prompt], attachments, "Respond to the Slack message.");
}

export function defaultClaudeHome(workspace: string): string {
  const key = createHash("sha256").update(workspace).digest("hex").slice(0, 16);
  return join(homedir(), "Library", "Application Support", "SlackDeskBot", "claude", key);
}

export function claudeProcessEnvironment(home: string): NodeJS.ProcessEnv {
  return {
    CLAUDE_CONFIG_DIR: home,
    HOME: home,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    PATH: process.env.PATH,
    TMPDIR: join(home, "tmp"),
  };
}

function findClaudeExecutable(configured?: string): string {
  const executable =
    configured ?? execFileSync("/usr/bin/which", ["claude"], { encoding: "utf8" }).trim();
  if (!executable) throw new Error("Claude Code CLI is not installed or is not on PATH");
  return realpathSync(executable);
}

export function claudeSupportsSystemPrompt(help: string): boolean {
  return help.includes("--append-system-prompt");
}

function detectClaudeSystemPromptSupport(executable: string, home: string): boolean {
  try {
    const help = execFileSync(executable, ["--help"], {
      encoding: "utf8",
      env: claudeProcessEnvironment(home),
      timeout: 10_000,
    });
    return claudeSupportsSystemPrompt(help);
  } catch {
    return false;
  }
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function extractClaudeTokens(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const record = usage as Record<string, unknown>;
  const total =
    (finitePositive(record.input_tokens) ?? 0) +
    (finitePositive(record.output_tokens) ?? 0) +
    (finitePositive(record.cache_creation_input_tokens) ?? 0) +
    (finitePositive(record.cache_read_input_tokens) ?? 0);
  return total > 0 ? total : undefined;
}

function claudeTools(mode: AgentMode): string[] {
  return mode === "read-write"
    ? ["Read", "Glob", "Grep", "Edit", "Write"]
    : ["Read", "Glob", "Grep"];
}

/** Web and MCP tools are denied by settings, but still count as research if one runs. */
function claudeToolKind(name: unknown): ToolUseKind {
  return typeof name === "string" && (name.startsWith("Web") || name.startsWith("mcp__"))
    ? "research"
    : "local";
}

function claudeSettings(mode: AgentMode): string {
  const tools = claudeTools(mode);
  return `${JSON.stringify(
    {
      permissions: {
        deny: [
          "Bash",
          "WebFetch",
          "WebSearch",
          "NotebookEdit",
          ...claudeSensitiveReadPermissions(),
        ],
        allow: tools,
      },
    },
    null,
    2,
  )}\n`;
}

export class ClaudeBackend implements AgentBackend {
  private readonly executable: string;
  private readonly home: string;
  private readonly serviceDir: string;
  private readonly mode: AgentMode;
  private readonly store: ConversationStore<StoredConversation>;
  private readonly sandboxPath: string;
  private readonly settingsPath: string;
  private readonly mappings = new Map<string, StoredConversation>();
  private readonly active = new Map<string, ActiveRun>();
  private readonly now: () => number;
  private readonly spawnProcess: typeof spawn;
  private readonly systemPromptSupported: boolean;
  private disposed = false;

  constructor(
    private readonly workspace: string,
    private readonly options: ClaudeBackendOptions = {},
  ) {
    if ((options.platform ?? process.platform) !== "darwin") {
      throw new Error("The Claude Code backend currently requires macOS Seatbelt sandboxing");
    }
    this.executable = findClaudeExecutable(options.executable);
    this.home = resolve(options.home ?? defaultClaudeHome(workspace));
    this.serviceDir = resolveBackendServiceDir(this.home, workspace, options.serviceDir);
    this.mode = options.mode ?? "read-only";
    this.store = new ConversationStore<StoredConversation>(
      join(this.serviceDir, STORE_FILE),
      (mapping) => typeof mapping.sessionId === "string" && Number.isFinite(mapping.lastActiveAt),
      undefined,
      { component: "claude" },
    );
    this.sandboxPath = join(this.serviceDir, SANDBOX_PROFILE);
    this.settingsPath = join(this.serviceDir, SETTINGS_FILE);
    this.now = options.now ?? Date.now;
    this.spawnProcess = options.spawnProcess ?? spawn;
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    chmodSync(this.home, 0o700);
    mkdirSync(this.serviceDir, { recursive: true, mode: 0o700 });
    chmodSync(this.serviceDir, 0o700);
    this.systemPromptSupported =
      options.systemPromptSupported ??
      (!options.instructions || detectClaudeSystemPromptSupport(this.executable, this.home));
    this.preparePolicyFiles();
    this.loadMappings();
  }

  hasConversation(conversationId: string): Promise<boolean> {
    return Promise.resolve(this.mappings.has(conversationId));
  }
  listConversations(): Promise<ConversationSummary[]> {
    return Promise.resolve(
      [...this.mappings.entries()]
        .map(([conversationId, mapping]) => ({
          conversationId,
          sessionId: mapping.sessionId,
          state: this.active.has(conversationId) ? ("running" as const) : ("inactive" as const),
          lastActiveAt: mapping.lastActiveAt,
        }))
        .sort((a, b) => b.lastActiveAt - a.lastActiveAt),
    );
  }

  async run(request: AgentRequest, observer?: AgentRunObserver): Promise<string> {
    if (this.disposed) throw new Error("Claude backend is disposed");
    if (this.active.has(request.conversationId))
      throw new Error("A Claude request is already active for this conversation");
    request.signal?.throwIfAborted();
    const existing = this.mappings.get(request.conversationId);
    const prompt = prepareClaudePrompt(
      request.prompt,
      request.attachments,
      this.systemPromptSupported ? undefined : this.options.instructions,
    );
    const generatedSessionId = existing?.sessionId ?? randomUUID();
    const claudeArguments = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-mode",
      "dontAsk",
      "--restricted",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--settings",
      this.settingsPath,
      "--tools",
      claudeTools(this.mode).join(","),
      ...(this.options.instructions && this.systemPromptSupported
        ? ["--append-system-prompt", this.options.instructions]
        : []),
      ...(existing ? ["--resume", existing.sessionId] : ["--session-id", generatedSessionId]),
    ];
    mkdirSync(join(this.home, "tmp"), { recursive: true, mode: 0o700 });
    this.preparePolicyFiles();
    let sessionId: string | undefined = existing?.sessionId;
    let finalResponse = "";
    let providerError = false;
    let streamedTextChars = 0;
    let reportedTokens = 0;
    let reportedCostUsd = 0;
    const reportedMessageTokens = new Map<string, number>();
    try {
      const exit = await runSandboxedJsonl({
        profile: this.sandboxPath,
        executable: this.executable,
        arguments: claudeArguments,
        cwd: this.workspace,
        env: claudeProcessEnvironment(this.home),
        prompt,
        signal: request.signal,
        spawnProcess: this.spawnProcess,
        onSpawn: (process) => this.active.set(request.conversationId, { process }),
        malformedOutputError: () =>
          new ClaudeOutputError("Claude Code emitted malformed JSONL output"),
        onEvent: (event) => {
          if (typeof event.session_id === "string") sessionId = event.session_id;
          if (event.type === "stream_event") {
            const streamEvent = event.event as Record<string, unknown> | undefined;
            if (streamEvent?.type === "content_block_delta") {
              const delta = streamEvent.delta as Record<string, unknown> | undefined;
              if (
                delta?.type === "text_delta" &&
                typeof delta.text === "string" &&
                delta.text.length > 0
              ) {
                streamedTextChars += delta.text.length;
                observer?.onOutput?.(delta.text.length);
              }
            }
          } else if (event.type === "assistant") {
            const message = event.message as Record<string, unknown> | undefined;
            const content = Array.isArray(message?.content) ? message.content : [];
            let messageTextChars = 0;
            for (const block of content) {
              if (!block || typeof block !== "object") continue;
              const { type, name, text } = block as Record<string, unknown>;
              if (type === "tool_use") observer?.onToolUse(claudeToolKind(name));
              if (type === "text" && typeof text === "string") {
                messageTextChars += text.length;
                finalResponse = text.trim();
              }
            }
            const unstreamedChars = Math.max(0, messageTextChars - streamedTextChars);
            streamedTextChars = 0;
            if (unstreamedChars > 0) observer?.onOutput?.(unstreamedChars);

            const stepTokens = extractClaudeTokens(message?.usage);
            if (stepTokens !== undefined) {
              if (typeof message?.id === "string") {
                const previous = reportedMessageTokens.get(message.id) ?? 0;
                const deltaTokens = Math.max(0, stepTokens - previous);
                if (deltaTokens > 0) {
                  reportedMessageTokens.set(message.id, previous + deltaTokens);
                  reportedTokens += deltaTokens;
                  observer?.onUsage?.({ tokens: deltaTokens });
                }
              } else {
                reportedTokens += stepTokens;
                observer?.onUsage?.({ tokens: stepTokens });
              }
            }
          } else if (event.type === "result") {
            if (
              event.is_error === true ||
              (typeof event.subtype === "string" && event.subtype !== "success")
            )
              providerError = true;
            if (typeof event.result === "string" && !providerError)
              finalResponse = event.result.trim();

            const totalTokens = extractClaudeTokens(event.usage);
            const deltaTokens =
              totalTokens !== undefined ? Math.max(0, totalTokens - reportedTokens) : 0;
            const totalCostUsd =
              finitePositive(event.total_cost_usd) ?? finitePositive(event.cost_usd);
            const deltaCostUsd =
              totalCostUsd !== undefined ? Math.max(0, totalCostUsd - reportedCostUsd) : 0;
            if (deltaTokens > 0 || deltaCostUsd > 0) {
              reportedTokens += deltaTokens;
              reportedCostUsd += deltaCostUsd;
              observer?.onUsage?.({
                ...(deltaTokens > 0 ? { tokens: deltaTokens } : {}),
                ...(deltaCostUsd > 0 ? { costUsd: deltaCostUsd } : {}),
              });
            }
          }
        },
      });
      if (exit.stdinFailure)
        throw new ClaudeOutputError(
          `Claude Code did not accept the prompt: ${exit.stdinFailure.message}`,
        );
      if (exit.code !== 0)
        throw new ClaudeOutputError(
          `Claude Code exited unsuccessfully${exit.code == null ? "" : ` (code ${exit.code})`}` +
            (exit.stderrTail ? `: ${exit.stderrTail}` : ""),
        );
      if (providerError) throw new ClaudeProviderError();
      if (!sessionId) throw new ClaudeOutputError("Claude Code did not report a session ID");
      if (!finalResponse)
        throw new ClaudeOutputError("Claude Code did not return a final response");
      this.mappings.set(request.conversationId, { sessionId, lastActiveAt: this.now() });
      this.saveMappings();
      return finalResponse;
    } finally {
      this.active.delete(request.conversationId);
    }
  }

  sessionCommand(conversationId: string, command: SessionCommand): Promise<string> {
    if (command === "reset") {
      if (this.active.has(conversationId))
        return Promise.resolve("Cannot reset while a request is running. Cancel it first.");
      const previous = this.mappings.get(conversationId);
      if (!previous) return Promise.resolve("No session exists for this conversation.");
      this.mappings.delete(conversationId);
      this.saveMappings();
      return Promise.resolve(
        `Session reset. Previous Claude history was retained; previous session: ${previous.sessionId.slice(0, 8)}.`,
      );
    }
    const mapping = this.mappings.get(conversationId);
    if (!mapping) return Promise.resolve("No session exists for this conversation.");
    return Promise.resolve(
      [
        `Session: ${mapping.sessionId.slice(0, 8)}`,
        `State: ${this.active.has(conversationId) ? "running" : "inactive"}`,
        "Backend: Claude Code CLI",
        `Mode: ${this.mode}`,
        `Last active: ${new Date(mapping.lastActiveAt).toISOString()}`,
        "Persisted: yes",
      ].join("\n"),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { process } of this.active.values()) {
      terminateProcessTree(process);
    }
  }

  private preparePolicyFiles(): void {
    writeVerifiedPolicyFile(this.settingsPath, claudeSettings(this.mode));
    writeVerifiedPolicyFile(
      this.sandboxPath,
      claudeSandboxProfile(
        this.workspace,
        this.home,
        this.executable,
        this.mode,
        this.settingsPath,
      ),
    );
  }

  private loadMappings(): void {
    for (const [conversationId, mapping] of this.store.load()) {
      this.mappings.set(conversationId, mapping);
    }
  }
  private saveMappings(): void {
    this.store.save(this.mappings);
  }
}
