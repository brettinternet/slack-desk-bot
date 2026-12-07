import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { prepareTextPrompt } from "./agent-prompt.ts";
import { runSandboxedJsonl, terminateProcessTree } from "./cli-process.ts";
import { ConversationStore } from "./conversation-store.ts";
import { resolveBackendServiceDir, seatbeltProfile, writeVerifiedPolicyFile } from "./seatbelt.ts";
import type {
  AgentAttachment,
  AgentBackend,
  AgentRequest,
  AgentRunObserver,
  ConversationSummary,
  SessionCommand,
  TurnUsage,
} from "./agent.ts";

const SANDBOX_PROFILE = "sandbox.sb";
const STORE_FILE = "conversations.json";

interface StoredConversation {
  threadId: string;
  lastActiveAt: number;
}

interface ActiveRun {
  process: ChildProcessWithoutNullStreams;
}

export interface CodexBackendOptions {
  executable?: string;
  home?: string;
  serviceDir?: string;
  instructions?: string;
  now?: () => number;
  spawnProcess?: typeof spawn;
  platform?: NodeJS.Platform;
  systemPromptSupported?: boolean;
}

export class CodexCapabilityError extends Error {}
export class CodexOutputError extends Error {}
export class CodexProviderError extends Error {
  constructor() {
    super("The Codex provider request failed");
  }
}

/** Seatbelt boundary around Codex and every command it starts. */
export function codexSandboxProfile(
  workspace: string,
  codexHome: string,
  executable: string,
): string {
  return seatbeltProfile({ workspace, home: codexHome, executable });
}

export function prepareCodexPrompt(
  prompt: string,
  attachments: readonly AgentAttachment[] = [],
  instructions?: string,
): string {
  if (attachments.some((attachment) => attachment.kind === "image")) {
    throw new CodexCapabilityError(
      "The Codex backend does not support image attachments without writing them to disk.",
    );
  }
  return prepareTextPrompt([instructions, prompt], attachments, "Respond to the Slack message.");
}

export function defaultCodexHome(workspace: string): string {
  const key = createHash("sha256").update(workspace).digest("hex").slice(0, 16);
  return join(homedir(), "Library", "Application Support", "SlackDeskBot", "codex", key);
}

export function codexProcessEnvironment(home: string): NodeJS.ProcessEnv {
  return {
    CODEX_HOME: home,
    HOME: home,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    NO_PROXY: process.env.NO_PROXY,
    PATH: process.env.PATH,
    SSL_CERT_DIR: process.env.SSL_CERT_DIR,
    SSL_CERT_FILE: process.env.SSL_CERT_FILE,
    TMPDIR: join(home, "tmp"),
    http_proxy: process.env.http_proxy,
    https_proxy: process.env.https_proxy,
    no_proxy: process.env.no_proxy,
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
  };
}

function findCodexExecutable(configured?: string): string {
  const executable =
    configured ?? execFileSync("/usr/bin/which", ["codex"], { encoding: "utf8" }).trim();
  if (!executable) throw new Error("Codex CLI is not installed or is not on PATH");
  return realpathSync(executable);
}

export function codexSupportsSystemPrompt(help: string): boolean {
  return help.includes("--config") || help.includes("-c, ");
}

function detectCodexSystemPromptSupport(executable: string, home: string): boolean {
  try {
    const help = execFileSync(executable, ["exec", "--help"], {
      encoding: "utf8",
      env: codexProcessEnvironment(home),
      timeout: 10_000,
    });
    return codexSupportsSystemPrompt(help);
  } catch {
    return false;
  }
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function extractCodexUsage(event: Record<string, unknown>): TurnUsage | undefined {
  const usage =
    event.usage && typeof event.usage === "object"
      ? (event.usage as Record<string, unknown>)
      : undefined;
  const inputTokens = finitePositive(usage?.input_tokens) ?? 0;
  const outputTokens = finitePositive(usage?.output_tokens) ?? 0;
  const totalTokens =
    finitePositive(usage?.total_tokens) ??
    (inputTokens + outputTokens > 0 ? inputTokens + outputTokens : undefined);
  const costUsd =
    finitePositive(usage?.cost_usd) ??
    finitePositive(usage?.total_cost_usd) ??
    finitePositive(event.cost_usd) ??
    finitePositive(event.total_cost_usd);
  if (totalTokens === undefined && costUsd === undefined) return undefined;
  return {
    ...(totalTokens !== undefined ? { tokens: totalTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

export class CodexBackend implements AgentBackend {
  private readonly executable: string;
  private readonly home: string;
  private readonly serviceDir: string;
  private readonly store: ConversationStore<StoredConversation>;
  private readonly sandboxPath: string;
  private readonly mappings = new Map<string, StoredConversation>();
  private readonly active = new Map<string, ActiveRun>();
  private readonly now: () => number;
  private readonly spawnProcess: typeof spawn;
  private readonly systemPromptSupported: boolean;
  private disposed = false;

  constructor(
    private readonly workspace: string,
    private readonly options: CodexBackendOptions = {},
  ) {
    if ((options.platform ?? process.platform) !== "darwin") {
      throw new Error("The Codex backend currently requires macOS Seatbelt sandboxing");
    }
    this.executable = findCodexExecutable(options.executable);
    this.home = resolve(options.home ?? defaultCodexHome(workspace));
    this.serviceDir = resolveBackendServiceDir(this.home, workspace, options.serviceDir);
    this.store = new ConversationStore<StoredConversation>(
      join(this.serviceDir, STORE_FILE),
      (mapping) => typeof mapping.threadId === "string" && Number.isFinite(mapping.lastActiveAt),
      undefined,
      { component: "codex" },
    );
    this.sandboxPath = join(this.serviceDir, SANDBOX_PROFILE);
    this.now = options.now ?? Date.now;
    this.spawnProcess = options.spawnProcess ?? spawn;
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    chmodSync(this.home, 0o700);
    mkdirSync(this.serviceDir, { recursive: true, mode: 0o700 });
    chmodSync(this.serviceDir, 0o700);
    this.systemPromptSupported =
      options.systemPromptSupported ??
      (!options.instructions || detectCodexSystemPromptSupport(this.executable, this.home));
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
          sessionId: mapping.threadId,
          state: this.active.has(conversationId) ? ("running" as const) : ("inactive" as const),
          lastActiveAt: mapping.lastActiveAt,
        }))
        .sort((left, right) => right.lastActiveAt - left.lastActiveAt),
    );
  }

  async run(request: AgentRequest, observer?: AgentRunObserver): Promise<string> {
    if (this.disposed) throw new Error("Codex backend is disposed");
    if (this.active.has(request.conversationId)) {
      throw new Error("A Codex request is already active for this conversation");
    }
    request.signal?.throwIfAborted();

    const existing = this.mappings.get(request.conversationId);
    const prompt = prepareCodexPrompt(
      request.prompt,
      request.attachments,
      this.systemPromptSupported ? undefined : this.options.instructions,
    );
    const common = [
      "--json",
      ...(this.options.instructions && this.systemPromptSupported
        ? ["-c", `developer_instructions=${JSON.stringify(this.options.instructions)}`]
        : []),
      "-c",
      'shell_environment_policy.inherit="none"',
      "--skip-git-repo-check",
      "--ignore-user-config",
      "--ignore-rules",
    ];
    const codexArguments = existing
      ? ["exec", "resume", ...common, "-c", 'sandbox_mode="read-only"', existing.threadId, "-"]
      : ["exec", ...common, "--sandbox", "read-only", "-"];
    mkdirSync(join(this.home, "tmp"), { recursive: true, mode: 0o700 });
    this.preparePolicyFiles();
    let threadId = existing?.threadId;
    let finalResponse = "";
    // Codex reports recoverable problems (for example an ignored malformed
    // config file) as `error` items in a turn that still succeeds, so an item
    // error only fails the request when no response arrives.
    let itemError: string | undefined;
    let turnError: string | undefined;
    const streamedCharsByItem = new Map<string, number>();
    try {
      const exit = await runSandboxedJsonl({
        profile: this.sandboxPath,
        executable: this.executable,
        arguments: codexArguments,
        cwd: this.workspace,
        env: codexProcessEnvironment(this.home),
        prompt,
        signal: request.signal,
        spawnProcess: this.spawnProcess,
        onSpawn: (process) => this.active.set(request.conversationId, { process }),
        malformedOutputError: () => new CodexOutputError("Codex emitted malformed JSONL output"),
        onEvent: (event) => {
          if (event.type === "thread.started" && typeof event.thread_id === "string") {
            threadId = event.thread_id;
            this.mappings.set(request.conversationId, {
              threadId,
              lastActiveAt: this.now(),
            });
            this.saveMappings();
          } else if (event.type === "item.started") {
            const item = event.item as Record<string, unknown> | undefined;
            if (item?.type === "command_execution") observer?.onToolUse("local");
            else if (item?.type === "web_search" || item?.type === "mcp_tool_call")
              observer?.onToolUse("research");
          } else if (event.type === "item.updated") {
            const item = event.item as Record<string, unknown> | undefined;
            if (item?.type === "agent_message") {
              const key = typeof item.id === "string" ? item.id : "";
              if (typeof item.delta === "string" && item.delta.length > 0) {
                streamedCharsByItem.set(
                  key,
                  (streamedCharsByItem.get(key) ?? 0) + item.delta.length,
                );
                observer?.onOutput?.(item.delta.length);
              } else if (typeof item.text === "string") {
                const previous = streamedCharsByItem.get(key) ?? 0;
                const delta = Math.max(0, item.text.length - previous);
                if (delta > 0) {
                  streamedCharsByItem.set(key, item.text.length);
                  observer?.onOutput?.(delta);
                }
              }
            }
          } else if (event.type === "item.delta" || event.type === "agent_message.delta") {
            const item = event.item as Record<string, unknown> | undefined;
            const itemType =
              typeof event.item_type === "string"
                ? event.item_type
                : typeof item?.type === "string"
                  ? item.type
                  : undefined;
            if (
              event.type === "agent_message.delta" ||
              itemType === undefined ||
              itemType === "agent_message"
            ) {
              const deltaText =
                typeof event.delta === "string"
                  ? event.delta
                  : typeof item?.delta === "string"
                    ? item.delta
                    : undefined;
              if (deltaText && deltaText.length > 0) {
                const key =
                  typeof event.item_id === "string"
                    ? event.item_id
                    : typeof item?.id === "string"
                      ? item.id
                      : "";
                streamedCharsByItem.set(
                  key,
                  (streamedCharsByItem.get(key) ?? 0) + deltaText.length,
                );
                observer?.onOutput?.(deltaText.length);
              }
            }
          } else if (event.type === "item.completed") {
            const item = event.item as Record<string, unknown> | undefined;
            if (item?.type === "agent_message" && typeof item.text === "string") {
              const key = typeof item.id === "string" ? item.id : "";
              const streamed = streamedCharsByItem.get(key) ?? 0;
              streamedCharsByItem.delete(key);
              const remaining = Math.max(0, item.text.length - streamed);
              if (remaining > 0) observer?.onOutput?.(remaining);
              finalResponse = item.text.trim();
            } else if (item?.type === "error" && typeof item.message === "string") {
              itemError = item.message;
            }
          } else if (event.type === "turn.completed") {
            const usage = extractCodexUsage(event);
            if (usage) observer?.onUsage?.(usage);
          } else if (event.type === "turn.failed" || event.type === "error") {
            const error = event.error as Record<string, unknown> | undefined;
            turnError =
              (typeof error?.message === "string" && error.message) ||
              (typeof event.message === "string" && event.message) ||
              "Codex provider request failed";
          }
        },
      });
      if (exit.stdinFailure) {
        throw new CodexOutputError(`Codex did not accept the prompt: ${exit.stdinFailure.message}`);
      }
      if (exit.code !== 0) {
        throw new CodexOutputError(
          `Codex exited unsuccessfully${exit.code == null ? "" : ` (code ${exit.code})`}` +
            (exit.stderrTail ? `: ${exit.stderrTail}` : ""),
        );
      }
      if (turnError) throw new CodexProviderError();
      if (!threadId) throw new CodexOutputError("Codex did not report a thread ID");
      if (!finalResponse) {
        if (itemError) throw new CodexProviderError();
        throw new CodexOutputError("Codex did not return a final response");
      }
      this.mappings.set(request.conversationId, { threadId, lastActiveAt: this.now() });
      this.saveMappings();
      return finalResponse;
    } finally {
      this.active.delete(request.conversationId);
    }
  }

  sessionCommand(conversationId: string, command: SessionCommand): Promise<string> {
    if (command === "reset") {
      if (this.active.has(conversationId)) {
        return Promise.resolve("Cannot reset while a request is running. Cancel it first.");
      }
      const previous = this.mappings.get(conversationId);
      if (!previous) return Promise.resolve("No session exists for this conversation.");
      this.mappings.delete(conversationId);
      this.saveMappings();
      return Promise.resolve(
        `Session reset. Previous Codex history was retained; previous thread: ${previous.threadId.slice(0, 8)}.`,
      );
    }
    const mapping = this.mappings.get(conversationId);
    if (!mapping) return Promise.resolve("No session exists for this conversation.");
    return Promise.resolve(
      [
        `Session: ${mapping.threadId.slice(0, 8)}`,
        `State: ${this.active.has(conversationId) ? "running" : "inactive"}`,
        "Backend: Codex CLI",
        "Mode: read-only",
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
    writeVerifiedPolicyFile(
      this.sandboxPath,
      codexSandboxProfile(this.workspace, this.home, this.executable),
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
