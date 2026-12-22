import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fingerprint, parseStack, topRepoFrame } from "./fingerprint.js";
import { scrub } from "./scrub.js";
import { INITIAL_TAIL_STATE, readNewLines, type TailState } from "./tailer.js";

export interface Location {
  file: string;
  line: number;
  column: number;
  function: string;
  /** True when the file exists in the repository and the line is inside it. */
  verified: boolean;
}

export interface Evidence {
  /** Line number in the log file, within the scan's generation. */
  line: number;
  ts: string;
  requestId?: string;
  route?: string;
}

export interface Incident {
  fingerprint: string;
  /** `infrastructure` failures (timeouts, refused connections) are not code bugs, so no fix is attempted. */
  category: "code" | "infrastructure";
  errorClass: string;
  message: string;
  function: string;
  location: Location | null;
  count: number;
  firstSeen: string;
  lastSeen: string;
  /** The first three occurrences, and the most recent one in the last slot once there are more than four. */
  evidence: Evidence[];
  routes: string[];
  /** The first six stack lines, scrubbed. */
  stack: string;
}

export interface ScanResult {
  incidents: Incident[];
  ignored: { nonError: number; errorWithoutClass: number; invalidJson: number };
  linesRead: number;
  generation: number;
  state: TailState;
}

export interface ScanOptions {
  logPath: string;
  repoRoot: string;
  state?: TailState;
  maxBytes?: number;
}

const INFRASTRUCTURE_CODES = new Set(["ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "EPIPE"]);
const MAX_EVIDENCE = 5;
const MAX_STACK_LINES = 6;
const MAX_MESSAGE = 500;

interface ErrorEntry {
  errorClass: string;
  message: string;
  stack: string;
  code?: string;
  ts: string;
  requestId?: string;
  route?: string;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function toErrorEntry(entry: Record<string, unknown>): ErrorEntry | null {
  const errorClass = asString(entry.errorClass);
  const message = asString(entry.message);
  if (entry.level !== "error" || errorClass === undefined || message === undefined) {
    return null;
  }
  return {
    errorClass,
    message,
    stack: asString(entry.stack) ?? "",
    code: asString(entry.code),
    ts: asString(entry.ts) ?? "",
    requestId: asString(entry.requestId),
    route: asString(entry.route)
  };
}

function canonicalRoot(repoRoot: string): string {
  try {
    return realpathSync(repoRoot);
  } catch {
    return repoRoot;
  }
}

function verifyLocation(repoRoot: string, file: string, line: number, lineCounts: Map<string, number>): boolean {
  const path = join(repoRoot, file);
  if (!existsSync(path) || !statSync(path).isFile()) {
    return false;
  }
  let count = lineCounts.get(path);
  if (count === undefined) {
    count = readFileSync(path, "utf8").split("\n").length;
    lineCounts.set(path, count);
  }
  return line >= 1 && line <= count;
}

/**
 * Finds the real incidents in the log lines written since `state`. Only structured error entries count,
 * duplicates are grouped by fingerprint, and every field is computed from the log, never generated.
 * The input state is not modified and nothing is saved: the caller commits `result.state` once the
 * incidents are safely recorded.
 */
export async function scanLog(options: ScanOptions): Promise<ScanResult> {
  const repoRoot = canonicalRoot(options.repoRoot);
  const { lines, state } = await readNewLines(options.logPath, options.state ?? INITIAL_TAIL_STATE, options.maxBytes);
  const ignored = { nonError: 0, errorWithoutClass: 0, invalidJson: 0 };
  const incidents = new Map<string, Incident>();
  const lineCounts = new Map<string, number>();

  for (const { n, text } of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      ignored.invalidJson++;
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      ignored.invalidJson++;
      continue;
    }
    const raw = parsed as Record<string, unknown>;
    const entry = toErrorEntry(raw);
    if (!entry) {
      if (raw.level === "error") {
        // For example the follow-up "request failed" line, which repeats an incident logged just before it.
        ignored.errorWithoutClass++;
      } else {
        ignored.nonError++;
      }
      continue;
    }

    const frames = parseStack(entry.stack);
    const top = topRepoFrame(frames, repoRoot);
    const fn = top?.frame.fn ?? frames[0]?.fn ?? "<unknown>";
    const id = fingerprint(entry.errorClass, entry.message, fn);
    const evidence: Evidence = { line: n, ts: entry.ts };
    if (entry.requestId) {
      evidence.requestId = entry.requestId;
    }
    if (entry.route) {
      evidence.route = scrub(entry.route, { repoRoot });
    }

    const existing = incidents.get(id);
    if (existing) {
      existing.count++;
      existing.lastSeen = entry.ts;
      if (existing.evidence.length < MAX_EVIDENCE) {
        existing.evidence.push(evidence);
      } else {
        existing.evidence[MAX_EVIDENCE - 1] = evidence;
      }
      if (evidence.route && !existing.routes.includes(evidence.route)) {
        existing.routes.push(evidence.route);
      }
      continue;
    }
    incidents.set(id, {
      fingerprint: id,
      category: entry.code !== undefined && INFRASTRUCTURE_CODES.has(entry.code) ? "infrastructure" : "code",
      errorClass: entry.errorClass,
      message: scrub(entry.message, { repoRoot }).slice(0, MAX_MESSAGE),
      function: fn,
      location: top
        ? {
            file: top.file,
            line: top.frame.line,
            column: top.frame.column,
            function: fn,
            verified: verifyLocation(repoRoot, top.file, top.frame.line, lineCounts)
          }
        : null,
      count: 1,
      firstSeen: entry.ts,
      lastSeen: entry.ts,
      evidence: [evidence],
      routes: evidence.route ? [evidence.route] : [],
      stack: scrub(entry.stack.split("\n").slice(0, MAX_STACK_LINES).join("\n"), { repoRoot })
    });
  }

  return { incidents: [...incidents.values()], ignored, linesRead: lines.length, generation: state.generation, state };
}
