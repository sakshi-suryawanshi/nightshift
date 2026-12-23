import { spawn, type ChildProcess } from "node:child_process";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { scrub } from "../watcher/scrub.js";

const HOUR_MS = 3_600_000;
const RATE_LIMIT = /rate.?limit|usage limit|too many requests|overloaded|\b429\b|limit reached/i;

// Lean flags: they cut the per-call overhead from about 61,000 tokens to about 600. `--bare` is not
// used because it skips the login the subscription needs.
const LEAN_FLAGS = [
  "-p",
  "--output-format",
  "json",
  "--tools",
  "",
  "--setting-sources",
  "",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-session-persistence",
  "--max-turns",
  "1"
];

/** The model asked us to slow down for longer than the provider is willing to wait inline. */
export class RateLimitError extends Error {
  constructor(
    message: string,
    readonly attempts: number
  ) {
    super(message);
    this.name = "RateLimitError";
  }
}

export interface RunnerResult {
  code: number | null;
  out: string;
  err: string;
}

/** Runs the binary with the prompt on stdin. Injected in tests. */
export type ClaudeRunner = (bin: string, args: string[], input: string) => Promise<RunnerResult>;

type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** At most `maxPerHour` calls in any rolling hour. Callers wait instead of failing. */
export class CallBudget {
  private stamps: number[] = [];

  constructor(
    private readonly maxPerHour: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: Sleep = defaultSleep
  ) {}

  /** Resolves once a call may start, and returns how long it waited. */
  async acquire(): Promise<number> {
    let waited = 0;
    for (;;) {
      const current = this.now();
      this.stamps = this.stamps.filter((stamp) => current - stamp < HOUR_MS);
      if (this.stamps.length < this.maxPerHour) {
        this.stamps.push(current);
        return waited;
      }
      const wait = Math.max(1, HOUR_MS - (current - this.stamps[0]));
      await this.sleep(wait);
      waited += wait;
    }
  }

  usedInLastHour(): number {
    const current = this.now();
    return this.stamps.filter((stamp) => current - stamp < HOUR_MS).length;
  }
}

export interface ClaudeCliProviderOptions {
  bin?: string;
  model?: string;
  runner?: ClaudeRunner;
  budget?: CallBudget;
  sleep?: Sleep;
  /** Inline attempts on a rate limit before throwing RateLimitError. */
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface ProviderStats {
  calls: number;
  rateLimited: number;
  backoffMs: number;
  inputTokens: number;
  outputTokens: number;
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part: unknown) => {
      const text = typeof part === "object" && part !== null ? (part as { text?: unknown }).text : undefined;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function parseJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function num(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

/** Starts the real `claude` binary and tracks the children so they can be stopped on shutdown. */
export function createSpawnRunner(children: Set<ChildProcess>): ClaudeRunner {
  return (bin, args, input) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
      children.add(child);
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
      child.stdin.on("error", () => undefined);
      child.on("error", (error) => {
        children.delete(child);
        reject(error);
      });
      child.on("close", (code) => {
        children.delete(child);
        resolve({ code, out, err });
      });
      child.stdin.end(input);
    });
}

/**
 * An Omega ModelProvider that runs the user's own `claude` binary, so no API key is needed.
 * A rate limit is retried with exponential backoff; it is never turned into a thrown failure
 * until the inline attempts run out, and then as a RateLimitError the caller can wait out.
 */
export class ClaudeCliProvider implements ModelProvider {
  readonly id = "claude-cli";
  readonly supports = ["text"] as const;
  readonly billing = "free" as const;
  readonly billingSource = "caller" as const;
  readonly honorsMaxOutputTokens = false;
  readonly hardBudget = {
    estimateInputTokens: (request: ModelRequest): number =>
      Math.ceil(request.messages.map((message) => textOf(message.content)).join("").length / 4)
  };
  readonly stats: ProviderStats = { calls: 0, rateLimited: 0, backoffMs: 0, inputTokens: 0, outputTokens: 0 };

  private readonly children = new Set<ChildProcess>();
  private readonly bin: string;
  private readonly model: string;
  private readonly runner: ClaudeRunner;
  private readonly budget?: CallBudget;
  private readonly sleep: Sleep;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;

  constructor(options: ClaudeCliProviderOptions = {}) {
    this.bin = options.bin ?? "claude";
    this.model = options.model ?? "haiku";
    this.runner = options.runner ?? createSpawnRunner(this.children);
    this.budget = options.budget;
    this.sleep = options.sleep ?? defaultSleep;
    this.maxAttempts = options.maxAttempts ?? 6;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 15 * 60_000;
  }

  /** Stops any `claude` process still running. Call it on shutdown so none is left behind. */
  killChildren(): void {
    for (const child of this.children) {
      child.kill("SIGKILL");
    }
    this.children.clear();
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const system = request.messages
      .filter((message) => message.role === "system")
      .map((message) => textOf(message.content))
      .join("\n");
    const conversation = request.messages
      .filter((message) => message.role !== "system")
      .map((message) => `${message.role}: ${textOf(message.content)}`)
      .join("\n");
    const args = [...LEAN_FLAGS, "--model", this.model];
    if (system) {
      args.push("--system-prompt", system);
    }
    for (let attempt = 1; ; attempt++) {
      await this.budget?.acquire();
      this.stats.calls++;
      const { code, out, err } = await this.runner(this.bin, args, conversation);
      const parsed = parseJson(out);
      let failure: string | undefined;
      if (parsed?.is_error === true) {
        failure = String(parsed.result);
      } else if (code !== 0 || parsed === undefined) {
        failure = `exit ${code}: ${err.slice(0, 200)} ${out.slice(0, 200)}`;
      }
      if (failure === undefined && parsed !== undefined) {
        const usage = (parsed.usage ?? {}) as Record<string, unknown>;
        const inputTokens = num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens);
        const outputTokens = num(usage.output_tokens);
        this.stats.inputTokens += inputTokens;
        this.stats.outputTokens += outputTokens;
        return { content: String(parsed.result ?? ""), usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } };
      }
      const reason = scrub(failure ?? "unknown failure").slice(0, 200);
      if (!RATE_LIMIT.test(reason)) {
        throw new Error(`claude failed: ${reason}`);
      }
      this.stats.rateLimited++;
      if (attempt >= this.maxAttempts) {
        throw new RateLimitError(`rate limited after ${attempt} attempts: ${reason}`, attempt);
      }
      const wait = Math.min(this.baseDelayMs * 2 ** (attempt - 1), this.maxDelayMs);
      this.stats.backoffMs += wait;
      await this.sleep(wait);
    }
  }
}
