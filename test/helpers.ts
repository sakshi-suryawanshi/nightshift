import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@future-agi/omega-core";
import type { PipelineWorkers, StepOutcome } from "../src/durable/pipeline.js";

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
