import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContentPart, JsonObject, ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import type { PipelineWorkers, StepOutcome } from "../src/durable/pipeline.js";
import type { Incident } from "../src/watcher/watcher.js";

export interface ErrorOptions {
  message?: string;
  errorClass?: string;
  code?: string;
  ts?: string;
}

export interface Fixture {
  repo: string;
  log: string;
  state: string;
  runLog: string;
  /** Appends one structured error entry whose stack points at `src/a.ts` inside the temporary repo. */
  error(fn: string, options?: ErrorOptions): void;
  cleanup(): void;
}

export function makeFixture(): Fixture {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "nightshift-fixture-")));
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "a.ts"), "line\n".repeat(100));
  const log = join(repo, "app.log");
  return {
    repo,
    log,
    state: join(repo, ".state"),
    runLog: join(repo, "run.log"),
    error(fn, options = {}) {
      const errorClass = options.errorClass ?? "TypeError";
      appendFileSync(
        log,
        `${JSON.stringify({
          ts: options.ts ?? "2026-12-23T01:00:00.000Z",
          level: "error",
          msg: "unhandled error",
          route: "GET /x",
          errorClass,
          message: options.message ?? "boom",
          stack: `${errorClass}: boom\n    at ${fn} (${join(repo, "src", "a.ts")}:10:5)`,
          ...(options.code ? { code: options.code } : {})
        })}\n`
      );
    },
    cleanup: () => rmSync(repo, { recursive: true, force: true })
  };
}

const ok = (data: JsonObject = {}): StepOutcome => ({ status: "ok", data });

/** An incident like the watcher reports, for tests that do not need a real log. */
export function makeIncident(overrides: Partial<Incident> = {}): Incident {
  return {
    fingerprint: "aaaaaaaaaaaa",
    category: "code",
    errorClass: "TypeError",
    message: "Cannot read properties of undefined (reading 'id')",
    function: "getId",
    location: { file: "demo-app/src/f.mjs", line: 2, column: 10, function: "getId", verified: true },
    count: 3,
    firstSeen: "2026-12-23T01:00:00.000Z",
    lastSeen: "2026-12-23T02:00:00.000Z",
    evidence: [
      { line: 4, ts: "2026-12-23T01:00:00.000Z" },
      { line: 9, ts: "2026-12-23T02:00:00.000Z" }
    ],
    routes: ["GET /users/7"],
    stack: "TypeError: Cannot read properties of undefined (reading 'id')\n    at getId (<repo>/demo-app/src/f.mjs:2:10)",
    ...overrides
  };
}

/** A model that returns queued replies and remembers what it was asked. */
export class ReplyProvider implements ModelProvider {
  readonly id = "reply";
  readonly supports = ["text"] as const;
  readonly billing = "free" as const;
  readonly billingSource = "caller" as const;
  readonly honorsMaxOutputTokens = false;
  readonly hardBudget = { estimateInputTokens: (): number => 100 };
  readonly prompts: string[] = [];
  readonly systems: string[] = [];

  constructor(private readonly replies: Array<string | ContentPart[]>) {}

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const textOf = (content: unknown): string => (typeof content === "string" ? content : JSON.stringify(content));
    this.systems.push(request.messages.filter((message) => message.role === "system").map((message) => textOf(message.content)).join("\n"));
    this.prompts.push(request.messages.filter((message) => message.role === "user").map((message) => textOf(message.content)).join("\n"));
    return { content: this.replies.shift() ?? "" };
  }
}

export type RecordingWorkers = PipelineWorkers & { calls: string[] };

/** Workers that succeed and remember every call, so a test can count model calls. */
export function fakeWorkers(overrides: Partial<PipelineWorkers> = {}): RecordingWorkers {
  const calls: string[] = [];
  return {
    calls,
    triage:
      overrides.triage ??
      (async (incident) => {
        calls.push(`triage:${incident.function}`);
        return ok({ note: "short note" });
      }),
    fix:
      overrides.fix ??
      (async (incident) => {
        calls.push(`fix:${incident.function}`);
        return ok({ branch: `agent/${incident.fingerprint}`, summary: "draft" });
      }),
    sonarGate:
      overrides.sonarGate ??
      (async (incident) => {
        calls.push(`sonar:${incident.function}`);
        return ok({ gate: "PASSED" });
      })
  };
}
