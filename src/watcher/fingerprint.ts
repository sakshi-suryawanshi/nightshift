import { createHash } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";

export interface StackFrame {
  fn: string | null;
  file: string;
  line: number;
  column: number;
}

const FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/;

/** Parses V8 stack lines such as `at fn (/path/file.ts:12:3)`. Lines that are not frames are skipped. */
export function parseStack(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const raw of stack.split("\n")) {
    const match = FRAME.exec(raw);
    if (match) {
      const fn = match[1] ? match[1].replace(/^(?:async|new)\s+/, "") : null;
      frames.push({ fn, file: match[2].replace(/^file:\/\//, ""), line: Number(match[3]), column: Number(match[4]) });
    }
  }
  return frames;
}

/** The repository-relative path of a stack file, or null for node internals, dependencies and outside paths. */
export function repoRelative(file: string, repoRoot: string): string | null {
  if (file.startsWith("node:") || file.includes("node_modules")) {
    return null;
  }
  const rel = isAbsolute(file) ? relative(repoRoot, file) : file;
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  return rel.split(sep).join("/");
}

export interface RepoFrame {
  frame: StackFrame;
  file: string;
}

/** The first frame that lives in the repository: where the failure surfaced in our code. */
export function topRepoFrame(frames: readonly StackFrame[], repoRoot: string): RepoFrame | null {
  for (const frame of frames) {
    const file = repoRelative(frame.file, repoRoot);
    if (file) {
      return { frame, file };
    }
  }
  return null;
}

/** Replaces values that change between occurrences of the same failure. */
export function normalizeMessage(message: string): string {
  return message
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b[0-9a-f]{8,}\b/gi, "<id>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

/** Error class, normalized message and function name. Line numbers are left out on purpose. */
export function fingerprint(errorClass: string, message: string, fn: string): string {
  return createHash("sha256").update([errorClass, normalizeMessage(message), fn].join("\n")).digest("hex").slice(0, 12);
}
