import { renameSync, writeFileSync } from "node:fs";

/** Replaces `path` with owner-only, pretty-printed JSON via a same-directory rename, so readers never see a partial file. */
export function writeJsonAtomic(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

/** Moves an unreadable state file aside for operator recovery and returns its new path; throws if the move fails. */
export function quarantineFile(path: string): string {
  const movedTo = `${path}.corrupt-${Date.now()}`;
  renameSync(path, movedTo);
  return movedTo;
}
