import { mkdirSync, openSync, closeSync, readFileSync, unlinkSync, writeSync, statSync, rmSync } from "node:fs";
import path from "node:path";
import { randomId } from "./fs";

export interface LockInfo {
  pid: number;
  id: string;
  label: string;
  createdAt: string;
}

export interface HeldLock {
  path: string;
  info: LockInfo;
  release(): void;
}

export class LockBusyError extends Error {
  constructor(
    message: string,
    public readonly holder?: Partial<LockInfo>,
  ) {
    super(message);
    this.name = "LockBusyError";
  }
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function readLock(lockPath: string): Partial<LockInfo> | undefined {
  try {
    return JSON.parse(readFileSync(lockPath, "utf8")) as Partial<LockInfo>;
  } catch {
    return undefined;
  }
}

/**
 * Acquires an exclusive, cross-process lock file. Locks left by dead processes are reclaimed.
 */
export function acquireLock(lockPath: string, label: string): HeldLock {
  mkdirSync(path.dirname(lockPath), { recursive: true });
  const info: LockInfo = {
    pid: process.pid,
    id: randomId(6),
    label,
    createdAt: new Date().toISOString(),
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        writeSync(fd, JSON.stringify(info, null, 2));
      } finally {
        closeSync(fd);
      }
      let released = false;
      return {
        path: lockPath,
        info,
        release() {
          if (released) return;
          released = true;
          try {
            const current = readLock(lockPath);
            if (!current || current.id === info.id || current.pid === process.pid) {
              unlinkSync(lockPath);
            }
          } catch {
            // The lock may already have been removed.
          }
        },
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;

      const existing = readLock(lockPath);
      let stale = false;
      if (!existing || typeof existing.pid !== "number") {
        try {
          const ageMs = Date.now() - statSync(lockPath).mtimeMs;
          stale = ageMs > 5 * 60 * 1000;
        } catch {
          stale = true;
        }
      } else if (!processAlive(existing.pid)) {
        stale = true;
      }

      if (stale) {
        try {
          rmSync(lockPath, { force: true });
        } catch {
          // Another process may have removed it.
        }
        continue;
      }

      const who = existing?.label || "another operation";
      const when = existing?.createdAt ? ` since ${existing.createdAt}` : "";
      throw new LockBusyError(
        `Another Mapperatorinator operation is already running (${who}, pid ${existing?.pid ?? "unknown"}${when}). ` +
          `Wait for it to finish, cancel it, or remove ${lockPath} if it is stale.`,
        existing,
      );
    }
  }

  throw new LockBusyError(`Could not acquire lock ${lockPath}.`);
}
