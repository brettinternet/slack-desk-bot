import { JsonStateStore } from "./json-file.ts";
import type { LogWriter } from "./log.ts";

const STORE_VERSION = 1;
const MAX_PROCESSED_MESSAGES = 500;

interface StoredCatchUpState {
  version: 1;
  lastReconciledAt: number;
  processedMessages: Array<{ key: string; processedAt: number }>;
}

export class SlackCatchUpStore {
  private readonly store: JsonStateStore<StoredCatchUpState>;
  private state: StoredCatchUpState;

  constructor(path: string, now: number, log?: LogWriter) {
    this.store = new JsonStateStore<StoredCatchUpState>({
      path,
      onCorrupt: "quarantine",
      component: "slack",
      errorType: "CorruptCatchUpStore",
      corruptMessage: "Slack catch-up store unreadable; moved aside",
      log,
      parse: (raw) => {
        const stored = raw as StoredCatchUpState | null;
        if (
          !stored ||
          typeof stored !== "object" ||
          stored.version !== STORE_VERSION ||
          !Number.isFinite(stored.lastReconciledAt) ||
          !Array.isArray(stored.processedMessages)
        ) {
          throw new Error("invalid catch-up state");
        }
        return {
          version: STORE_VERSION,
          lastReconciledAt: stored.lastReconciledAt,
          processedMessages: stored.processedMessages.filter(
            (message) => typeof message?.key === "string" && Number.isFinite(message.processedAt),
          ),
        };
      },
    });
    this.state = this.load(now);
  }

  get lastReconciledAt(): number {
    return this.state.lastReconciledAt;
  }

  hasProcessed(key: string): boolean {
    return this.state.processedMessages.some((message) => message.key === key);
  }

  markProcessed(key: string, processedAt: number): void {
    this.state.processedMessages = [
      ...this.state.processedMessages.filter((message) => message.key !== key),
      { key, processedAt },
    ].slice(-MAX_PROCESSED_MESSAGES);
    this.save();
  }

  markReconciled(reconciledAt: number, oldestRetainedAt: number): void {
    this.state = {
      version: STORE_VERSION,
      lastReconciledAt: reconciledAt,
      processedMessages: this.state.processedMessages.filter(
        (message) => message.processedAt >= oldestRetainedAt,
      ),
    };
    this.save();
  }

  private load(now: number): StoredCatchUpState {
    const stored = this.store.load();
    if (stored) return stored;
    const initial: StoredCatchUpState = {
      version: STORE_VERSION,
      lastReconciledAt: now,
      processedMessages: [],
    };
    this.state = initial;
    this.save();
    return initial;
  }

  private save(): void {
    this.store.save(this.state);
  }
}
