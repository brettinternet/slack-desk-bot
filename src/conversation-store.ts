import { existsSync, readFileSync } from "node:fs";
import { JsonStateStore } from "./json-file.ts";
import type { LogWriter, OperatorErrorLog } from "./log.ts";

const STORE_VERSION = 1;

interface StoredFile<T> {
  version: 1;
  conversations: Record<string, T>;
}

/**
 * Persists canonical-conversation-to-session mappings for the external CLI
 * backends. A corrupt or unreadable store is moved aside rather than thrown,
 * because throwing here happens in the backend constructor and would make the
 * service restart-loop under launchd.
 */
export class ConversationStore<T> {
  private readonly store: JsonStateStore<StoredFile<T>>;

  constructor(
    path: string,
    private readonly isValid: (value: T) => boolean,
    onCorrupt?: (details: { path: string; movedTo: string; reason: string }) => void,
    options: { component?: OperatorErrorLog["component"]; log?: LogWriter } = {},
  ) {
    this.store = new JsonStateStore<StoredFile<T>>({
      path,
      onCorrupt: "quarantine",
      component: options.component ?? "slack",
      errorType: "CorruptConversationStore",
      corruptMessage: "Conversation store was unreadable; moved aside and started empty",
      log: options.log,
      onQuarantine: onCorrupt,
      parse: (raw) => {
        const stored = raw as StoredFile<T> | null;
        if (
          !stored ||
          typeof stored !== "object" ||
          stored.version !== STORE_VERSION ||
          !stored.conversations ||
          typeof stored.conversations !== "object" ||
          Array.isArray(stored.conversations)
        ) {
          throw new Error(`unsupported store version ${String(stored?.version)}`);
        }
        return stored;
      },
    });
  }

  load(): Map<string, T> {
    const mappings = new Map<string, T>();
    const stored = this.store.load();
    if (!stored) return mappings;
    for (const [conversationId, mapping] of Object.entries(stored.conversations)) {
      if (this.isValid(mapping)) mappings.set(conversationId, mapping);
    }
    return mappings;
  }

  save(mappings: ReadonlyMap<string, T>): void {
    const contents: StoredFile<T> = {
      version: STORE_VERSION,
      conversations: Object.fromEntries(mappings),
    };
    this.store.save(contents);
  }
}

/** True when a store file exists but cannot be parsed, for doctor reporting. */
export function isConversationStoreCorrupt(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as StoredFile<unknown> | null;
    return (
      !stored ||
      typeof stored !== "object" ||
      stored.version !== STORE_VERSION ||
      !stored.conversations ||
      typeof stored.conversations !== "object" ||
      Array.isArray(stored.conversations)
    );
  } catch {
    return true;
  }
}
