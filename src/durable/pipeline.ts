import type { JsonObject, JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { RateLimitError } from "../model/claude-cli-provider.js";
import { scrub } from "../watcher/scrub.js";
import type { Incident } from "../watcher/watcher.js";
import type { GitHost, PrInfo } from "./git-host.js";

/** Step names. The docs-consistency test in Step 6 checks that the documentation lists the same ones. */
export const STEP_IDS = ["detect", "triage", "locate", "fix", "open_pr", "sonar_gate", "report_entry"] as const;
export type StepId = (typeof STEP_IDS)[number];

export type FinalState = "pr_opened_gate_passed" | "pr_opened_gate_failed" | "needs_human";

/** What a step produced. A business failure is `needs_human`, never a thrown error. */
export interface StepOutcome {
  status: "ok" | "needs_human" | "skipped";
  reason?: string;
  data?: JsonObject;
}

export interface PipelineWorkers {
  triage(incident: Incident): Promise<StepOutcome>;
  fix(incident: Incident, triage: JsonObject): Promise<StepOutcome>;
  sonarGate(incident: Incident, pr: PrInfo): Promise<StepOutcome>;
}

export interface RateLimitWait {
  /** How long to wait for the usage window to reset before trying the step again. */
  waitMs: number;
  /** Waits before giving up and recording `needs_human`. */
  maxWaits: number;
  sleep: (ms: number) => Promise<void>;
  onWait?: (waits: number, waitMs: number) => void;
}

export interface StepEvent {
  stepId: StepId;
  phase: "start" | "done";
  status?: StepOutcome["status"];
}

export interface PipelineOptions {
  workers: PipelineWorkers;
  host: GitHost;
  maxPrsPerNight: number;
  rateLimit: RateLimitWait;
  onStep?: (event: StepEvent) => void;
}

function toResult(outcome: StepOutcome): JsonObject {
  const result: JsonObject = { status: outcome.status };
  if (outcome.reason !== undefined) {
    result.reason = outcome.reason;
  }
  if (outcome.data !== undefined) {
    result.data = outcome.data;
  }
  return result;
}

function asOutcome(value: JsonValue | undefined): StepOutcome | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const status = value.status;
  if (status !== "ok" && status !== "needs_human" && status !== "skipped") {
    return undefined;
  }
  const outcome: StepOutcome = { status };
  if (typeof value.reason === "string") {
    outcome.reason = value.reason;
  }
  if (typeof value.data === "object" && value.data !== null && !Array.isArray(value.data)) {
    outcome.data = value.data;
  }
  return outcome;
}

/** Waits out a rate limit and tries again, so a usage window reset never makes an epoch unrunnable. */
export async function retryOnRateLimit<T>(run: () => Promise<T>, wait: RateLimitWait): Promise<T> {
  for (let waits = 0; ; waits++) {
    try {
      return await run();
    } catch (err) {
      if (!(err instanceof RateLimitError) || waits >= wait.maxWaits) {
        throw err;
      }
      wait.onWait?.(waits + 1, wait.waitMs);
      await wait.sleep(wait.waitMs);
    }
  }
}

async function guarded(run: () => Promise<StepOutcome>, wait: RateLimitWait): Promise<JsonObject> {
  try {
    return toResult(await retryOnRateLimit(run, wait));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return toResult({ status: "needs_human", reason: `step failed: ${scrub(message).slice(0, 200)}` });
  }
}

function blocker(prior: Readonly<Record<string, JsonValue>>, ids: readonly StepId[]): string | undefined {
  for (const id of ids) {
    const outcome = asOutcome(prior[id]);
    if (outcome?.status === "needs_human") {
      return `${id}: ${outcome.reason ?? "needs a human"}`;
    }
    if (outcome?.status === "skipped") {
      return outcome.reason ?? `${id} was skipped`;
    }
  }
  return undefined;
}

function dataOf(prior: Readonly<Record<string, JsonValue>>, id: StepId): JsonObject {
  return asOutcome(prior[id])?.data ?? {};
}

/** The final state, derived only from what the steps recorded. */
export function finalStateOf(prior: Readonly<Record<string, JsonValue>>): { state: FinalState; reason?: string } {
  const gate = asOutcome(prior.sonar_gate);
  if (gate?.status === "ok") {
    const verdict = gate.data?.gate;
    if (verdict === "PASSED") {
      return { state: "pr_opened_gate_passed" };
    }
    if (verdict === "FAILED") {
      return { state: "pr_opened_gate_failed" };
    }
  }
  return { state: "needs_human", reason: blocker(prior, STEP_IDS.filter((id) => id !== "report_entry")) ?? "no pull request was opened" };
}

function prFromData(data: JsonObject): PrInfo | undefined {
  const { number, url, branch } = data;
  return typeof number === "number" && typeof url === "string" && typeof branch === "string" ? { number, url, branch, draft: true } : undefined;
}

function step(stepId: StepId, options: PipelineOptions, work: (prior: Readonly<Record<string, JsonValue>>) => Promise<JsonObject>): OmegaDurableTaskStepDefinition {
  return {
    stepId,
    stepKind: "activity",
    handler: async (context) => {
      options.onStep?.({ stepId, phase: "start" });
      const result = await work(context.priorResults);
      options.onStep?.({ stepId, phase: "done", status: asOutcome(result)?.status });
      return { result };
    }
  };
}

/**
 * The seven steps of one incident. Each step reads only what earlier steps journaled, so a restart
 * replays the finished ones and continues with the first unfinished one.
 */
export function buildIncidentSteps(incident: Incident, options: PipelineOptions): OmegaDurableTaskStepDefinition[] {
  const { workers, host, rateLimit } = options;
  const skipped = (reason: string): JsonObject => toResult({ status: "skipped", reason });

  return [
    step("detect", options, async () =>
      toResult({
        status: "ok",
        data: {
          fingerprint: incident.fingerprint,
          errorClass: incident.errorClass,
          function: incident.function,
          category: incident.category,
          count: incident.count,
          firstSeen: incident.firstSeen,
          lastSeen: incident.lastSeen
        }
      })
    ),
    step("triage", options, () => guarded(() => workers.triage(incident), rateLimit)),
    step("locate", options, async () => {
      if (incident.category === "infrastructure") {
        return toResult({ status: "needs_human", reason: "infrastructure failure, not a code bug" });
      }
      if (!incident.location) {
        return toResult({ status: "needs_human", reason: "no repository frame in the stack trace" });
      }
      if (!incident.location.verified) {
        return toResult({ status: "needs_human", reason: "the file and line from the stack do not exist in the repository" });
      }
      const { file, line, function: fn } = incident.location;
      return toResult({ status: "ok", data: { file, line, function: fn } });
    }),
    step("fix", options, async (prior) => {
      const blocked = blocker(prior, ["triage", "locate"]);
      return blocked ? skipped(blocked) : guarded(() => workers.fix(incident, dataOf(prior, "triage")), rateLimit);
    }),
    step("open_pr", options, async (prior) => {
      const blocked = blocker(prior, ["triage", "locate", "fix"]);
      if (blocked) {
        return skipped(blocked);
      }
      const fix = dataOf(prior, "fix");
      const branch = typeof fix.branch === "string" ? fix.branch : `agent/${incident.fingerprint}`;
      try {
        const existing = await host.findPr(incident.fingerprint);
        if (existing) {
          return toResult({ status: "ok", data: { number: existing.number, url: existing.url, branch: existing.branch, reused: true } });
        }
        if ((await host.countPrs()) >= options.maxPrsPerNight) {
          return toResult({ status: "needs_human", reason: `the limit of ${options.maxPrsPerNight} pull requests per night was reached` });
        }
        const pr = await host.openDraftPr({
          fingerprint: incident.fingerprint,
          branch,
          title: `Fix ${incident.errorClass} in ${incident.function}`,
          body: typeof fix.summary === "string" ? fix.summary : `Automated draft for incident ${incident.fingerprint}.`
        });
        return toResult({ status: "ok", data: { number: pr.number, url: pr.url, branch: pr.branch, reused: false } });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return toResult({ status: "needs_human", reason: `could not open the pull request: ${scrub(message).slice(0, 200)}` });
      }
    }),
    step("sonar_gate", options, async (prior) => {
      const blocked = blocker(prior, ["triage", "locate", "fix", "open_pr"]);
      const pr = prFromData(dataOf(prior, "open_pr"));
      if (blocked || !pr) {
        return skipped(blocked ?? "no pull request to check");
      }
      return guarded(() => workers.sonarGate(incident, pr), rateLimit);
    }),
    step("report_entry", options, async (prior) => {
      const { state, reason } = finalStateOf(prior);
      const data: JsonObject = { fingerprint: incident.fingerprint, finalState: state };
      if (reason !== undefined) {
        data.reason = reason;
      }
      return toResult({ status: "ok", data });
    })
  ];
}
