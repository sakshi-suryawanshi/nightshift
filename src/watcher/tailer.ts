import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Where the next read starts. Line numbers restart at 1 each `generation`, when the file is rotated or truncated. */
export interface TailState {
  inode: number;
  offset: number;
  line: number;
  generation: number;
  /** Length of the file prefix that `head` hashes. */
  headLen: number;
  head: string;
}

export const INITIAL_TAIL_STATE: TailState = { inode: 0, offset: 0, line: 0, generation: 0, headLen: 0, head: "" };

export interface TailedLine {
  /** 1-based line number within the current generation. */
  n: number;
  text: string;
}

const HEAD_BYTES = 64;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

function hash(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

async function readRange(path: string, position: number, length: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
      if (bytesRead === 0) {
        break;
      }
      filled += bytesRead;
    }
    return buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

/**
 * Reads the complete lines written since `state`. A trailing partial line is left for the next read.
 * A different inode, a file shorter than the offset, or a changed file head all start a new generation
 * from the top, so rotation, truncation and copytruncate never skip or replay old lines silently.
 */
export async function readNewLines(path: string, state: TailState, maxBytes: number = DEFAULT_MAX_BYTES): Promise<{ lines: TailedLine[]; state: TailState }> {
  let info;
  try {
    info = await stat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { lines: [], state };
    }
    throw err;
  }
  let current = state;
  let reset = current.inode !== 0 && current.inode !== info.ino;
  if (!reset && info.size < current.offset) {
    reset = true;
  }
  if (!reset && current.offset > 0 && current.headLen > 0) {
    const head = await readRange(path, 0, current.headLen);
    reset = hash(head) !== current.head;
  }
  if (reset) {
    current = { ...INITIAL_TAIL_STATE, generation: current.generation + 1 };
  }
  current = { ...current, inode: info.ino };

  const available = Math.min(info.size - current.offset, maxBytes);
  if (available <= 0) {
    return { lines: [], state: current };
  }
  const chunk = await readRange(path, current.offset, available);
  const lastNewline = chunk.lastIndexOf(0x0a);
  if (lastNewline === -1) {
    return { lines: [], state: current };
  }
  const complete = chunk.subarray(0, lastNewline + 1);
  const lines: TailedLine[] = [];
  let n = current.line;
  for (const text of complete.toString("utf8").split("\n").slice(0, -1)) {
    n++;
    const clean = text.endsWith("\r") ? text.slice(0, -1) : text;
    if (clean.trim() !== "") {
      lines.push({ n, text: clean });
    }
  }
  const offset = current.offset + complete.length;
  const headLen = Math.min(HEAD_BYTES, offset);
  const head = headLen === current.headLen && current.head !== "" ? current.head : hash(await readRange(path, 0, headLen));
  return { lines, state: { ...current, offset, line: n, headLen, head } };
}

function isTailState(value: unknown): value is TailState {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return ["inode", "offset", "line", "generation", "headLen"].every((key) => Number.isInteger(record[key]) && (record[key] as number) >= 0) && typeof record.head === "string";
}

/** A missing or unreadable state file starts from the top. Replays are deduplicated by fingerprint downstream. */
export async function loadTailState(path: string): Promise<TailState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return isTailState(parsed) ? parsed : INITIAL_TAIL_STATE;
  } catch {
    return INITIAL_TAIL_STATE;
  }
}

/** Writes to a temporary file and renames it, so a kill mid-write never leaves a half-written state. */
export async function saveTailState(path: string, state: TailState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state)}\n`);
  await rename(temporary, path);
}
