import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

export class LockHeldError extends Error {
  constructor(
    readonly pid: number,
    readonly path: string
  ) {
    super(`another supervisor (pid ${pid}) holds ${path}`);
    this.name = "LockHeldError";
  }
}

export interface Lock {
  path: string;
  /** The pid of a dead holder whose lock was taken over, if there was one. */
  previousPid?: number;
  release(): Promise<void>;
  /** For signal handlers, which cannot await. */
  releaseSync(): void;
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parsePid(raw: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    const pid = typeof parsed === "object" && parsed !== null ? (parsed as { pid?: unknown }).pid : undefined;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Takes the single-instance lock. A lock whose pid is no longer running is stale and is taken over,
 * which is what a restart after `kill -9` or a reboot needs. A live holder is refused.
 * If a reboot reuses the dead pid for another program, delete the lock file by hand.
 */
export async function acquireLock(path: string, isAlive: (pid: number) => boolean = processIsAlive): Promise<Lock> {
  await mkdir(dirname(path), { recursive: true });
  let previousPid: number | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await writeFile(path, `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`, { flag: "wx" });
      const owns = (): boolean => parsePid(readFileSync(path, "utf8")) === process.pid;
      return {
        path,
        previousPid,
        async release() {
          if (parsePid(await readFile(path, "utf8").catch(() => "")) === process.pid) {
            await unlink(path).catch(() => undefined);
          }
        },
        releaseSync() {
          try {
            if (owns()) {
              unlinkSync(path);
            }
          } catch {
            // already gone
          }
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        throw err;
      }
    }
    const holder = parsePid(await readFile(path, "utf8").catch(() => ""));
    if (holder !== undefined && isAlive(holder)) {
      throw new LockHeldError(holder, path);
    }
    previousPid = holder;
    await unlink(path).catch(() => undefined);
  }
  throw new Error(`could not take the lock at ${path}`);
}
